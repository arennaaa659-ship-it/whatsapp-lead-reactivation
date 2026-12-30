const crypto = require('crypto');
const { pool } = require('../config/database');
const { sendTemplateMessage } = require('./whatsappService');

/**
 * Sends the lead_reactivation_v2 template to opted-in pending leads.
 * Uses atomic claim_token locking so concurrent runs never message the same lead twice.
 * Failed sends are logged and left pending for safe retry.
 * @param {{ failPhones?: string[] }} [options]
 * @returns {Promise<{ runId: string, claimed: number, sent: number, failed: number, blockedOptOut: number, messageIds: string[] }>}
 */
async function sendReactivationCampaign(options = {}) {
  const runId = crypto.randomBytes(16).toString('hex');
  const failSet = new Set(Array.isArray(options.failPhones) ? options.failPhones : []);

  await pool.execute(
    `UPDATE leads
     SET claim_token = ?
     WHERE status = 'pending' AND opted_in = TRUE AND claim_token IS NULL`,
    [runId]
  );

  const [leads] = await pool.execute(
    `SELECT id, name, phone
     FROM leads
     WHERE claim_token = ? AND status = 'pending' AND opted_in = TRUE
     ORDER BY id ASC`,
    [runId]
  );

  let sent = 0;
  let failed = 0;
  let blockedOptOut = 0;
  const messageIds = [];

  for (const lead of leads) {
    // Re-check latest opt-in / STOP state right before sending
    const [freshRows] = await pool.execute(
      'SELECT id, opted_in, status FROM leads WHERE id = ? LIMIT 1',
      [lead.id]
    );
    const fresh = freshRows[0];
    if (!fresh || !Boolean(fresh.opted_in) || fresh.status === 'opted_out' || fresh.status !== 'pending') {
      await pool.execute(
        'UPDATE leads SET claim_token = NULL WHERE id = ? AND claim_token = ?',
        [lead.id, runId]
      );
      blockedOptOut += 1;
      console.log(`Blocked campaign send for leadId=${lead.id} (status=${fresh?.status}, opted_in=${fresh?.opted_in})`);
      continue;
    }

    try {
      const result = await sendTemplateMessage({
        to: lead.phone,
        leadName: lead.name,
        simulateFailure: failSet.has(lead.phone)
      });

      const [updateRes] = await pool.execute(
        `UPDATE leads
         SET status = 'sent', claim_token = NULL
         WHERE id = ? AND claim_token = ? AND status = 'pending' AND opted_in = TRUE`,
        [lead.id, runId]
      );

      if (updateRes.affectedRows === 1) {
        await pool.execute(
          `INSERT INTO message_log
            (lead_id, wa_message_id, direction, message_type, delivery_status, processed_at)
           VALUES (?, ?, 'outbound', 'template', 'sent', CURRENT_TIMESTAMP)`,
          [lead.id, result.messageId]
        );
        sent += 1;
        messageIds.push(result.messageId);
      }
    } catch (err) {
      failed += 1;
      const errCode = String(err.code || 'SEND_ERROR');
      const errMsg = String(err.message || 'Send failed');
      const failedMsgId = `wamid.failed_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

      await pool.execute(
        `INSERT INTO message_log
          (lead_id, wa_message_id, direction, message_type, delivery_status, error_code, error_message, processed_at)
         VALUES (?, ?, 'outbound', 'template', 'failed', ?, ?, CURRENT_TIMESTAMP)`,
        [lead.id, failedMsgId, errCode, errMsg]
      );

      // Release claim without marking sent so retry can pick it up safely
      await pool.execute(
        'UPDATE leads SET claim_token = NULL WHERE id = ? AND claim_token = ?',
        [lead.id, runId]
      );
    }
  }

  return {
    runId,
    claimed: leads.length,
    sent,
    failed,
    blockedOptOut,
    messageIds
  };
}

module.exports = {
  sendReactivationCampaign
};
