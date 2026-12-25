import { OrderStatus, UserRole } from '../../src/generated/prisma/client';
import { decide } from '../../src/orders/order-state-machine';

const statuses = Object.values(OrderStatus);
const roles = Object.values(UserRole);

describe('order state machine', () => {
  it('allows exactly these moves and no others', () => {
    const allowed: string[] = [];
    for (const from of statuses)
      for (const to of statuses)
        for (const role of roles)
          if (decide(from, to, role) === 'move') allowed.push(`${role}: ${from} -> ${to}`);

    expect(allowed.sort()).toEqual(
      [
        'ADMIN: PLACED -> ACCEPTED',
        'ADMIN: ACCEPTED -> READY',
        'ADMIN: READY -> PICKED_UP',
        'ADMIN: PICKED_UP -> DELIVERED',
        'ADMIN: PLACED -> CANCELLED',
        'ADMIN: ACCEPTED -> CANCELLED',
        'ADMIN: READY -> CANCELLED',
        'RESTAURANT: PLACED -> ACCEPTED',
        'RESTAURANT: ACCEPTED -> READY',
        'RESTAURANT: PLACED -> CANCELLED',
        'RESTAURANT: ACCEPTED -> CANCELLED',
        'RESTAURANT: READY -> CANCELLED',
        'RIDER: READY -> PICKED_UP',
        'RIDER: PICKED_UP -> DELIVERED',
        'CUSTOMER: PLACED -> CANCELLED',
      ].sort(),
    );
  });

  it('tells a repeat, a forbidden role and an illegal move apart', () => {
    expect(decide('READY', 'READY', 'RESTAURANT')).toBe('unchanged');
    expect(decide('READY', 'READY', 'CUSTOMER')).toBe('forbidden');
    expect(decide('PLACED', 'READY', 'RESTAURANT')).toBe('illegal');
    expect(decide('ACCEPTED', 'CANCELLED', 'CUSTOMER')).toBe('illegal');
    expect(decide('DELIVERED', 'PLACED', 'ADMIN')).toBe('illegal');
  });
});
