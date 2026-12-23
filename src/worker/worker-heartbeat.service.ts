import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

export const WORKER_HEARTBEAT_KEY = 'worker:heartbeat';
const INTERVAL_MS = 5_000;
const TTL_SECONDS = 15;

/**
 * The worker has no HTTP port, so it proves it is alive by refreshing a Redis
 * key that expires. If the worker dies, the key disappears and /health says so.
 */
@Injectable()
export class WorkerHeartbeatService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly redis: RedisService) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.beat();
    this.timer = setInterval(() => void this.beat(), INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async beat(): Promise<void> {
    try {
      await this.redis.client.set(
        WORKER_HEARTBEAT_KEY,
        new Date().toISOString(),
        'EX',
        TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn(`Heartbeat failed: ${(error as Error).message}`);
    }
  }
}
