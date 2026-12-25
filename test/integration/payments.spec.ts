import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Actor, createActor } from '../helpers/actors';
import { clearDatabase, startApi } from '../helpers/app';
import { nowSeconds, paymentEvent, sendPayment, signatureFor } from '../helpers/payments';

const TOTAL = 15000;

describe('POST /api/payments/webhook', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let customer: Actor;
  let restaurant: Actor;
  let orderId: string;

  const expectError = (response: request.Response, status: number, code: string) => {
    expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
    expect(response.status).toBe(status);
  };
  const setStatus = (status: string, actor: Actor) =>
    request(app.getHttpServer()).post(`/api/orders/${orderId}/status`).set(actor.auth).send({ status });
  const placeOrder = async (): Promise<string> => {
    const response = await request(app.getHttpServer())
      .post('/api/orders')
      .set(customer.auth)
      .set('Idempotency-Key', randomUUID())
      .send({ restaurant_id: restaurant.id, items: [{ name: 'Dal', price: TOTAL, quantity: 1 }] })
      .expect(201);
    return response.body.id;
  };
  const paymentStatus = async () =>
    (await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status;
  const paidEvents = () =>
    prisma.orderEvent.count({ where: { orderId, type: 'PAYMENT_SUCCEEDED' } });
  const expectUntouched = async () => {
    expect(await paymentStatus()).toBe('PENDING');
    expect(await paidEvents()).toBe(0);
    expect(await prisma.webhookEvent.count()).toBe(0);
  };

  beforeAll(async () => {
    app = await startApi({ EVAL_MODE: true });
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await clearDatabase(prisma);
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT');
    orderId = await placeOrder();
  });
  afterAll(() => app.close());

  it('marks the order paid, which lets the restaurant accept it', async () => {
    expectError(await setStatus('ACCEPTED', restaurant), 409, 'PAYMENT_REQUIRED');
    const { body } = await sendPayment(app, paymentEvent(orderId, TOTAL)).expect(200);
    expect(body).toEqual({ result: 'processed', payment_status: 'PAID' });
    // Paying does not accept the order. The restaurant still decides.
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe('PLACED');
    await setStatus('ACCEPTED', restaurant).expect(200);
  });

  it('checks the exact bytes received, not re-serialised JSON', async () => {
    const pretty = JSON.stringify({ ...paymentEvent(orderId, TOTAL), note: '₹ ünï' }, null, 4);
    await sendPayment(app, pretty).expect(200);
  });

  describe('signature', () => {
    it.each<[string, (body: string) => string | null]>([
      ['no signature', () => null],
      ['a malformed header', () => 'hello'],
      ['another secret', (body) => signatureFor(body, { secret: 'whsec_wrong' })],
      ['a signature for a different body', (body) => signatureFor(`${body} `)],
    ])('rejects %s', async (_, makeSignature) => {
      const body = JSON.stringify(paymentEvent(orderId, TOTAL));
      expectError(await sendPayment(app, body, makeSignature(body)), 401, 'INVALID_SIGNATURE');
      await expectUntouched();
    });

    it.each([['old', -301], ['future', 310]])('rejects an %s timestamp', async (_, offset) => {
      const body = JSON.stringify(paymentEvent(orderId, TOTAL));
      const signature = signatureFor(body, { t: nowSeconds() + offset });
      expectError(await sendPayment(app, body, signature), 401, 'SIGNATURE_EXPIRED');
      await expectUntouched();
    });

    it('does not accept a user token instead, even from an admin', async () => {
      const admin = await createActor(app, 'ADMIN');
      const response = await sendPayment(app, paymentEvent(orderId, TOTAL), null).set(admin.auth);
      expectError(response, 401, 'INVALID_SIGNATURE');
    });

    it('is checked before the body, so an unsigned caller learns nothing', async () => {
      expectError(await sendPayment(app, {}, null), 401, 'INVALID_SIGNATURE');
      expectError(await sendPayment(app, {}), 400, 'VALIDATION_ERROR');
    });
  });

  describe('replays', () => {
    it('rejects a replayed event ID and changes nothing', async () => {
      const event = paymentEvent(orderId, TOTAL);
      await sendPayment(app, event).expect(200);
      const before = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
      expectError(await sendPayment(app, event), 409, 'EVENT_ALREADY_PROCESSED');
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId } })).toEqual(before);
      expect(await paidEvents()).toBe(1);
    });

    it('rejects a used event ID aimed at another order', async () => {
      await sendPayment(app, paymentEvent(orderId, TOTAL, 'evt_same')).expect(200);
      orderId = await placeOrder();
      const response = await sendPayment(app, paymentEvent(orderId, TOTAL, 'evt_same'));
      expectError(response, 409, 'EVENT_ALREADY_PROCESSED');
      expect(await paymentStatus()).toBe('PENDING');
    });

    it('lets one used event ID pay only one of two orders at the same moment', async () => {
      const other = await placeOrder();
      const responses = await Promise.all(
        [orderId, other].map((id) => sendPayment(app, paymentEvent(id, TOTAL, 'evt_same'))),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.payment.count({ where: { status: 'PAID' } })).toBe(1);
    });

    it('applies 20 simultaneous copies exactly once', async () => {
      const event = paymentEvent(orderId, TOTAL);
      const responses = await Promise.all(Array.from({ length: 20 }, () => sendPayment(app, event)));
      expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
      expect(responses.filter((r) => r.status === 409)).toHaveLength(19);
      expect(await paidEvents()).toBe(1);
    });

    it('does not pay twice when different events arrive for one order', async () => {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => sendPayment(app, paymentEvent(orderId, TOTAL)).expect(200)),
      );
      const results = responses.map((r) => r.body.result).sort();
      expect(results).toEqual([...Array(4).fill('already_paid'), 'processed']);
      expect(await paidEvents()).toBe(1);
    });
  });

  describe('content', () => {
    it('rejects a wrong amount, and accepts the same event ID once corrected', async () => {
      for (const amount of [TOTAL - 1, TOTAL + 1, TOTAL / 100, TOTAL * 100]) {
        const response = await sendPayment(app, paymentEvent(orderId, amount, 'evt_fix'));
        expectError(response, 422, 'AMOUNT_MISMATCH');
      }
      await expectUntouched();
      await sendPayment(app, paymentEvent(orderId, TOTAL, 'evt_fix')).expect(200);
    });

    it.each([['decimals', 150.5], ['text', '15000'], ['zero', 0], ['nothing', undefined]])(
      'rejects an amount that is %s',
      async (_, amount) => {
        expectError(await sendPayment(app, paymentEvent(orderId, amount)), 400, 'VALIDATION_ERROR');
        await expectUntouched();
      },
    );

    it('rejects an unknown order without using up the event ID', async () => {
      const response = await sendPayment(app, paymentEvent(randomUUID(), TOTAL, 'evt_x'));
      expectError(response, 404, 'ORDER_NOT_FOUND');
      await sendPayment(app, paymentEvent(orderId, TOTAL, 'evt_x')).expect(200);
    });

    it('ignores other event types', async () => {
      const { body } = await sendPayment(app, { id: 'e', type: 'payment.failed', data: {} }).expect(200);
      expect(body).toEqual({ result: 'ignored' });
      await expectUntouched();
    });
  });

  describe('cancelled orders', () => {
    it('marks a late payment for refund', async () => {
      await setStatus('CANCELLED', customer).expect(200);
      const { body } = await sendPayment(app, paymentEvent(orderId, TOTAL)).expect(200);
      expect(body).toEqual({ result: 'processed', payment_status: 'REFUND_PENDING' });
      expectError(await setStatus('ACCEPTED', restaurant), 409, 'ILLEGAL_TRANSITION');
    });

    it('never leaves a cancelled order as PAID when both arrive together', async () => {
      for (let i = 0; i < 10; i++) {
        orderId = await placeOrder();
        await Promise.all([
          sendPayment(app, paymentEvent(orderId, TOTAL)).expect(200),
          setStatus('CANCELLED', customer).expect(200),
        ]);
        expect(await paymentStatus()).toBe('REFUND_PENDING');
      }
    });
  });
});
