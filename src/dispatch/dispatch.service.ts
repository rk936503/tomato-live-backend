import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Env } from '../config/env';
import type { Prisma } from '../generated/prisma/client';
import { NearbyRider, RiderLocationService } from '../locations/rider-location.service';
import { PrismaService } from '../prisma/prisma.service';
import { releaseSlot } from '../riders/rider-slots';

export const OFFER_SECONDS = 30;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const STALLED_AFTER_MS = 15 * MINUTE;
export const GIVE_UP_AFTER_MS = 24 * 60 * MINUTE;

/** How long to wait before looking for a rider again, given the time since READY. */
export function retryDelay(waitedMs: number): number {
  if (waitedMs < 10 * SECOND) return 1 * SECOND;
  if (waitedMs < 10 * MINUTE) return 5 * SECOND;
  if (waitedMs < 60 * MINUTE) return 30 * SECOND;
  return 5 * MINUTE;
}

/**
 * Finds a rider for one order.
 *
 * Lock order is always: order row, then one rider row. Every transaction that
 * touches both follows it, so they cannot deadlock.
 */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: RiderLocationService,
    private readonly env: Env,
  ) {}

  /**
   * Looks at the order's current state and does the next step, if any. It can
   * run at any time, any number of times, on any number of workers.
   * Returns the milliseconds until it should run again, or null when finished.
   */
  async run(orderId: string): Promise<number | null> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { status: true, readyAt: true, restaurant: { select: { lat: true, lng: true } } },
    });
    if (order?.status !== 'READY' || !order.readyAt) return null;
    const waitedMs = Date.now() - order.readyAt.getTime();
    if (waitedMs > GIVE_UP_AFTER_MS) return null;

    await this.expireOverdueOffer(orderId);
    const nearby = await this.locations.findNearest(order.restaurant, this.env.DISPATCH_RADIUS_KM);
    return this.offerToNext(orderId, nearby, waitedMs);
  }

  /** A separate transaction, so that no transaction ever holds two rider locks. */
  private async expireOverdueOffer(orderId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      // clock_timestamp() is the real time now. now() would be the time the
      // transaction began, which can be earlier if it waited for the lock.
      const [expired] = await tx.$queryRaw<{ id: string; riderId: string }[]>`
        UPDATE delivery_offers
        SET status = 'EXPIRED', responded_at = clock_timestamp()
        WHERE order_id = ${orderId}::uuid AND status = 'PENDING'
          AND expires_at <= clock_timestamp()
        RETURNING id, rider_id AS "riderId"`;
      if (!expired) return;
      await releaseSlot(tx, expired.riderId);
      await tx.orderEvent.create({
        data: {
          orderId,
          type: 'OFFER_EXPIRED',
          data: { offer_id: expired.id, rider_id: expired.riderId },
        },
      });
      this.logger.log(`Order ${orderId}: offer to rider ${expired.riderId} expired`);
    });
  }

  private offerToNext(
    orderId: string,
    nearby: NearbyRider[],
    waitedMs: number,
  ): Promise<number | null> {
    return this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (order?.status !== 'READY') return null;
      const assigned = await tx.assignment.count({
        where: { orderId, status: { not: 'CANCELLED' } },
      });
      if (assigned > 0) return null;

      const [pending] = await tx.$queryRaw<{ remainingMs: number }[]>`
        SELECT GREATEST(0, EXTRACT(EPOCH FROM expires_at - clock_timestamp()) * 1000)::int
          AS "remainingMs"
        FROM delivery_offers WHERE order_id = ${orderId}::uuid AND status = 'PENDING'`;
      if (pending) return pending.remainingMs + 50;

      const rider = await this.reserveNearest(tx, orderId, order.round, nearby);
      if (!rider) return this.noRider(tx, orderId, order.round, nearby.length, waitedMs);

      const offerId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO delivery_offers (id, order_id, rider_id, round, distance_meters, expires_at)
        VALUES (${offerId}::uuid, ${orderId}::uuid, ${rider.id}::uuid, ${order.round},
                ${rider.distanceMeters}, clock_timestamp() + make_interval(secs => ${OFFER_SECONDS}))`;
      await tx.orderEvent.create({
        data: {
          orderId,
          type: 'OFFER_CREATED',
          data: { offer_id: offerId, rider_id: rider.id, distance_meters: rider.distanceMeters },
        },
      });
      this.logger.log(
        `Order ${orderId}: offered to rider ${rider.id}, ${rider.distanceMeters} m away ` +
          `(round ${order.round}, ${nearby.length} online nearby)`,
      );
      return OFFER_SECONDS * SECOND + 50;
    });
  }

  /**
   * Picks the nearest rider with a free slot and takes that slot.
   *
   * SKIP LOCKED: if another transaction is changing a rider right now, move on
   * to the next one instead of waiting. NO KEY UPDATE: the location history's
   * foreign key check does not count as such a change.
   */
  private async reserveNearest(
    tx: Prisma.TransactionClient,
    orderId: string,
    round: number,
    nearby: NearbyRider[],
  ): Promise<NearbyRider | null> {
    const [rider] = await tx.$queryRaw<NearbyRider[]>`
      SELECT r.id, c.distance AS "distanceMeters"
      FROM unnest(${nearby.map((n) => n.id)}::uuid[], ${nearby.map((n) => n.distanceMeters)}::int[])
        WITH ORDINALITY AS c(id, distance, position)
      JOIN riders r ON r.id = c.id
      WHERE r.current_load < r.capacity
        AND NOT EXISTS (
          SELECT 1 FROM delivery_offers o
          WHERE o.order_id = ${orderId}::uuid AND o.rider_id = r.id
            AND (o.status = 'REJECTED' OR o.round = ${round})
        )
      ORDER BY c.position
      LIMIT 1
      FOR NO KEY UPDATE OF r SKIP LOCKED`;
    if (!rider) return null;
    await tx.rider.update({ where: { id: rider.id }, data: { currentLoad: { increment: 1 } } });
    return rider;
  }

  private async noRider(
    tx: Prisma.TransactionClient,
    orderId: string,
    round: number,
    online: number,
    waitedMs: number,
  ): Promise<number> {
    const timedOut = await tx.deliveryOffer.count({ where: { orderId, round, status: 'EXPIRED' } });
    if (timedOut > 0) {
      // Everyone available was asked. Start a new round, which may ask riders
      // who did not answer again. Riders who said no are never asked again.
      await tx.order.update({ where: { id: orderId }, data: { dispatchRound: { increment: 1 } } });
    }
    if (waitedMs > STALLED_AFTER_MS) await this.markStalled(tx, orderId);
    const delay = retryDelay(waitedMs);
    this.logger.log(
      `Order ${orderId}: no free rider (${online} online nearby), retrying in ${delay / SECOND} s`,
    );
    return delay;
  }

  private async markStalled(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const type = 'DISPATCH_STALLED';
    if ((await tx.orderEvent.count({ where: { orderId, type } })) > 0) return;
    await tx.orderEvent.create({ data: { orderId, type } });
    this.logger.warn(`Order ${orderId}: still no rider after 15 minutes, needs attention`);
  }

  /** READY orders that have neither a rider nor a running offer. */
  async findWaitingOrders(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM orders o
      WHERE o.status = 'READY'
        AND o.ready_at > clock_timestamp() - make_interval(secs => ${GIVE_UP_AFTER_MS / SECOND})
        AND NOT EXISTS (
          SELECT 1 FROM assignments a WHERE a.order_id = o.id AND a.status <> 'CANCELLED')
        AND NOT EXISTS (
          SELECT 1 FROM delivery_offers d
          WHERE d.order_id = o.id AND d.status = 'PENDING' AND d.expires_at > clock_timestamp())
      ORDER BY o.ready_at
      LIMIT 500`;
    return rows.map((row) => row.id);
  }
}

async function lockOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<{ status: string; round: number } | undefined> {
  const [order] = await tx.$queryRaw<{ status: string; round: number }[]>`
    SELECT status::text, dispatch_round AS round FROM orders
    WHERE id = ${orderId}::uuid FOR UPDATE`;
  return order;
}
