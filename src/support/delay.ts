import type { FullOrder } from '../orders/order.mapper';
import { etaSeconds } from '../tracking/eta';

export const DELAY_REASONS = [
  'PAYMENT_DELAY',
  'RESTAURANT_PREPARATION_DELAY',
  'RIDER_ASSIGNMENT_DELAY',
  'RIDER_TRAVEL_DELAY',
  'UNKNOWN',
] as const;
export type DelayReason = (typeof DELAY_REASONS)[number];

/** Minutes each stage may take. Together they are the target for the whole order. */
export const ALLOWED_MINUTES = {
  PAYMENT_DELAY: 5, // placed -> paid
  RESTAURANT_PREPARATION_DELAY: 20, // paid -> ready
  RIDER_ASSIGNMENT_DELAY: 2, // ready -> rider accepted
  RIDER_TRAVEL_DELAY: 10, // rider accepted -> delivered, plus the drive to the customer
};

export interface Delay {
  is_late: boolean;
  minutes_late: number;
  /** The stage that went over its time the most. Null when the order is not late. */
  reason: DelayReason | null;
  /** The stage in progress. Null when the order is finished. */
  waiting_for: DelayReason | null;
}

type DelayInput = FullOrder & { restaurant: { lat: number; lng: number } };

/** Works only from times stored in the database. No guessing, and no LLM. */
export function analyseDelay(order: DelayInput, now: Date): Delay {
  const restaurant = order.restaurant;
  const dropoff = { lat: order.dropoffLat, lng: order.dropoffLng };
  const driveMinutes = etaSeconds(restaurant, { status: 'PICKED_UP', restaurant, dropoff }) / 60;

  const stages: { reason: keyof typeof ALLOWED_MINUTES; allowed: number; endedAt?: Date | null }[] = [
    { reason: 'PAYMENT_DELAY', allowed: ALLOWED_MINUTES.PAYMENT_DELAY, endedAt: order.payment?.paidAt },
    {
      reason: 'RESTAURANT_PREPARATION_DELAY',
      allowed: ALLOWED_MINUTES.RESTAURANT_PREPARATION_DELAY,
      endedAt: order.readyAt,
    },
    {
      reason: 'RIDER_ASSIGNMENT_DELAY',
      allowed: ALLOWED_MINUTES.RIDER_ASSIGNMENT_DELAY,
      endedAt: order.assignments[0]?.assignedAt,
    },
    {
      reason: 'RIDER_TRAVEL_DELAY',
      allowed: ALLOWED_MINUTES.RIDER_TRAVEL_DELAY + driveMinutes,
      endedAt: order.deliveredAt,
    },
  ];

  if (order.status === 'CANCELLED') {
    return { is_late: false, minutes_late: 0, reason: null, waiting_for: null };
  }

  let startedAt = order.createdAt;
  let waitingFor: DelayReason | null = null;
  let worst: { reason: DelayReason; over: number } = { reason: 'UNKNOWN', over: 0 };
  let currentOver = 0;
  let target = 0;
  for (const stage of stages) {
    target += stage.allowed;
    if (waitingFor) continue; // later stages have not started
    const end = stage.endedAt ?? now;
    const over = minutesBetween(startedAt, end) - stage.allowed;
    if (over > worst.over) worst = { reason: stage.reason, over };
    if (!stage.endedAt) {
      waitingFor = stage.reason;
      currentOver = over;
    }
    startedAt = end;
  }

  const total = minutesBetween(order.createdAt, order.deliveredAt ?? now);
  // A stage in progress that is over its time also makes the order late, even
  // if the total target has not passed yet.
  const late = Math.max(total - target, currentOver);
  const minutesLate = Math.floor(late);
  return minutesLate >= 1
    ? { is_late: true, minutes_late: minutesLate, reason: worst.reason, waiting_for: waitingFor }
    : { is_late: false, minutes_late: 0, reason: null, waiting_for: waitingFor };
}

const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 60_000;
