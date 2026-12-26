import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import { DispatchQueue } from '../dispatch/dispatch.queue';
import type { OfferStatus, OrderStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TrackingPublisher } from '../tracking/tracking.publisher';
import type { OfferAnswerDto, OfferDto } from './offers.dto';
import { releaseSlot } from './rider-slots';

interface LockedOffer {
  orderId: string;
  orderStatus: OrderStatus;
  status: OfferStatus;
  expired: boolean;
}

@Injectable()
export class OffersService {
  private readonly logger = new Logger(OffersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatchQueue: DispatchQueue,
    private readonly tracking: TrackingPublisher,
  ) {}

  /** Offers the rider can still accept. */
  async list(riderId: string): Promise<OfferDto[]> {
    return this.prisma.$queryRaw<OfferDto[]>`
      SELECT id AS offer_id, order_id FROM delivery_offers
      WHERE rider_id = ${riderId}::uuid AND status = 'PENDING' AND expires_at > clock_timestamp()
      ORDER BY created_at`;
  }

  /** All checks and the assignment happen in one transaction, behind row locks. */
  async accept(riderId: string, offerId: string): Promise<OfferAnswerDto> {
    const answer = await this.assign(riderId, offerId);
    this.tracking.orderChanged(answer.order_id);
    return answer;
  }

  private assign(riderId: string, offerId: string): Promise<OfferAnswerDto> {
    return this.prisma.$transaction(async (tx) => {
      const offer = await this.lock(tx, riderId, offerId);
      const { orderId } = offer;
      const answer = { offer_id: offerId, order_id: orderId, rider_id: riderId } as const;

      // A repeated request, for example after a lost response.
      if (offer.status === 'ACCEPTED') return { ...answer, status: 'ACCEPTED' };
      if (offer.status === 'EXPIRED' || (offer.status === 'PENDING' && offer.expired)) {
        throw conflict('OFFER_EXPIRED', 'This offer has expired');
      }
      if (offer.status !== 'PENDING' || offer.orderStatus !== 'READY') {
        throw conflict('OFFER_UNAVAILABLE', 'This offer is no longer available');
      }
      const assigned = await tx.assignment.count({
        where: { orderId, status: { not: 'CANCELLED' } },
      });
      if (assigned > 0) throw conflict('ORDER_ALREADY_ASSIGNED', 'This order already has a rider');

      // The offer already holds one of the rider's slots, so there is room and
      // current_load does not change. Checked anyway, in case of a bug.
      const [rider] = await tx.$queryRaw<{ full: boolean }[]>`
        SELECT (SELECT count(*) FROM assignments a
                WHERE a.rider_id = r.id AND a.status = 'ACTIVE') >= r.capacity AS full
        FROM riders r WHERE r.id = ${riderId}::uuid`;
      if (rider.full) throw conflict('RIDER_AT_CAPACITY', 'You cannot carry more orders');

      await tx.deliveryOffer.update({
        where: { id: offerId },
        data: { status: 'ACCEPTED', respondedAt: new Date() },
      });
      await tx.assignment.create({ data: { orderId, riderId, offerId } });
      await tx.orderEvent.create({
        data: { orderId, type: 'RIDER_ASSIGNED', actorId: riderId, data: { rider_id: riderId } },
      });
      this.logger.log(`Order ${orderId}: accepted by rider ${riderId}`);
      return { ...answer, status: 'ACCEPTED' };
    });
  }

  async reject(riderId: string, offerId: string): Promise<OfferAnswerDto> {
    const answer = await this.prisma.$transaction(async (tx): Promise<OfferAnswerDto> => {
      const offer = await this.lock(tx, riderId, offerId);
      const { orderId } = offer;
      if (offer.status === 'PENDING') {
        await tx.deliveryOffer.update({
          where: { id: offerId },
          data: { status: 'REJECTED', respondedAt: new Date() },
        });
        await releaseSlot(tx, riderId);
        await tx.orderEvent.create({
          data: {
            orderId,
            type: 'OFFER_REJECTED',
            actorId: riderId,
            data: { offer_id: offerId, rider_id: riderId },
          },
        });
        this.logger.log(`Order ${orderId}: rejected by rider ${riderId}`);
      } else if (offer.status !== 'REJECTED') {
        throw conflict('OFFER_UNAVAILABLE', 'This offer is no longer available');
      }
      return { offer_id: offerId, order_id: orderId, rider_id: riderId, status: 'REJECTED' };
    });
    // After the commit: let the worker ask the next rider now.
    this.dispatchQueue.wake(answer.order_id);
    return answer;
  }

  /** Locks the order, then reads the offer. Another rider's offer looks like a missing one. */
  private async lock(
    tx: Prisma.TransactionClient,
    riderId: string,
    offerId: string,
  ): Promise<LockedOffer> {
    // The lock is on the order, the same row that dispatch, status changes and
    // payments lock. Whoever gets it first finishes before the next one looks.
    await tx.$queryRaw`
      SELECT o.id FROM orders o JOIN delivery_offers d ON d.order_id = o.id
      WHERE d.id = ${offerId}::uuid AND d.rider_id = ${riderId}::uuid
      FOR UPDATE OF o`;
    // Read again: only now is the state final. clock_timestamp() is the time
    // after any wait, so waiting for the lock cannot rescue a late accept.
    const [offer] = await tx.$queryRaw<LockedOffer[]>`
      SELECT d.order_id AS "orderId", o.status::text AS "orderStatus", d.status::text AS status,
             d.expires_at <= clock_timestamp() AS expired
      FROM delivery_offers d JOIN orders o ON o.id = d.order_id
      WHERE d.id = ${offerId}::uuid AND d.rider_id = ${riderId}::uuid`;
    if (!offer) throw new AppException(HttpStatus.NOT_FOUND, 'OFFER_NOT_FOUND', 'Offer not found');
    return offer;
  }
}

function conflict(code: string, message: string): AppException {
  return new AppException(HttpStatus.CONFLICT, code, message);
}
