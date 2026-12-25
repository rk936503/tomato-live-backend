import { createHash } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AppException } from '../common/app.exception';
import { DispatchQueue } from '../dispatch/dispatch.queue';
import { type OrderStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { releaseSlot } from '../riders/rider-slots';
import { restaurantNotFound } from '../restaurants/restaurants.service';
import type { OrderRequest } from './create-order.pipe';
import { decide } from './order-state-machine';
import { FullOrder, ORDER_INCLUDE, riderIdOf, toOrderDto } from './order.mapper';
import type { OrderDto } from './orders.dto';

/** ₹10,00,000 in paise. Keeps every total far inside the integer column. */
const MAX_TOTAL = 100_000_000;

interface OrderLine {
  menuItemId: string | null;
  name: string;
  unitPrice: number;
  quantity: number;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatchQueue: DispatchQueue,
  ) {}

  // ---------------------------------------------------------------- create

  /**
   * The same customer, key and body always produce one order. `replayed` is
   * true when the answer comes from an earlier request.
   */
  async create(
    customerId: string,
    key: string,
    request: OrderRequest,
  ): Promise<{ order: OrderDto; replayed: boolean }> {
    const requestHash = hashRequest(request);
    const earlier = await this.findReplay(customerId, key, requestHash);
    if (earlier) return { order: earlier, replayed: true };

    try {
      const order = await this.prisma.$transaction((tx) =>
        this.insertOrder(tx, customerId, key, requestHash, request),
      );
      this.logger.log(`Order ${order.id} placed, total ${order.total} paise`);
      return { order, replayed: false };
    } catch (error) {
      // Another request with this key committed first. The unique index made
      // our transaction fail and undid our order, so return the winner's.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.findReplay(customerId, key, requestHash);
        if (winner) return { order: winner, replayed: true };
      }
      throw error;
    }
  }

  private async findReplay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<OrderDto | null> {
    const record = await this.prisma.idempotencyRecord.findUnique({
      where: { userId_key: { userId, key } },
    });
    if (!record) return null;
    if (record.requestHash !== requestHash) {
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request',
      );
    }
    return record.response as unknown as OrderDto;
  }

  private async insertOrder(
    tx: Prisma.TransactionClient,
    customerId: string,
    key: string,
    requestHash: string,
    request: OrderRequest,
  ): Promise<OrderDto> {
    const customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!customer) {
      throw new AppException(HttpStatus.NOT_FOUND, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    }
    const restaurant = await tx.restaurant.findUnique({ where: { id: request.restaurant_id } });
    if (!restaurant) throw restaurantNotFound();

    const lat = request.dropoff?.lat ?? customer.defaultLat;
    const lng = request.dropoff?.lng ?? customer.defaultLng;
    if (lat === null || lng === null) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'DROPOFF_REQUIRED',
        'Give a dropoff: this customer has no default location',
      );
    }

    const lines = await this.priceItems(tx, restaurant.id, request);
    const total = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
    if (total > MAX_TOTAL) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'ORDER_TOO_LARGE', 'The order total is too large');
    }

    const order = toOrderDto(
      await tx.order.create({
        data: {
          customerId,
          restaurantId: restaurant.id,
          total,
          dropoffLat: lat,
          dropoffLng: lng,
          dropoffAddress: request.dropoff?.address,
          items: { create: lines },
          payment: { create: { amount: total } },
          events: { create: { type: 'ORDER_PLACED', actorId: customerId } },
        },
        include: ORDER_INCLUDE,
      }),
    );
    // In the same transaction, so an order and its key exist together or not at all.
    await tx.idempotencyRecord.create({
      data: {
        userId: customerId,
        key,
        requestHash,
        response: order as unknown as Prisma.InputJsonObject,
      },
    });
    return order;
  }

  /** Menu items are priced from the database, whatever the client sent. */
  private async priceItems(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    request: OrderRequest,
  ): Promise<OrderLine[]> {
    const ids = request.items.flatMap((item) => item.menu_item_id ?? []);
    const menu = new Map(
      (
        await tx.menuItem.findMany({ where: { id: { in: ids }, restaurantId, available: true } })
      ).map((item) => [item.id, item]),
    );

    return request.items.map((item) => {
      if (item.menu_item_id !== undefined) {
        const found = menu.get(item.menu_item_id);
        if (!found) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'MENU_ITEM_UNAVAILABLE',
            `Menu item ${item.menu_item_id} is not available at this restaurant`,
          );
        }
        return {
          menuItemId: found.id,
          name: found.name,
          unitPrice: found.price,
          quantity: item.quantity,
        };
      }
      // Only the evaluation format can get here; validation guarantees both fields.
      const { name, price } = item as { name: string; price: number };
      return { menuItemId: null, name, unitPrice: price, quantity: item.quantity };
    });
  }

  // ------------------------------------------------------------------ read

  async get(user: AuthUser, orderId: string): Promise<OrderDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: ORDER_INCLUDE,
    });
    return toOrderDto(assertVisible(user, order));
  }

  // ---------------------------------------------------------------- status

  async changeStatus(user: AuthUser, orderId: string, to: OrderStatus): Promise<OrderDto> {
    const order = await this.applyStatus(user, orderId, to);
    // After the commit, so the worker can see the new status. A repeated READY
    // adds nothing: the job already exists, or dispatch finds nothing to do.
    if (order.status === 'READY') this.dispatchQueue.start(orderId);
    return order;
  }

  private applyStatus(user: AuthUser, orderId: string, to: OrderStatus): Promise<OrderDto> {
    return this.prisma.$transaction(async (tx) => {
      // Lock the row. Requests for the same order now run one at a time, so the
      // checks below cannot be invalidated by another request.
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = assertVisible(
        user,
        await tx.order.findUnique({ where: { id: orderId }, include: ORDER_INCLUDE }),
      );

      switch (decide(order.status, to, user.role)) {
        case 'unchanged':
          return toOrderDto(order);
        case 'forbidden':
          throw new AppException(
            HttpStatus.FORBIDDEN,
            'FORBIDDEN',
            `Your role cannot set an order to ${to}`,
          );
        case 'illegal':
          throw new AppException(
            HttpStatus.CONFLICT,
            'ILLEGAL_TRANSITION',
            `A ${user.role} cannot change an order from ${order.status} to ${to}`,
          );
        case 'move':
          break;
      }
      if (to === 'ACCEPTED' && order.payment?.status !== 'PAID') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'PAYMENT_REQUIRED',
          'The order must be paid before it can be accepted',
        );
      }
      if (to === 'PICKED_UP' && !riderIdOf(order)) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'NO_RIDER_ASSIGNED',
          'No rider is assigned to this order',
        );
      }

      if (to === 'DELIVERED') await this.endAssignment(tx, orderId, 'COMPLETED');
      if (to === 'CANCELLED') await this.undoDispatchAndPayment(tx, orderId, user.id);

      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          status: to,
          ...statusTimestamp(to),
          events: {
            create: {
              type: 'STATUS_CHANGED',
              actorId: user.id,
              data: { from: order.status, to },
            },
          },
        },
        include: ORDER_INCLUDE,
      });
      this.logger.log(`Order ${orderId}: ${order.status} -> ${to} by ${user.role} ${user.id}`);
      return toOrderDto(updated);
    });
  }

  /** Ends the active assignment, if any, and gives the rider that slot back. */
  private async endAssignment(
    tx: Prisma.TransactionClient,
    orderId: string,
    status: 'COMPLETED' | 'CANCELLED',
  ): Promise<void> {
    const ended = await tx.assignment.updateManyAndReturn({
      where: { orderId, status: 'ACTIVE' },
      data: { status, endedAt: new Date() },
    });
    for (const { riderId } of ended) await releaseSlot(tx, riderId);
  }

  private async undoDispatchAndPayment(
    tx: Prisma.TransactionClient,
    orderId: string,
    actorId: string,
  ): Promise<void> {
    await this.endAssignment(tx, orderId, 'CANCELLED');

    const withdrawn = await tx.deliveryOffer.updateManyAndReturn({
      where: { orderId, status: 'PENDING' },
      data: { status: 'WITHDRAWN', respondedAt: new Date() },
    });
    for (const { id, riderId } of withdrawn) {
      await releaseSlot(tx, riderId);
      await tx.orderEvent.create({
        data: { orderId, type: 'OFFER_WITHDRAWN', actorId, data: { offer_id: id, rider_id: riderId } },
      });
    }

    await tx.payment.updateMany({
      where: { orderId, status: 'PAID' },
      data: { status: 'REFUND_PENDING' },
    });
  }
}

/**
 * Returns the order if this user takes part in it. Everyone else gets the same
 * 404 as for an order that does not exist, so nothing is revealed.
 */
function assertVisible(user: AuthUser, order: FullOrder | null): FullOrder {
  const allowed =
    order !== null &&
    (user.role === 'ADMIN' ||
      [order.customerId, order.restaurantId, riderIdOf(order)].includes(user.id));
  if (!allowed) throw new AppException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'Order not found');
  return order;
}

function statusTimestamp(status: OrderStatus): Prisma.OrderUpdateInput {
  const now = new Date();
  switch (status) {
    case 'PLACED':
      return {};
    case 'ACCEPTED':
      return { acceptedAt: now };
    case 'READY':
      return { readyAt: now };
    case 'PICKED_UP':
      return { pickedUpAt: now };
    case 'DELIVERED':
      return { deliveredAt: now };
    case 'CANCELLED':
      return { cancelledAt: now };
  }
}

/** Lists fields in a fixed order, so JSON key order does not change the hash. */
function hashRequest(request: OrderRequest): string {
  const canonical = [
    request.restaurant_id.toLowerCase(),
    request.items.map((item) => {
      const inline = item as { name?: string; price?: number };
      return item.menu_item_id !== undefined
        ? [item.menu_item_id.toLowerCase(), item.quantity]
        : [inline.name, inline.price, item.quantity];
    }),
    request.dropoff
      ? [request.dropoff.lat, request.dropoff.lng, request.dropoff.address ?? null]
      : null,
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
