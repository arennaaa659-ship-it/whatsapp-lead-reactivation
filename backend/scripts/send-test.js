const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { sendTemplateMessage, isDryRun } = require('../services/whatsappService');

async function main() {
  const recipient = (process.env.TEST_RECIPIENT || '').trim();
  if (!recipient) {
    console.error('Missing TEST_RECIPIENT in backend/.env (set E.164 digits without +, e.g. 15550001234)');
    process.exit(1);
  }

  const result = await sendTemplateMessage({
    to: recipient,
    templateName: 'hello_world',
    languageCode: 'en_US',
    components: null
  });

  console.log(
    JSON.stringify({
      ok: true,
      dryRun: result.dryRun,
      mode: isDryRun() ? 'dry_run' : 'live',
      template: 'hello_world',
      language: 'en_US',
      to: recipient,
      messageId: result.messageId
    })
  );
}

main().catch((err) => {
  console.error(`send-test failed [${err.code || 'ERROR'}]: ${err.message}`);
  process.exit(1);
});
