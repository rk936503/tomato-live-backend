import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { APP_OPTIONS, configureApp } from '../../src/app.setup';
import { Env, loadEnv } from '../../src/config/env';
import type { PrismaService } from '../../src/prisma/prisma.service';
import type { RedisService } from '../../src/redis/redis.service';
import { assertSafeTestTargets } from '../support/test-env';

/** Starts the real API. Only settings can be overridden; nothing is mocked. */
export async function startApi(
  overrides: Partial<Env> = {},
  extraControllers: Type[] = [],
): Promise<INestApplication> {
  const env = Object.assign(loadEnv(process.env), overrides);
  const testing = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extraControllers,
  })
    .overrideProvider(Env)
    .useValue(env)
    .compile();
  const app = testing.createNestApplication(APP_OPTIONS);
  configureApp(app);
  return app.init();
}

/**
 * Empties every table. Two checks come first: the configured URL must be a
 * local test database, and the server itself must report a name ending in "_test".
 */
export async function clearDatabase(prisma: PrismaService): Promise<void> {
  const { DATABASE_URL = '', REDIS_URL = '' } = process.env;
  assertSafeTestTargets({ DATABASE_URL, REDIS_URL });
  const [{ name }] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (!name.endsWith('_test')) throw new Error(`Refusing to clear database "${name}"`);
  await prisma.$executeRaw`TRUNCATE users, webhook_events RESTART IDENTITY CASCADE`;
}

/** Empties the test Redis: locations, queues and heartbeats. */
export async function clearRedis(redis: RedisService): Promise<void> {
  const { DATABASE_URL = '', REDIS_URL = '' } = process.env;
  assertSafeTestTargets({ DATABASE_URL, REDIS_URL });
  await redis.client.flushdb();
}
