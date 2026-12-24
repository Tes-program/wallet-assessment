// Prints the X-PaymentX-Signature for a payload file:
//   node scripts/sign-webhook.js payload.json
require('dotenv/config');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');

const [file] = process.argv.slice(2);
const secret = process.env.PAYMENTX_WEBHOOK_SECRET;
if (!file || !secret) {
  console.error('Usage: node scripts/sign-webhook.js <payload file>  (needs PAYMENTX_WEBHOOK_SECRET)');
  process.exit(1);
}
console.log(createHmac('sha256', secret).update(readFileSync(file)).digest('hex'));
