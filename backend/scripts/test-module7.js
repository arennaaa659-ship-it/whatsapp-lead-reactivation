const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { pool } = require('../config/database');

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = `http://localhost:${PORT}`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET;
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;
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

function makeMsgId(label) {
  return `wamid.mod7_${label}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

async function run() {
  let createdLeadId = null;

  try {
    // 1. Refuse to start if DASHBOARD_PASSWORD is empty
    const emptyPassRun = spawnSync(process.execPath, ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, DASHBOARD_PASSWORD: '' },
      encoding: 'utf8',
      timeout: 5000
    });
    console.log(
      `[1. Empty password refusal] exitCode=${emptyPassRun.status} stderr="${(emptyPassRun.stderr || '').trim()}"`
    );

    // 2. Public vs Protected endpoints (unauthenticated)
    const healthRes = await fetch(`${BASE_URL}/health`);
    const webhookVerifyRes = await fetch(
      `${BASE_URL}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY_TOKEN)}&hub.challenge=pub_ok`
    );
    const unauthPageRes = await fetch(`${BASE_URL}/`, { redirect: 'manual' });
    const unauthApiRes = await fetch(`${BASE_URL}/api/leads`);
    console.log(
      `[2. Auth boundaries] /health=${healthRes.status} /webhook=${webhookVerifyRes.status} unauth_/=${unauthPageRes.status}->${unauthPageRes.headers.get('location')} unauth_/api/leads=${unauthApiRes.status}`
    );

    // 3. Login
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: DASHBOARD_USER, password: DASHBOARD_PASSWORD })
    });
    const loginData = await loginRes.json();
    const setCookie = loginRes.headers.get('set-cookie') || '';
    const cookiePair = setCookie.split(';')[0];
    const csrfToken = loginData.csrfToken;
    console.log(
      `[3. Login] status=${loginRes.status} ok=${loginData.ok} user=${loginData.user} dryRun=${loginData.dryRun} hasHttpOnly=${setCookie.includes('HttpOnly')}`
    );

    // 4. CSRF check (valid cookie, missing X-CSRF-Token)
    const csrfFailRes = await fetch(`${BASE_URL}/api/leads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair
      },
      body: JSON.stringify({ name: 'Should Fail', phone: '15550004999' })
    });
    console.log(`[4. CSRF protection] status=${csrfFailRes.status} body=${await csrfFailRes.text()}`);

    // 5. Full journey: Add lead (with formatting to test normalization)
    const addRes = await fetch(`${BASE_URL}/api/leads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookiePair,
        'X-CSRF-Token': csrfToken
      },
      body: JSON.stringify({ name: 'Journey Lead', phone: '+1 (555) 000-4001' })
    });
    const addData = await addRes.json();
    createdLeadId = addData.id;
    console.log(`[5a. Add lead] status=${addRes.status} body=${JSON.stringify(addData)}`);

    // 5b. Send campaign via API
    const campRes = await fetch(`${BASE_URL}/api/leads/campaign`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-CSRF-Token': csrfToken
      }
    });
    const campData = await campRes.json();
    console.log(`[5b. Send campaign] status=${campRes.status} sent=${campData.sent} dryRun=${campData.dryRun}`);

    // 5c. Simulate "Yes" webhook -> interested + flow_token
    const yesRes = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: '100',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            messages: [{
              from: '15550004001',
              id: makeMsgId('yes'),
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'button',
              button: { payload: 'YES', text: 'YES' }
            }]
          }
        }]
      }]
    });
    console.log(`[5c. Yes webhook] status=${yesRes.status} body=${yesRes.body}`);

    // Read flow_token from DB
    const [tokRows] = await pool.execute('SELECT flow_token FROM leads WHERE id = ?', [createdLeadId]);
    const flowToken = tokRows[0]?.flow_token;

    // 5d. Simulate Flow nfm_reply submission
    const flowRes = await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: '100',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            messages: [{
              from: '15550004001',
              id: makeMsgId('flow'),
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'interactive',
              interactive: {
                type: 'nfm_reply',
                nfm_reply: {
                  name: 'flow',
                  body: 'Sent',
                  response_json: JSON.stringify({
                    flow_token: flowToken,
                    categories: ['a', 'c']
                  })
                }
              }
            }]
          }
        }]
      }]
    });
    console.log(`[5d. Submit categories] status=${flowRes.status} body=${flowRes.body}`);

    // 5e. View via GET /api/leads (filter, search, pagination)
    const listRes = await fetch(
      `${BASE_URL}/api/leads?status=submitted&search=4001&page=1&limit=10`,
      { headers: { Cookie: cookiePair } }
    );
    const listData = await listRes.json();
    const viewLead = listData.leads?.[0];
    console.log(
      `[5e. View lead API] status=${listRes.status} lead=${JSON.stringify({
        phone: viewLead?.phone,
        status: viewLead?.status,
        categories: viewLead?.categories,
        delivery_status: viewLead?.delivery_status
      })} counts=${JSON.stringify(listData.counts)}`
    );

    // 6. Reset lead (allowed when not opted_out), then STOP, then Reset blocked
    const resetOkRes = await fetch(`${BASE_URL}/api/leads/${createdLeadId}/reset`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-CSRF-Token': csrfToken }
    });
    console.log(`[6a. Reset submitted lead] status=${resetOkRes.status} body=${await resetOkRes.text()}`);

    await sendSignedWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: '100',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            messages: [{
              from: '15550004001',
              id: makeMsgId('stop'),
              timestamp: String(Math.floor(Date.now() / 1000)),
              type: 'text',
              text: { body: 'STOP' }
            }]
          }
        }]
      }]
    });

    const resetBlockedRes = await fetch(`${BASE_URL}/api/leads/${createdLeadId}/reset`, {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-CSRF-Token': csrfToken }
    });
    console.log(
      `[6b. Reset blocked after STOP] status=${resetBlockedRes.status} body=${await resetBlockedRes.text()}`
    );

    // 7. Login rate limiting (5 bad attempts -> 6th returns 429)
    const badStatuses = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: DASHBOARD_USER, password: 'wrong_password' })
      });
      badStatuses.push(r.status);
    }
    console.log(`[7. Login rate limit] statuses=${JSON.stringify(badStatuses)}`);
  } finally {
    if (createdLeadId) {
      await pool.execute('DELETE FROM lead_categories WHERE lead_id = ?', [createdLeadId]);
      await pool.execute('DELETE FROM message_log WHERE lead_id = ?', [createdLeadId]);
      await pool.execute('DELETE FROM leads WHERE id = ?', [createdLeadId]);
      console.log('[Cleanup] Removed Module 7 dummy lead and logs.');
    }
    await pool.end();
  }
}

run().catch((err) => {
  console.error('test-module7 failed:', err.message);
  process.exit(1);
});
