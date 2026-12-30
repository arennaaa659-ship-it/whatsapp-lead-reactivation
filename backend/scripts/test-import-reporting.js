const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const ExcelJS = require('exceljs');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { pool } = require('../config/database');

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = `http://localhost:${PORT}`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET;
const DASHBOARD_USER = process.env.DASHBOARD_USER || 'admin';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD;

function signPayload(rawBody) {
  const hmac = crypto.createHmac('sha256', APP_SECRET).update(rawBody, 'utf8').digest('hex');
  return `sha256=${hmac}`;
}

async function sendSignedWebhook(payload) {
  const rawBody = JSON.stringify(payload);
  const res = await fetch(`${BASE_URL}/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signPayload(rawBody)
    },
    body: rawBody
  });
  return { status: res.status, body: await res.text() };
}

async function run() {
  let stopLeadId = null;
  let batchId = null;
  const testPhones = ['919876500001', '919876500002', '919876500003', '919876500099'];

  try {
    // Seed an existing STOP lead to verify import never re-opts-in or overwrites it
    const [stopRes] = await pool.execute(
      `INSERT INTO leads (name, phone, opted_in, status)
       VALUES ('Existing Stop Lead', '919876500099', FALSE, 'opted_out')`
    );
    stopLeadId = stopRes.insertId;

    // 1. Login
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: DASHBOARD_USER, password: DASHBOARD_PASSWORD })
    });
    assert.strictEqual(loginRes.status, 200, 'Login must succeed');
    const loginData = await loginRes.json();
    const cookiePair = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    const csrfToken = loginData.csrfToken;

    // 2. Sample template download
    const tplRes = await fetch(`${BASE_URL}/api/leads/import/template`, {
      headers: { Cookie: cookiePair }
    });
    assert.strictEqual(tplRes.status, 200);
    assert(tplRes.headers.get('content-type').includes('spreadsheetml'));
    console.log('[1. Template download] PASS');

    // 3. Build sample .xlsx with good, duplicate, and bad rows
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Leads');
    ws.addRow(['name', 'phone', 'email', 'source', 'segment', 'opted_in']);
    ws.addRow(['Aarav Test', '9876500001', 'aarav@example.com', 'Excel', 'warm', 'yes']);
    ws.addRow(['Blank OptIn Lead', '9876500002', '', 'Excel', 'cold', '']);
    ws.addRow(["=cmd|' /C calc'!A0", '9876500003', '', 'Excel', 'hot', 'no']);
    ws.addRow(['Try ReOptIn Stop', '9876500099', '', 'Excel', 'hot', 'yes']);
    ws.addRow(['InFile Dup', '9876500001', '', 'Excel', 'warm', 'yes']);
    ws.addRow(['Bad Phone Lead', '12345', '', 'Excel', 'warm', 'yes']);
    ws.addRow(['', '9876500004', '', 'Excel', 'warm', 'yes']);
    const xlsxBuffer = Buffer.from(await wb.xlsx.writeBuffer());

    // 4. Preview import
    const form = new FormData();
    form.append(
      'file',
      new Blob([xlsxBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      }),
      'sample_leads.xlsx'
    );
    const prevRes = await fetch(`${BASE_URL}/api/leads/import/preview`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-CSRF-Token': csrfToken },
      body: form
    });
    assert.strictEqual(prevRes.status, 200);
    const prevData = await prevRes.json();
    assert.strictEqual(prevData.summary.newCount, 3);
    assert.strictEqual(prevData.summary.duplicateCount, 2);
    assert.strictEqual(prevData.summary.invalidCount, 2);
    console.log(`[2. Import preview] PASS (${JSON.stringify(prevData.summary)})`);

    // 5. Confirm import
    const confRes = await fetch(`${BASE_URL}/api/leads/import/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-CSRF-Token': csrfToken
      },
      body: JSON.stringify({ previewToken: prevData.previewToken })
    });
    assert.strictEqual(confRes.status, 200);
    const confData = await confRes.json();
    batchId = confData.batchId;
    assert.strictEqual(confData.summary.importedCount, 3);

    // Verify STOP lead was NOT overwritten or re-opted-in
    const [stopCheck] = await pool.execute(
      'SELECT status, opted_in FROM leads WHERE id = ?',
      [stopLeadId]
    );
    assert.strictEqual(stopCheck[0].status, 'opted_out');
    assert.strictEqual(Number(stopCheck[0].opted_in), 0);

    // Verify blank opted_in was saved as 0
    const [blankCheck] = await pool.execute(
      'SELECT opted_in FROM leads WHERE phone = ?',
      ['919876500002']
    );
    assert.strictEqual(Number(blankCheck[0].opted_in), 0);
    console.log('[3. Import confirm & STOP/blank-opt-in protection] PASS');

    // 6. Import history & error report download
    const batchesRes = await fetch(`${BASE_URL}/api/leads/import/batches`, {
      headers: { Cookie: cookiePair }
    });
    const batchesData = await batchesRes.json();
    assert(batchesData.batches.some((b) => b.id === batchId));

    const errCsvRes = await fetch(`${BASE_URL}/api/leads/import/batches/${batchId}/errors`, {
      headers: { Cookie: cookiePair }
    });
    assert.strictEqual(errCsvRes.status, 200);
    const errCsv = await errCsvRes.text();
    assert(errCsv.includes('Bad Phone Lead') && errCsv.includes('Try ReOptIn Stop'));
    console.log('[4. Import history & error report CSV] PASS');

    // 7. Campaign only sends to opted-in lead (919876500001), never to blank/no leads
    const campRes = await fetch(`${BASE_URL}/api/leads/campaign`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-CSRF-Token': csrfToken }
    });
    const campData = await campRes.json();
    assert.strictEqual(campData.sent, 1);

    // 8. Simulate YES + Flow submission + Conversion (preserving categories & messages)
    const [aaravRows] = await pool.execute('SELECT id FROM leads WHERE phone = ?', ['919876500001']);
    const aaravId = aaravRows[0].id;

    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: '100',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            messages: [{
              from: '919876500001',
              id: `wamid.imp_yes_${Date.now()}`,
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'text',
              text: { body: 'YES' }
            }]
          }
        }]
      }]
    });

    const [tokRows] = await pool.execute('SELECT flow_token FROM leads WHERE id = ?', [aaravId]);
    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: '100',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            messages: [{
              from: '919876500001',
              id: `wamid.imp_flow_${Date.now()}`,
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'interactive',
              interactive: {
                type: 'nfm_reply',
                nfm_reply: {
                  name: 'flow',
                  body: 'Sent',
                  response_json: JSON.stringify({
                    flow_token: tokRows[0].flow_token,
                    categories: ['a', 'b']
                  })
                }
              }
            }]
          }
        }]
      }]
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    const convRes = await fetch(`${BASE_URL}/api/leads/${aaravId}/convert`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-CSRF-Token': csrfToken
      },
      body: JSON.stringify({ converted_at: todayStr, note: 'Closed annual plan' })
    });
    assert.strictEqual(convRes.status, 200);

    // Confirm categories and message_log are preserved after conversion
    const [catCount] = await pool.execute('SELECT COUNT(*) AS cnt FROM lead_categories WHERE lead_id = ?', [aaravId]);
    const [msgCount] = await pool.execute('SELECT COUNT(*) AS cnt FROM message_log WHERE lead_id = ?', [aaravId]);
    assert.strictEqual(Number(catCount[0].cnt), 2);
    assert(Number(msgCount[0].cnt) >= 4);
    console.log('[5. Manual conversion preserves categories & message history] PASS');

    // 9. Verify all 7 reporting sections + search + date filter + formula-safe CSV export
    const sections = [
      'all',
      'imported',
      'messages_sent',
      'replies',
      'interested_submitted',
      'converted',
      'opted_out'
    ];
    for (const sec of sections) {
      const r = await fetch(
        `${BASE_URL}/api/reports/${sec}?from=${todayStr}&to=${todayStr}`,
        { headers: { Cookie: cookiePair } }
      );
      assert.strictEqual(r.status, 200, `Section ${sec} failed`);
      const d = await r.json();
      assert(d.sectionCounts && typeof d.sectionCounts[sec] === 'number');
    }

    const expRes = await fetch(
      `${BASE_URL}/api/reports/imported/export?batchId=${batchId}`,
      { headers: { Cookie: cookiePair } }
    );
    assert.strictEqual(expRes.status, 200);
    const expCsv = await expRes.text();
    assert(expCsv.includes("'=cmd|' /C calc'!A0"), 'CSV must neutralize formula injection');
    console.log('[6. All 7 reporting sections & formula-safe CSV export] PASS');
  } finally {
    const placeholders = testPhones.map(() => '?').join(',');
    const [leadRows] = await pool.execute(
      `SELECT id FROM leads WHERE phone IN (${placeholders})`,
      testPhones
    );
    const ids = leadRows.map((r) => r.id);
    if (ids.length > 0) {
      const idPh = ids.map(() => '?').join(',');
      await pool.execute(`DELETE FROM lead_categories WHERE lead_id IN (${idPh})`, ids);
      await pool.execute(`DELETE FROM message_log WHERE lead_id IN (${idPh})`, ids);
      await pool.execute(`DELETE FROM leads WHERE id IN (${idPh})`, ids);
    }
    if (batchId) {
      await pool.execute('DELETE FROM import_batch_rows WHERE batch_id = ?', [batchId]);
      await pool.execute('DELETE FROM import_batches WHERE id = ?', [batchId]);
    }
    await pool.end();
    console.log('[Cleanup] Removed import & reporting test rows.');
  }
}

run().catch((err) => {
  console.error('test-import-reporting failed:', err);
  process.exit(1);
});
