import { Injectable } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import type { AuthUser } from '../auth/auth.types';
import { RiderLocationService } from '../locations/rider-location.service';
import { assertVisible, ORDER_INCLUDE } from '../orders/order.mapper';
import { PrismaService } from '../prisma/prisma.service';
import { HEARTBEAT_MS, isFinished, OrderStream, type TrackingSource } from './order-stream';
import { TrackingHub } from './tracking.hub';

@Injectable()
export class TrackingService {
  /** A field, not a constant, so tests do not have to wait 15 seconds. */
  heartbeatMs = HEARTBEAT_MS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: RiderLocationService,
    private readonly hub: TrackingHub,
  ) {}

  /** Checks access, then keeps the response open until the order is finished. */
  async open(
    user: AuthUser,
    orderId: string,
    lastEventId: string | undefined,
    response: ServerResponse,
  ): Promise<void> {
    const loadOrder = async () =>
      assertVisible(
        user,
        await this.prisma.order.findUnique({
          where: { id: orderId },
          include: { ...ORDER_INCLUDE, restaurant: true },
        }),
      );
    const source: TrackingSource = {
      loadOrder,
      eventsAfter: (id) =>
        this.prisma.orderEvent.findMany({
          where: { orderId, id: { gt: id }, type: { in: ['STATUS_CHANGED', 'RIDER_ASSIGNED'] } },
          orderBy: { id: 'asc' },
        }),
      lastEventId: async () =>
        (await this.prisma.orderEvent.aggregate({ where: { orderId }, _max: { id: true } }))._max
          .id ?? 0n,
      position: (riderId) => this.locations.getPosition(riderId),
    };

    const order = await loadOrder(); // fails with 404 before anything is sent
    const resumeFrom = /^\d{1,18}$/.test(lastEventId ?? '') ? BigInt(lastEventId as string) : null;

    if (
      resumeFrom !== null &&
      isFinished(order.status) &&
      (await source.eventsAfter(resumeFrom)).length === 0
    ) {
      // 204 is how SSE tells a browser to stop reconnecting.
      response.writeHead(204).end();
      return;
    }
    await new OrderStream(response, this.hub, source, this.heartbeatMs).start(order, resumeFrom);
  }
}
