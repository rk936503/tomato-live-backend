import { retryDelay } from '../../src/dispatch/dispatch.service';

it('retries quickly at first and slows down over time', () => {
  const minute = 60_000;
  expect(retryDelay(0)).toBe(1_000);
  expect(retryDelay(9_999)).toBe(1_000);
  expect(retryDelay(10_000)).toBe(5_000);
  expect(retryDelay(9 * minute)).toBe(5_000);
  expect(retryDelay(10 * minute)).toBe(30_000);
  expect(retryDelay(60 * minute)).toBe(300_000);
});
