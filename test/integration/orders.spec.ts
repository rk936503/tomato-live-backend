import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Actor, CITY, createActor } from '../helpers/actors';
import { clearDatabase, startApi } from '../helpers/app';
import { paymentEvent, sendPayment } from '../helpers/payments';

describe('Orders', () => {
  let app: INestApplication; // EVAL_MODE=false: how a real deployment behaves
  let prisma: PrismaService;
  let customer: Actor;
  let restaurant: Actor;
  let rider: Actor;
  let admin: Actor;
  let dal: string; // 15000 paise
  let naan: string; // 4000 paise

  const http = () => request(app.getHttpServer());
  const place = (body: object, key: string = randomUUID(), actor = customer) =>
    http().post('/api/orders').set(actor.auth).set('Idempotency-Key', key).send(body);
  const setStatus = (id: string, status: string, actor: Actor) =>
    http().post(`/api/orders/${id}/status`).set(actor.auth).send({ status });
  const addItem = async (name: string, price: number, owner = restaurant): Promise<string> =>
    (await http().post(`/api/restaurants/${owner.id}/menu`).set(owner.auth).send({ name, price }).expect(201))
      .body.id;
  const basicOrder = () => ({ restaurant_id: restaurant.id, items: [{ menu_item_id: dal, quantity: 1 }] });

  const expectError = (response: request.Response, status: number, code: string) => {
    expect(response.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
    expect(response.status).toBe(status);
  };

  const pay = async (orderId: string) => {
    const { total } = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    await sendPayment(app, paymentEvent(orderId, total)).expect(200);
  };

  const newOrder = async (): Promise<string> => (await place(basicOrder()).expect(201)).body.id;

  const readyOrder = async (): Promise<string> => {
    const id = await newOrder();
    await pay(id);
    await setStatus(id, 'ACCEPTED', restaurant).expect(200);
    await setStatus(id, 'READY', restaurant).expect(200);
    return id;
  };

  /** Writes the rows dispatch will create: an offer that holds a slot, optionally accepted. */
  const giveToRider = async (orderId: string, accepted: boolean) => {
    const offer = await prisma.deliveryOffer.create({
      data: {
        orderId,
        riderId: rider.id,
        round: 1,
        distanceMeters: 5,
        expiresAt: new Date(Date.now() + 30_000),
        status: accepted ? 'ACCEPTED' : 'PENDING',
      },
    });
    await prisma.rider.update({ where: { id: rider.id }, data: { currentLoad: { increment: 1 } } });
    if (accepted) {
      await prisma.assignment.create({ data: { orderId, riderId: rider.id, offerId: offer.id } });
    }
  };
  const riderLoad = async () =>
    (await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).currentLoad;
  const statusEvents = (orderId: string) =>
    prisma.orderEvent.count({ where: { orderId, type: 'STATUS_CHANGED' } });

  beforeAll(async () => {
    app = await startApi({ EVAL_MODE: false });
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await clearDatabase(prisma);
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT');
    rider = await createActor(app, 'RIDER');
    admin = await createActor(app, 'ADMIN');
    dal = await addItem('Dal', 15000);
    naan = await addItem('Naan', 4000);
  });
  afterAll(() => app.close());

  describe('menus', () => {
    it('shows menus to customers, and only the owner can change them', async () => {
      const list = await http().get('/api/restaurants').set(customer.auth).expect(200);
      expect(list.body.restaurants).toEqual([{ id: restaurant.id, name: 'RESTAURANT', ...CITY }]);
      const menu = await http().get(`/api/restaurants/${restaurant.id}/menu`).set(customer.auth);
      expect(menu.body.items.map((i: { price: number }) => i.price)).toEqual([15000, 4000]);

      const other = await createActor(app, 'RESTAURANT');
      const item = { name: 'X', price: 1 };
      const path = `/api/restaurants/${restaurant.id}/menu`;
      expectError(await http().post(path).set(customer.auth).send(item), 403, 'FORBIDDEN');
      expectError(await http().post(path).set(other.auth).send(item), 403, 'FORBIDDEN');
      // Using its own restaurant ID with someone else's item must fail too.
      expectError(
        await http().patch(`/api/restaurants/${other.id}/menu/${dal}`).set(other.auth).send({ price: 1 }),
        404,
        'MENU_ITEM_NOT_FOUND',
      );
    });

    it.each([[{ price: 10.5 }], [{ price: 0 }], [{ price: null }], [{ available: 'no' }]])(
      'rejects the change %j',
      async (change) => {
        const path = `/api/restaurants/${restaurant.id}/menu/${dal}`;
        const response = await http().patch(path).set(restaurant.auth).send(change);
        expectError(response, 400, 'VALIDATION_ERROR');
      },
    );
  });

  describe('POST /api/orders', () => {
    it('prices the order from the menu and ignores amounts sent by the client', async () => {
      const response = await place({
        restaurant_id: restaurant.id,
        total: 1,
        items: [
          { menu_item_id: dal, quantity: 2, price: 1 },
          { menu_item_id: naan, quantity: 3 },
        ],
        dropoff: { lat: 30.74, lng: 76.77, address: 'Sector 22' },
      }).expect(201);
      expect(response.body).toMatchObject({
        id: expect.any(String),
        status: 'PLACED',
        total: 42000,
        payment_status: 'PENDING',
        customer_id: customer.id,
        rider_id: null,
        dropoff: { lat: 30.74, lng: 76.77, address: 'Sector 22' },
      });
      const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: response.body.id } });
      expect(payment).toMatchObject({ amount: 42000, status: 'PENDING' });
    });

    it('keeps the old price on an order after the menu changes', async () => {
      const id = await newOrder();
      await http()
        .patch(`/api/restaurants/${restaurant.id}/menu/${dal}`)
        .set(restaurant.auth)
        .send({ price: 99900 })
        .expect(200);
      const order = await http().get(`/api/orders/${id}`).set(customer.auth).expect(200);
      expect(order.body.total).toBe(15000);
      expect(order.body.items[0].unit_price).toBe(15000);
    });

    it('rejects items that are unavailable, unknown or from another restaurant', async () => {
      const other = await createActor(app, 'RESTAURANT');
      const foreign = await addItem('Foreign', 100, other);
      await prisma.menuItem.update({ where: { id: naan }, data: { available: false } });
      for (const menu_item_id of [foreign, naan, randomUUID()]) {
        const response = await place({ ...basicOrder(), items: [{ menu_item_id, quantity: 1 }] });
        expectError(response, 400, 'MENU_ITEM_UNAVAILABLE');
      }
      expect(await prisma.order.count()).toBe(0);
    });

    it('refuses inline prices when EVAL_MODE is off', async () => {
      const items = [{ name: 'Free lunch', price: 1, quantity: 1 }];
      expectError(await place({ ...basicOrder(), items }), 400, 'VALIDATION_ERROR');
    });

    it('validates the request', async () => {
      const item = { menu_item_id: dal, quantity: 1 };
      const bad: object[] = [
        {},
        { restaurant_id: 'nope', items: [item] },
        { restaurant_id: restaurant.id, items: [] },
        { restaurant_id: restaurant.id, items: [null] },
        { restaurant_id: restaurant.id, items: [{ ...item, quantity: 0 }] },
        { restaurant_id: restaurant.id, items: [{ ...item, quantity: 1.5 }] },
        { ...basicOrder(), dropoff: { lat: 95, lng: 0 } },
      ];
      for (const body of bad) expectError(await place(body), 400, 'VALIDATION_ERROR');
      expectError(await place({ ...basicOrder(), restaurant_id: randomUUID() }), 404, 'RESTAURANT_NOT_FOUND');
    });

    it('needs a drop-off when the customer has no default location', async () => {
      const email = `${randomUUID()}@test.local`;
      const account = await http()
        .post('/api/auth/register')
        .send({ email, password: 'long-enough', name: 'No Address', role: 'CUSTOMER' })
        .expect(201);
      const homeless = { id: account.body.user.id, auth: { Authorization: `Bearer ${account.body.token}` } };
      expectError(await place(basicOrder(), 'k', homeless), 400, 'DROPOFF_REQUIRED');
    });

    it('is only for signed-in customers', async () => {
      const anonymous = await http().post('/api/orders').set('Idempotency-Key', 'k').send(basicOrder());
      expectError(anonymous, 401, 'UNAUTHORIZED');
      for (const actor of [restaurant, rider, admin]) {
        expectError(await place(basicOrder(), 'k', actor), 403, 'FORBIDDEN');
      }
    });
  });

  describe('idempotency', () => {
    it('requires the header', async () => {
      const response = await http().post('/api/orders').set(customer.auth).send(basicOrder());
      expectError(response, 400, 'IDEMPOTENCY_KEY_REQUIRED');
    });

    it('returns the original response for a repeat', async () => {
      const first = await place(basicOrder(), 'key-1').expect(201);
      const second = await place(basicOrder(), 'key-1').expect(201);
      expect(second.body).toEqual(first.body);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(await prisma.order.count()).toBe(1);
    });

    it('creates one order from 20 simultaneous requests with one key', async () => {
      const responses = await Promise.all(
        Array.from({ length: 20 }, () => place(basicOrder(), 'same-key')),
      );
      expect(responses.map((r) => r.status)).toEqual(Array(20).fill(201));
      expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
      // Rolled-back attempts must leave nothing behind.
      expect(await prisma.order.count()).toBe(1);
      expect(await prisma.payment.count()).toBe(1);
      expect(await prisma.orderEvent.count()).toBe(1);
    });

    it('rejects a key reused with a different body', async () => {
      await place(basicOrder(), 'key-1').expect(201);
      const changed = { ...basicOrder(), items: [{ menu_item_id: dal, quantity: 2 }] };
      expectError(await place(changed, 'key-1'), 422, 'IDEMPOTENCY_KEY_REUSED');
    });

    it('keeps keys separate between customers', async () => {
      const other = await createActor(app, 'CUSTOMER');
      const mine = await place(basicOrder(), 'shared').expect(201);
      const theirs = await place(basicOrder(), 'shared', other).expect(201);
      expect(theirs.body.id).not.toBe(mine.body.id);
    });

    it('does not use up the key when the request fails', async () => {
      await place({ ...basicOrder(), restaurant_id: randomUUID() }, 'retry').expect(404);
      await place(basicOrder(), 'retry').expect(201);
    });
  });

  describe('GET /api/orders/:id', () => {
    it('is visible to its own customer, restaurant, assigned rider and admins only', async () => {
      const id = await readyOrder();
      const get = (actor: Actor) => http().get(`/api/orders/${id}`).set(actor.auth);
      expectError(await get(rider), 404, 'ORDER_NOT_FOUND');
      await giveToRider(id, true);
      for (const actor of [customer, restaurant, rider, admin]) {
        const { body } = await get(actor).expect(200);
        expect(body).toMatchObject({ id, status: 'READY', total: 15000, rider_id: rider.id });
      }
      for (const role of ['CUSTOMER', 'RESTAURANT', 'RIDER'] as const) {
        expectError(await get(await createActor(app, role)), 404, 'ORDER_NOT_FOUND');
      }
      expectError(await http().get(`/api/orders/${randomUUID()}`).set(admin.auth), 404, 'ORDER_NOT_FOUND');
      expectError(await http().get('/api/orders/123').set(admin.auth), 400, 'VALIDATION_ERROR');
    });
  });

  describe('POST /api/orders/:id/status', () => {
    it('runs the whole lifecycle and frees the rider on delivery', async () => {
      const id = await readyOrder();
      await giveToRider(id, true);
      expect(await riderLoad()).toBe(1);
      await setStatus(id, 'PICKED_UP', rider).expect(200);
      const { body } = await setStatus(id, 'DELIVERED', rider).expect(200);
      expect(body).toMatchObject({ status: 'DELIVERED', rider_id: rider.id });
      for (const field of ['accepted_at', 'ready_at', 'picked_up_at', 'delivered_at']) {
        expect(body[field]).toEqual(expect.any(String));
      }
      expect(await riderLoad()).toBe(0);
      const events = await prisma.orderEvent.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } });
      expect(events.map((e) => (e.data as { to?: string }).to ?? e.type)).toEqual([
        'ORDER_PLACED', 'PAYMENT_SUCCEEDED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED',
      ]);
    });

    it('cannot be accepted before payment', async () => {
      const id = await newOrder();
      expectError(await setStatus(id, 'ACCEPTED', restaurant), 409, 'PAYMENT_REQUIRED');
      expectError(await setStatus(id, 'ACCEPTED', admin), 409, 'PAYMENT_REQUIRED');
      await pay(id);
      await setStatus(id, 'ACCEPTED', restaurant).expect(200);
    });

    it('rejects skipped, reversed and unknown statuses', async () => {
      const id = await newOrder();
      await pay(id);
      expectError(await setStatus(id, 'READY', restaurant), 409, 'ILLEGAL_TRANSITION');
      await setStatus(id, 'ACCEPTED', restaurant).expect(200);
      await setStatus(id, 'READY', restaurant).expect(200);
      expectError(await setStatus(id, 'ACCEPTED', restaurant), 409, 'ILLEGAL_TRANSITION');
      expectError(await setStatus(id, 'EATEN', restaurant), 400, 'VALIDATION_ERROR');
    });

    it('checks the role, and that the order belongs to the caller', async () => {
      const id = await newOrder();
      await pay(id);
      expectError(await setStatus(id, 'ACCEPTED', customer), 403, 'FORBIDDEN');
      const other = await createActor(app, 'RESTAURANT');
      expectError(await setStatus(id, 'ACCEPTED', other), 404, 'ORDER_NOT_FOUND');
    });

    it('cannot be picked up without a rider, or by a rider who is not assigned', async () => {
      const id = await readyOrder();
      expectError(await setStatus(id, 'PICKED_UP', admin), 409, 'NO_RIDER_ASSIGNED');
      expectError(await setStatus(id, 'PICKED_UP', rider), 404, 'ORDER_NOT_FOUND');
    });

    it('applies 10 simultaneous deliveries once', async () => {
      const id = await readyOrder();
      await giveToRider(id, true);
      await setStatus(id, 'PICKED_UP', rider).expect(200);
      const before = await statusEvents(id);
      const responses = await Promise.all(
        Array.from({ length: 10 }, () => setStatus(id, 'DELIVERED', rider)),
      );
      expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));
      expect(await statusEvents(id)).toBe(before + 1);
      expect(await riderLoad()).toBe(0);
    });

    it('lets only one side win when accept and cancel race', async () => {
      for (let i = 0; i < 10; i++) {
        const id = await newOrder();
        await pay(id);
        const [accept, cancel] = await Promise.all([
          setStatus(id, 'ACCEPTED', restaurant),
          setStatus(id, 'CANCELLED', customer),
        ]);
        expect([accept.status, cancel.status].sort()).toEqual([200, 409]);
        expect(await statusEvents(id)).toBe(1);
      }
    });
  });

  describe('cancellation', () => {
    it('lets a customer cancel only until the restaurant accepts', async () => {
      const early = await newOrder();
      const { body } = await setStatus(early, 'CANCELLED', customer).expect(200);
      expect(body).toMatchObject({ status: 'CANCELLED', payment_status: 'PENDING' });

      const accepted = await newOrder();
      await pay(accepted);
      await setStatus(accepted, 'ACCEPTED', restaurant).expect(200);
      expectError(await setStatus(accepted, 'CANCELLED', customer), 409, 'ILLEGAL_TRANSITION');
    });

    it.each([['pending offer', false], ['active assignment', true]])(
      'releases a rider with a %s and marks the payment for refund',
      async (_, accepted) => {
        const id = await readyOrder();
        await giveToRider(id, accepted);
        const { body } = await setStatus(id, 'CANCELLED', restaurant).expect(200);
        expect(body).toMatchObject({ payment_status: 'REFUND_PENDING', rider_id: null });
        expect(await riderLoad()).toBe(0);
        expect(await prisma.deliveryOffer.count({ where: { status: 'PENDING' } })).toBe(0);
        expect(await prisma.assignment.count({ where: { status: 'ACTIVE' } })).toBe(0);
        await setStatus(id, 'CANCELLED', restaurant).expect(200); // repeat: no double release
        expect(await riderLoad()).toBe(0);
      },
    );

    it('is impossible after pickup', async () => {
      const id = await readyOrder();
      await giveToRider(id, true);
      await setStatus(id, 'PICKED_UP', rider).expect(200);
      expectError(await setStatus(id, 'CANCELLED', admin), 409, 'ILLEGAL_TRANSITION');
    });
  });
});

describe('Orders with EVAL_MODE=true', () => {
  let app: INestApplication;
  let customer: Actor;
  let restaurant: Actor;
  const place = (body: object, key: string = randomUUID()) =>
    request(app.getHttpServer())
      .post('/api/orders')
      .set(customer.auth)
      .set('Idempotency-Key', key)
      .send(body);

  beforeAll(async () => {
    app = await startApi({ EVAL_MODE: true });
    await clearDatabase(app.get(PrismaService));
    customer = await createActor(app, 'CUSTOMER');
    restaurant = await createActor(app, 'RESTAURANT');
  });
  afterAll(() => app.close());

  it('accepts inline items and still calculates the total itself', async () => {
    const response = await place({
      restaurant_id: restaurant.id,
      total: 1,
      items: [{ name: 'Thali', price: 100, quantity: 3 }, { name: 'Chai', price: 20 }],
    }).expect(201);
    expect(response.body).toMatchObject({ status: 'PLACED', total: 320, dropoff: CITY });
  });

  it('treats different spellings of the same order as the same request', async () => {
    const first = await place(
      { restaurant_id: restaurant.id, items: [{ name: 'Thali', price: 100, quantity: 1 }], dropoff: CITY },
      'spelling',
    ).expect(201);
    const second = await place(
      {
        restaurantId: restaurant.id,
        items: [{ qty: 1, unitPrice: 100, name: 'Thali' }],
        deliveryLocation: { latitude: CITY.lat, longitude: CITY.lng },
      },
      'spelling',
    ).expect(201);
    expect(second.body.id).toBe(first.body.id);
  });

  it('uses the menu price when a menu item is given, even with an inline price', async () => {
    const item = await app.get(PrismaService).menuItem.create({
      data: { restaurantId: restaurant.id, name: 'Dal', price: 15000 },
    });
    const response = await place({
      restaurant_id: restaurant.id,
      items: [{ menu_item_id: item.id, price: 1, quantity: 1 }],
    }).expect(201);
    expect(response.body.total).toBe(15000);
  });

  it.each([
    ['a price in decimals', { name: 'X', price: 1.5, quantity: 1 }],
    ['a negative price', { name: 'X', price: -5, quantity: 1 }],
    ['no price', { name: 'X', quantity: 1 }],
    ['a null item', null],
  ])('still rejects %s', async (_, item) => {
    const response = await place({ restaurant_id: restaurant.id, items: [item] }).expect(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a total that is too large', async () => {
    const items = [{ name: 'Gold', price: 10_000_000, quantity: 99 }];
    const response = await place({ restaurant_id: restaurant.id, items }).expect(400);
    expect(response.body.error.code).toBe('ORDER_TOO_LARGE');
  });
});
