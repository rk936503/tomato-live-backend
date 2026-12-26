import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { LAST_SEEN_KEY } from '../../src/locations/rider-location.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { TrackingHub } from '../../src/tracking/tracking.hub';
import { TrackingService } from '../../src/tracking/tracking.service';
import { Actor, CITY, createActor } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';
import { north, readyOrder } from '../helpers/dispatch';
import { listen, SseClient } from '../helpers/sse';
import { UnreliableRedis } from '../helpers/unreliable-redis';

describe('GET /api/orders/:id/track', () => {
  let app: INestApplication;
  let url: string;
  let prisma: PrismaService;
  let customer: Actor;
  let restaurant: Actor;
  let rider: Actor;
  let orderId: string;
  let clients: SseClient[];

  const track = async (actor: Actor, headers: Record<string, string> = {}, base = url, id = orderId) => {
    const client = await SseClient.open(`${base}/api/orders/${id}/track`, { ...actor.auth, ...headers });
    clients.push(client);
    return client;
  };
  const ping = (km: number, target = app) =>
    request(target.getHttpServer())
      .post(`/api/riders/${rider.id}/location`).set(rider.auth).send(north(km)).expect(200);
  const setStatus = (status: string, actor: Actor) =>
    request(app.getHttpServer())
      .post(`/api/orders/${orderId}/status`).set(actor.auth).send({ status }).expect(200);
  /** Offers the order to the rider, who accepts over HTTP. */
  const acceptOffer = async () => {
    await prisma.rider.update({ where: { id: rider.id }, data: { currentLoad: { increment: 1 } } });
    const offer = await prisma.deliveryOffer.create({
      data: {
        orderId, riderId: rider.id, round: 1, distanceMeters: 1,
        expiresAt: new Date(Date.now() + 30_000),
      },
    });
    await request(app.getHttpServer())
      .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`).set(rider.auth).expect(200);
  };
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!check() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    expect(check()).toBe(true);
  };

  beforeAll(async () => {
    app = await startApi();
    url = await listen(app);
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    clients = [];
    app.get(TrackingService).heartbeatMs = 15_000;
    await clearDatabase(prisma);
    await clearRedis(app.get(RedisService));
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT', CITY);
    rider = await createActor(app, 'RIDER');
    orderId = await readyOrder(prisma, customer.id, restaurant.id);
    await prisma.order.update({ where: { id: orderId }, data: { dropoffLat: north(2).lat } });
  });
  afterEach(() => clients.forEach((client) => client.close()));
  afterAll(() => app.close());

  describe('access', () => {
    const status = async (headers: Record<string, string>, query = '') =>
      (await fetch(`${url}/api/orders/${orderId}/track${query}`, { headers })).status;

    it('is only for people who take part in the order', async () => {
      const stranger = await createActor(app, 'CUSTOMER');
      expect(await status({})).toBe(401);
      expect(await status(stranger.auth)).toBe(404);
      expect(await status(rider.auth)).toBe(404); // not assigned yet
      const response = await fetch(`${url}/api/orders/${orderId}/track`, { headers: stranger.auth });
      expect(await response.json()).toMatchObject({ success: false, error: { code: 'ORDER_NOT_FOUND' } });
      await (await track(customer)).waitFor('snapshot');
      await (await track(restaurant)).waitFor('snapshot');
    });

    it('accepts a token in the URL here, for browsers, and nowhere else', async () => {
      const token = customer.auth.Authorization.split(' ')[1];
      const client = await SseClient.open(`${url}/api/orders/${orderId}/track?access_token=${token}`);
      clients.push(client);
      await client.waitFor('snapshot');
      expect(await status({}, '?access_token=wrong')).toBe(401);
      expect((await fetch(`${url}/api/orders/${orderId}?access_token=${token}`)).status).toBe(401);
    });
  });

  it('says that tracking is unavailable while there is no rider', async () => {
    const client = await track(customer);
    expect((await client.waitFor('snapshot')).data).toEqual({
      type: 'snapshot', order_id: orderId, status: 'READY', payment_status: 'PAID', rider_id: null,
      tracking_available: false, reason: 'NO_RIDER_ASSIGNED', message: expect.any(String),
      lat: null, lng: null, eta_seconds: null, eta_at: null,
    });
  });

  it('streams assignment, locations, ETA and status until delivery, then closes', async () => {
    const client = await track(customer);
    await client.waitFor('snapshot');
    await ping(-1);
    await acceptOffer();
    expect((await client.waitFor('rider_assigned')).data.rider_id).toBe(rider.id);
    // The rider's current position follows at once. 1 km + 2 km: 702 s.
    const first = await client.waitFor('location');
    expect(first.data).toMatchObject({ tracking_available: true, rider_id: rider.id });
    expect(first.data.lat).toBeCloseTo(north(-1).lat, 4);
    expect(first.data.eta_seconds).toBeGreaterThan(690);
    expect(first.data.eta_seconds).toBeLessThan(715);

    await ping(0);
    const atRestaurant = await client.waitFor('location', (d) => d.lat === north(0).lat);
    expect(atRestaurant.data).toMatchObject(north(0)); // exactly what the rider sent
    expect(atRestaurant.data.eta_seconds).toBeLessThan(first.data.eta_seconds);

    await setStatus('PICKED_UP', rider);
    await client.waitFor('status', (d) => d.status === 'PICKED_UP');
    await ping(1);
    const halfway = await client.waitFor('location', (d) => d.lat === north(1).lat);
    expect(halfway.data.eta_seconds).toBeLessThan(atRestaurant.data.eta_seconds);
    expect(Date.parse(halfway.data.eta_at) - Date.parse(halfway.data.location_at)).toBe(
      halfway.data.eta_seconds * 1000,
    );

    await setStatus('DELIVERED', rider);
    await client.waitFor('status', (d) => d.status === 'DELIVERED');
    await client.waitFor('end');
    await until(() => client.ended);
    expect(app.get(TrackingHub).channelCount).toBe(0);
  });

  it('delivers a ping quickly, and never to customers of other orders', async () => {
    await ping(1);
    await acceptOffer();
    const other = await createActor(app, 'CUSTOMER');
    const otherOrder = await readyOrder(prisma, other.id, restaurant.id);
    const mine = await track(customer);
    const theirs = await track(other, {}, url, otherOrder);
    await Promise.all([mine.waitFor('snapshot'), theirs.waitFor('snapshot')]);
    const start = Date.now();
    await ping(0.5);
    await mine.waitFor('location', (d) => d.lat === north(0.5).lat);
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(theirs.names()).toEqual(['snapshot']);
  });

  it('works when the stream and the ping reach different API processes', async () => {
    const second = await startApi();
    try {
      await ping(1);
      await acceptOffer();
      const client = await track(customer, {}, await listen(second));
      await client.waitFor('snapshot', (d) => d.tracking_available);
      await ping(0.3); // to the first process
      await client.waitFor('location', (d) => d.lat === north(0.3).lat);
      await setStatus('PICKED_UP', rider);
      await client.waitFor('status', (d) => d.status === 'PICKED_UP');
    } finally {
      await second.close(); // also proves that an open stream does not block shutdown
    }
  });

  describe('reconnecting', () => {
    it('sends each missed status once, then the current state', async () => {
      const before = await track(customer);
      const { id } = await before.waitFor('snapshot');
      before.close();
      await ping(1);
      await acceptOffer();
      await setStatus('PICKED_UP', rider);

      const after = await track(customer, { 'Last-Event-ID': id as string });
      expect((await after.waitFor('snapshot')).data.status).toBe('PICKED_UP');
      const statuses = after.names().filter((name) => name !== 'location');
      expect(statuses).toEqual(['rider_assigned', 'status', 'snapshot']);

      const again = await track(customer, { 'Last-Event-ID': after.messages.at(-1)!.id as string });
      await again.waitFor('snapshot');
      expect(again.names()).toEqual(['snapshot']); // nothing is repeated
    });

    it('tells a browser to stop once the order is finished', async () => {
      const before = await track(customer);
      const { id } = await before.waitFor('snapshot');
      before.close();
      await setStatus('CANCELLED', restaurant);

      const after = await track(customer, { 'Last-Event-ID': id as string });
      const last = await after.waitFor('status');
      expect(last.data.status).toBe('CANCELLED');
      await until(() => after.ended);
      const response = await fetch(`${url}/api/orders/${orderId}/track`, {
        headers: { ...customer.auth, 'Last-Event-ID': last.id as string },
      });
      expect(response.status).toBe(204);
    });

    it('shows a finished order once to a new visitor', async () => {
      await setStatus('CANCELLED', restaurant);
      const client = await track(customer);
      const { data } = await client.waitFor('snapshot');
      expect(data).toMatchObject({ status: 'CANCELLED', reason: 'ORDER_FINISHED', eta_seconds: null });
      await until(() => client.ended);
    });

    it('ignores a Last-Event-ID that is not valid', async () => {
      const client = await track(customer, { 'Last-Event-ID': "1' OR 1=1" });
      await client.waitFor('snapshot');
    });
  });

  it('sends heartbeats, and says so when the rider goes silent', async () => {
    app.get(TrackingService).heartbeatMs = 100;
    await ping(1);
    await acceptOffer();
    // The last ping was 59.7 seconds ago.
    await app.get(RedisService).client.zadd(LAST_SEEN_KEY, Date.now() - 59_700, rider.id);
    const client = await track(customer);
    expect((await client.waitFor('snapshot')).data.tracking_available).toBe(true);
    await client.waitFor('heartbeat');
    const { data } = await client.waitFor('tracking_unavailable');
    expect(data).toMatchObject({ reason: 'RIDER_OFFLINE', lat: null, eta_seconds: null });
    await new Promise((r) => setTimeout(r, 300));
    expect(client.names().filter((n) => n === 'tracking_unavailable')).toHaveLength(1);
    await ping(0.5);
    await client.waitFor('location', (d) => d.tracking_available);
  });

  it('forgets clients that leave', async () => {
    const hub = app.get(TrackingHub);
    await ping(1);
    await acceptOffer();
    const many = await Promise.all(Array.from({ length: 30 }, () => track(customer)));
    await Promise.all(many.map((c) => c.waitFor('snapshot')));
    expect(hub.streams.size).toBe(30);
    expect(hub.channelCount).toBe(2); // one order, one rider, shared by all 30
    many.forEach((c) => c.close());
    await until(() => hub.streams.size === 0 && hub.channelCount === 0);
  });

  it('catches up after Redis was unreachable', async () => {
    const redis = new UnreliableRedis();
    await redis.start();
    const second = await startApi({ REDIS_URL: redis.url });
    try {
      const client = await track(customer, {}, await listen(second));
      await client.waitFor('snapshot');
      await redis.stop();
      await setStatus('CANCELLED', restaurant); // published while nobody could listen
      await new Promise((r) => setTimeout(r, 200));
      expect(client.names()).toEqual(['snapshot']);
      await redis.start();
      await client.waitFor('status', (d) => d.status === 'CANCELLED', 10_000);
      // Let the queue connection return too before shutting down.
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const { body } = await request(second.getHttpServer()).get('/health');
        if (body.checks.redis === 'up') break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      await second.close();
      await redis.stop();
    }
  });
});
