import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { Env, loadEnv } from '../../src/config/env';
import { RedisService } from '../../src/redis/redis.service';
import { WORKER_HEARTBEAT_KEY } from '../../src/worker/worker-heartbeat.service';
import { WorkerModule } from '../../src/worker/worker.module';

const CLOSED_PORT = 1; // Nothing listens here, so connections are refused.

async function startApi(overrides: Partial<Env> = {}): Promise<INestApplication> {
  const env = Object.assign(loadEnv(process.env), overrides);
  const testing = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Env)
    .useValue(env)
    .compile();
  const app = testing.createNestApplication();
  configureApp(app);
  return app.init();
}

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

  it('returns 503 when Redis is down', async () => {
    app = await startApi({ REDIS_URL: `redis://localhost:${CLOSED_PORT}` });
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    expect(response.body.checks).toEqual({ database: 'up', redis: 'down', worker: 'down' });
  });

  it('serves the OpenAPI document at /docs', async () => {
    app = await startApi();
    await request(app.getHttpServer()).get('/docs').expect(200);
    const json = await request(app.getHttpServer()).get('/docs-json').expect(200);
    expect(json.body.paths).toHaveProperty('/health');
  });
});
