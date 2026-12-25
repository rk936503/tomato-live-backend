import type { OrderStatus, UserRole } from '../generated/prisma/client';

interface Transition {
  from: OrderStatus;
  to: OrderStatus;
  roles: UserRole[];
}

/** Every legal move, and who may make it. Anything not listed is rejected. */
export const TRANSITIONS: readonly Transition[] = [
  { from: 'PLACED', to: 'ACCEPTED', roles: ['RESTAURANT', 'ADMIN'] },
  { from: 'ACCEPTED', to: 'READY', roles: ['RESTAURANT', 'ADMIN'] },
  { from: 'READY', to: 'PICKED_UP', roles: ['RIDER', 'ADMIN'] },
  { from: 'PICKED_UP', to: 'DELIVERED', roles: ['RIDER', 'ADMIN'] },
  // Customers can cancel until the restaurant accepts. Nobody can after pickup.
  { from: 'PLACED', to: 'CANCELLED', roles: ['CUSTOMER', 'RESTAURANT', 'ADMIN'] },
  { from: 'ACCEPTED', to: 'CANCELLED', roles: ['RESTAURANT', 'ADMIN'] },
  { from: 'READY', to: 'CANCELLED', roles: ['RESTAURANT', 'ADMIN'] },
];

/**
 * - move:      go ahead
 * - unchanged: already in that status, so a repeated request does nothing
 * - forbidden: this role can never set that status
 * - illegal:   not possible from the current status
 */
export type Decision = 'move' | 'unchanged' | 'forbidden' | 'illegal';

export function decide(from: OrderStatus, to: OrderStatus, role: UserRole): Decision {
  const intoTarget = TRANSITIONS.filter((t) => t.to === to);
  if (intoTarget.length > 0 && !intoTarget.some((t) => t.roles.includes(role))) return 'forbidden';
  if (from === to) return 'unchanged';
  return intoTarget.some((t) => t.from === from && t.roles.includes(role)) ? 'move' : 'illegal';
}
