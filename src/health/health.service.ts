import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { WORKER_HEARTBEAT_KEY } from '../worker/worker-heartbeat.service';

type CheckResult = 'up' | 'down';

export interface HealthReport {
  /** ok: all up. degraded: API works but no worker. error: a data store is down. */
  status: 'ok' | 'degraded' | 'error';
  checks: { database: CheckResult; redis: CheckResult; worker: CheckResult };
}

const CHECK_TIMEOUT_MS = 4_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async check(): Promise<HealthReport> {
    const [database, redis, worker] = await Promise.all([
      this.run('database', async () => {
        await this.prisma.$queryRaw`SELECT 1`;
        return true;
      }),
      this.run('redis', async () => (await this.redis.client.ping()) === 'PONG'),
      this.run('worker', async () => (await this.redis.client.exists(WORKER_HEARTBEAT_KEY)) === 1),
    ]);

    let status: HealthReport['status'] = 'ok';
    if (worker === 'down') status = 'degraded';
    if (database === 'down' || redis === 'down') status = 'error';
    return { status, checks: { database, redis, worker } };
  }

  /** Details go to the log only: this endpoint is public. */
  private async run(name: string, check: () => Promise<boolean>): Promise<CheckResult> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
    });
    try {
      return (await Promise.race([check(), timeout])) ? 'up' : 'down';
    } catch (error) {
      this.logger.warn(`${name} check failed: ${(error as Error).message}`);
      return 'down';
    } finally {
      clearTimeout(timer);
    }
  }
}
