import { Logger } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import type { OrderEvent, OrderStatus } from '../generated/prisma/client';
import { OFFLINE_AFTER_MS, type RiderPosition } from '../locations/rider-location.service';
import type { FullOrder } from '../orders/order.mapper';
import { riderIdOf } from '../orders/order.mapper';
import { etaSeconds } from './eta';
import type { TrackingHub } from './tracking.hub';
import { orderChannel, riderChannel } from './tracking.publisher';

export const HEARTBEAT_MS = 15_000;
/** A client this far behind is disconnected. It can reconnect and catch up. */
const MAX_BUFFERED_BYTES = 256 * 1024;

export type TrackedOrder = FullOrder & { restaurant: { lat: number; lng: number } };

/** What a stream needs from the database and Redis. */
export interface TrackingSource {
  loadOrder(): Promise<TrackedOrder>;
  /** Status changes and assignments after this event ID, oldest first. */
  eventsAfter(id: bigint): Promise<OrderEvent[]>;
  lastEventId(): Promise<bigint>;
  position(riderId: string): Promise<RiderPosition | null>;
}

type Unavailable = 'NO_RIDER_ASSIGNED' | 'RIDER_OFFLINE' | 'ORDER_FINISHED';

const MESSAGES: Record<Unavailable, string> = {
  NO_RIDER_ASSIGNED: 'No rider is assigned yet, so live tracking is not available',
  RIDER_OFFLINE: 'The rider is not sending a location right now',
  ORDER_FINISHED: 'This order is finished',
};

export const isFinished = (status: OrderStatus) => status === 'DELIVERED' || status === 'CANCELLED';

/** One open connection: turns order events and rider pings into SSE messages. */
export class OrderStream {
  private readonly logger = new Logger(OrderStream.name);
  private readonly cleanups: (() => void)[] = [];
  private closed = false;
  private order!: TrackedOrder;
  private riderId: string | null = null;
  /** ID of the last order event sent. Becomes the client's Last-Event-ID. */
  private cursor = 0n;
  private locationAt: number | null = null;
  private checking = false;
  private checkAgain = false;

  constructor(
    private readonly response: ServerResponse,
    private readonly hub: TrackingHub,
    private readonly source: TrackingSource,
    private readonly heartbeatMs: number,
  ) {}

  async start(order: TrackedOrder, lastEventId: bigint | null): Promise<void> {
    this.order = order;
    this.response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // tells proxies not to hold messages back
    });
    this.response.write('retry: 3000\n\n');

    const close = () => this.close();
    this.response.once('close', close);
    this.hub.streams.add(close);
    const heartbeat = setInterval(() => this.heartbeat(), this.heartbeatMs);
    this.cleanups.push(
      () => clearInterval(heartbeat),
      () => this.hub.streams.delete(close),
    );

    // Subscribe before reading, so that nothing can fall between the two.
    await this.follow(orderChannel(order.id), () => this.check());
    if (lastEventId === null) {
      this.cursor = await this.source.lastEventId();
    } else {
      this.cursor = lastEventId;
      await this.sendNewEvents(); // what the client missed
    }
    if (this.closed) return;
    this.order = await this.source.loadOrder();
    await this.setRider(riderIdOf(this.order));
    await this.sendSnapshot();
    if (isFinished(this.order.status)) this.finish();
    else this.check(); // changes that arrived while starting
  }

  // -------------------------------------------------------------- messages

  private async sendSnapshot(): Promise<void> {
    const position = this.riderId ? await this.source.position(this.riderId) : null;
    this.send(
      'snapshot',
      {
        status: this.order.status,
        payment_status: this.order.payment?.status ?? 'PENDING',
        rider_id: this.riderId,
        ...this.describe(position),
      },
      this.cursor,
    );
  }

  /** The position with its ETA, or an explicit reason why there is none. */
  private describe(position: RiderPosition | null): object {
    if (position && !isFinished(this.order.status)) {
      this.locationAt = position.seenAt.getTime();
      const seconds = etaSeconds(position, {
        status: this.order.status,
        restaurant: this.order.restaurant,
        dropoff: { lat: this.order.dropoffLat, lng: this.order.dropoffLng },
      });
      return {
        tracking_available: true,
        lat: position.lat,
        lng: position.lng,
        location_at: position.seenAt.toISOString(),
        eta_seconds: seconds,
        eta_at: new Date(position.seenAt.getTime() + seconds * 1000).toISOString(),
      };
    }
    this.locationAt = null;
    const reason: Unavailable = isFinished(this.order.status)
      ? 'ORDER_FINISHED'
      : this.riderId
        ? 'RIDER_OFFLINE'
        : 'NO_RIDER_ASSIGNED';
    return {
      tracking_available: false,
      reason,
      message: MESSAGES[reason],
      lat: null,
      lng: null,
      eta_seconds: null,
      eta_at: null,
    };
  }

  private sendPosition(position: RiderPosition): void {
    this.send('location', { rider_id: this.riderId, ...this.describe(position) });
  }

  private sendUnavailable(): void {
    this.send('tracking_unavailable', { rider_id: this.riderId, ...this.describe(null) });
  }

  private heartbeat(): void {
    this.send('heartbeat', { at: new Date().toISOString() });
    if (this.locationAt !== null && Date.now() - this.locationAt > OFFLINE_AFTER_MS) {
      this.sendUnavailable();
    }
    this.check(); // in case a message was lost
  }

  private send(type: string, data: object, id?: bigint): void {
    if (this.closed) return;
    // A slow client may skip positions: the next one replaces them anyway.
    if (type === 'location' && this.response.writableNeedDrain) return;
    if (this.response.writableLength > MAX_BUFFERED_BYTES) {
      this.logger.warn(`Order ${this.order.id}: closing a stream that is not being read`);
      this.response.destroy();
      return;
    }
    const body = JSON.stringify({ type, order_id: this.order.id, ...data });
    this.response.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${type}\ndata: ${body}\n\n`);
  }

  // ---------------------------------------------------------- order events

  /** Sends new events, one run at a time, so they always keep their order. */
  private check(): void {
    this.checkAgain = true;
    if (this.checking) return;
    this.checking = true;
    const run = async () => {
      while (this.checkAgain && !this.closed) {
        this.checkAgain = false;
        await this.sendNewEvents();
      }
    };
    run()
      .catch((error: Error) =>
        this.logger.warn(`Order ${this.order.id}: tracking update failed: ${error.message}`),
      )
      .finally(() => (this.checking = false));
  }

  private async sendNewEvents(): Promise<void> {
    for (const event of await this.source.eventsAfter(this.cursor)) {
      if (this.closed) return;
      this.cursor = event.id;
      const data = event.data as { to?: OrderStatus; rider_id?: string };
      const at = event.createdAt.toISOString();

      if (event.type === 'STATUS_CHANGED' && data.to) {
        this.order.status = data.to;
        this.send('status', { status: data.to, at }, event.id);
        if (isFinished(data.to)) return this.finish();
      } else if (event.type === 'RIDER_ASSIGNED' && data.rider_id) {
        await this.setRider(data.rider_id);
        this.send('rider_assigned', { rider_id: data.rider_id, at }, event.id);
      }
      // A new rider or status changes the ETA, so do not wait for the next ping.
      const position = this.riderId ? await this.source.position(this.riderId) : null;
      if (position) this.sendPosition(position);
      else if (event.type === 'RIDER_ASSIGNED') this.sendUnavailable();
    }
  }

  private async setRider(riderId: string | null): Promise<void> {
    if (!riderId || riderId === this.riderId) return;
    this.riderId = riderId;
    await this.follow(riderChannel(riderId), (message) => {
      if (message === null) return;
      const { lat, lng, at } = JSON.parse(message) as { lat: number; lng: number; at: number };
      this.sendPosition({ lat, lng, seenAt: new Date(at) });
    });
  }

  // --------------------------------------------------------------- cleanup

  private async follow(channel: string, listener: (message: string | null) => void): Promise<void> {
    const stop = await this.hub.subscribe(channel, listener);
    // The client may have left while we waited.
    if (this.closed) stop();
    else this.cleanups.push(stop);
  }

  private finish(): void {
    this.send('end', { status: this.order.status, message: MESSAGES.ORDER_FINISHED });
    this.close();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cleanups.forEach((cleanup) => cleanup());
    this.response.end();
  }
}
