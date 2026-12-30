[CmdletBinding()]
param(
    [switch]$KeepAlive
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $ProjectRoot 'backend'
$EnvPath = Join-Path $BackendDir '.env'
$LogDir = Join-Path $PSScriptRoot 'logs'
$NgrokExe = 'C:\Users\Nikhil\AppData\Local\Microsoft\WinGet\Packages\Ngrok.Ngrok_Microsoft.Winget.Source_8wekyb3d8bbwe\ngrok.exe'
$WabaId = '1741236287730717'

if (-not (Test-Path $LogDir)) {
    New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
}

function Read-DotEnv {
    param([string]$Path)
    if (-not (Test-Path $Path)) {
        throw "Missing .env file at $Path"
    }
    $map = @{}
    foreach ($line in Get-Content -Path $Path) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
        $idx = $trimmed.IndexOf('=')
        if ($idx -lt 1) { continue }
        $key = $trimmed.Substring(0, $idx).Trim()
        $val = $trimmed.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $map[$key] = $val
    }
    return $map
}

function Write-StepResult {
    param(
        [int]$Step,
        [string]$Name,
        [bool]$Passed,
        [string]$Details
    )
    $status = if ($Passed) { 'PASS' } else { 'FAIL' }
    Write-Output "Step $Step ($Name): $status - $Details"
}

function Get-HttpErrorBody {
    param([System.Management.Automation.ErrorRecord]$ErrorRecord)
    $ex = $ErrorRecord.Exception
    if ($ex -and $ex.Response) {
        try {
            $stream = $ex.Response.GetResponseStream()
            if ($stream) {
                $reader = New-Object System.IO.StreamReader($stream)
                return $reader.ReadToEnd()
            }
        } catch {
            return $ex.Message
        }
    }
    return $ErrorRecord.Exception.Message
}

$envVars = Read-DotEnv -Path $EnvPath

$Port = if ($envVars['PORT']) { [int]$envVars['PORT'] } else { 3000 }
$DbHost = if ($envVars['DB_HOST']) { $envVars['DB_HOST'] } else { '127.0.0.1' }
$DbPort = if ($envVars['DB_PORT']) { [int]$envVars['DB_PORT'] } else { 3306 }
$ApiVersion = if ($envVars['WHATSAPP_API_VERSION']) { $envVars['WHATSAPP_API_VERSION'] } else { 'v22.0' }
$MetaAppId = $envVars['META_APP_ID']
$AppSecret = $envVars['WHATSAPP_APP_SECRET']
$VerifyToken = $envVars['WHATSAPP_VERIFY_TOKEN']
$WhatsappToken = $envVars['WHATSAPP_ACCESS_TOKEN']

# ---------------------------------------------------------------------------
# Step 1: Check that MySQL is running
# ---------------------------------------------------------------------------
$mysqlOk = $false
$mysqlDetails = ''
try {
    $tcp = New-Object System.Net.Sockets.TcpClient
    $iar = $tcp.BeginConnect($DbHost, $DbPort, $null, $null)
    $connected = $iar.AsyncWaitHandle.WaitOne(2000, $false)
    if ($connected -and $tcp.Connected) {
        $tcp.EndConnect($iar)
        $mysqlOk = $true
        $svc = Get-Service *mysql* -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($svc) {
            $mysqlDetails = "Listening on ${DbHost}:${DbPort} (service '$($svc.Name)': $($svc.Status))"
        } else {
            $mysqlDetails = "Listening on ${DbHost}:${DbPort}"
        }
    } else {
        $mysqlDetails = "TCP connection to ${DbHost}:${DbPort} timed out or refused"
    }
    $tcp.Close()
} catch {
    $mysqlDetails = $_.Exception.Message
}
Write-StepResult -Step 1 -Name 'Check MySQL' -Passed $mysqlOk -Details $mysqlDetails
if (-not $mysqlOk) { exit 1 }

# ---------------------------------------------------------------------------
# Step 2: Restart only this project's server on port 3000
# ---------------------------------------------------------------------------
$serverOk = $false
$serverDetails = ''
try {
    $listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    $pids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($procId in $pids) {
        if (-not $procId) { continue }
        $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
        if (-not $procInfo) { continue }
        $cmdLine = [string]$procInfo.CommandLine
        $isProjectServer = ($procInfo.Name -eq 'node.exe') -and (
            $cmdLine -match 'wpautomation' -or
            $cmdLine -match '\bserver\.js\b'
        )
        if ($isProjectServer) {
            Stop-Process -Id $procId -Force -ErrorAction Stop
            Start-Sleep -Milliseconds 500
        } else {
            throw "Port $Port is in use by unrelated process PID $procId ($($procInfo.Name): $cmdLine)"
        }
    }

    $serverOutLog = Join-Path $LogDir 'server.out.log'
    $serverErrLog = Join-Path $LogDir 'server.err.log'
    $serverProc = Start-Process -FilePath 'npm.cmd' `
        -ArgumentList 'start' `
        -WorkingDirectory $BackendDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $serverOutLog `
        -RedirectStandardError $serverErrLog `
        -PassThru

    $localHealth = $null
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) {
                $localHealth = $resp.Content.Trim()
                break
            }
        } catch {
            # keep polling
        }
    }

    if ($localHealth) {
        $serverOk = $true
        $serverDetails = "Started npm.cmd start (launcher PID $($serverProc.Id)); local /health -> $localHealth"
    } else {
        $errTail = if (Test-Path $serverErrLog) { (Get-Content $serverErrLog -Tail 10) -join ' ' } else { 'no stderr' }
        $serverDetails = "Server did not respond on http://127.0.0.1:$Port/health ($errTail)"
    }
} catch {
    $serverDetails = $_.Exception.Message
}
Write-StepResult -Step 2 -Name 'Restart Backend Server' -Passed $serverOk -Details $serverDetails
if (-not $serverOk) { exit 1 }

# ---------------------------------------------------------------------------
# Step 3: Start ngrok on port 3000 and read public URL from 127.0.0.1:4040
# ---------------------------------------------------------------------------
$ngrokOk = $false
$publicUrl = ''
$ngrokDetails = ''
try {
    if (-not (Test-Path $NgrokExe)) {
        throw "ngrok.exe not found at $NgrokExe"
    }

    Get-Process -Name 'ngrok' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500

    $ngrokOutLog = Join-Path $LogDir 'ngrok.out.log'
    $ngrokErrLog = Join-Path $LogDir 'ngrok.err.log'
    $ngrokProc = Start-Process -FilePath $NgrokExe `
        -ArgumentList @('http', "$Port") `
        -WindowStyle Hidden `
        -RedirectStandardOutput $ngrokOutLog `
        -RedirectStandardError $ngrokErrLog `
        -PassThru

    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        if ($ngrokProc.HasExited) {
            break
        }
        try {
            $tunnels = Invoke-RestMethod -Uri 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2
            $httpsTunnel = $tunnels.tunnels | Where-Object { $_.proto -eq 'https' } | Select-Object -First 1
            if (-not $httpsTunnel) {
                $httpsTunnel = $tunnels.tunnels | Select-Object -First 1
            }
            if ($httpsTunnel -and $httpsTunnel.public_url) {
                $publicUrl = $httpsTunnel.public_url.TrimEnd('/')
                break
            }
        } catch {
            # keep polling
        }
    }

    if ($publicUrl) {
        $ngrokOk = $true
        $ngrokDetails = "ngrok PID $($ngrokProc.Id), public URL: $publicUrl"
    } else {
        $errTail = if (Test-Path $ngrokErrLog) { (Get-Content $ngrokErrLog -Tail 10) -join ' ' } else { 'no stderr' }
        $ngrokDetails = "ngrok failed to start tunnel ($errTail)"
    }
} catch {
    $ngrokDetails = $_.Exception.Message
}
Write-StepResult -Step 3 -Name 'Start ngrok' -Passed $ngrokOk -Details $ngrokDetails
if (-not $ngrokOk) { exit 1 }

# ---------------------------------------------------------------------------
# Step 4: Test <url>/health
# ---------------------------------------------------------------------------
$healthOk = $false
$healthDetails = ''
try {
    $resp = Invoke-WebRequest -Uri "$publicUrl/health" -Headers @{ 'ngrok-skip-browser-warning' = 'true' } -UseBasicParsing -TimeoutSec 15
    $healthJson = $resp.Content.Trim()
    $parsed = $healthJson | ConvertFrom-Json -ErrorAction SilentlyContinue
    if ($resp.StatusCode -eq 200 -and $parsed -and $parsed.status -eq 'ok') {
        $healthOk = $true
        $healthDetails = "HTTP $($resp.StatusCode) $publicUrl/health -> $healthJson"
    } else {
        $healthDetails = "Unexpected response HTTP $($resp.StatusCode): $healthJson"
    }
} catch {
    $healthDetails = Get-HttpErrorBody -ErrorRecord $_
}
Write-StepResult -Step 4 -Name 'Test Public Health' -Passed $healthOk -Details $healthDetails
if (-not $healthOk) { exit 1 }

# ---------------------------------------------------------------------------
# Step 5: Set Meta webhook with POST /{META_APP_ID}/subscriptions
# ---------------------------------------------------------------------------
$subOk = $false
$subDetails = ''
try {
    if (-not $MetaAppId -or -not $AppSecret -or -not $VerifyToken) {
        throw 'Missing META_APP_ID, WHATSAPP_APP_SECRET, or WHATSAPP_VERIFY_TOKEN in backend/.env'
    }
    $appAccessToken = "$MetaAppId|$AppSecret"
    $subUri = "https://graph.facebook.com/$ApiVersion/$MetaAppId/subscriptions"
    $subBody = @{
        object       = 'whatsapp_business_account'
        callback_url = "$publicUrl/webhook"
        verify_token = $VerifyToken
        fields       = 'messages'
    }
    $subResp = Invoke-RestMethod -Uri $subUri `
        -Method Post `
        -Headers @{ Authorization = "Bearer $appAccessToken" } `
        -Body $subBody `
        -ContentType 'application/x-www-form-urlencoded' `
        -TimeoutSec 20
    $subJson = ($subResp | ConvertTo-Json -Compress)
    if ($subResp.success -eq $true) {
        $subOk = $true
    }
    $subDetails = "POST $subUri -> $subJson (callback: $publicUrl/webhook, object: whatsapp_business_account, fields: messages)"
} catch {
    $subDetails = Get-HttpErrorBody -ErrorRecord $_
}
Write-StepResult -Step 5 -Name 'Set Meta Webhook' -Passed $subOk -Details $subDetails
if (-not $subOk) { exit 1 }

# ---------------------------------------------------------------------------
# Step 6: Subscribe app to WhatsApp account 1741236287730717
# ---------------------------------------------------------------------------
$wabaOk = $false
$wabaDetails = ''
try {
    if (-not $WhatsappToken) {
        throw 'Missing WHATSAPP_ACCESS_TOKEN in backend/.env'
    }
    $wabaUri = "https://graph.facebook.com/$ApiVersion/$WabaId/subscribed_apps"
    $wabaResp = Invoke-RestMethod -Uri $wabaUri `
        -Method Post `
        -Headers @{ Authorization = "Bearer $WhatsappToken" } `
        -TimeoutSec 20
    $wabaJson = ($wabaResp | ConvertTo-Json -Compress)
    if ($wabaResp.success -eq $true) {
        $wabaOk = $true
    }
    $wabaDetails = "POST $wabaUri -> $wabaJson"
} catch {
    $wabaDetails = Get-HttpErrorBody -ErrorRecord $_
}
Write-StepResult -Step 6 -Name 'Subscribe WABA' -Passed $wabaOk -Details $wabaDetails
if (-not $wabaOk) { exit 1 }

if ($KeepAlive) {
    Write-Output "KeepAlive enabled: keeping backend server (PID $($serverProc.Id)) and ngrok (PID $($ngrokProc.Id)) running..."
    Wait-Process -Id $serverProc.Id, $ngrokProc.Id
}
