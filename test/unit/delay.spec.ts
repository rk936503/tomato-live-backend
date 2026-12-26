import { analyseDelay } from '../../src/support/delay';

const start = new Date('2026-12-26T10:00:00Z');
const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
type Input = Parameters<typeof analyseDelay>[0];

/** Times are minutes after the order was placed. The drive takes no time here. */
const order = (t: { paid?: number; ready?: number; assigned?: number; delivered?: number; status?: string }) =>
  ({
    status: t.status ?? 'PLACED',
    createdAt: start,
    payment: { paidAt: t.paid === undefined ? null : at(t.paid) },
    readyAt: t.ready === undefined ? null : at(t.ready),
    assignments: t.assigned === undefined ? [] : [{ assignedAt: at(t.assigned) }],
    deliveredAt: t.delivered === undefined ? null : at(t.delivered),
    dropoffLat: 30, dropoffLng: 76, restaurant: { lat: 30, lng: 76 },
  }) as unknown as Input;

describe('analyseDelay', () => {
  it.each([
    ['a new order', {}, 1, false, 0, null, 'PAYMENT_DELAY'],
    ['slow payment', {}, 12, true, 7, 'PAYMENT_DELAY', 'PAYMENT_DELAY'],
    ['a restaurant in time', { paid: 1 }, 20, false, 0, null, 'RESTAURANT_PREPARATION_DELAY'],
    ['a slow restaurant', { paid: 1 }, 36, true, 15, 'RESTAURANT_PREPARATION_DELAY', 'RESTAURANT_PREPARATION_DELAY'],
    ['no rider found', { paid: 1, ready: 10 }, 18, true, 6, 'RIDER_ASSIGNMENT_DELAY', 'RIDER_ASSIGNMENT_DELAY'],
    ['a slow trip', { paid: 1, ready: 10, assigned: 11 }, 30, true, 9, 'RIDER_TRAVEL_DELAY', 'RIDER_TRAVEL_DELAY'],
    // The restaurant lost 30 minutes, the rider only 2. The restaurant is the reason.
    ['the worst stage, not the last', { paid: 1, ready: 51, assigned: 52 }, 64, true, 27, 'RESTAURANT_PREPARATION_DELAY', 'RIDER_TRAVEL_DELAY'],
    ['delivered in time', { paid: 1, ready: 15, assigned: 16, delivered: 25, status: 'DELIVERED' }, 500, false, 0, null, null],
    ['delivered late', { paid: 1, ready: 50, assigned: 51, delivered: 60, status: 'DELIVERED' }, 500, true, 23, 'RESTAURANT_PREPARATION_DELAY', null],
    ['cancelled', { status: 'CANCELLED' }, 500, false, 0, null, null],
  ])('%s', (_, times, now, is_late, minutes_late, reason, waiting_for) => {
    expect(analyseDelay(order(times), at(now))).toEqual({ is_late, minutes_late, reason, waiting_for });
  });
});
