import { type Facts, findInvention } from '../../src/support/grounding';

const facts: Facts = { status: 'READY', payment_status: 'PAID', rider_assigned: false, is_late: false };
const tools = ['{"status":"READY","placed_minutes_ago":18}', '{"distance_to_customer_km":2.4,"eta_minutes":9}'];
const check = (answer: string, change: Partial<Facts> = {}) =>
  findInvention(answer, tools, { ...facts, ...change });

describe('findInvention', () => {
  it.each([
    'Your food is ready and we are looking for a rider.',
    'You ordered 18 minutes ago. The rider is about 2.4 km away, so about 9 minutes.',
    'It has not been delivered yet, and it is not late.',
    'Your order will be delivered soon after it is picked up.',
    'आपका खाना तैयार है। लगभग 9 मिनट लगेंगे।',
  ])('accepts: %s', (answer) => expect(check(answer)).toBeNull());

  it.each([
    'Your rider arrives in 5 minutes.',
    'Call us at 1800-123-456.',
    'लगभग ५ मिनट लगेंगे।',
    'Your order has been delivered.',
    'Your order was cancelled.',
    'The rider has picked up your food.',
    'Your food is on its way to you!',
    'A rider has been assigned.',
    'Sorry, your order is running late.',
  ])('rejects: %s', (answer) => expect(check(answer)).not.toBeNull());

  it('does not let the AI deny a real delay or delivery', () => {
    for (const answer of ['Your order isn’t late.', "It isn't late.", 'It is not running late.', 'It is on time.']) {
      expect(check(answer)).toBeNull();
      expect(check(answer, { is_late: true })).not.toBeNull();
    }
    expect(check('It hasn’t been delivered yet.', { status: 'DELIVERED' })).not.toBeNull();
  });

  it('accepts the same statements when they are true', () => {
    expect(check('Your order has been delivered.', { status: 'DELIVERED' })).toBeNull();
    expect(check('Your food is on its way to you!', { status: 'PICKED_UP' })).toBeNull();
    expect(check('Sorry, your order is running late.', { is_late: true })).toBeNull();
    expect(check('The food is ready.', { status: 'ACCEPTED' })).not.toBeNull();
    expect(check('Your payment was received.', { payment_status: 'PENDING' })).not.toBeNull();
  });
});
