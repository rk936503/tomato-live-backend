import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  OnModuleDestroy,
} from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import {
  DISPATCH_QUEUE,
  type DispatchJobData,
  DispatchQueue,
  settleBeforeClose,
} from './dispatch.queue';
import { DispatchService } from './dispatch.service';

export const SWEEP_INTERVAL_MS = 10_000;

/** Runs in the worker process only. */
@Processor(DISPATCH_QUEUE, { concurrency: 10 })
export class DispatchProcessor
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger = new Logger(DispatchProcessor.name);
  private sweepTimer?: NodeJS.Timeout;
  private connectionLost = false;

  constructor(
    private readonly dispatch: DispatchService,
    private readonly queue: DispatchQueue,
  ) {
    super();
  }

  async process(job: Job<DispatchJobData>, token?: string): Promise<void> {
    const waitMs = await this.dispatch.run(job.data.orderId);
    if (waitMs === null) return;
    // Put the same job back with a delay. This is how offers expire and how an
    // order without riders is retried. DelayedError tells BullMQ it was moved.
    await job.moveToDelayed(Date.now() + waitMs, token);
    throw new DelayedError();
  }

  onApplicationBootstrap(): void {
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
  }

  onModuleDestroy(): Promise<void> {
    return settleBeforeClose(this.worker);
  }

  onApplicationShutdown(): void {
    clearInterval(this.sweepTimer);
  }

  /**
   * Safety net: PostgreSQL knows which orders wait for a rider, so a job lost
   * between the commit and Redis, or by Redis itself, is created again here.
   */
  private async sweep(): Promise<void> {
    try {
      for (const orderId of await this.dispatch.findWaitingOrders()) await this.queue.add(orderId);
    } catch (error) {
      this.logger.warn(`Sweep failed: ${(error as Error).message}`);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<DispatchJobData> | undefined, error: Error): void {
    this.logger.error(`Order ${job?.data.orderId}: dispatch attempt failed: ${error.message}`);
  }

  // Without a listener, a lost Redis connection would crash the process.
  @OnWorkerEvent('error')
  onError(error: Error): void {
    if (!this.connectionLost) this.logger.error(`Queue connection error: ${error.message}`);
    this.connectionLost = true;
  }

  @OnWorkerEvent('active')
  onActive(): void {
    this.connectionLost = false;
  }
}
