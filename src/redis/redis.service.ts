import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { Env } from '../config/env';

/** Shared connection for ordinary commands. BullMQ and pub/sub need their own. */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(env: Env) {
    this.client = new Redis(env.REDIS_URL, {
      // Look up IPv4 and IPv6. Railway's private network can be IPv6-only.
      family: 0,
      // ioredis keeps reconnecting in the background, but each command fails
      // quickly during an outage instead of queueing up in memory.
      maxRetriesPerRequest: 1,
      commandTimeout: 3000,
    });

    // Without an 'error' listener, ioredis prints every failure to stderr.
    // Log the first failure of an outage, not every reconnect attempt.
    let outage = false;
    this.client.on('error', (error: Error) => {
      if (!outage) this.logger.error(`Redis connection error: ${error.message}`);
      outage = true;
    });
    this.client.on('ready', () => {
      this.logger.log('Redis connected');
      outage = false;
    });
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }
}
