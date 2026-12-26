import type { DelayReason, Delay } from './delay';

const EXPLANATION: Record<DelayReason, string> = {
  PAYMENT_DELAY: 'the payment took longer than expected',
  RESTAURANT_PREPARATION_DELAY: 'the restaurant needed longer than expected',
  RIDER_ASSIGNMENT_DELAY: 'finding a rider took longer than expected',
  RIDER_TRAVEL_DELAY: 'the delivery trip took longer than expected',
  UNKNOWN: 'the reason is not known',
};

const WAITING: Record<DelayReason, string> = {
  PAYMENT_DELAY: 'It is waiting for the payment to be confirmed.',
  RESTAURANT_PREPARATION_DELAY: 'It is waiting for the restaurant.',
  RIDER_ASSIGNMENT_DELAY: 'It is waiting for a rider.',
  RIDER_TRAVEL_DELAY: 'It is waiting for the rider to deliver it.',
  UNKNOWN: '',
};

interface FallbackData {
  status: { meaning: string };
  location: { available: true; eta_minutes: number; distance_to_customer_km: number } | { available: false; why: string };
  delay: Delay;
  finished: boolean;
}

/** A complete, factual answer without an LLM. Used whenever the AI cannot be. */
export function plainAnswer(question: string, { status, location, delay, finished }: FallbackData): string {
  const parts = [status.meaning];
  if (delay.is_late) {
    const tense = finished ? 'was' : 'is';
    parts.push(
      `It ${tense} ${delay.minutes_late} min later than planned, because ${EXPLANATION[delay.reason ?? 'UNKNOWN']}.`,
    );
  } else if (/late|delay|why|slow|long/i.test(question) && !finished) {
    parts.push('It is not late so far.');
  }
  if (!finished) {
    if (delay.waiting_for) parts.push(WAITING[delay.waiting_for]);
    if (location.available) {
      parts.push(
        `The rider is ${location.distance_to_customer_km} km from you and should arrive in about ${location.eta_minutes} min.`,
      );
    } else {
      parts.push(`The rider's location is not available: ${location.why}`);
    }
  }
  return parts.filter(Boolean).join(' ');
}
