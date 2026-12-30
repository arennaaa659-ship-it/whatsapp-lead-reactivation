const crypto = require('crypto');
const { pool } = require('../config/database');
const { sendFlow, sendTextMessage } = require('./whatsappService');

const ALLOWED_CATEGORIES = new Set(['all', 'a', 'b', 'c']);
const EXPANDED_ALL_CATEGORIES = ['a', 'b', 'c'];
const SUBMISSION_CONFIRMATION_TEXT =
  'Thank you for your interest! Our coordinator will contact you shortly.';

function extractNormalizedReply(msg) {
  let raw = null;

  if (msg?.type === 'text') {
    raw = msg.text?.body ?? null;
  } else if (msg?.type === 'button') {
    raw = msg.button?.payload ?? msg.button?.text ?? null;
  } else if (msg?.type === 'interactive' && msg.interactive?.type === 'button_reply') {
    raw = msg.interactive.button_reply?.title ?? msg.interactive.button_reply?.id ?? null;
  }

  if (typeof raw !== 'string') {
    return null;
  }

  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeFlowCategories(rawCategories) {
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
    return null;
  }

  const expanded = new Set();
  for (const item of rawCategories) {
    if (typeof item !== 'string') {
      return null;
    }
    const id = item.trim().toLowerCase();
    if (!ALLOWED_CATEGORIES.has(id)) {
      return null;
    }
    if (id === 'all') {
      for (const c of EXPANDED_ALL_CATEGORIES) {
        expanded.add(c);
      }
    } else {
      expanded.add(id);
    }
  }

  return expanded.size > 0 ? Array.from(expanded) : null;
}

function tokensMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

async function logFailedOutbound(leadId, messageType, err) {
  const failedId = `wamid.failed_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  await pool.execute(
    `INSERT INTO message_log
      (lead_id, wa_message_id, direction, message_type, delivery_status, error_code, error_message, processed_at)
     VALUES (?, ?, 'outbound', ?, 'failed', ?, ?, CURRENT_TIMESTAMP)`,
    [leadId, failedId, messageType, String(err.code || 'SEND_ERROR'), String(err.message || 'Send failed')]
  );
}

/**
 * Updates delivery_status monotonically for outbound messages.
 * Late "sent" never overwrites "delivered" or "read".
 */
async function processDeliveryStatuses(statuses) {
  let updated = 0;

  for (const st of statuses) {
    const waMessageId = st?.id;
    const status = st?.status;
    if (!waMessageId || !status) continue;

    if (status === 'sent') {
      const [res] = await pool.execute(
        `UPDATE message_log
         SET delivery_status = 'sent'
         WHERE wa_message_id = ? AND delivery_status = 'queued'`,
        [waMessageId]
      );
      updated += res.affectedRows;
    } else if (status === 'delivered') {
      const [res] = await pool.execute(
        `UPDATE message_log
         SET delivery_status = 'delivered'
         WHERE wa_message_id = ? AND delivery_status IN ('queued', 'sent')`,
        [waMessageId]
      );
      updated += res.affectedRows;
    } else if (status === 'read') {
      const [res] = await pool.execute(
        `UPDATE message_log
         SET delivery_status = 'read'
         WHERE wa_message_id = ? AND delivery_status IN ('queued', 'sent', 'delivered')`,
        [waMessageId]
      );
      updated += res.affectedRows;
    } else if (status === 'failed') {
      const firstErr = Array.isArray(st?.errors) && st.errors.length > 0 ? st.errors[0] : null;
      const errorCode = firstErr?.code != null ? String(firstErr.code) : null;
      const errorMessage = firstErr?.title || firstErr?.message || null;

      const [res] = await pool.execute(
        `UPDATE message_log
         SET delivery_status = 'failed', error_code = ?, error_message = ?
         WHERE wa_message_id = ? AND delivery_status IN ('queued', 'sent')`,
        [errorCode, errorMessage, waMessageId]
      );
      updated += res.affectedRows;
    }
  }

  return updated;
}

/**
 * Handles WhatsApp Flow nfm_reply submissions.
 * Saves categories, sets status='submitted', and sends confirmation text;
 * rolls back if confirmation send fails so retry is safe.
 */
async function handleFlowReply(lead, msg, waMessageId, options = {}) {
  if (lead.status !== 'interested' || !Boolean(lead.opted_in)) {
    console.log(
      `Ignoring nfm_reply ${waMessageId}: leadId=${lead.id} is not eligible (status=${lead.status}, opted_in=${lead.opted_in})`
    );
    return false;
  }

  const rawJson = msg.interactive?.nfm_reply?.response_json;
  if (typeof rawJson !== 'string') {
    console.log(`Ignoring nfm_reply ${waMessageId}: missing response_json`);
    return false;
  }

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    console.log(`Ignoring nfm_reply ${waMessageId}: invalid response_json`);
    return false;
  }

  if (!tokensMatch(parsed?.flow_token, lead.flow_token)) {
    console.log(`Ignoring nfm_reply ${waMessageId}: flow_token mismatch for leadId=${lead.id}`);
    return false;
  }

  const categories = normalizeFlowCategories(parsed?.categories);
  if (!categories) {
    console.log(`Ignoring nfm_reply ${waMessageId}: invalid or empty categories for leadId=${lead.id}`);
    return false;
  }

  const conn = await pool.getConnection();
  let confirmResult = null;
  try {
    await conn.beginTransaction();

    const [updateRes] = await conn.execute(
      `UPDATE leads
       SET status = 'submitted', flow_token = NULL
       WHERE id = ? AND status = 'interested' AND opted_in = TRUE`,
      [lead.id]
    );

    if (updateRes.affectedRows !== 1) {
      await conn.rollback();
      console.log(`Ignoring nfm_reply ${waMessageId}: leadId=${lead.id} already submitted or changed`);
      return false;
    }

    for (const category of categories) {
      await conn.execute(
        `INSERT IGNORE INTO lead_categories (lead_id, category)
         VALUES (?, ?)`,
        [lead.id, category]
      );
    }

    confirmResult = await sendTextMessage({
      to: lead.phone,
      text: SUBMISSION_CONFIRMATION_TEXT,
      simulateFailure: options.simulateFailure === 'text_fail'
    });

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    await logFailedOutbound(lead.id, 'text', err);
    throw err;
  } finally {
    conn.release();
  }

  if (confirmResult) {
    await pool.execute(
      `INSERT INTO message_log
        (lead_id, wa_message_id, direction, message_type, delivery_status, processed_at)
       VALUES (?, ?, 'outbound', 'text', 'sent', CURRENT_TIMESTAMP)`,
      [lead.id, confirmResult.messageId]
    );
  }

  return true;
}

/**
 * Processes an incoming WhatsApp Cloud API webhook payload.
 * @param {object} payload
 * @param {{ simulateFailure?: string|null }} [options]
 */
async function processWebhookPayload(payload, options = {}) {
  let processed = 0;
  let duplicates = 0;
  let statusUpdates = 0;
  const actions = {
    interested: 0,
    submitted: 0,
    notInterested: 0,
    optedOut: 0,
    ignored: 0
  };

  const entries = Array.isArray(payload?.entry) ? payload.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      const value = change?.value;
      if (!value) continue;

      if (Array.isArray(value.statuses) && value.statuses.length > 0) {
        statusUpdates += await processDeliveryStatuses(value.statuses);
      }

      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const msg of messages) {
        const waMessageId = msg?.id;
        if (!waMessageId) continue;

        const phone = msg?.from || null;
        const messageType = msg?.type || 'unknown';

        let lead = null;
        if (phone) {
          const [leadRows] = await pool.execute(
            'SELECT id, name, phone, opted_in, status, flow_token FROM leads WHERE phone = ? LIMIT 1',
            [phone]
          );
          if (leadRows.length > 0) {
            lead = leadRows[0];
          }
        }

        const [insertResult] = await pool.execute(
          `INSERT IGNORE INTO message_log
            (lead_id, wa_message_id, direction, message_type, delivery_status, processed_at)
           VALUES (?, ?, 'inbound', ?, 'received', NULL)`,
          [lead ? lead.id : null, waMessageId, messageType]
        );

        if (insertResult.affectedRows === 0) {
          const [existingRows] = await pool.execute(
            'SELECT processed_at FROM message_log WHERE wa_message_id = ? LIMIT 1',
            [waMessageId]
          );
          if (existingRows.length > 0 && existingRows[0].processed_at !== null) {
            duplicates += 1;
            continue;
          }
          // processed_at is NULL -> previous attempt failed midway; allow redelivery to finish
        }

        try {
          if (options.simulateFailure === 'midway') {
            const err = new Error('Simulated midway webhook processing failure');
            err.code = 'MIDWAY_FAIL';
            throw err;
          }

          if (!lead) {
            console.log(`Ignoring message ${waMessageId} from unknown number ${phone || 'unknown'}`);
            actions.ignored += 1;
          } else if (msg?.type === 'interactive' && msg.interactive?.type === 'nfm_reply') {
            await pool.execute(
              `UPDATE message_log SET reply_category = 'flow', reply_text = ? WHERE wa_message_id = ?`,
              ['Flow submitted', waMessageId]
            );
            const saved = await handleFlowReply(lead, msg, waMessageId, options);
            if (saved) {
              actions.submitted += 1;
            } else {
              actions.ignored += 1;
            }
          } else {
            const replyText = extractNormalizedReply(msg);
            const rawReplyText =
              msg?.type === 'text'
                ? msg.text?.body
                : msg?.type === 'button'
                  ? msg.button?.text || msg.button?.payload
                  : msg?.type === 'interactive' && msg.interactive?.type === 'button_reply'
                    ? msg.interactive.button_reply?.title || msg.interactive.button_reply?.id
                    : null;
            const replyCategory =
              replyText === 'yes'
                ? 'yes'
                : replyText === 'no'
                  ? 'no'
                  : replyText === 'stop'
                    ? 'stop'
                    : 'other';

            await pool.execute(
              `UPDATE message_log SET reply_category = ?, reply_text = ? WHERE wa_message_id = ?`,
              [replyCategory, rawReplyText ? String(rawReplyText).slice(0, 500) : null, waMessageId]
            );

            if (replyText === 'stop') {
              await pool.execute(
                `UPDATE leads
                 SET status = 'opted_out', opted_in = FALSE, flow_token = NULL, claim_token = NULL
                 WHERE id = ?`,
                [lead.id]
              );
              actions.optedOut += 1;
            } else if (replyText === 'yes' && lead.status === 'sent' && Boolean(lead.opted_in)) {
              const flowToken = crypto.randomBytes(16).toString('hex');
              let flowResult;
              try {
                flowResult = await sendFlow({
                  to: lead.phone,
                  leadName: lead.name,
                  flowToken,
                  simulateFailure: options.simulateFailure === 'flow_fail'
                });
              } catch (sendErr) {
                await logFailedOutbound(lead.id, 'flow', sendErr);
                throw sendErr;
              }

              await pool.execute(
                `UPDATE leads
                 SET status = 'interested', flow_token = ?
                 WHERE id = ? AND status = 'sent' AND opted_in = TRUE`,
                [flowToken, lead.id]
              );
              await pool.execute(
                `INSERT INTO message_log
                  (lead_id, wa_message_id, direction, message_type, delivery_status, processed_at)
                 VALUES (?, ?, 'outbound', 'flow', 'sent', CURRENT_TIMESTAMP)`,
                [lead.id, flowResult.messageId]
              );
              actions.interested += 1;
            } else if (replyText === 'no' && lead.status === 'sent' && Boolean(lead.opted_in)) {
              await pool.execute(
                `UPDATE leads
                 SET status = 'not_interested'
                 WHERE id = ? AND status = 'sent'`,
                [lead.id]
              );
              actions.notInterested += 1;
            } else {
              console.log(
                `Ignoring message ${waMessageId} (leadId=${lead.id}, status=${lead.status}, reply="${replyText || ''}")`
              );
              actions.ignored += 1;
            }
          }

          await pool.execute(
            `UPDATE message_log
             SET processed_at = CURRENT_TIMESTAMP, error_code = NULL, error_message = NULL
             WHERE wa_message_id = ?`,
            [waMessageId]
          );
          processed += 1;
        } catch (err) {
          await pool.execute(
            `UPDATE message_log
             SET error_code = ?, error_message = ?
             WHERE wa_message_id = ? AND processed_at IS NULL`,
            [String(err.code || 'PROCESSING_ERROR'), String(err.message || 'Processing failed'), waMessageId]
          );
          throw err;
        }
      }
    }
  }

  return { processed, duplicates, statusUpdates, actions };
}

module.exports = {
  extractNormalizedReply,
  normalizeFlowCategories,
  processWebhookPayload
};
