const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { pool } = require('../config/database');
const { sendReactivationCampaign } = require('../services/campaignService');

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = process.env.WEBHOOK_BASE_URL || `http://localhost:${PORT}`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET;

if (!APP_SECRET) {
  console.error('Missing WHATSAPP_APP_SECRET in backend/.env');
  process.exit(1);
}

function buildTextPayload(fromPhone, messageId, textBody) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '100000000000000',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID || '100000000000001'
              },
              messages: [
                {
                  from: fromPhone,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: textBody }
                }
              ]
            }
          }
        ]
      }
    ]
  };
}

function buildStatusPayload(waMessageId, status, errorObj = null) {
  const statusEntry = {
    id: waMessageId,
    status,
    timestamp: String(Math.floor(Date.now() / 1000)),
    recipient_id: '15550003001'
  };
  if (errorObj) {
    statusEntry.errors = [errorObj];
  }

  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '100000000000000',
        changes: [
          {
            field: 'statuses',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID || '100000000000001'
              },
              statuses: [statusEntry]
            }
          }
        ]
      }
    ]
  };
}

function signPayload(rawBody, secret) {
  const hmac = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${hmac}`;
}

async function sendSignedWebhook(payload, extraHeaders = {}) {
  const rawBody = JSON.stringify(payload);
  const signature = signPayload(rawBody, APP_SECRET);

  const response = await fetch(`${BASE_URL}/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': signature,
      ...extraHeaders
    },
    body: rawBody
  });

  const bodyText = await response.text();
  return { status: response.status, body: bodyText };
}

function makeMsgId(label) {
  return `wamid.mod6_${label}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

async function insertDummyLead(name, phone, status = 'pending', optedIn = 1) {
  const [res] = await pool.execute(
    'INSERT INTO leads (name, phone, opted_in, status) VALUES (?, ?, ?, ?)',
    [name, phone, optedIn, status]
  );
  return res.insertId;
}

async function cleanupDummyData(dummyLeadIds) {
  if (dummyLeadIds.length > 0) {
    const placeholders = dummyLeadIds.map(() => '?').join(',');
    await pool.execute(
      `DELETE FROM lead_categories WHERE lead_id IN (${placeholders})`,
      dummyLeadIds
    );
    await pool.execute(
      `DELETE FROM message_log WHERE lead_id IN (${placeholders})`,
      dummyLeadIds
    );
    await pool.execute(
      `DELETE FROM leads WHERE id IN (${placeholders})`,
      dummyLeadIds
    );
  }
}

async function runTests() {
  const dummyLeadIds = [];

  try {
    // --- TEST 1: Delivery statuses & late "sent" guard + Meta error code ---
    const lead1Id = await insertDummyLead('Mod6 Status Lead', '15550003001', 'pending', 1);
    const lead1FailStatusId = await insertDummyLead('Mod6 FailedStatus Lead', '15550003006', 'pending', 1);
    dummyLeadIds.push(lead1Id, lead1FailStatusId);

    const camp1 = await sendReactivationCampaign();
    const msgId1 = camp1.messageIds[0];
    const msgIdFailStatus = camp1.messageIds[1];

    await sendSignedWebhook(buildStatusPayload(msgId1, 'delivered'));
    await sendSignedWebhook(buildStatusPayload(msgId1, 'read'));
    await sendSignedWebhook(buildStatusPayload(msgId1, 'sent')); // late "sent" must not overwrite "read"
    await sendSignedWebhook(
      buildStatusPayload(msgIdFailStatus, 'failed', {
        code: 131047,
        title: 'Re-engagement message'
      })
    );

    const [stRows1] = await pool.execute(
      'SELECT delivery_status, error_code, error_message FROM message_log WHERE wa_message_id IN (?, ?) ORDER BY id ASC',
      [msgId1, msgIdFailStatus]
    );
    console.log('[1. Delivery statuses]', JSON.stringify(stRows1));

    // --- TEST 2: Send failure -> error saved, step not marked done, safe retry ---
    const lead2Id = await insertDummyLead('Mod6 Retry Lead', '15550003002', 'pending', 1);
    dummyLeadIds.push(lead2Id);

    const failCamp = await sendReactivationCampaign({ failPhones: ['15550003002'] });
    const [afterFailLead] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead2Id]);
    const retryCamp = await sendReactivationCampaign();
    const [afterRetryLead] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead2Id]);
    const [lead2Logs] = await pool.execute(
      `SELECT delivery_status, error_code, COUNT(*) AS cnt
       FROM message_log
       WHERE lead_id = ? AND direction = 'outbound' AND message_type = 'template'
       GROUP BY delivery_status, error_code`,
      [lead2Id]
    );
    console.log(
      `[2a. Campaign fail+retry] failRun={sent:${failCamp.sent},failed:${failCamp.failed}} statusAfterFail=${afterFailLead[0].status} retryRun={sent:${retryCamp.sent},failed:${retryCamp.failed}} statusAfterRetry=${afterRetryLead[0].status} logs=${JSON.stringify(lead2Logs)}`
    );

    // Also test sendFlow failure on "yes" + safe retry on redelivery
    const yesId = makeMsgId('yes_retry');
    const flowFailRes = await sendSignedWebhook(
      buildTextPayload('15550003002', yesId, 'yes'),
      { 'X-Simulate-Failure': 'flow_fail' }
    );
    const [leadAfterFlowFail] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead2Id]);
    const flowRetryRes = await sendSignedWebhook(
      buildTextPayload('15550003002', yesId, 'yes')
    );
    const [leadAfterFlowRetry] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead2Id]);
    const [flowLogs] = await pool.execute(
      `SELECT delivery_status, error_code, COUNT(*) AS cnt
       FROM message_log
       WHERE lead_id = ? AND direction = 'outbound' AND message_type = 'flow'
       GROUP BY delivery_status, error_code`,
      [lead2Id]
    );
    console.log(
      `[2b. Flow fail+retry] failHTTP=${flowFailRes.status} statusAfterFail=${leadAfterFlowFail[0].status} retryHTTP=${flowRetryRes.status} statusAfterRetry=${leadAfterFlowRetry[0].status} flowLogs=${JSON.stringify(flowLogs)}`
    );

    // --- TEST 3: Concurrent campaign runs must not message the same lead twice ---
    const lead3Id = await insertDummyLead('Mod6 Concurrent Lead', '15550003003', 'pending', 1);
    dummyLeadIds.push(lead3Id);

    const [runA, runB] = await Promise.all([
      sendReactivationCampaign(),
      sendReactivationCampaign()
    ]);
    const [lead3Logs] = await pool.execute(
      `SELECT COUNT(*) AS sent_count FROM message_log WHERE lead_id = ? AND direction = 'outbound' AND delivery_status = 'sent'`,
      [lead3Id]
    );
    console.log(
      `[3. Concurrent runs] runA_sent=${runA.sent}, runB_sent=${runB.sent}, total_sent_for_lead=${lead3Logs[0].sent_count}`
    );

    // --- TEST 4: Midway webhook failure -> redelivery finishes instead of being ignored ---
    const lead4Id = await insertDummyLead('Mod6 Midway Lead', '15550003004', 'sent', 1);
    dummyLeadIds.push(lead4Id);

    const midwayMsgId = makeMsgId('midway');
    const midFailRes = await sendSignedWebhook(
      buildTextPayload('15550003004', midwayMsgId, 'no'),
      { 'X-Simulate-Failure': 'midway' }
    );
    const [midLeadBefore] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead4Id]);
    const midRetryRes = await sendSignedWebhook(
      buildTextPayload('15550003004', midwayMsgId, 'no')
    );
    const [midLeadAfter] = await pool.execute('SELECT status FROM leads WHERE id = ?', [lead4Id]);
    const midDupRes = await sendSignedWebhook(
      buildTextPayload('15550003004', midwayMsgId, 'no')
    );
    console.log(
      `[4. Midway fail+redelivery] failHTTP=${midFailRes.status} statusBefore=${midLeadBefore[0].status} retryHTTP=${midRetryRes.status} retryBody=${midRetryRes.body} statusAfter=${midLeadAfter[0].status} thirdDupBody=${midDupRes.body}`
    );

    // --- TEST 5: STOP at any stage blocks all later sends ---
    const lead5Id = await insertDummyLead('Mod6 Stop Lead', '15550003005', 'pending', 1);
    dummyLeadIds.push(lead5Id);

    await sendSignedWebhook(buildTextPayload('15550003005', makeMsgId('stop'), 'STOP'));
    const campAfterStop = await sendReactivationCampaign();
    const yesAfterStop = await sendSignedWebhook(
      buildTextPayload('15550003005', makeMsgId('yes_after_stop'), 'yes')
    );
    const [lead5State] = await pool.execute('SELECT status, opted_in FROM leads WHERE id = ?', [lead5Id]);
    const [lead5Outbound] = await pool.execute(
      `SELECT COUNT(*) AS outbound_count FROM message_log WHERE lead_id = ? AND direction = 'outbound'`,
      [lead5Id]
    );
    console.log(
      `[5. STOP blocks sends] campaignSent=${campAfterStop.sent} yesAfterStop=${yesAfterStop.body} leadState=${JSON.stringify(lead5State[0])} outboundCount=${lead5Outbound[0].outbound_count}`
    );
  } finally {
    await cleanupDummyData(dummyLeadIds);
    console.log('[Cleanup] Removed Module 6 dummy test rows.');
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error('fake-webhook failed:', err.message);
  process.exit(1);
});
