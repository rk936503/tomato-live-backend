/*
 * Load simulator. It talks to a running server over HTTP only, using the same
 * endpoints as the brief, so it can also test a deployment.
 *
 *   npm run simulate -- --url http://localhost:3000 --riders 100 --orders 200
 *
 * The server needs EVAL_MODE=true. WEBHOOK_SECRET is read from the environment
 * or .env and must match the server's. Exits with code 1 if a rule was broken.
 */
import 'dotenv/config';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    riders: { type: 'string', default: '100' },
    orders: { type: 'string', default: '200' },
    restaurants: { type: 'string', default: '5' },
    customers: { type: 'string', default: '20' },
    capacity: { type: 'string', default: '2' },
    seconds: { type: 'string', default: '60' }, // orders are spread over this time
    streams: { type: 'string', default: '20' }, // orders followed live
    reject: { type: 'string', default: '0.05' }, // share of offers riders refuse
    lat: { type: 'string', default: '30.7333' },
    lng: { type: 'string', default: '76.7794' },
  },
});
const config = {
  url: values.url,
  riders: Number(values.riders),
  orders: Number(values.orders),
  restaurants: Number(values.restaurants),
  customers: Number(values.customers),
  capacity: Number(values.capacity),
  seconds: Number(values.seconds),
  streams: Number(values.streams),
  reject: Number(values.reject),
  near: { lat: Number(values.lat), lng: Number(values.lng) },
};
const PING_MS = 5_000;
const POLL_MS = 500;
const COOK_MS = 500;
const TO_RESTAURANT_MS = 2_000;
const TO_CUSTOMER_MS = 6_000;
const GRACE_MS = 90_000; // time to finish after the last order

interface Actor {
  id: string;
  token: string;
}
interface TrackedOrder {
  id: string;
  readyAt?: number;
  offeredAt?: number;
  assignedAt?: number;
  riders: string[]; // every rider whose accept succeeded; must never be more than one
  delivered: boolean;
}

const orders = new Map<string, TrackedOrder>();
const problems: string[] = [];
const mismatches: string[] = [];
const errors = new Map<string, number>(); // failed for good, after all attempts
const retries = new Map<string, number>(); // failed once, then asked again
const latency: number[] = []; // what this computer measured
const serverTime: number[] = []; // the part the server says it needed
const stream = { opened: 0, assigned: 0, locations: 0, delivered: 0 };
let requests = 0;
let running = true;

/**
 * Sends a request like a real app: if the answer gets lost, it asks again, up
 * to 4 times. That is safe because every endpoint is idempotent: a repeat has
 * the same Idempotency-Key, event ID, offer or status and changes nothing twice.
 */
async function call<T>(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; data: T }> {
  const body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  for (let attempt = 1; ; attempt++) {
    requests++;
    let problem: string;
    try {
      const start = performance.now();
      const response = await fetch(config.url + path, {
        method,
        headers: {
          ...(body && { 'Content-Type': 'application/json' }),
          ...(options.token && { Authorization: `Bearer ${options.token}` }),
          ...options.headers,
        },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      const text = await response.text();
      latency.push(performance.now() - start);
      const timing = /dur=([\d.]+)/.exec(response.headers.get('server-timing') ?? '');
      if (timing) serverTime.push(Number(timing[1]));

      const data = parse<T>(text);
      if (data !== undefined && response.status < 500) {
        // 409 is a normal answer here, for example an offer that just expired.
        if (!response.ok && response.status !== 409) count(errors, method, path, response.status);
        return { status: response.status, data };
      }
      problem = `HTTP ${response.status}${data === undefined ? `, not JSON (${text.length} bytes)` : ''}`;
    } catch (error) {
      const { name, cause } = error as Error & { cause?: { code?: string } };
      problem = name === 'TimeoutError' ? 'no answer in 20 s' : `connection ${cause?.code ?? 'lost'}`;
    }
    if (attempt === 4) {
      count(errors, method, path, problem);
      return { status: 0, data: {} as T };
    }
    count(retries, method, path, problem);
    await sleep(250 * attempt);
  }
}

function parse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function count(into: Map<string, number>, method: string, path: string, reason: string | number): void {
  const key = `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')} -> ${reason}`;
  into.set(key, (into.get(key) ?? 0) + 1);
}

// ------------------------------------------------------------------- orders

async function placeOrder(customer: Actor, restaurant: Actor, follow: boolean): Promise<void> {
  const { status, data } = await call<{ id: string; total: number }>('POST', '/api/orders', {
    token: customer.token,
    headers: { 'Idempotency-Key': randomUUID() },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Thali', price: 14900, quantity: 1 }] },
  });
  if (status !== 201) return;
  const order: TrackedOrder = { id: data.id, riders: [], delivered: false };
  orders.set(order.id, order);
  if (follow) void followOrder(order.id, customer).catch(() => count(errors, 'GET', '/track', 'closed'));

  const event = JSON.stringify({
    id: `sim_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: data.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET ?? '').update(`${t}.${event}`).digest('hex');
  await call('POST', '/api/payments/webhook', {
    body: event,
    headers: { 'X-Signature': `t=${t},v1=${v1}` },
  });

  const setStatus = (to: string) =>
    call('POST', `/api/orders/${order.id}/status`, { token: restaurant.token, body: { status: to } });
  await setStatus('ACCEPTED');
  await sleep(COOK_MS);
  order.readyAt = Date.now();
  await setStatus('READY');
}

async function followOrder(orderId: string, customer: Actor): Promise<void> {
  const response = await fetch(`${config.url}/api/orders/${orderId}/track`, {
    headers: { Authorization: `Bearer ${customer.token}` },
  });
  if (!response.ok || !response.body) return count(errors, 'GET', '/track', response.status);
  stream.opened++;
  let text = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) text += decoder.decode(chunk, { stream: true });
  if (text.includes('event: rider_assigned')) stream.assigned++;
  if (text.includes('event: location')) stream.locations++;
  if (text.includes('"status":"DELIVERED"')) stream.delivered++;
}

// ------------------------------------------------------------------- riders

async function runRider(rider: Actor & { capacity: number }): Promise<void> {
  let position = {
    lat: config.near.lat + (Math.random() - 0.5) * 0.03,
    lng: config.near.lng + (Math.random() - 0.5) * 0.03,
  };
  let nextPing = 0;
  let carrying = 0;

  const deliver = async (orderId: string) => {
    const setStatus = (status: string) =>
      call('POST', `/api/orders/${orderId}/status`, { token: rider.token, body: { status } });
    await sleep(TO_RESTAURANT_MS);
    await setStatus('PICKED_UP');
    await sleep(TO_CUSTOMER_MS);
    carrying--; // before the request: the server may give the slot away during it
    if ((await setStatus('DELIVERED')).status === 200) orders.get(orderId)!.delivered = true;
  };

  await sleep(Math.random() * PING_MS); // real riders are not synchronised
  while (running) {
    if (Date.now() >= nextPing) {
      nextPing = Date.now() + PING_MS;
      const step = () => (Math.random() - 0.5) * 0.0006; // about 30 m
      position = { lat: position.lat + step(), lng: position.lng + step() };
      await call('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: position });
    }
    const { data } = await call<{ offers?: { offer_id: string; order_id: string }[] }>(
      'GET',
      `/api/riders/${rider.id}/offers`,
      { token: rider.token },
    );
    for (const offer of data.offers ?? []) {
      const order = orders.get(offer.order_id);
      if (!order) continue; // from an earlier run
      order.offeredAt ??= Date.now();
      const path = `/api/riders/${rider.id}/offers/${offer.offer_id}`;
      if (Math.random() < config.reject) {
        await call('POST', `${path}/reject`, { token: rider.token });
        continue;
      }
      if ((await call('POST', `${path}/accept`, { token: rider.token })).status !== 200) continue;
      order.assignedAt ??= Date.now();
      order.riders.push(rider.id);
      if (++carrying > rider.capacity) problems.push(`Rider ${rider.id} carries ${carrying} orders`);
      void deliver(order.id);
    }
    await sleep(POLL_MS);
  }
}

// ------------------------------------------------------------------- report

function percentiles(numbers: number[]): string {
  if (numbers.length === 0) return 'no data';
  const sorted = [...numbers].sort((a, b) => a - b);
  const at = (p: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]);
  return `median ${at(0.5)} ms, 95% within ${at(0.95)} ms, slowest ${at(1)} ms`;
}

const total = (counts: Map<string, number>) => [...counts.values()].reduce((a, b) => a + b, 0);

async function main(): Promise<void> {
  if (!process.env.WEBHOOK_SECRET) throw new Error('Set WEBHOOK_SECRET in the environment or .env');
  console.log(
    `${config.url}: ${config.riders} riders, ${config.orders} orders in ${config.seconds} s, capacity ${config.capacity}`,
  );
  const { status, data: actors } = await call<{
    riders: (Actor & { capacity: number })[];
    restaurants: Actor[];
    customers: Actor[];
  }>('POST', '/api/eval/actors', {
    body: {
      riders: config.riders,
      restaurants: config.restaurants,
      customers: config.customers,
      near: config.near,
      rider_capacity: config.capacity,
    },
  });
  if (status !== 201) throw new Error(`Could not create actors (HTTP ${status}). Is EVAL_MODE=true?`);

  const started = Date.now();
  const riders = actors.riders.map(runRider);
  const placing: Promise<void>[] = [];
  for (let i = 0; i < config.orders; i++) {
    const customer = actors.customers[i % actors.customers.length];
    const restaurant = actors.restaurants[i % actors.restaurants.length];
    placing.push(placeOrder(customer, restaurant, i < config.streams));
    await sleep((config.seconds * 1000) / config.orders);
  }
  await Promise.all(placing);

  const deadline = Date.now() + GRACE_MS;
  const delivered = () => [...orders.values()].filter((o) => o.delivered).length;
  while (delivered() < orders.size && Date.now() < deadline) await sleep(500);
  running = false;
  await Promise.all(riders);

  const seconds = ((Date.now() - started) / 1000).toFixed(0);

  // Ask the server too: its answer must match what the riders were told.
  const tokens = new Map(actors.riders.map((rider) => [rider.id, rider.token]));
  const toCheck = [...orders.values()];
  const checkNext = async (): Promise<void> => {
    for (let order = toCheck.pop(); order; order = toCheck.pop()) {
      if (order.riders.length > 1) problems.push(`Order ${order.id} has ${order.riders.length} riders`);
      if (order.riders.length !== 1) continue;
      const [riderId] = order.riders;
      const { data } = await call<{ rider_id?: string }>('GET', `/api/orders/${order.id}`, {
        token: tokens.get(riderId),
      });
      if (data.rider_id !== riderId) mismatches.push(order.id);
    }
  };
  await Promise.all(Array.from({ length: 20 }, checkNext));

  const all = [...orders.values()];
  const assigned = all.filter((o) => o.assignedAt !== undefined);
  const share = (n: number) => `${n} of ${config.orders} (${((100 * n) / config.orders).toFixed(1)}%)`;
  const doubles = all.filter((o) => o.riders.length > 1).length;
  console.log(`
Finished in      ${seconds} s, ${requests} requests
Assigned         ${share(assigned.length)}
Delivered        ${share(delivered())}
Double assigned  ${doubles}
Over capacity    ${problems.length - doubles}
Wrong rider      ${mismatches.length}
READY to offer   ${percentiles(all.flatMap((o) => (o.offeredAt && o.readyAt ? [o.offeredAt - o.readyAt] : [])))}
READY to accept  ${percentiles(assigned.map((o) => (o.assignedAt as number) - (o.readyAt as number)))}
                 (riders look for offers every ${POLL_MS} ms, which is included)
Live streams     ${stream.opened} opened; assignment seen in ${stream.assigned}, location in ${stream.locations}, delivery in ${stream.delivered}
Response time    ${percentiles(latency)}
  on the server  ${serverTime.length ? percentiles(serverTime) : 'not reported'}
Lost answers     ${total(retries)} (asked again)
Failed requests  ${total(errors)}`);
  retries.forEach((n, key) => console.log(`                 again: ${n} × ${key}`));
  errors.forEach((n, key) => console.log(`                 FAILED: ${n} × ${key}`));
  problems.slice(0, 10).forEach((problem) => console.log(`PROBLEM: ${problem}`));

  const ok =
    problems.length === 0 &&
    mismatches.length === 0 &&
    errors.size === 0 && delivered() === config.orders;
  console.log(ok ? '\nPASSED' : '\nFAILED');
  process.exit(ok ? 0 : 1);
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
