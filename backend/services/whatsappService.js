const crypto = require('crypto');

function isDryRun() {
  return String(process.env.DRY_RUN).toLowerCase() === 'true';
}

function isFlowDraft() {
  return String(process.env.FLOW_DRAFT).toLowerCase() === 'true';
}

function generateFakeMessageId() {
  return `wamid.dryrun_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function createSimulatedError(message, code = '131000') {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Sends the lead_reactivation template message (dry-run safe).
 * @param {{ to: string, leadName: string, simulateFailure?: boolean }} params
 * @returns {Promise<{ messageId: string, dryRun: boolean }>}
 */
async function sendTemplateMessage({ to, leadName, simulateFailure = false }) {
  if (isDryRun()) {
    if (simulateFailure) {
      throw createSimulatedError(`Simulated template send failure for ${to}`, '131026');
    }
    const messageId = generateFakeMessageId();
    console.log(
      `[DRY_RUN] Would send template "lead_reactivation" to ${to} (name="${leadName}") -> ${messageId}`
    );
    return { messageId, dryRun: true };
  }

  throw new Error('Live WhatsApp Cloud API calls are disabled while DRY_RUN is not true');
}

/**
 * Builds and sends the interactive category selection WhatsApp Flow message (dry-run safe).
 * @param {{ to: string, leadName: string, flowToken: string, simulateFailure?: boolean }} params
 * @returns {Promise<{ messageId: string, payload: object, dryRun: boolean }>}
 */
async function sendFlow({ to, leadName, flowToken, simulateFailure = false }) {
  const flowId = process.env.FLOW_ID;
  if (!flowId) {
    throw new Error('FLOW_ID is not configured in .env');
  }
  if (!flowToken) {
    throw new Error('flowToken is required for sendFlow');
  }

  const draft = isFlowDraft();
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      body: {
        text: `Hi ${leadName}, please select the categories you are interested in.`
      },
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_token: flowToken,
          flow_id: flowId,
          flow_cta: 'Select Categories',
          flow_action: 'navigate',
          flow_action_payload: {
            screen: 'CATEGORIES'
          },
          ...(draft ? { mode: 'draft' } : {})
        }
      }
    }
  };

  if (isDryRun()) {
    if (simulateFailure) {
      throw createSimulatedError(`Simulated Flow send failure for ${to}`, '131047');
    }
    const messageId = generateFakeMessageId();
    console.log(
      `[DRY_RUN] Would send interactive Flow to ${to} (flow_id=${flowId}, screen=CATEGORIES, mode=${draft ? 'draft' : 'published'}) -> ${messageId}`
    );
    return { messageId, payload, dryRun: true };
  }

  throw new Error('Live WhatsApp Cloud API calls are disabled while DRY_RUN is not true');
}

/**
 * Sends a plain text WhatsApp message (dry-run safe).
 * @param {{ to: string, text: string, simulateFailure?: boolean }} params
 * @returns {Promise<{ messageId: string, payload: object, dryRun: boolean }>}
 */
async function sendTextMessage({ to, text, simulateFailure = false }) {
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: {
      body: text
    }
  };

  if (isDryRun()) {
    if (simulateFailure) {
      throw createSimulatedError(`Simulated text send failure for ${to}`, '131051');
    }
    const messageId = generateFakeMessageId();
    console.log(`[DRY_RUN] Would send text to ${to}: "${text}" -> ${messageId}`);
    return { messageId, payload, dryRun: true };
  }

  throw new Error('Live WhatsApp Cloud API calls are disabled while DRY_RUN is not true');
}

module.exports = {
  isDryRun,
  isFlowDraft,
  sendTemplateMessage,
  sendFlow,
  sendTextMessage
};
