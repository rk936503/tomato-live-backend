import { loadEnv } from '../../src/config/env';
import { PrismaService } from '../../src/prisma/prisma.service';
import { clearDatabase } from '../helpers/app';

/** The database must refuse bad data even if application code has a bug. */
describe('database constraints', () => {
  const prisma = new PrismaService(loadEnv(process.env));
  let orderId: string;
  let customerId: string;
  let restaurantId: string;
  let riders: string[];

  const user = (email: string) => ({ create: { email, name: email, role: 'RIDER' as const } });

  beforeEach(async () => {
    await clearDatabase(prisma);
    customerId = (await prisma.customer.create({ data: { user: user('c@x') } })).id;
    restaurantId = (
      await prisma.restaurant.create({ data: { lat: 30, lng: 76, user: user('r@x') } })
    ).id;
    riders = [];
    for (const email of ['d1@x', 'd2@x']) {
      riders.push((await prisma.rider.create({ data: { capacity: 2, user: user(email) } })).id);
    }
    orderId = (await createOrder()).id;
  });
  afterAll(() => prisma.$disconnect());

  const createOrder = (total = 100) =>
    prisma.order.create({
      data: {
        customerId,
        restaurantId,
        total,
        dropoffLat: 30,
        dropoffLng: 76,
        payment: { create: { amount: 100 } },
        items: { create: { name: 'Dal', unitPrice: 100, quantity: 1 } },
        events: { create: { type: 'ORDER_PLACED' } },
      },
      include: { payment: true, items: true, events: true },
    });

  const offer = (riderId: string, round = 1) =>
    prisma.deliveryOffer.create({
      data: { orderId, riderId, round, distanceMeters: 10, expiresAt: new Date(Date.now() + 30_000) },
    });

  const assign = async (riderId: string, round = 1) => {
    const { id } = await offer(riderId, round);
    await prisma.deliveryOffer.update({ where: { id }, data: { status: 'ACCEPTED' } });
    return prisma.assignment.create({ data: { orderId, riderId, offerId: id } });
  };

  it('stores an order with its payment, items and events', async () => {
    const order = await createOrder();
    expect(order).toMatchObject({ status: 'PLACED', total: 100, dispatchRound: 1 });
    expect(order.payment?.status).toBe('PENDING');
    expect(order.items).toHaveLength(1);
    expect(typeof order.events[0].id).toBe('bigint');
  });

  it('agrees with the database about the time, whatever the server time zone is', async () => {
    const now = new Date();
    const [row] = await prisma.$queryRaw<{ zone: string; offset: number }[]>`
      SELECT current_setting('TimeZone') AS zone,
        abs(extract(epoch FROM clock_timestamp() - ${now}::timestamptz))::float AS offset`;
    expect(row.zone).toBe('UTC');
    expect(row.offset).toBeLessThan(5);
  });

  it('allows one pending offer per order, even when two arrive together', async () => {
    const results = await Promise.allSettled(riders.map((rider) => offer(rider)));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await prisma.deliveryOffer.updateMany({ data: { status: 'EXPIRED' } });
    await expect(offer(riders[0], 2)).resolves.toBeDefined();
  });

  it('never allows two riders on one order, including after delivery', async () => {
    const first = await assign(riders[0]);
    await expect(assign(riders[1])).rejects.toMatchObject({ code: 'P2002' });
    await prisma.assignment.update({ where: { id: first.id }, data: { status: 'COMPLETED' } });
    await expect(assign(riders[1], 2)).rejects.toMatchObject({ code: 'P2002' });
    await prisma.assignment.update({ where: { id: first.id }, data: { status: 'CANCELLED' } });
    await expect(assign(riders[1], 3)).resolves.toBeDefined();
  });

  it('never lets a rider exceed capacity or go below zero', async () => {
    const add = (n: number) =>
      prisma.rider.update({ where: { id: riders[0] }, data: { currentLoad: { increment: n } } });
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => add(1)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    await expect(add(-3)).rejects.toThrow();
    const rider = await prisma.rider.findUniqueOrThrow({ where: { id: riders[0] } });
    expect(rider.currentLoad).toBe(2);
  });

  it('refuses a replayed webhook event ID', async () => {
    const event = { id: 'evt_1', type: 'payment.succeeded', orderId, payload: {} };
    await prisma.webhookEvent.create({ data: event });
    await expect(prisma.webhookEvent.create({ data: event })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('scopes idempotency keys to one user', async () => {
    const record = (userId: string) =>
      prisma.idempotencyRecord.create({ data: { userId, key: 'k', requestHash: 'h', response: {} } });
    await record(customerId);
    await expect(record(customerId)).rejects.toMatchObject({ code: 'P2002' });
    await expect(record(riders[0])).resolves.toBeDefined();
  });

  it('refuses a total that is not positive', async () => {
    await expect(createOrder(0)).rejects.toThrow();
  });
});
