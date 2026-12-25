// Plays the payment provider: sends a signed payment.succeeded event.
//
//   node scripts/send-payment.js <base url> <order id> <amount in paise> [event id]
//
// WEBHOOK_SECRET comes from the environment or .env. Use the same event ID
// twice to see a replay being rejected.
require('dotenv/config');
const { createHmac, randomUUID } = require('node:crypto');

async function main() {
  const [baseUrl, orderId, amount, eventId = `evt_${randomUUID()}`] = process.argv.slice(2);
  const secret = process.env.WEBHOOK_SECRET;
  if (!baseUrl || !orderId || !amount || !secret) {
    throw new Error(
      'Usage: node scripts/send-payment.js <base url> <order id> <amount in paise> [event id]\n' +
        'WEBHOOK_SECRET must be set in the environment or .env',
    );
  }

  const body = JSON.stringify({
    id: eventId,
    type: 'payment.succeeded',
    data: { order_id: orderId, amount: Number(amount) },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');

  const response = await fetch(new URL('/api/payments/webhook', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${t},v1=${v1}` },
    body,
  });
  console.log(`Event ${eventId}: HTTP ${response.status}`);
  console.log(await response.text());
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
