import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Env } from '../config/env';

export const DISPATCH_QUEUE = 'dispatch';

export interface DispatchJobData {
  orderId: string;
}

/**
 * BullMQ throws an unhandled error if it is closed while still connecting, so a
 * very early shutdown would crash. Call this first. If Redis is unreachable, it
 * gives up after 2 seconds, because then the connection never becomes ready.
 */
export async function settleBeforeClose(target: { waitUntilReady(): Promise<unknown> }): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    target.waitUntilReady().catch(() => undefined),
    new Promise((resolve) => (timer = setTimeout(resolve, 2_000))),
  ]);
  clearTimeout(timer);
}

/**
 * Starts dispatch without waiting for it. The API only ever adds jobs here; the
 * worker process does the work.
 */
@Injectable()
export class DispatchQueue implements OnModuleDestroy {
  private readonly logger = new Logger(DispatchQueue.name);

  constructor(@InjectQueue(DISPATCH_QUEUE) private readonly queue: Queue<DispatchJobData>) {}

  /** Runs before Nest closes the queue in onApplicationShutdown. */
  onModuleDestroy(): Promise<void> {
    return settleBeforeClose(this.queue);
  }

  /**
   * Each order has at most one job, because the order ID is the job ID. Adding
   * it again while it exists does nothing.
   */
  async add(orderId: string): Promise<void> {
    await this.queue.add(
      'dispatch-order',
      { orderId },
      {
        jobId: orderId,
        // For unexpected errors, such as a short database outage.
        attempts: 5,
        backoff: { type: 'fixed', delay: 2_000 },
        // A finished job must not block a later one with the same ID.
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  /**
   * Call after the transaction commits. It does not delay or fail the HTTP
   * request: if Redis is down, the worker's sweep finds the order later.
   */
  start(orderId: string): void {
    this.add(orderId).catch((error: Error) =>
      this.logger.error(`Order ${orderId}: could not queue dispatch: ${error.message}`),
    );
  }

  /** Runs a waiting job now instead of when its offer would have expired. */
  wake(orderId: string): void {
    const promote = async () => {
      await this.add(orderId);
      const job = await this.queue.getJob(orderId);
      if (await job?.isDelayed()) await job?.promote();
    };
    // If this fails, the job still runs at its original time.
    promote().catch((error: Error) =>
      this.logger.warn(`Order ${orderId}: could not wake dispatch: ${error.message}`),
    );
  }
}

@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [Env],
      useFactory: (env: Env) => ({
        connection: {
          url: env.REDIS_URL,
          family: 0, // IPv4 and IPv6, as in RedisService
          maxRetriesPerRequest: null, // required by BullMQ workers
        },
      }),
    }),
    BullModule.registerQueue({ name: DISPATCH_QUEUE }),
  ],
  providers: [DispatchQueue],
  exports: [DispatchQueue],
})
export class DispatchQueueModule {}
