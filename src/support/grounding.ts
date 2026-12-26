import type { OrderStatus } from '../generated/prisma/client';

export interface Facts {
  status: OrderStatus;
  payment_status: string;
  rider_assigned: boolean;
  is_late: boolean;
}

/** Sentences that are only allowed when they are true. */
const CLAIMS: { pattern: RegExp; isTrue: (facts: Facts) => boolean }[] = [
  {
    pattern: /\b(has been|has already been|was) delivered\b/i,
    isTrue: (f) => f.status === 'DELIVERED',
  },
  {
    pattern: /\b(has been|has already been|was) cancell?ed\b/i,
    isTrue: (f) => f.status === 'CANCELLED',
  },
  {
    pattern:
      /\b(has been|has already been|was|has|have) (picked up|collected)\b|\bon (its|the|their) way to you\b|\bout for delivery\b/i,
    isTrue: (f) => f.status === 'PICKED_UP' || f.status === 'DELIVERED',
  },
  {
    pattern: /\b(food|order) is (now |already )?ready\b/i,
    isTrue: (f) => ['READY', 'PICKED_UP', 'DELIVERED'].includes(f.status),
  },
  {
    pattern: /\brider has (already )?(been assigned|accepted)\b/i,
    isTrue: (f) => f.rider_assigned,
  },
  {
    pattern: /\bpayment (has been|was) (received|successful|confirmed|completed)\b/i,
    isTrue: (f) => f.payment_status !== 'PENDING',
  },
  { pattern: /\b(order|it) is (running )?(late|delayed)\b/i, isTrue: (f) => f.is_late },
  {
    pattern: /\b(is not|isn['’]t|not) (running |currently |yet )?(late|delayed)\b|\bon time\b/i,
    isTrue: (f) => !f.is_late,
  },
  {
    pattern: /\b(has not|hasn['’]t|not yet) been (delivered|cancell?ed)\b/i,
    isTrue: (f) => f.status !== 'DELIVERED' && f.status !== 'CANCELLED',
  },
];

const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const numbersIn = (text: string) =>
  (text.replace(UUID, '').match(/\d+(\.\d+)?/g) ?? []).map(Number);

/**
 * Checks an LLM answer against the data. Returns what is wrong, or null.
 * - Every number must appear in a tool result, so an invented ETA, phone
 *   number or delay is caught.
 * - Common statements about the order must be true.
 * It is strict on purpose: a wrong alarm only means that the customer gets the
 * plain, factual answer instead.
 */
export function findInvention(answer: string, toolResults: string[], facts: Facts): string | null {
  // Digits of other scripts, such as ५, would not be compared below.
  if (/(?![0-9])\p{Nd}/u.test(answer)) return 'digits that cannot be checked';
  const known = new Set(toolResults.flatMap(numbersIn));
  const unknown = numbersIn(answer).find((n) => !known.has(n));
  if (unknown !== undefined) return `number ${unknown} is not in the data`;
  const untrue = CLAIMS.find(({ pattern, isTrue }) => pattern.test(answer) && !isTrue(facts));
  return untrue ? `untrue claim: ${untrue.pattern.exec(answer)?.[0]}` : null;
}
