const { processWebhookPayload } = require('../services/webhookService');
const { isDryRun } = require('../services/whatsappService');
const crypto = require('crypto');

/**
 * Handles Meta webhook verification (GET /webhook).
 */
function verifyWebhook(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN;

  if (!expectedToken || typeof token !== 'string' || mode !== 'subscribe') {
    return res.sendStatus(403);
  }

  const tokenBuf = Buffer.from(token, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');

  if (
    tokenBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(tokenBuf, expectedBuf)
  ) {
    return res.sendStatus(403);
  }

  return res.status(200).send(challenge || '');
}

/**
 * Handles incoming WhatsApp webhook events (POST /webhook).
 */
async function handleWebhook(req, res) {
  try {
    const simulateFailure = isDryRun() ? req.get('X-Simulate-Failure') || null : null;
    const result = await processWebhookPayload(req.body, { simulateFailure });
    return res.status(200).json({
      status: 'ok',
      ...result
    });
  } catch (err) {
    console.error('Webhook processing error:', err.code || err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  verifyWebhook,
  handleWebhook
};
