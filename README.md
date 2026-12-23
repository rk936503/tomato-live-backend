# Tomato Live

Order dispatch and live tracking backend. NestJS, PostgreSQL, Redis, BullMQ.

**Status: Phase 1 of 10.** Only project setup and `GET /health` exist so far.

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
