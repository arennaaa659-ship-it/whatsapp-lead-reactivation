const express = require('express');
const verifyWebhookSignature = require('../middleware/verifyWebhookSignature');
const { verifyWebhook, handleWebhook } = require('../controllers/webhookController');

const router = express.Router();

router.get('/', verifyWebhook);
router.post('/', verifyWebhookSignature, handleWebhook);

module.exports = router;
