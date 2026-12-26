import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { createActor } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';
import { UnreliableRedis } from '../helpers/unreliable-redis';

describe('Rate limiting', () => {
  let app: INestApplication;
  const login = (email: string, target = app) =>
    request(target.getHttpServer()).post('/api/auth/login').send({ email, password: 'wrong-password' });
  /** Counters start again every minute, so do not start just before that. */
  const awayFromMinuteEnd = async () => {
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 8_000) await new Promise((resolve) => setTimeout(resolve, left + 50));
  };

  beforeAll(async () => {
    app = await startApi();
  });
  beforeEach(async () => {
    await clearDatabase(app.get(PrismaService));
    await clearRedis(app.get(RedisService));
    await awayFromMinuteEnd();
  });
  afterAll(() => app.close());

  it('stops password guessing after 10 attempts per email', async () => {
    for (let i = 0; i < 10; i++) await login('victim@example.com').expect(401);
    // Another spelling of the same address does not get new attempts.
    const blocked = await login(' VICTIM@example.com').expect(429);
    expect(blocked.body).toEqual({
      success: false,
      error: { code: 'RATE_LIMITED', message: expect.any(String) },
    });
    const wait = Number(blocked.headers['retry-after']);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    await login('someone-else@example.com').expect(401);
  });

  it('counts each user separately, exactly, and reports what is left', async () => {
    const [a, b] = [await createActor(app, 'CUSTOMER'), await createActor(app, 'CUSTOMER')];
    const ask = (actor = a) =>
      request(app.getHttpServer()).post('/api/support/ask').set(actor.auth).send({ question: 'Where?' });
    const responses = await Promise.all(Array.from({ length: 70 }, () => ask()));
    expect(responses.filter((r) => r.status === 200)).toHaveLength(60);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(10);
    const other = await ask(b).expect(200);
    expect(other.headers['ratelimit-limit']).toBe('60');
    expect(other.headers['ratelimit-remaining']).toBe('59');
    // A limit on one route does not block the others.
    const me = await request(app.getHttpServer()).get('/api/users/me').set(a.auth).expect(200);
    expect(me.headers['ratelimit-limit']).toBe('3000');
  });

  it('leaves normal rider traffic far below the limit', async () => {
    const rider = await createActor(app, 'RIDER');
    const ping = () =>
      request(app.getHttpServer())
        .post(`/api/riders/${rider.id}/location`)
        .set(rider.auth)
        .send({ lat: 30.7, lng: 76.7 });
    // 5 minutes of pings at once.
    const responses = await Promise.all(Array.from({ length: 60 }, ping));
    expect(responses.every((r) => r.status === 200)).toBe(true);
  });

  it('does not take the API down with Redis', async () => {
    const redis = new UnreliableRedis();
    await redis.start();
    const second = await startApi({ REDIS_URL: redis.url });
    try {
      const user = await createActor(app, 'CUSTOMER');
      const me = () => request(second.getHttpServer()).get('/api/users/me').set(user.auth);
      await me().expect(200);
      await redis.stop();
      const start = Date.now();
      await me().expect(200);
      expect(Date.now() - start).toBeLessThan(1_500);
      await redis.start();
      await new Promise((resolve) => setTimeout(resolve, 2_500));
    } finally {
      await second.close();
      await redis.stop();
    }
  });
});
