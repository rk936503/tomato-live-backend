import { createHmac, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export const paymentEvent = (orderId: string, amount: unknown, id: string = `evt_${randomUUID()}`) => ({
  id,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount },
});

/** Signs like the provider, written separately from the application's own code. */
export function signatureFor(
  body: string,
  { t = nowSeconds(), secret = process.env.WEBHOOK_SECRET ?? '' } = {},
): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/** Pass a string to control the exact bytes, or a signature to forge one. */
export function sendPayment(
  app: INestApplication,
  event: object | string,
  signature?: string | null,
): request.Test {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  const call = request(app.getHttpServer())
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json');
  if (signature !== null) call.set('X-Signature', signature ?? signatureFor(body));
  return call.send(body);
}
