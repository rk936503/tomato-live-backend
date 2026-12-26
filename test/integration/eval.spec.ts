import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { RiderLocationService } from '../../src/locations/rider-location.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { CITY } from '../helpers/actors';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';

const body = { riders: 10, restaurants: 5, customers: 10, near: CITY, rider_capacity: 3 };

describe('POST /api/eval/actors', () => {
  let app: INestApplication;
  const create = (payload: object, target = app) =>
    request(target.getHttpServer()).post('/api/eval/actors').send(payload);
  const get = (path: string, token: string) =>
    request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    app = await startApi({ EVAL_MODE: true });
  });
  beforeEach(async () => {
    await clearDatabase(app.get(PrismaService));
    await clearRedis(app.get(RedisService));
  });
  afterAll(() => app.close());

  it('answers in the exact agreed format', async () => {
    const { body: actors } = await create(body).expect(201);
    const actor = { id: expect.any(String), token: expect.any(String) };
    expect(actors).toEqual({
      riders: Array(10).fill({ ...actor, capacity: 3 }),
      restaurants: Array(5).fill(actor),
      customers: Array(10).fill(actor),
    });
  });

  it('gives every actor a working token with the right role and ID', async () => {
    const { body: actors } = await create(body).expect(201);
    for (const [list, role] of [['riders', 'RIDER'], ['restaurants', 'RESTAURANT'], ['customers', 'CUSTOMER']]) {
      for (const { id, token } of actors[list]) {
        const me = await get('/api/users/me', token).expect(200);
        expect(me.body).toMatchObject({ id, role });
      }
    }
    expect(await app.get(PrismaService).user.count({ where: { role: 'ADMIN' } })).toBe(0);
  });

  it('puts restaurants at "near" and riders online around it', async () => {
    const { body: actors } = await create(body).expect(201);
    const restaurants = await app.get(PrismaService).restaurant.findMany();
    expect(restaurants.every((r) => r.lat === CITY.lat && r.lng === CITY.lng)).toBe(true);
    const online = await app.get(RiderLocationService).findNearest(CITY, 2.1);
    expect(online.map((r) => r.id).sort()).toEqual(actors.riders.map((r: { id: string }) => r.id).sort());
    const menu = await get(`/api/restaurants/${restaurants[0].id}/menu`, actors.customers[0].token);
    expect(menu.body.items).toHaveLength(3);
  });

  it('works without optional parts, and rejects bad input', async () => {
    const { body: actors } = await create({ riders: 1, near: CITY }).expect(201);
    expect(actors).toMatchObject({ riders: [{ capacity: 2 }], restaurants: [], customers: [] });
    for (const bad of [
      { ...body, near: undefined },
      { ...body, riders: -1 },
      { ...body, riders: 501 },
      { ...body, rider_capacity: 0 },
      { ...body, near: { lat: 'x', lng: 0 } },
    ]) {
      const response = await create(bad).expect(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('does not exist when EVAL_MODE is off', async () => {
    const normal = await startApi({ EVAL_MODE: false });
    const response = await create(body, normal);
    await normal.close();
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });
});
