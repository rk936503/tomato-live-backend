import { Injectable, Logger, Module } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

export const orderChannel = (orderId: string) => `track:order:${orderId}`;
export const riderChannel = (riderId: string) => `track:rider:${riderId}`;

/**
 * Tells every API process that an order changed. The message has no content:
 * streams read what happened from order_events, so a lost or repeated message
 * can never show a customer something wrong.
 */
@Injectable()
export class TrackingPublisher {
  private readonly logger = new Logger(TrackingPublisher.name);

  constructor(private readonly redis: RedisService) {}

  /** Call after the transaction commits. Never delays or fails the request. */
  orderChanged(orderId: string): void {
    this.redis.client.publish(orderChannel(orderId), 'changed').catch((error: Error) =>
      // Streams also look for new events on every heartbeat.
      this.logger.warn(`Order ${orderId}: could not publish change: ${error.message}`),
    );
  }
}

@Module({ providers: [TrackingPublisher], exports: [TrackingPublisher] })
export class TrackingPublisherModule {}
