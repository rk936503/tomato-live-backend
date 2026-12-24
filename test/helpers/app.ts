import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { Env, loadEnv } from '../../src/config/env';
import type { PrismaService } from '../../src/prisma/prisma.service';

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
  const app = testing.createNestApplication();
  configureApp(app);
  return app.init();
}

/** Empties every table. Refuses to touch anything but a test database. */
export async function clearDatabase(prisma: PrismaService): Promise<void> {
  const [{ name }] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (!name.includes('test')) throw new Error(`Refusing to clear database "${name}"`);
  await prisma.$executeRaw`TRUNCATE users, webhook_events RESTART IDENTITY CASCADE`;
}
