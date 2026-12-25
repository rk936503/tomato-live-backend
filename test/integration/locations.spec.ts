import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  LAST_SEEN_KEY,
  POSITIONS_KEY,
  RiderLocationService,
} from '../../src/locations/rider-location.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { Actor, CITY, createActor } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';

/** About this many km north of the city centre. */
const north = (km: number) => ({ lat: CITY.lat + km / 111.2, lng: CITY.lng });

describe('Rider locations', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let locations: RiderLocationService;
  let rider: Actor;

  const ping = (actor: Actor, body: object, id = actor.id) =>
    request(app.getHttpServer()).post(`/api/riders/${id}/location`).set(actor.auth).send(body);
  const silentFor = (actor: Actor, ms: number) =>
    redis.client.zadd(LAST_SEEN_KEY, Date.now() - ms, actor.id);
  const expectError = (response: request.Response, status: number, code: string) => {
    expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
    expect(response.status).toBe(status);
  };

  beforeAll(async () => {
    app = await startApi();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    locations = app.get(RiderLocationService);
  });
  beforeEach(async () => {
    await clearDatabase(prisma);
    await clearRedis(redis);
    rider = await createActor(app, 'RIDER');
  });
  afterAll(() => app.close());

  it('stores a ping and its time', async () => {
    const before = Date.now();
    const { body } = await ping(rider, CITY).expect(200);
    expect(body).toEqual({ rider_id: rider.id, ...CITY, last_seen_at: expect.any(String) });
    expect(Date.parse(body.last_seen_at)).toBeGreaterThanOrEqual(before);

    const position = await locations.getPosition(rider.id);
    expect(position?.lat).toBeCloseTo(CITY.lat, 4);
    expect(position?.lng).toBeCloseTo(CITY.lng, 4);
  });

  it('accepts latitude and longitude as field names', async () => {
    const { body } = await ping(rider, { latitude: 1.5, longitude: 0 }).expect(200);
    expect(body).toMatchObject({ lat: 1.5, lng: 0 });
  });

  it.each([
    {},
    { lat: 91, lng: 0 },
    { lat: 86, lng: 0 }, // a real latitude, but outside what Redis GEO can store
    { lat: 0, lng: 181 },
    { lat: '30', lng: 76 },
    { lat: null, lng: 76 },
  ])('rejects %j', async (body) => {
    expectError(await ping(rider, body), 400, 'VALIDATION_ERROR');
    expect(await redis.client.zcard(POSITIONS_KEY)).toBe(0);
  });

  it('lets riders update only themselves', async () => {
    const other = await createActor(app, 'RIDER');
    expectError(await ping(rider, CITY, other.id), 403, 'FORBIDDEN');
    expectError(await ping(await createActor(app, 'CUSTOMER'), CITY, rider.id), 403, 'FORBIDDEN');
    const anonymous = await request(app.getHttpServer())
      .post(`/api/riders/${rider.id}/location`)
      .send(CITY);
    expectError(anonymous, 401, 'UNAUTHORIZED');
    expect(await redis.client.zcard(POSITIONS_KEY)).toBe(0);
  });

  it('refuses a rider whose account was deleted', async () => {
    await prisma.user.delete({ where: { id: rider.id } });
    expectError(await ping(rider, CITY), 404, 'RIDER_NOT_FOUND');
    expect(await redis.client.zcard(POSITIONS_KEY)).toBe(0);
  });

  it('writes one history row for many pings', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => ping(rider, north(i / 100)).expect(200)));
    expect(await prisma.riderLocationHistory.count()).toBe(1);
    expect(await redis.client.zcard(POSITIONS_KEY)).toBe(1);
  });

  describe('nearest riders', () => {
    it('sorts by distance and leaves out riders beyond the radius', async () => {
      const far = await createActor(app, 'RIDER');
      const outside = await createActor(app, 'RIDER');
      await ping(far, north(3));
      await ping(outside, north(6));
      await ping(rider, north(1));
      const found = await locations.findNearest(CITY, 5);
      expect(found.map((r) => r.id)).toEqual([rider.id, far.id]);
      expect(found[0].distanceMeters).toBeGreaterThan(980);
      expect(found[0].distanceMeters).toBeLessThan(1020);
    });

    it('follows a rider who moves', async () => {
      await ping(rider, north(1));
      await ping(rider, north(8));
      expect(await locations.findNearest(CITY, 5)).toEqual([]);
    });

    it('drops a rider after 60 seconds of silence, until the next ping', async () => {
      await ping(rider, CITY);
      await silentFor(rider, 58_000);
      expect(await locations.findNearest(CITY, 5)).toHaveLength(1);
      expect(await locations.getPosition(rider.id)).not.toBeNull();

      await silentFor(rider, 60_500);
      expect(await locations.getPosition(rider.id)).toBeNull();
      expect(await locations.findNearest(CITY, 5)).toEqual([]);
      expect(await redis.client.zcard(POSITIONS_KEY)).toBe(0); // really removed

      await ping(rider, CITY).expect(200);
      expect(await locations.findNearest(CITY, 5)).toHaveLength(1);
    });
  });
});
