import { HttpStatus } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AppException } from '../common/app.exception';
import type { Prisma } from '../generated/prisma/client';
import type { OrderDto } from './orders.dto';

/** Everything needed to show an order or check who may see it. */
export const ORDER_INCLUDE = {
  items: true,
  payment: true,
  // The unique index guarantees at most one of these.
  assignments: { where: { status: { not: 'CANCELLED' } } },
} satisfies Prisma.OrderInclude;

export type FullOrder = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

export function riderIdOf(order: FullOrder): string | null {
  return order.assignments[0]?.riderId ?? null;
}

/**
 * Returns the order if this user takes part in it. Everyone else gets the same
 * 404 as for an order that does not exist, so nothing is revealed.
 */
export function assertVisible<T extends FullOrder>(user: AuthUser, order: T | null): T {
  const allowed =
    order !== null &&
    (user.role === 'ADMIN' ||
      [order.customerId, order.restaurantId, riderIdOf(order)].includes(user.id));
  if (!allowed) throw new AppException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'Order not found');
  return order;
}

export function toOrderDto(order: FullOrder): OrderDto {
  return {
    id: order.id,
    status: order.status,
    total: order.total,
    payment_status: order.payment?.status ?? 'PENDING',
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    rider_id: riderIdOf(order),
    items: order.items.map((item) => ({
      menu_item_id: item.menuItemId,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unitPrice,
    })),
    dropoff: { lat: order.dropoffLat, lng: order.dropoffLng, address: order.dropoffAddress },
    created_at: order.createdAt.toISOString(),
    accepted_at: order.acceptedAt?.toISOString() ?? null,
    ready_at: order.readyAt?.toISOString() ?? null,
    picked_up_at: order.pickedUpAt?.toISOString() ?? null,
    delivered_at: order.deliveredAt?.toISOString() ?? null,
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
  };
}
