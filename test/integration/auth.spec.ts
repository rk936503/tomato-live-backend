import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { Roles } from '../../src/auth/auth.decorators';
import { PrismaService } from '../../src/prisma/prisma.service';
import { RedisService } from '../../src/redis/redis.service';
import { clearDatabase, clearRedis, startApi } from '../helpers/app';

/** Exists only in this test, to exercise the global guards and error filter. */
@Controller('probe')
class ProbeController {
  @Get('rider')
  @Roles('RIDER')
  rider() {
    return { ok: true };
  }

  @Get('crash')
  crash() {
    throw new Error('secret internal detail');
  }

  @Post('body')
  body() {
    return { ok: true };
  }
}

const customer = {
  email: 'Asha@Example.com ',
  password: 'correct-horse-battery',
  name: 'Asha',
  role: 'CUSTOMER',
};

describe('Authentication and authorization', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const register = (body: object) => http().post('/api/auth/register').send(body);

  beforeAll(async () => {
    app = await startApi({}, [ProbeController]);
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await clearDatabase(prisma);
    await clearRedis(app.get(RedisService)); // login attempts are counted there
  });
  afterAll(() => app.close());

  function expectError(response: request.Response, status: number, code: string): void {
    expect(response.status).toBe(status);
    expect(response.body).toEqual({
      success: false,
      error: { code, message: expect.any(String) },
    });
  }

  describe('register and login', () => {
    it('registers, logs in and identifies the user, without exposing the password', async () => {
      const created = await register(customer).expect(201);
      expect(created.text).not.toMatch(/password|hash/i);
      expect(created.body.user).toMatchObject({ email: 'asha@example.com', role: 'CUSTOMER' });

      const login = await http()
        .post('/api/auth/login')
        .send({ email: 'ASHA@example.com', password: customer.password })
        .expect(200);
      const me = await http().get('/api/users/me').set(bearer(login.body.token)).expect(200);
      expect(me.body).toEqual(created.body.user);

      const stored = await prisma.user.findUniqueOrThrow({ where: { id: me.body.id } });
      expect(stored.passwordHash).not.toContain(customer.password);
    });

    it('creates the matching profile, sharing the user ID', async () => {
      const location = { lat: 30.7333, lng: 76.7794 };
      const restaurant = await register({ ...customer, email: 'r@x.com', role: 'RESTAURANT', location });
      const rider = await register({ ...customer, email: 'd@x.com', role: 'RIDER', capacity: 99 });
      expect(await prisma.restaurant.findMany()).toEqual([{ id: restaurant.body.user.id, ...location }]);
      // The client sent capacity 99; the unknown field is ignored.
      expect(await prisma.rider.findMany()).toEqual([
        { id: rider.body.user.id, capacity: 2, currentLoad: 0 },
      ]);
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
      await register(customer).expect(201);
      const wrong = await http()
        .post('/api/auth/login')
        .send({ email: 'asha@example.com', password: 'wrong-password' });
      const unknown = await http()
        .post('/api/auth/login')
        .send({ email: 'nobody@example.com', password: 'wrong-password' });
      expectError(wrong, 401, 'INVALID_CREDENTIALS');
      expect(unknown.body).toEqual(wrong.body);
    });

    it('allows only one of ten simultaneous sign-ups with the same email', async () => {
      const responses = await Promise.all(Array.from({ length: 10 }, () => register(customer)));
      expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
      responses.filter((r) => r.status !== 201).forEach((r) => expectError(r, 409, 'EMAIL_TAKEN'));
      expect(await prisma.user.count()).toBe(1);
      expect(await prisma.customer.count()).toBe(1);
    });

    it('cannot log in to an account that has no password', async () => {
      await prisma.user.create({ data: { email: 'eval@x.com', name: 'Eval', role: 'RIDER' } });
      const response = await http()
        .post('/api/auth/login')
        .send({ email: 'eval@x.com', password: 'no-such-user' });
      expectError(response, 401, 'INVALID_CREDENTIALS');
    });
  });

  describe('validation', () => {
    it.each([
      ['a self-registered admin', { role: 'ADMIN' }, 'role'],
      ['an invalid email', { email: 'nope' }, 'email'],
      ['a short password', { password: 'short' }, 'password'],
      ['a restaurant without a location', { role: 'RESTAURANT' }, 'location'],
      ['a latitude out of range', { location: { lat: 91, lng: 0 } }, 'location.lat'],
      ['a location that is not an object', { location: 'here' }, 'location'],
      ['a password that is not a string', { password: { a: 1 } }, 'password'],
    ])('rejects %s', async (_, change, field) => {
      const response = await register({ ...customer, ...change });
      expectError(response, 400, 'VALIDATION_ERROR');
      expect(response.body.error.message).toContain(field);
      expect(await prisma.user.count()).toBe(0);
    });
  });

  describe('tokens', () => {
    const id = '7f7c1d53-6a6e-4d0b-9c39-0a3f2f5f7b11';
    const cases: [string, () => string | undefined][] = [
      ['no token', () => undefined],
      ['a malformed token', () => 'not-a-token'],
      ['a token signed with another secret', () =>
        new JwtService().sign({ role: 'ADMIN' }, { secret: 'x'.repeat(40), subject: id })],
      ['an expired token', () => app.get(JwtService, { strict: false }).sign(
        { role: 'CUSTOMER' }, { subject: id, expiresIn: -1 })],
      ['an unsigned token (alg none)', () => {
        const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: id, role: 'ADMIN' })}.`;
      }],
      ['a token with an unknown role', () => app.get(JwtService, { strict: false }).sign(
        { role: 'SUPERUSER' }, { subject: id })],
    ];

    it.each(cases)('rejects %s', async (_, makeToken) => {
      const token = makeToken();
      const response = await http().get('/api/users/me').set(token ? bearer(token) : {});
      expectError(response, 401, 'UNAUTHORIZED');
    });
  });

  it('enforces roles', async () => {
    const asCustomer = (await register(customer)).body.token;
    const asRider = (await register({ ...customer, email: 'd@x.com', role: 'RIDER' })).body.token;
    expectError(await http().get('/api/probe/rider').set(bearer(asCustomer)), 403, 'FORBIDDEN');
    await http().get('/api/probe/rider').set(bearer(asRider)).expect(200);
  });

  describe('error format', () => {
    it('hides the details of unexpected errors', async () => {
      const { token } = (await register(customer)).body;
      const response = await http().get('/api/probe/crash').set(bearer(token));
      expectError(response, 500, 'INTERNAL_ERROR');
      expect(response.text).not.toContain('secret internal detail');
    });

    it('covers unknown routes, malformed JSON and oversized bodies', async () => {
      expectError(await http().get('/api/nope'), 404, 'NOT_FOUND');
      const post = () => http().post('/api/auth/login').set('Content-Type', 'application/json');
      expectError(await post().send('{"email": '), 400, 'BAD_REQUEST');
      expectError(await post().send(`{"email":"${'a'.repeat(200_000)}"}`), 413, 'PAYLOAD_TOO_LARGE');
    });
  });
});
