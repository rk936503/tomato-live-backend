import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import type { OrderStatus } from '../generated/prisma/client';
import { RiderLocationService } from '../locations/rider-location.service';
import { ORDER_INCLUDE, riderIdOf } from '../orders/order.mapper';
import { PrismaService } from '../prisma/prisma.service';
import { distanceMeters, etaSeconds } from '../tracking/eta';
import { analyseDelay, type Delay } from './delay';

/** What each status means for a customer. The LLM and the fallback both use it. */
const MEANING: Record<OrderStatus, string> = {
  PLACED: 'The order was placed and is waiting for the restaurant to accept it.',
  ACCEPTED: 'The restaurant accepted the order and is preparing the food.',
  READY: 'The food is ready at the restaurant.',
  PICKED_UP: 'The rider picked up the food and is on the way to the customer.',
  DELIVERED: 'The order was delivered.',
  CANCELLED: 'The order was cancelled.',
};

/**
 * The only way AI support can read data. Every method needs the customer's ID,
 * which comes from the token, and finds nothing for somebody else's order.
 *
 * Results use whole minutes instead of clock times, so that nobody has to
 * convert time zones, and leave out names, addresses and IDs, because these
 * results are sent to an outside company.
 */
@Injectable()
export class SupportTools {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: RiderLocationService,
  ) {}

  async getOrderStatus(orderId: string, customerId: string) {
    const order = await this.load(orderId, customerId);
    // Included here because models like to mention it without asking for it.
    const { is_late, minutes_late } = analyseDelay(order, new Date());
    return {
      status: order.status,
      meaning: MEANING[order.status],
      payment_status: order.payment?.status ?? 'PENDING',
      rider_assigned: riderIdOf(order) !== null,
      placed_minutes_ago: minutesAgo(order.createdAt),
      is_late,
      minutes_late,
    };
  }

  async getRiderLocation(orderId: string, customerId: string) {
    const order = await this.load(orderId, customerId);
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
      return { available: false as const, why: 'The order is finished.' };
    }
    const riderId = riderIdOf(order);
    if (!riderId) return { available: false as const, why: 'No rider is assigned yet.' };
    const position = await this.locations.getPosition(riderId);
    if (!position) {
      return { available: false as const, why: 'The rider is not sending a location right now.' };
    }
    const dropoff = { lat: order.dropoffLat, lng: order.dropoffLng };
    const route = { status: order.status, restaurant: order.restaurant, dropoff };
    return {
      available: true as const,
      distance_to_customer_km: Number((distanceMeters(position, dropoff) / 1000).toFixed(1)),
      eta_minutes: Math.max(1, Math.round(etaSeconds(position, route) / 60)),
      eta_note: 'Estimate from distance and average speed. It does not know the traffic.',
      position: { lat: position.lat, lng: position.lng }, // removed before it goes to the LLM
    };
  }

  async getOrderTimeline(orderId: string, customerId: string) {
    await this.load(orderId, customerId);
    const events = await this.prisma.orderEvent.findMany({
      where: {
        orderId,
        type: { in: ['ORDER_PLACED', 'PAYMENT_SUCCEEDED', 'STATUS_CHANGED', 'RIDER_ASSIGNED'] },
      },
      orderBy: { id: 'asc' },
    });
    return {
      events: events.map((event) => ({
        event: event.type === 'STATUS_CHANGED' ? (event.data as { to: string }).to : event.type,
        minutes_ago: minutesAgo(event.createdAt),
      })),
    };
  }

  async calculateOrderDelay(orderId: string, customerId: string): Promise<Pick<Delay, 'is_late' | 'minutes_late'>> {
    const { is_late, minutes_late } = await this.classifyDelayReason(orderId, customerId);
    return { is_late, minutes_late };
  }

  async classifyDelayReason(orderId: string, customerId: string): Promise<Delay> {
    return analyseDelay(await this.load(orderId, customerId), new Date());
  }

  private async load(orderId: string, customerId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId },
      include: { ...ORDER_INCLUDE, restaurant: true },
    });
    if (!order) {
      throw new AppException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'Order not found');
    }
    return order;
  }
}

const minutesAgo = (time: Date) => Math.floor((Date.now() - time.getTime()) / 60_000);
