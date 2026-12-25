import { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DispatchService } from '../../src/dispatch/dispatch.service';
import { LAST_SEEN_KEY, RiderLocationService } from '../../src/locations/rider-location.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { Actor, CITY, createActor } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';
import { findViolations, north, readyOrder, startDispatcher } from '../helpers/dispatch';

/** Dispatch rules and races. No worker runs here, so each step happens when a test says so. */
describe('Dispatch', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let one: DispatchService; // two dispatchers with separate connections,
  let two: DispatchService; // like two worker processes
  let modules: TestingModule[];
  let customer: Actor;
  let restaurant: Actor;

  const expectError = (response: request.Response, status: number, code: string) => {
    expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
    expect(response.status).toBe(status);
  };
  const newOrder = () => readyOrder(prisma, customer.id, restaurant.id);
  const riderAt = async (km: number, capacity = 2): Promise<Actor> => {
    const rider = await createActor(app, 'RIDER');
    await prisma.rider.update({ where: { id: rider.id }, data: { capacity } });
    await app.get(RiderLocationService).record(rider.id, north(km));
    return rider;
  };
  const offerOf = (orderId: string) =>
    prisma.deliveryOffer.findFirst({ where: { orderId, status: 'PENDING' } });
  const offeredTo = async (orderId: string) => (await offerOf(orderId))?.riderId ?? null;
  const answer = (rider: Actor, offerId: string, what: 'accept' | 'reject', id = rider.id) =>
    request(app.getHttpServer()).post(`/api/riders/${id}/offers/${offerId}/${what}`).set(rider.auth);
  const list = (rider: Actor) =>
    request(app.getHttpServer()).get(`/api/riders/${rider.id}/offers`).set(rider.auth);
  /** Moves the deadline into the past instead of waiting 30 seconds. */
  const letExpire = (orderId: string) =>
    prisma.deliveryOffer.updateMany({
      where: { orderId, status: 'PENDING' },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
  const load = async (rider: Actor) =>
    (await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).currentLoad;

  beforeAll(async () => {
    app = await startApi();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    const dispatchers = await Promise.all([startDispatcher(), startDispatcher()]);
    [one, two] = dispatchers.map((d) => d.service);
    modules = dispatchers.map((d) => d.module);
  });
  beforeEach(async () => {
    await clearDatabase(prisma);
    await clearRedis(redis);
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT', CITY);
  });
  afterEach(async () => {
    expect(await findViolations(prisma)).toEqual([]); // after every single test
  });
  afterAll(async () => {
    await app.close();
    await Promise.all(modules.map((m) => m.close()));
  });

  describe('choosing a rider', () => {
    it('offers to the nearest rider and holds a slot', async () => {
      await riderAt(3);
      const nearest = await riderAt(1);
      await riderAt(2);
      const orderId = await newOrder();
      const wait = await one.run(orderId);
      expect(await offeredTo(orderId)).toBe(nearest.id);
      expect(await load(nearest)).toBe(1);
      expect(wait).toBeGreaterThan(29_000); // come back when the offer expires
    });

    it('skips riders who are offline, full or outside the radius', async () => {
      const offline = await riderAt(0.1);
      await redis.client.zadd(LAST_SEEN_KEY, Date.now() - 61_000, offline.id);
      const full = await riderAt(0.2, 1);
      const first = await newOrder();
      await one.run(first);
      expect(await offeredTo(first)).toBe(full.id);
      await riderAt(5.5);

      const second = await newOrder();
      expect(await one.run(second)).toBe(1_000); // nobody: retry soon
      expect(await offerOf(second)).toBeNull();

      const free = await riderAt(4);
      await one.run(second);
      expect(await offeredTo(second)).toBe(free.id);
    });

    it('does nothing for an order that is cancelled or already has a rider', async () => {
      const rider = await riderAt(1);
      const cancelled = await newOrder();
      await prisma.order.update({ where: { id: cancelled }, data: { status: 'CANCELLED' } });
      expect(await one.run(cancelled)).toBeNull();

      const assigned = await newOrder();
      await one.run(assigned);
      await answer(rider, (await offerOf(assigned))!.id, 'accept').expect(200);
      expect(await one.run(assigned)).toBeNull();
      expect(await prisma.deliveryOffer.count()).toBe(1);
    });

    it('flags an order once when it has waited 15 minutes', async () => {
      const orderId = await newOrder();
      const readyAt = new Date(Date.now() - 16 * 60_000);
      await prisma.order.update({ where: { id: orderId }, data: { readyAt } });
      expect(await one.run(orderId)).toBe(30_000);
      await one.run(orderId);
      expect(await prisma.orderEvent.count({ where: { type: 'DISPATCH_STALLED' } })).toBe(1);
    });
  });

  describe('offers', () => {
    it('lists an offer in the exact agreed format', async () => {
      const rider = await riderAt(1);
      expect((await list(rider).expect(200)).body).toEqual({ offers: [] });
      const orderId = await newOrder();
      await one.run(orderId);
      const offer = await offerOf(orderId);
      expect((await list(rider).expect(200)).body).toEqual({
        offers: [{ offer_id: offer!.id, order_id: orderId }],
      });
      const seconds = (offer!.expiresAt.getTime() - offer!.createdAt.getTime()) / 1000;
      expect(seconds).toBeGreaterThan(29.9);
      expect(seconds).toBeLessThan(30.2);
    });

    it('assigns the rider on accept, and a repeat changes nothing', async () => {
      const rider = await riderAt(1);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      const first = await answer(rider, id, 'accept').expect(200);
      expect(first.body).toEqual({
        offer_id: id, order_id: orderId, rider_id: rider.id, status: 'ACCEPTED',
      });
      expect((await answer(rider, id, 'accept').expect(200)).body).toEqual(first.body);
      expect(await prisma.assignment.count()).toBe(1);
      expect(await load(rider)).toBe(1); // the offer's slot became the assignment's
      expect((await list(rider)).body).toEqual({ offers: [] });
      const order = await request(app.getHttpServer()).get(`/api/orders/${orderId}`).set(rider.auth);
      expect(order.body.rider_id).toBe(rider.id);
    });

    it('protects offers from other riders and roles', async () => {
      const rider = await riderAt(1);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      const other = await createActor(app, 'RIDER');
      expectError(await answer(other, id, 'accept'), 404, 'OFFER_NOT_FOUND');
      expectError(await answer(other, id, 'accept', rider.id), 403, 'FORBIDDEN');
      expectError(await answer(customer, id, 'accept', rider.id), 403, 'FORBIDDEN');
      expect(await offeredTo(orderId)).toBe(rider.id);
    });

    it('rejects a late accept, before and after the worker has noticed', async () => {
      const late = await riderAt(1);
      const next = await riderAt(2);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      await letExpire(orderId);

      expect((await list(late)).body).toEqual({ offers: [] });
      expectError(await answer(late, id, 'accept'), 409, 'OFFER_EXPIRED');
      await one.run(orderId);
      expect(await offeredTo(orderId)).toBe(next.id);
      expect(await load(late)).toBe(0);
      expectError(await answer(late, id, 'accept'), 409, 'OFFER_EXPIRED');
      expect(await prisma.assignment.count()).toBe(0);
    });

    it('moves on after a rejection and never asks that rider again', async () => {
      const refuses = await riderAt(1);
      const silent = await riderAt(2);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      await answer(refuses, id, 'reject').expect(200);
      await answer(refuses, id, 'reject').expect(200); // repeat: releases nothing twice
      expect(await load(refuses)).toBe(0);
      expectError(await answer(refuses, id, 'accept'), 409, 'OFFER_UNAVAILABLE');

      await one.run(orderId);
      expect(await offeredTo(orderId)).toBe(silent.id);
      await letExpire(orderId);
      expect(await one.run(orderId)).toBe(1_000); // everyone asked: new round
      await one.run(orderId);
      expect(await offeredTo(orderId)).toBe(silent.id); // asked again, unlike the other
    });

    it('withdraws the offer when the order is cancelled', async () => {
      const rider = await riderAt(1);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      await request(app.getHttpServer())
        .post(`/api/orders/${orderId}/status`)
        .set(restaurant.auth)
        .send({ status: 'CANCELLED' })
        .expect(200);
      expectError(await answer(rider, id, 'accept'), 409, 'OFFER_UNAVAILABLE');
      expect(await load(rider)).toBe(0);
    });
  });

  describe('concurrency', () => {
    it('creates one offer when two workers run the same order 20 times at once', async () => {
      for (let i = 1; i <= 5; i++) await riderAt(i / 2);
      const orderId = await newOrder();
      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? one : two).run(orderId)));
      expect(await prisma.deliveryOffer.count()).toBe(1);
    });

    it('expires an offer once when both workers notice together', async () => {
      const first = await riderAt(1);
      await riderAt(2);
      const orderId = await newOrder();
      await one.run(orderId);
      await letExpire(orderId);
      await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? one : two).run(orderId)));
      expect(await prisma.orderEvent.count({ where: { type: 'OFFER_EXPIRED' } })).toBe(1);
      expect(await prisma.deliveryOffer.count()).toBe(2);
      expect(await load(first)).toBe(0);
    });

    it('never offers one rider more than their capacity', async () => {
      const rider = await riderAt(1, 2);
      const orders = await Promise.all(Array.from({ length: 10 }, newOrder));
      for (let round = 0; round < 3; round++) {
        await Promise.all(orders.map((id, i) => (i % 2 ? one : two).run(id)));
      }
      expect(await prisma.deliveryOffer.count({ where: { status: 'PENDING' } })).toBe(2);
      expect(await load(rider)).toBe(2);
    });

    it('assigns an offer once when it is accepted 10 times at once', async () => {
      const rider = await riderAt(1);
      const orderId = await newOrder();
      await one.run(orderId);
      const { id } = (await offerOf(orderId))!;
      const responses = await Promise.all(Array.from({ length: 10 }, () => answer(rider, id, 'accept')));
      expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));
      expect(await prisma.assignment.count()).toBe(1);
      expect(await prisma.orderEvent.count({ where: { type: 'RIDER_ASSIGNED' } })).toBe(1);
    });

    it('gives an order to the old or the new rider, never both, when an accept meets the deadline', async () => {
      const outcomes = { accepted: 0, expired: 0 };
      // Aims at the exact moment on any computer: after an accept that was in
      // time, the next deadline is shorter; after a late one, it is longer.
      let deadlineMs = 20;
      for (let i = 0; i < 30; i++) {
        const [a, b] = [await riderAt(1), await riderAt(2)];
        const orderId = await newOrder();
        await one.run(orderId);
        const offer = (await offerOf(orderId))!;
        const first = offer.riderId === a.id ? a : b;
        await prisma.deliveryOffer.update({
          where: { id: offer.id },
          data: { expiresAt: new Date(Date.now() + deadlineMs) },
        });
        // The worker checks the order again and again until the accept is answered.
        let answered = false;
        const accept = answer(first, offer.id, 'accept').then((r) => {
          answered = true;
          return r;
        });
        const worker = (async () => {
          while (!answered) await two.run(orderId);
        })();
        const [response] = await Promise.all([accept, worker]);
        const assigned = await prisma.assignment.count({ where: { orderId } });
        expect([response.status, assigned]).toEqual(response.status === 200 ? [200, 1] : [409, 0]);
        const inTime = response.status === 200;
        outcomes[inTime ? 'accepted' : 'expired']++;
        deadlineMs = inTime ? deadlineMs * 0.7 : deadlineMs * 1.4 + 1;
        await clearRedis(redis);
      }
      // Both outcomes must occur, or this test did not hit the race.
      expect(outcomes.accepted).toBeGreaterThan(0);
      expect(outcomes.expired).toBeGreaterThan(0);
    });

    it('stays consistent when an accept and a cancellation race', async () => {
      for (let i = 0; i < 10; i++) {
        const rider = await riderAt(1);
        const orderId = await newOrder();
        await one.run(orderId);
        const offer = (await offerOf(orderId))!;
        await Promise.all([
          answer(rider, offer.id, 'accept'),
          request(app.getHttpServer())
            .post(`/api/orders/${orderId}/status`)
            .set(restaurant.auth)
            .send({ status: 'CANCELLED' })
            .expect(200),
        ]);
        expect(await prisma.assignment.count({ where: { orderId, status: 'ACTIVE' } })).toBe(0);
        expect(await load(rider)).toBe(0);
        await clearRedis(redis);
      }
    });

    it('fills 20 riders exactly when 60 orders compete for 40 slots', async () => {
      const riders = await Promise.all(Array.from({ length: 20 }, (_, i) => riderAt(i / 5)));
      const byId = new Map(riders.map((r) => [r.id, r]));
      const orders = await Promise.all(Array.from({ length: 60 }, newOrder));
      for (let pass = 0; pass < 5; pass++) {
        await Promise.all(orders.flatMap((id) => [one.run(id), two.run(id)]));
        const offers = await prisma.deliveryOffer.findMany({ where: { status: 'PENDING' } });
        await Promise.all(offers.map((o) => answer(byId.get(o.riderId)!, o.id, 'accept').expect(200)));
        expect(await findViolations(prisma)).toEqual([]);
      }
      expect(await prisma.assignment.count({ where: { status: 'ACTIVE' } })).toBe(40);
      const loads = await prisma.rider.findMany({ select: { currentLoad: true } });
      expect(loads.every((r) => r.currentLoad === 2)).toBe(true);
    });
  });
});
