import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RedisService } from '../../src/redis/redis.service';
import { WORKER_HEARTBEAT_KEY } from '../../src/worker/worker-heartbeat.service';
import { WorkerModule } from '../../src/worker/worker.module';
import { startApi } from '../helpers/app';
import { UnreliableRedis } from '../helpers/unreliable-redis';

const CLOSED_PORT = 1; // Nothing listens here, so connections are refused.

describe('GET /health (real PostgreSQL and Redis)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('is degraded without a worker, then ok once a real worker starts', async () => {
    app = await startApi();
    await app.get(RedisService).client.del(WORKER_HEARTBEAT_KEY);

    await request(app.getHttpServer())
      .get('/health')
      .expect(200, { status: 'degraded', checks: { database: 'up', redis: 'up', worker: 'down' } });

    const worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await worker.init();
    try {
      await request(app.getHttpServer())
        .get('/health')
        .expect(200, { status: 'ok', checks: { database: 'up', redis: 'up', worker: 'up' } });
      const ttl = await app.get(RedisService).client.ttl(WORKER_HEARTBEAT_KEY);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(15);
    } finally {
      await worker.close();
    }
  });

  it('returns 503 without leaking details when the database is down', async () => {
    app = await startApi({ DATABASE_URL: `postgresql://user:hunter2@localhost:${CLOSED_PORT}/x` });
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    expect(response.body).toMatchObject({
      status: 'error',
      checks: { database: 'down', redis: 'up' },
    });
    expect(response.text).not.toMatch(/hunter2|ECONNREFUSED/);
  });

  it('returns 503 while Redis is down, and recovers by itself', async () => {
    const redis = new UnreliableRedis();
    await redis.start();
    app = await startApi({ REDIS_URL: redis.url });
    const server = app.getHttpServer();
    const redisStatus = async () => (await request(server).get('/health')).body.checks.redis;
    expect(await redisStatus()).toBe('up');

    await redis.stop();
    const response = await request(server).get('/health').expect(503);
    expect(response.body.checks).toEqual({ database: 'up', redis: 'down', worker: 'down' });

    await redis.start();
    const deadline = Date.now() + 10_000;
    while ((await redisStatus()) !== 'up' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await redisStatus()).toBe('up');
    await app.close();
    app = undefined;
    await redis.stop();
  }, 20_000);

  it('reports how long the server worked on each request', async () => {
    app = await startApi();
    const server = app.getHttpServer();
    for (const path of ['/health', '/api/nope']) {
      const { headers } = await request(server).get(path);
      expect(headers['server-timing']).toMatch(/^app;dur=\d+\.\d$/);
    }
  });

  it('serves the OpenAPI document at /docs', async () => {
    app = await startApi();
    await request(app.getHttpServer()).get('/docs').expect(200);
    const json = await request(app.getHttpServer()).get('/docs-json').expect(200);
    expect(json.body.paths).toHaveProperty('/health');
  });
});
