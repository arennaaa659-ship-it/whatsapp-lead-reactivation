const crypto = require('crypto');

/**
 * Verifies Meta's X-Hub-Signature-256 header against the raw request body.
 */
function verifyWebhookSignature(req, res, next) {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    console.error('Webhook signature check failed: WHATSAPP_APP_SECRET is not configured');
    return res.status(500).json({ error: 'Webhook configuration error' });
  }

  const signatureHeader = req.get('X-Hub-Signature-256');
  if (!signatureHeader || !signatureHeader.startsWith('sha256=') || !req.rawBody) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  const receivedHex = signatureHeader.slice('sha256='.length);
  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(req.rawBody)
    .digest('hex');

  const receivedBuf = Buffer.from(receivedHex, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');

  if (
    receivedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(receivedBuf, expectedBuf)
  ) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  return next();
}

module.exports = verifyWebhookSignature;
