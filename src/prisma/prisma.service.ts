import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Env } from '../config/env';
import { PrismaClient } from '../generated/prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(env: Env) {
    super({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        // Fail quickly when the database is unreachable instead of hanging a request.
        connectionTimeoutMillis: 10_000,
        max: 20,
        // Prisma sends times in UTC without saying so. A server set to another time
        // zone would misread them, so every connection is switched to UTC.
        options: '-c TimeZone=UTC',
      }),
      // In a burst, wait for a free connection instead of failing after 2 seconds.
      transactionOptions: { maxWait: 10_000, timeout: 10_000 },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
