const crypto = require('crypto');

const DEFAULT_API_VERSION = 'v21.0';
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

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

function getLiveConfig() {
  const apiVersion = (process.env.WHATSAPP_API_VERSION || DEFAULT_API_VERSION).trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();

  const missing = [];
  if (!phoneNumberId) missing.push('WHATSAPP_PHONE_NUMBER_ID');
  if (!accessToken) missing.push('WHATSAPP_ACCESS_TOKEN');

  if (missing.length > 0) {
    const err = new Error(`Missing required WhatsApp Cloud API setting(s): ${missing.join(', ')}`);
    err.code = 'CONFIG_ERROR';
    throw err;
  }

  const parsedTimeout = Number(process.env.WHATSAPP_REQUEST_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_REQUEST_TIMEOUT_MS;

  return { apiVersion, phoneNumberId, accessToken, timeoutMs };
}

/**
 * Posts a message payload to the official WhatsApp Cloud API messages endpoint.
 * Never logs the access token and never retries automatically on timeout.
 */
async function postCloudApiMessage(payload, { timeoutMs: overrideTimeoutMs, fetchImpl } = {}) {
  const { apiVersion, phoneNumberId, accessToken, timeoutMs } = getLiveConfig();
  const effectiveTimeoutMs =
    Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0 ? overrideTimeoutMs : timeoutMs;
  const doFetch = fetchImpl || globalThis.fetch;

  if (typeof doFetch !== 'function') {
    const err = new Error('Global fetch is unavailable in this Node.js runtime');
    err.code = 'FETCH_UNAVAILABLE';
    throw err;
  }

  const url = `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

  let response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      const timeoutErr = new Error(
        `WhatsApp Cloud API request timed out after ${effectiveTimeoutMs}ms; not resending automatically because Meta may have accepted it`
      );
      timeoutErr.code = 'REQUEST_TIMEOUT';
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    const netErr = new Error(`WhatsApp Cloud API network error: ${err?.message || 'Request failed'}`);
    netErr.code = err?.code || 'NETWORK_ERROR';
    throw netErr;
  } finally {
    clearTimeout(timer);
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const apiErr = data?.error || {};
    const details = apiErr?.error_data?.details ? ` (${apiErr.error_data.details})` : '';
    const err = new Error(
      `${apiErr.message || `WhatsApp Cloud API HTTP ${response.status}`}${details}`
    );
    err.code = String(apiErr.code ?? `HTTP_${response.status}`);
    err.status = response.status;
    if (apiErr.fbtrace_id) {
      err.fbtraceId = apiErr.fbtrace_id;
    }
    throw err;
  }

  const messageId = data?.messages?.[0]?.id;
  if (!messageId) {
    const err = new Error('WhatsApp Cloud API response missing messages[0].id');
    err.code = 'INVALID_RESPONSE';
    throw err;
  }

  return { messageId, payload, dryRun: false };
}

/**
 * Sends a WhatsApp template message (dry-run safe, live Cloud API when DRY_RUN=false).
 * @param {{ to: string, leadName?: string, templateName?: string, languageCode?: string, components?: object[]|null, simulateFailure?: boolean, timeoutMs?: number, fetchImpl?: Function }} params
 * @returns {Promise<{ messageId: string, payload?: object, dryRun: boolean }>}
 */
async function sendTemplateMessage({
  to,
  leadName = '',
  templateName = 'lead_reactivation',
  languageCode = 'en_US',
  components,
  simulateFailure = false,
  timeoutMs,
  fetchImpl
}) {
  if (isDryRun()) {
    if (simulateFailure) {
      throw createSimulatedError(`Simulated template send failure for ${to}`, '131026');
    }
    const messageId = generateFakeMessageId();
    console.log(
      `[DRY_RUN] Would send template "${templateName}" to ${to} (name="${leadName}") -> ${messageId}`
    );
    return { messageId, dryRun: true };
  }

  if (!to || !String(to).trim()) {
    const err = new Error('Recipient phone number (to) is required');
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }

  const resolvedComponents =
    components !== undefined
      ? components
      : leadName
        ? [{ type: 'body', parameters: [{ type: 'text', text: String(leadName) }] }]
        : null;

  const templateObj = {
    name: templateName,
    language: { code: languageCode }
  };
  if (Array.isArray(resolvedComponents) && resolvedComponents.length > 0) {
    templateObj.components = resolvedComponents;
  }

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to).trim(),
    type: 'template',
    template: templateObj
  };

  return postCloudApiMessage(payload, { timeoutMs, fetchImpl });
}

/**
 * Builds and sends the interactive category selection WhatsApp Flow message (dry-run safe).
 * @param {{ to: string, leadName: string, flowToken: string, simulateFailure?: boolean, timeoutMs?: number, fetchImpl?: Function }} params
 * @returns {Promise<{ messageId: string, payload: object, dryRun: boolean }>}
 */
async function sendFlow({
  to,
  leadName,
  flowToken,
  simulateFailure = false,
  timeoutMs,
  fetchImpl
}) {
  const flowId = (process.env.FLOW_ID || '').trim();
  if (!flowId) {
    const err = new Error('FLOW_ID is not configured in .env');
    err.code = 'CONFIG_ERROR';
    throw err;
  }
  if (!flowToken) {
    const err = new Error('flowToken is required for sendFlow');
    err.code = 'INVALID_FLOW_TOKEN';
    throw err;
  }
  if (!to || !String(to).trim()) {
    const err = new Error('Recipient phone number (to) is required');
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }

  const draft = isFlowDraft();
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to).trim(),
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

  return postCloudApiMessage(payload, { timeoutMs, fetchImpl });
}

/**
 * Sends a plain text WhatsApp message (dry-run safe).
 * @param {{ to: string, text: string, simulateFailure?: boolean, timeoutMs?: number, fetchImpl?: Function }} params
 * @returns {Promise<{ messageId: string, payload: object, dryRun: boolean }>}
 */
async function sendTextMessage({
  to,
  text,
  simulateFailure = false,
  timeoutMs,
  fetchImpl
}) {
  if (!to || !String(to).trim()) {
    const err = new Error('Recipient phone number (to) is required');
    err.code = 'INVALID_RECIPIENT';
    throw err;
  }

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to).trim(),
    type: 'text',
    text: {
      preview_url: false,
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

  return postCloudApiMessage(payload, { timeoutMs, fetchImpl });
}

module.exports = {
  isDryRun,
  isFlowDraft,
  sendTemplateMessage,
  sendFlow,
  sendTextMessage
};
