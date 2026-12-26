# Tomato Live

Order dispatch and live tracking backend. NestJS, PostgreSQL, Redis, BullMQ.

**Status:** all mandatory features M1 to M7 are built.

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

Docker must be running. No `.env` file is needed.

```bash
npm ci
npm run prisma:generate
npm run test:setup      # start the test PostgreSQL and Redis, apply migrations
npm test
npm run test:teardown   # stop them when you are done
```

Run `npm run test:setup` again after a restart or a new migration.

- Tests have their own containers (`docker-compose.test.yml`) on ports 55432 and 56379, so
  they never touch your development data or another PostgreSQL on your computer.
- All settings come from `.env.test`. Shell variables and `.env` are ignored.
- Tests delete data, so they refuse to run unless both servers are on this computer and the
  database name ends in `_test`.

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

## Menus and orders

| Endpoint | Access |
|---|---|
| `GET /api/restaurants` | Any signed-in user |
| `GET /api/restaurants/:id/menu` | Any signed-in user |
| `POST /api/restaurants/:id/menu` | That restaurant, admin |
| `PATCH /api/restaurants/:id/menu/:itemId` | That restaurant, admin |
| `POST /api/orders` | Customer. Needs an `Idempotency-Key` header |
| `GET /api/orders/:id` | Its customer, restaurant, assigned rider, admin |
| `POST /api/orders/:id/status` | See below |

```bash
curl -X POST localhost:3000/api/orders \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H "Idempotency-Key: order-1" -H "Content-Type: application/json" \
  -d '{"restaurant_id":"<id>","items":[{"menu_item_id":"<id>","quantity":2}],
       "dropoff":{"lat":30.741,"lng":76.768}}'
```

| Status change | Who | Condition |
|---|---|---|
| PLACED → ACCEPTED | Restaurant | Payment succeeded |
| ACCEPTED → READY | Restaurant | |
| READY → PICKED_UP → DELIVERED | Assigned rider | A rider is assigned |
| PLACED → CANCELLED | Customer, restaurant | |
| ACCEPTED or READY → CANCELLED | Restaurant | |

Admins can make any of these moves, with the same conditions. Sending the current status
again returns 200 and changes nothing. Cancelling a paid order sets `payment_status` to
`REFUND_PENDING`; there is no real payment provider to send the refund.

### Evaluation mode difference

With `EVAL_MODE=true`, `POST /api/orders` also accepts items without a menu, because test
restaurants have none: `{"name": "Thali", "price": 100, "quantity": 1}`. The price is in
paise for one unit. Common spellings such as `restaurantId`, `qty` and `latitude` also work.
All of this is in `src/eval/eval-order-format.ts`. With `EVAL_MODE=false` it is rejected.

## Payment webhook

`POST /api/payments/webhook` needs no token. The signature proves who the sender is.

```
X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

Send a signed test payment (reads `WEBHOOK_SECRET` from `.env`):

```bash
node scripts/send-payment.js http://localhost:3000 <order id> <amount in paise>
```

How the signature is made, in Node:

```js
const t = Math.floor(Date.now() / 1000);
const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
```

| Case | Response |
|---|---|
| Payment recorded | 200 `processed` |
| A new event for an order that is already paid | 200 `already_paid`, nothing paid again |
| Event type other than `payment.succeeded` | 200 `ignored` |
| Missing or wrong signature | 401 `INVALID_SIGNATURE` |
| Signed more than 300 seconds from now | 401 `SIGNATURE_EXPIRED` |
| Event ID already processed | 409 `EVENT_ALREADY_PROCESSED`, nothing changes |
| Amount differs from the order total | 422 `AMOUNT_MISMATCH` |

A failed event does not use up its ID, so a corrected one can be sent again. A payment for a
cancelled order is recorded as `REFUND_PENDING`.

## Riders and dispatch

| Endpoint | Purpose |
|---|---|
| `POST /api/riders/:id/location` | Send `{"lat": 30.7333, "lng": 76.7794}` every 5 seconds |
| `GET /api/riders/:id/offers` | List offers that can still be accepted |
| `POST /api/riders/:id/offers/:offerId/accept` | Accept within 30 seconds |
| `POST /api/riders/:id/offers/:offerId/reject` | Refuse, so the next rider is asked now |

Riders can only act for themselves. After 60 seconds without a ping, a rider is offline.

When an order becomes READY, the API adds a job to the queue. The worker then:

1. finds online riders within `DISPATCH_RADIUS_KM` (default 5) of the restaurant, nearest first;
2. offers the order to the first one with a free slot, and holds that slot;
3. moves on if the rider refuses or 30 seconds pass.

If no rider is free, it tries again after 1 second, then every 5 seconds, and more slowly after
10 minutes. An order that waits 15 minutes is flagged with a `DISPATCH_STALLED` event. After
24 hours the worker stops trying.

A pending offer counts towards capacity. PostgreSQL locks and constraints, not Redis, make sure
that an order never gets two riders and a rider never exceeds capacity.

## Live tracking

`GET /api/orders/:id/track` is a Server-Sent Events stream for the order's customer, restaurant,
assigned rider, or an admin.

```bash
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" localhost:3000/api/orders/<id>/track
```

Browsers' `EventSource` cannot send headers, so this one route also accepts
`?access_token=<token>`. Prefer the header: URLs often end up in logs.

| Event | When |
|---|---|
| `snapshot` | First, and after every reconnect |
| `status` | The order status changes |
| `rider_assigned` | A rider accepts |
| `location` | The rider moves. Has `lat`, `lng`, `eta_seconds` and `eta_at` |
| `tracking_unavailable` | The rider sent no location for 60 seconds |
| `heartbeat` | Every 15 seconds |
| `end` | Delivered or cancelled. The stream closes |

Without a current location, `tracking_available` is `false` and `reason` says why. A client that
reconnects with `Last-Event-ID` gets the status changes it missed; browsers do this themselves.

**ETA** = straight-line distance × 1.3 ÷ 20 km/h. Before pickup, it goes via the restaurant. It is
an approximation that knows nothing about roads or traffic.

## AI support

`POST /api/support/ask` (customers only) answers questions such as "Where is my order?" and
"Why is my order late?".

```bash
curl -X POST localhost:3000/api/support/ask -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H "Content-Type: application/json" -d '{"question":"Where is my order?","order_id":"<id>"}'
```

`order_id` is optional; without it, the newest unfinished order is used. The provider is Groq. Set
`LLM_API_KEY`, and optionally `LLM_MODEL` (default `openai/gpt-oss-120b`), on the API.

1. The server reads the facts from the database, which also checks that the order is the caller's.
2. The model must call tools (`getOrderStatus`, `getRiderLocation`, `getOrderTimeline`,
   `calculateOrderDelay`, `classifyDelayReason`). They take no arguments, so the model cannot
   choose an order or a customer.
3. The server checks the answer: every number must come from a tool result, and common English
   statements such as "was delivered" must be true.
4. If the provider fails, is too slow, or the answer does not pass, the customer gets a plain
   answer from the same data. `source` is `ai` or `fallback`.

`status`, `rider_location` and `delay` in the response always come from the database. Names,
addresses, IDs and coordinates are not sent to Groq. The customer's own question is.

Check the real provider on a running server (needs `EVAL_MODE=true`):

```bash
npm run check:support -- http://localhost:3000
```

**Delay reasons.** An order is late when its current stage, or the order as a whole, takes longer
than planned. The reason is the stage that went over the most.

| Reason | Stage | Planned |
|---|---|---|
| `PAYMENT_DELAY` | Placed → paid | 5 min |
| `RESTAURANT_PREPARATION_DELAY` | Paid → ready | 20 min |
| `RIDER_ASSIGNMENT_DELAY` | Ready → rider accepted | 2 min |
| `RIDER_TRAVEL_DELAY` | Rider accepted → delivered | 10 min + the drive |

Operations can list late orders with their reasons at `GET /api/support/delays` (admin).

## Evaluation hooks

Set `EVAL_MODE=true`. Otherwise the endpoint answers 404.

```bash
curl -X POST localhost:3000/api/eval/actors -H "Content-Type: application/json" \
  -d '{"riders":10,"restaurants":5,"customers":10,"near":{"lat":30.7333,"lng":76.7794},"rider_capacity":2}'
```

It returns IDs and tokens for ordinary users, never admins. Restaurants are exactly at `near` and
have a menu. Riders start online within 2 km and go offline after 60 seconds without a ping.

**Anyone who can reach the server can create test users while this is on.**

## Load simulator

Uses only HTTP, so it can test a deployment as well. The server needs `EVAL_MODE=true`, and
`WEBHOOK_SECRET` in your `.env` must match the server's.

```bash
npm run simulate -- --url http://localhost:3000 --riders 100 --orders 200 --seconds 60
```

It reports double assignments, capacity violations, dispatch times and success rates, and exits
with code 1 if anything went wrong. If an answer gets lost on the way, it asks again, like a real
app; this is safe because repeats never apply twice. `Response time` is what your computer
measured and `on the server` is the part the server needed, so the difference is the network. Other options: `--restaurants`, `--customers`, `--capacity`,
`--streams` (orders followed live), `--reject` (share of offers refused), `--lat`, `--lng`.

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
   | `DISPATCH_RADIUS_KM` | Optional, default `5` |
   | `LLM_API_KEY` | Groq API key. Needed on `api` only |
   | `LLM_MODEL` | Optional, default `openai/gpt-oss-120b` |

   The names before the dot must match your database service names. Railway sets `PORT`.
5. Generate a public domain for `api` only. The worker needs none.
6. Keep serverless (app sleeping) off for every service.
7. Open `https://<your-domain>/health`. It must say `"status":"ok"`, which proves that the
   database, Redis and the worker are all running.
