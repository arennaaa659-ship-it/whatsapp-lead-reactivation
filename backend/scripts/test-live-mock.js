const assert = require('assert');
const {
  sendTemplateMessage,
  sendFlow,
  sendTextMessage
} = require('../services/whatsappService');

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    }
  };
}

async function run() {
  const prevEnv = {
    DRY_RUN: process.env.DRY_RUN,
    WHATSAPP_API_VERSION: process.env.WHATSAPP_API_VERSION,
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    FLOW_ID: process.env.FLOW_ID,
    FLOW_DRAFT: process.env.FLOW_DRAFT
  };

  try {
    process.env.DRY_RUN = 'false';
    process.env.WHATSAPP_API_VERSION = 'v21.0';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789012345';
    process.env.WHATSAPP_ACCESS_TOKEN = 'SECRET_TEST_TOKEN_DO_NOT_LOG';
    process.env.FLOW_ID = 'flow_987654321';
    process.env.FLOW_DRAFT = 'false';

    // 1. Refuse live send when required setting is missing
    process.env.WHATSAPP_ACCESS_TOKEN = '';
    await assert.rejects(
      () =>
        sendTemplateMessage({
          to: '15550001111',
          templateName: 'hello_world',
          languageCode: 'en_US',
          components: null,
          fetchImpl: async () => {
            throw new Error('fetch should not be called');
          }
        }),
      (err) => err.code === 'CONFIG_ERROR' && err.message.includes('WHATSAPP_ACCESS_TOKEN')
    );
    console.log('[1. Missing config refusal] PASS');

    process.env.WHATSAPP_ACCESS_TOKEN = 'SECRET_TEST_TOKEN_DO_NOT_LOG';

    // 2. Live template send (hello_world & lead_reactivation_v2)
    const calls = [];
    const okFetch = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return makeJsonResponse(200, {
        messaging_product: 'whatsapp',
        contacts: [{ input: '15550001111', wa_id: '15550001111' }],
        messages: [{ id: 'wamid.live_mock_tpl_001' }]
      });
    };

    const tplRes = await sendTemplateMessage({
      to: '15550001111',
      templateName: 'hello_world',
      languageCode: 'en_US',
      components: null,
      fetchImpl: okFetch
    });
    assert.strictEqual(tplRes.dryRun, false);
    assert.strictEqual(tplRes.messageId, 'wamid.live_mock_tpl_001');
    assert.strictEqual(
      calls[0].url,
      'https://graph.facebook.com/v21.0/123456789012345/messages'
    );
    assert.strictEqual(
      calls[0].init.headers.Authorization,
      'Bearer SECRET_TEST_TOKEN_DO_NOT_LOG'
    );
    assert.deepStrictEqual(calls[0].body, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15550001111',
      type: 'template',
      template: {
        name: 'hello_world',
        language: { code: 'en_US' }
      }
    });

    const leadTplRes = await sendTemplateMessage({
      to: '15550001112',
      leadName: 'Alice',
      fetchImpl: okFetch
    });
    assert.strictEqual(leadTplRes.messageId, 'wamid.live_mock_tpl_001');
    assert.strictEqual(calls[1].body.template.name, 'lead_reactivation_v2');
    assert.deepStrictEqual(calls[1].body.template.components, [
      { type: 'body', parameters: [{ type: 'text', text: 'Alice' }] }
    ]);
    console.log('[2. Live template payloads & messageId] PASS');

    // 3. Live interactive Flow send
    const flowRes = await sendFlow({
      to: '15550001111',
      leadName: 'Alice',
      flowToken: 'tok_abc_123',
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        assert.strictEqual(body.type, 'interactive');
        assert.strictEqual(body.interactive.type, 'flow');
        assert.strictEqual(body.interactive.action.parameters.flow_id, 'flow_987654321');
        assert.strictEqual(body.interactive.action.parameters.flow_token, 'tok_abc_123');
        assert.strictEqual(body.interactive.action.parameters.mode, undefined);
        return makeJsonResponse(200, {
          messages: [{ id: 'wamid.live_mock_flow_001' }]
        });
      }
    });
    assert.strictEqual(flowRes.dryRun, false);
    assert.strictEqual(flowRes.messageId, 'wamid.live_mock_flow_001');
    console.log('[3. Live interactive Flow payload & messageId] PASS');

    // 4. Live text send
    const textRes = await sendTextMessage({
      to: '15550001111',
      text: 'Thank you!',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.deepStrictEqual(body, {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: '15550001111',
          type: 'text',
          text: {
            preview_url: false,
            body: 'Thank you!'
          }
        });
        return makeJsonResponse(200, {
          messages: [{ id: 'wamid.live_mock_text_001' }]
        });
      }
    });
    assert.strictEqual(textRes.dryRun, false);
    assert.strictEqual(textRes.messageId, 'wamid.live_mock_text_001');
    console.log('[4. Live text payload & messageId] PASS');

    // 5. Graph API error preserves code & never leaks token
    await assert.rejects(
      () =>
        sendTextMessage({
          to: '15550001111',
          text: 'Hi',
          fetchImpl: async () =>
            makeJsonResponse(400, {
              error: {
                message: 'Re-engagement message',
                type: 'OAuthException',
                code: 131047,
                error_data: { details: 'More than 24 hours have passed' },
                fbtrace_id: 'trace_123'
              }
            })
        }),
      (err) =>
        err.code === '131047' &&
        err.message.includes('Re-engagement message') &&
        !err.message.includes('SECRET_TEST_TOKEN_DO_NOT_LOG')
    );
    console.log('[5. Graph API error code & token redaction] PASS');

    // 6. Timeout aborts and does NOT resend automatically
    let timeoutAttempts = 0;
    await assert.rejects(
      () =>
        sendTemplateMessage({
          to: '15550001111',
          templateName: 'hello_world',
          languageCode: 'en_US',
          components: null,
          timeoutMs: 30,
          fetchImpl: (_url, init) => {
            timeoutAttempts += 1;
            return new Promise((_resolve, reject) => {
              init.signal.addEventListener('abort', () => {
                const abortErr = new Error('The operation was aborted');
                abortErr.name = 'AbortError';
                reject(abortErr);
              });
            });
          }
        }),
      (err) =>
        err.code === 'REQUEST_TIMEOUT' &&
        err.isTimeout === true &&
        !err.message.includes('SECRET_TEST_TOKEN_DO_NOT_LOG')
    );
    assert.strictEqual(timeoutAttempts, 1, 'Must not resend automatically on timeout');
    console.log('[6. Timeout no-auto-retry & token redaction] PASS');
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

run().catch((err) => {
  console.error('test-live-mock failed:', err);
  process.exit(1);
});
