import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { Env } from '../config/env';

/** Gets the message, or null when messages may have been missed. */
export type Listener = (message: string | null) => void;

const SUBSCRIBE_TIMEOUT_MS = 2_000;

/**
 * Shares one Redis subscriber connection between all streams of this process.
 * It subscribes to a channel for the first listener and unsubscribes after the
 * last, so memory only grows with the number of open streams.
 */
@Injectable()
export class TrackingHub implements OnModuleDestroy {
  private readonly logger = new Logger(TrackingHub.name);
  // A connection in subscriber mode cannot run other commands.
  private readonly redis: Redis;
  private readonly channels = new Map<string, { ready: Promise<unknown>; listeners: Set<Listener> }>();
  /** Closes each open stream. */
  readonly streams = new Set<() => void>();

  constructor(env: Env) {
    this.redis = new Redis(env.REDIS_URL, { family: 0, maxRetriesPerRequest: null });
    this.redis.on('message', (channel: string, message: string) =>
      this.channels.get(channel)?.listeners.forEach((listener) => listener(message)),
    );

    let outage = false;
    this.redis.on('error', (error: Error) => {
      if (!outage) this.logger.error(`Subscriber connection error: ${error.message}`);
      outage = true;
    });
    this.redis.on('ready', () => {
      // ioredis subscribes again by itself, but messages sent meanwhile are gone.
      if (outage) {
        for (const { listeners } of this.channels.values()) listeners.forEach((l) => l(null));
      }
      outage = false;
    });
  }

  get channelCount(): number {
    return this.channels.size;
  }

  /** Resolves once messages will arrive. Returns the function that stops them. */
  async subscribe(name: string, listener: Listener): Promise<() => void> {
    let channel = this.channels.get(name);
    if (!channel) {
      channel = { ready: this.redis.subscribe(name).catch(() => undefined), listeners: new Set() };
      this.channels.set(name, channel);
    }
    const { ready, listeners } = channel;
    listeners.add(listener);

    // If Redis is down, start anyway: status changes still arrive with heartbeats.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      ready,
      new Promise((resolve) => (timer = setTimeout(resolve, SUBSCRIBE_TIMEOUT_MS))),
    ]);
    clearTimeout(timer);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.channels.get(name) === channel) {
        this.channels.delete(name);
        this.redis.unsubscribe(name).catch(() => undefined);
      }
    };
  }

  /** Ends open streams first; otherwise they would keep the server from stopping. */
  onModuleDestroy(): void {
    this.streams.forEach((close) => close());
    this.redis.disconnect();
  }
}
