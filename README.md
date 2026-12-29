# WhatsApp Lead Reactivation MVP

A Node.js (Express) + MySQL + WhatsApp Cloud API application for running lead reactivation campaigns, capturing category preferences via an interactive WhatsApp Flow, handling opt-outs (`STOP`), and monitoring lead status from an authenticated web dashboard.

---

## Project Structure

- `backend/server.js` — Express server, auth boundaries, `/health`, `/webhook`, `/api/*`, and dashboard static routes
- `backend/config/database.js` — MySQL connection pool (`mysql2/promise`)
- `backend/controllers/` — Lead management and webhook controllers
- `backend/services/` — Campaign sender (`campaignService.js`), webhook processor (`webhookService.js`), and WhatsApp Cloud API wrapper (`whatsappService.js`)
- `backend/middleware/` — Session/CSRF auth (`authMiddleware.js`) and `X-Hub-Signature-256` verification (`verifyWebhookSignature.js`)
- `backend/flows/flow.json` — WhatsApp Flow definition (`CATEGORIES` screen)
- `backend/scripts/` — Verification scripts (`fake-webhook.js`, `test-module7.js`)
- `database/schema.sql` — Base MySQL schema (`wp_lead_reactivation`)
- `database/migrations/` — Incremental SQL migrations (`001_*.sql`, `002_*.sql`)
- `frontend/` — Login page (`login.html`) and protected dashboard (`index.html`, `app.js`, `styles.css`)

---

## 1. Windows / XAMPP Setup

1. **Install Prerequisites**
   - [Node.js](https://nodejs.org/) (v18+ or v22+ recommended; `fetch` is built-in)
   - [XAMPP for Windows](https://www.apachefriends.org/) (for MySQL / phpMyAdmin)
   - [ngrok](https://ngrok.com/) (required only when testing live Meta webhooks against localhost)

2. **Start MySQL in XAMPP**
   - Open **XAMPP Control Panel** and click **Start** next to **MySQL** (default port `3306`).
   - Optionally start **Apache** if you want to use **phpMyAdmin** at `http://localhost/phpmyadmin`.

3. **Install Backend Dependencies**
   ```powershell
   cd d:\wpautomation\backend
   npm install
   ```

4. **Create `backend/.env`**
   ```powershell
   Copy-Item d:\wpautomation\backend\.env.example d:\wpautomation\backend\.env
   ```
   Edit `d:\wpautomation\backend\.env` and set a non-empty `DASHBOARD_PASSWORD` plus your local database credentials.

---

## 2. Environment Variables (`backend/.env`)

Keep real secrets **only** in `backend/.env` (which is git-ignored). Never commit `.env`.

| Variable | Description | Placeholder / Example |
|---|---|---|
| `PORT` | Express HTTP port | `3000` |
| `NODE_ENV` | Environment (`development` or `production`; `production` adds `Secure` to session cookies) | `development` |
| `DRY_RUN` | `true` simulates WhatsApp sends locally without calling Meta Cloud API | `true` |
| `DB_HOST` | MySQL host | `localhost` |
| `DB_PORT` | MySQL port | `3306` |
| `DB_USER` | MySQL username (XAMPP default is `root`) | `root` |
| `DB_PASSWORD` | MySQL password (empty by default on fresh XAMPP) | `your_mysql_password` |
| `DB_NAME` | MySQL database name | `wp_lead_reactivation` |
| `DB_CONNECTION_LIMIT` | MySQL pool size | `10` |
| `WHATSAPP_API_VERSION` | Meta Graph API version | `v21.0` |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta WhatsApp Business Phone Number ID | `your_phone_number_id` |
| `WHATSAPP_ACCESS_TOKEN` | Meta Cloud API / System User access token | `your_whatsapp_access_token` |
| `WHATSAPP_VERIFY_TOKEN` | Secret string verified during `GET /webhook` | `your_webhook_verify_token` |
| `WHATSAPP_APP_SECRET` | Meta App Secret used to verify `X-Hub-Signature-256` on `POST /webhook` | `your_meta_app_secret` |
| `FLOW_ID` | WhatsApp Flow ID created from `backend/flows/flow.json` | `your_whatsapp_flow_id` |
| `FLOW_DRAFT` | `true` sends Flow with `mode: "draft"`; `false` uses published Flow | `true` |
| `DASHBOARD_USER` | Dashboard login username | `admin` |
| `DASHBOARD_PASSWORD` | **Required & non-empty**; server refuses to start if blank | `your_strong_dashboard_password` |
| `WEBHOOK_BASE_URL` | *(Optional, test scripts only)* Override target URL in `scripts/fake-webhook.js` | `http://localhost:3000` |

---

## 3. Database Import & Migrations

### Fresh Installation (Recommended)
`database/schema.sql` already includes all columns and indexes from migrations `001` and `002`.

Using XAMPP's `mysql.exe` (adjust path if XAMPP is installed on `D:\xampp`):
```powershell
C:\xampp\mysql\bin\mysql.exe -u root -p < d:\wpautomation\database\schema.sql
```
*(If your XAMPP `root` user has no password, omit `-p`.)*

Or via **phpMyAdmin** (`http://localhost/phpmyadmin`):
1. Open the **Import** tab.
2. Choose `d:\wpautomation\database\schema.sql` and click **Import**.

### Upgrading an Existing Database (Migrations)
If you imported an older schema before Modules 4–6, apply the migrations in order:
```powershell
C:\xampp\mysql\bin\mysql.exe -u root -p < d:\wpautomation\database\migrations\001_add_flow_token_and_submitted_status.sql
C:\xampp\mysql\bin\mysql.exe -u root -p < d:\wpautomation\database\migrations\002_add_reliability_columns.sql
```
- `001_add_flow_token_and_submitted_status.sql` — adds `'submitted'` to `leads.status` enum and `leads.flow_token`
- `002_add_reliability_columns.sql` — adds `leads.claim_token` (with index) and `message_log.error_code` / `message_log.processed_at`

---

## 4. Running the App & Tests

### Start the Server
```powershell
cd d:\wpautomation\backend
npm start
```
For auto-reload during development:
```powershell
cd d:\wpautomation\backend
npm run dev
```

Verify health endpoint:
```powershell
Invoke-WebRequest -Uri "http://localhost:3000/health" -UseBasicParsing
```
Expected response: `200 OK` with `{"status":"ok","database":"connected",...}`.

Open the dashboard at `http://localhost:3000` (redirects to `/login.html` until signed in).

### Run Automated Verification Scripts
Make sure the server (`npm start`) is running in one terminal, then in a second terminal run:

**Module 7 end-to-end auth, CSRF, campaign, Flow, reset, and rate-limit tests:**
```powershell
cd d:\wpautomation\backend
node scripts/test-module7.js
```

**Module 6 webhook reliability, idempotency, delivery status, concurrency, and `STOP` tests:**
```powershell
cd d:\wpautomation\backend
node scripts/fake-webhook.js
```
Both scripts use dummy `1555000xxxx` test numbers and clean up their temporary rows automatically.

---

## 5. ngrok & Meta Webhook Setup

To receive real webhooks from Meta on your local machine:

1. Start the backend server on port `3000`:
   ```powershell
   cd d:\wpautomation\backend
   npm start
   ```
2. Start an ngrok tunnel in another terminal:
   ```powershell
   ngrok http 3000
   ```
3. Copy the HTTPS forwarding URL from ngrok (for example `https://your-subdomain.ngrok-free.app`).
4. In **Meta for Developers → Your App → WhatsApp → Configuration → Webhook**:
   - **Callback URL**: `https://your-subdomain.ngrok-free.app/webhook`
   - **Verify Token**: the exact value of `WHATSAPP_VERIFY_TOKEN` in `backend/.env`
   - Click **Verify and Save** (this triggers `GET /webhook`).
5. Under **Webhook fields**, subscribe to **`messages`** (covers inbound messages, button/Flow replies, and outbound delivery `statuses`).

---

## 6. Creating the `lead_reactivation` Template & WhatsApp Flow

### A. Create the `lead_reactivation` Message Template
In **WhatsApp Manager → Account tools → Message templates → Create Template**:
- **Name**: `lead_reactivation`
- **Category**: Marketing (or Utility, per Meta review)
- **Language**: English (`en` / `en_US`)
- **Body**: Include a friendly reactivation prompt (e.g., `Hi {{1}}, are you still interested in our updates?`)
- **Quick Reply Buttons** (expected by `backend/services/webhookService.js`):
  - Button 1: **`YES`** (triggers Flow send and sets lead status to `interested`)
  - Button 2: **`NO`** (sets lead status to `not_interested`)
  - Optional opt-out instruction/button: **`STOP`** (sets `opted_in = FALSE` and `status = 'opted_out'` permanently)

Submit the template and wait for Meta approval before live sending.

### B. Create the WhatsApp Flow from `backend/flows/flow.json`
1. Open **WhatsApp Manager → Account tools → Flows → Create Flow** (or use the Meta Flows API).
2. Name the Flow (e.g. `Lead Category Selection`) and choose a category (e.g. `LEAD_GENERATION` or `OTHER`).
3. In the Flow JSON editor, paste the contents of `backend/flows/flow.json`:
   - Screen ID: `CATEGORIES` (terminal screen)
   - `CheckboxGroup` named `categories` with IDs: `all` (*All Categories*), `a` (*Category A*), `b` (*Category B*), `c` (*Category C*)
   - `Footer` action `complete` returning `{"categories": "${form.categories}"}`
4. Save the Flow and copy its **Flow ID** into `FLOW_ID` in `backend/.env`.
5. Keep `FLOW_DRAFT=true` while testing an unpublished draft Flow; publish the Flow and set `FLOW_DRAFT=false` for production/live users.

---

## 7. Checklist: Switching from `DRY_RUN=true` to Real Testing

> **Important:** In the current MVP (`backend/services/whatsappService.js`), `sendTemplateMessage`, `sendFlow`, and `sendTextMessage` intentionally throw an error when `DRY_RUN` is not `true` so no accidental live API calls are made. Before switching `DRY_RUN=false`, implement the live `fetch` calls to `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages` in `backend/services/whatsappService.js`.

Use this checklist before enabling real WhatsApp Cloud API traffic:

- [ ] **Live Cloud API transport implemented** in `backend/services/whatsappService.js` using `WHATSAPP_API_VERSION`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_ACCESS_TOKEN`.
- [ ] **Real Meta credentials populated** in `backend/.env`:
  - `WHATSAPP_PHONE_NUMBER_ID`
  - `WHATSAPP_ACCESS_TOKEN` (non-expired System User token with `whatsapp_business_messaging`)
  - `WHATSAPP_VERIFY_TOKEN`
  - `WHATSAPP_APP_SECRET`
  - `FLOW_ID`
- [ ] **`lead_reactivation` template approved** in WhatsApp Manager with `YES` / `NO` quick-reply buttons.
- [ ] **WhatsApp Flow created** from `backend/flows/flow.json` (`FLOW_DRAFT=true` for draft testing, or published + `FLOW_DRAFT=false`).
- [ ] **Webhook reachable over HTTPS** (ngrok or deployed domain) and verified in Meta App Dashboard with `messages` field subscribed.
- [ ] **Strong `DASHBOARD_PASSWORD`** set in `backend/.env` (`NODE_ENV=production` if served over HTTPS).
- [ ] **Test phone number allowlisted** (if using a Meta test/sandbox number) and verified with a single test lead before bulk sending.
- [ ] **Set `DRY_RUN=false`** in `backend/.env` and restart the server.

---

## 8. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| `Startup refused: DASHBOARD_PASSWORD must be set and non-empty in .env` | `DASHBOARD_PASSWORD` is missing or blank | Set a non-empty `DASHBOARD_PASSWORD` in `backend/.env` and restart |
| `/health` returns `503` (`database: disconnected`) | XAMPP MySQL is stopped or `DB_*` credentials are wrong | Start MySQL in XAMPP Control Panel and verify `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` |
| `GET /webhook` returns `403` | `WHATSAPP_VERIFY_TOKEN` mismatch or `hub.mode !== 'subscribe'` | Ensure Meta's Verify Token matches `WHATSAPP_VERIFY_TOKEN` in `backend/.env` |
| `POST /webhook` returns `401 Invalid signature` | `WHATSAPP_APP_SECRET` is wrong or request is unsigned | Set the exact Meta App Secret in `backend/.env` (required for both real webhooks and `fake-webhook.js`) |
| `POST /api/leads` or `/campaign` returns `403 Invalid CSRF token` | Missing/stale `X-CSRF-Token` header | Reload the dashboard or re-login via `/api/auth/login` |
| `429 Too many failed login attempts` | 5+ failed logins from the same IP within 15 minutes | Wait for the `Retry-After` window (up to 15 min) or restart the server |
| `POST /api/leads/:id/reset` returns `403` | Lead previously sent `STOP` (`opted_out`) | Expected behavior: opt-outs are permanent and cannot be reset |
| Live sends throw `Live WhatsApp Cloud API calls are disabled...` | `DRY_RUN` is `false` while `whatsappService.js` is in MVP stub mode | Keep `DRY_RUN=true` for dry-run testing, or implement live Graph API `fetch` calls in `whatsappService.js` |
