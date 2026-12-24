# Tomato Live

Order dispatch and live tracking backend. NestJS, PostgreSQL, Redis, BullMQ.

**Status: Phase 2 of 10.** Working so far: accounts, login, roles, the database schema and `GET /health`.

## Run with Docker

```bash
cp .env.example .env
# Put the output of `openssl rand -hex 32` in JWT_SECRET
docker compose up --build
curl localhost:3000/health
```

API docs: http://localhost:3000/docs

## Run without Docker for the app

Needs Node 22.12 or newer.

```bash
docker compose up -d postgres redis
npm ci
npm run prisma:generate
npm run db:migrate
npm run start:dev          # API
npm run start:worker:dev   # worker, in a second terminal
```

## Tests

Tests use the `tomato_test` database and Redis database 1.

```bash
npm run typecheck
npm test
```

## Health

| Result | HTTP | Meaning |
|---|---|---|
| `ok` | 200 | Database, Redis and worker are up |
| `degraded` | 200 | API works, but no worker is running |
| `error` | 503 | Database or Redis is unreachable |

## Accounts and roles

| Endpoint | Access |
|---|---|
| `POST /api/auth/register` | Public. Roles: CUSTOMER, RESTAURANT, RIDER |
| `POST /api/auth/login` | Public |
| `GET /api/users/me` | Any signed-in user |

Send the token as `Authorization: Bearer <token>`. It lasts 24 hours.

Admins cannot register over HTTP. Create one from the command line:

```bash
docker compose run --rm -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='12+ characters' \
  api node dist/scripts/create-admin.js
```

Every error has the same shape:

```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "email must be an email" } }
```

## Money

All amounts are whole numbers of paise. `100` means ₹1.00.

## Deploy to Railway

One project with four services: Postgres, Redis, `api` and `worker`.

1. Create a project and add PostgreSQL and Redis from Railway's database menu.
2. Add a service from this GitHub repo and name it `api`. In its settings, set the
   config file path to `/railway.api.json`.
3. Add the same repo again as `worker`, with the config file path `/railway.worker.json`.
4. Set these variables on **both** `api` and `worker`:

   | Variable | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
   | `REDIS_URL` | `${{Redis.REDIS_URL}}` |
   | `JWT_SECRET` | Output of `openssl rand -hex 32`, the same on both |
   | `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` |
   | `EVAL_MODE` | `true` |

   The names before the dot must match your database service names. Railway sets `PORT`.
5. Generate a public domain for `api` only. The worker needs none.
6. Keep serverless (app sleeping) off for every service.
7. Open `https://<your-domain>/health`. It must say `"status":"ok"`, which proves that the
   database, Redis and the worker are all running.
