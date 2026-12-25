import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { DISPATCH_QUEUE } from '../../src/dispatch/dispatch.queue';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { Actor, CITY, createActor } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';
import { findViolations, north, startWorker } from '../helpers/dispatch';
import { paymentEvent, sendPayment } from '../helpers/payments';

/** The whole path over HTTP, with the real queue and real worker processes. */
describe('Dispatch through the worker', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let workers: INestApplicationContext[];
  let customer: Actor;
  let restaurant: Actor;

  const http = () => request(app.getHttpServer());
  const setStatus = (id: string, status: string, actor: Actor) =>
    http().post(`/api/orders/${id}/status`).set(actor.auth).send({ status }).expect(200);
  const ping = (rider: Actor, km: number) =>
    http().post(`/api/riders/${rider.id}/location`).set(rider.auth).send(north(km)).expect(200);
  const riderAt = async (km: number): Promise<Actor> => {
    const rider = await createActor(app, 'RIDER');
    await ping(rider, km);
    return rider;
  };
  const makeReady = async (): Promise<string> => {
    const { body } = await http()
      .post('/api/orders')
      .set(customer.auth)
      .set('Idempotency-Key', String(Math.random()))
      .send({ restaurant_id: restaurant.id, items: [{ name: 'Dal', price: 100, quantity: 1 }] })
      .expect(201);
    await sendPayment(app, paymentEvent(body.id, 100)).expect(200);
    await setStatus(body.id, 'ACCEPTED', restaurant);
    await setStatus(body.id, 'READY', restaurant);
    return body.id;
  };
  /** Polls like a rider's app. Returns the offer and how long it took. */
  const waitForOffer = async (rider: Actor, timeoutMs: number) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const { body } = await http().get(`/api/riders/${rider.id}/offers`).set(rider.auth).expect(200);
      if (body.offers.length > 0) return { offer: body.offers[0], ms: Date.now() - start };
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No offer within ${timeoutMs} ms`);
  };
  const answer = (rider: Actor, offerId: string, what: 'accept' | 'reject') =>
    http().post(`/api/riders/${rider.id}/offers/${offerId}/${what}`).set(rider.auth);

  beforeEach(async () => {
    app = await startApi({ EVAL_MODE: true });
    prisma = app.get(PrismaService);
    await clearDatabase(prisma);
    await clearRedis(app.get(RedisService));
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT', CITY);
    workers = [];
  });
  afterEach(async () => {
    await Promise.all(workers.map((w) => w.close()));
    expect(await findViolations(prisma)).toEqual([]);
    await app.close();
  });

  it('delivers an order from placing to delivery', async () => {
    workers = [await startWorker()];
    await riderAt(3);
    const rider = await riderAt(1);
    const orderId = await makeReady();
    const { offer, ms } = await waitForOffer(rider, 5_000);
    expect(ms).toBeLessThan(2_000);
    expect(offer.order_id).toBe(orderId);
    await answer(rider, offer.offer_id, 'accept').expect(200);
    await setStatus(orderId, 'PICKED_UP', rider);
    const { body } = await setStatus(orderId, 'DELIVERED', rider);
    expect(body).toMatchObject({ status: 'DELIVERED', rider_id: rider.id });
  }, 20_000);

  it('never dispatches inside the HTTP request: without a worker nothing happens', async () => {
    const rider = await riderAt(1);
    const orderId = await makeReady();
    await expect(waitForOffer(rider, 1_000)).rejects.toThrow('No offer');
    const queue = app.get<Queue>(getQueueToken(DISPATCH_QUEUE), { strict: false });
    expect(await queue.getJob(orderId)).toBeDefined(); // waiting in the queue
    workers = [await startWorker()];
    await waitForOffer(rider, 5_000);
  }, 20_000);

  it('asks the next rider quickly after a rejection', async () => {
    workers = [await startWorker(), await startWorker()];
    const second = await riderAt(2);
    const first = await riderAt(1);
    await makeReady();
    const { offer } = await waitForOffer(first, 5_000);
    await answer(first, offer.offer_id, 'reject').expect(200);
    expect((await waitForOffer(second, 5_000)).ms).toBeLessThan(2_000);
  }, 20_000);

  it('finds a rider who comes online later', async () => {
    workers = [await startWorker()];
    await makeReady();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await waitForOffer(await riderAt(1), 8_000);
  }, 20_000);

  it('recovers when Redis loses the job', async () => {
    const rider = await createActor(app, 'RIDER');
    await makeReady();
    await clearRedis(app.get(RedisService));
    workers = [await startWorker()];
    await ping(rider, 1);
    const { ms } = await waitForOffer(rider, 13_000);
    expect(ms).toBeLessThan(12_000); // the sweep runs every 10 seconds
  }, 30_000);

  it('moves to the next rider after a real 30 seconds', async () => {
    workers = [await startWorker(), await startWorker()];
    const second = await riderAt(2);
    const first = await riderAt(1);
    await makeReady();
    const { offer } = await waitForOffer(first, 5_000);
    const { ms } = await waitForOffer(second, 35_000);
    expect(ms).toBeGreaterThan(29_000);
    expect(ms).toBeLessThan(32_000);
    const late = await answer(first, offer.offer_id, 'accept').expect(409);
    expect(late.body.error.code).toBe('OFFER_EXPIRED');
  }, 50_000);
});
