# Architecture

Tomato Live assigns ready food orders to nearby riders and lets customers follow them live. It is a
**modular monolith**: one codebase and one image, run as two processes.

- **API**: HTTP and Server-Sent Events. It never runs the dispatch algorithm.
- **Worker**: takes dispatch jobs from the queue.

**PostgreSQL is the source of truth.** Redis makes things fast (positions, queue, messages,
counters). If Redis loses its data, dispatch slows down, but no order can get two riders.

```mermaid
flowchart LR
  C[Customer] & R[Restaurant] & D[Rider] -->|HTTPS + JWT| API
  P[Payment provider] -->|signed webhook| API
  API -->|SSE| C
  API <-->|orders, offers, payments| PG[(PostgreSQL)]
  API -->|positions, jobs, messages| RD[(Redis)]
  RD -->|jobs| W[Worker]
  RD -->|messages| API
  W <-->|offers| PG
  W -->|nearest riders| RD
  API -->|questions, tool results| G[Groq LLM]
```

## Modules

| Folder in `src/` | Responsibility |
|---|---|
| `auth` | Register, login, JWT, role checks. Every route is protected unless marked `@Public()` |
| `users` | User accounts |
| `restaurants` | Restaurants and menus |
| `orders` | Order creation, idempotency, state machine, cancellation |
| `payments` | Webhook signature, replay protection, payment state |
| `locations` | Rider pings, online/offline, nearest-rider search |
| `riders` | List, accept and reject offers; capacity slots |
| `dispatch` | Queue (used by both processes), dispatch algorithm and processor (worker only) |
| `tracking` | SSE streams, ETA |
| `support` | AI support, delay reasons |
| `eval` | Test actors and the inline order format, only with `EVAL_MODE=true` |
| `common`, `config`, `prisma`, `redis`, `health`, `worker` | Errors, validation, rate limits, settings, connections, health, worker start |

Controllers handle HTTP. Services hold the rules and use Prisma directly: a repository layer would
only repeat Prisma's methods.

## Database

```mermaid
erDiagram
  users ||--o| customers : is
  users ||--o| restaurants : is
  users ||--o| riders : is
  users ||--o{ idempotency_records : sends
  restaurants ||--o{ menu_items : offers
  customers ||--o{ orders : places
  restaurants ||--o{ orders : prepares
  orders ||--|{ order_items : contains
  menu_items |o--o{ order_items : "copied into"
  orders ||--|| payments : has
  orders ||--o{ delivery_offers : "offered in"
  riders ||--o{ delivery_offers : receives
  delivery_offers ||--o| assignments : becomes
  orders ||--o{ assignments : "carried by"
  riders ||--o{ assignments : carries
  orders ||--o{ order_events : logs
  orders |o--o{ webhook_events : "paid by"
  riders ||--o{ rider_location_history : "sampled in"
```

- Customers, restaurants and riders use the **user's ID as their primary key**, so an ownership
  check compares the token with the URL, without a query.
- Money is a whole number of **paise**. Order items copy the name and price, so later menu changes
  never alter an old order.
- `order_events` is append-only. It serves the audit trail, SSE replay and delay analysis.

Rules that hold even if the code has a bug:

| Constraint | Guarantees |
|---|---|
| Partial unique index `assignments_one_live_per_order` | One order never has two riders |
| Partial unique index `delivery_offers_one_pending_per_order` | An order is offered to one rider at a time |
| `CHECK (current_load BETWEEN 0 AND capacity)` on `riders` | A rider never exceeds capacity |
| Primary key of `webhook_events` | A payment event is applied once |
| Unique `(user_id, key)` in `idempotency_records` | One order per idempotency key |

## Order state machine

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED : restaurant, only when paid
  ACCEPTED --> READY : restaurant
  READY --> PICKED_UP : assigned rider
  PICKED_UP --> DELIVERED : assigned rider
  PLACED --> CANCELLED : customer, restaurant
  ACCEPTED --> CANCELLED : restaurant
  READY --> CANCELLED : restaurant
  DELIVERED --> [*]
  CANCELLED --> [*]
```

`order-state-machine.ts` is a table of these moves; anything else is rejected. Admins can make any
listed move under the same conditions. Repeating the current status returns 200 and does nothing.
Cancelling withdraws the offer, frees the rider and marks a paid order for refund.

Payment is a separate field (`PENDING`, `PAID`, `REFUND_PENDING`), because an order can be placed
and unpaid.

## Dispatch

```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant Q as Queue (Redis)
  participant W as Worker
  participant P as PostgreSQL
  participant D as Rider
  R->>A: status READY
  A->>P: commit
  A->>Q: job (ID = order ID)
  A-->>R: 200
  Q->>W: job
  W->>Q: online riders within 5 km, nearest first
  W->>P: lock order, take a rider's slot, create offer (30 s)
  W->>Q: run again when the offer expires
  D->>A: accept
  A->>P: lock order, check, create assignment
  A-->>D: 200
```

`DispatchService.run(orderId)` looks at the current state and does the next step:

1. The order is not READY, or already has a rider: finished.
2. The pending offer has expired: mark it and free that rider's slot.
3. An offer is still pending: come back when it expires.
4. Otherwise, offer the order to the nearest online rider with a free slot.
5. Nobody is free: try again later.

Because it always starts from the current state, it can run any number of times, on any number of
workers. A rider who timed out can be asked again in the next round; one who refused cannot.

### Capacity

`riders.current_load` = **pending offers + active assignments**. An offer takes a slot (+1),
accepting keeps it (0), and rejecting, expiring, delivering or cancelling gives it back (−1), always
in the same transaction as the change itself. A rider can therefore always carry what they accept.

## Concurrency

| Race | Protection |
|---|---|
| Two workers, one order | Both lock the order row with `SELECT ... FOR UPDATE`. The second sees the first one's offer |
| Two orders, one rider's last slot | The rider row is locked while the slot is taken. `SKIP LOCKED` lets the other order move on to the next rider |
| Accept at the deadline | Accept and expiry lock the same order row. The time is read **after** getting the lock, with `clock_timestamp()` |
| Accept and cancel | Same lock: one finishes before the other looks |
| Same request sent twice at once | Unique index. The loser's transaction is rolled back and returns the winner's order |
| Same payment event sent twice at once | `INSERT ... ON CONFLICT DO NOTHING` on the event ID |

**No deadlocks:** every transaction locks the order first, then at most one rider.

**A late accept** gets 409 `OFFER_EXPIRED`, whether or not the worker has noticed the expiry yet.

Redis locks are not used: a lock can expire while its owner is still working. Database locks end
with the transaction, exactly when the data is saved.

## Queue and retries

- One BullMQ job per order. The order ID is the job ID, so duplicates cannot exist.
- The same job is put back with a delay for offer expiry and for retries.
- No free rider: again after 1 s, then every 5 s; after 10 minutes every 30 s; after an hour every
  5 minutes. After 15 minutes the order is flagged as `DISPATCH_STALLED`; after 24 hours it stops.
- Unexpected errors, such as a short database outage: 5 attempts, 2 s apart.
- **Lost jobs:** every 10 seconds the worker asks PostgreSQL for READY orders without a rider or a
  running offer and adds their jobs again. This covers a crash between commit and queue, and a
  Redis that lost its data.

## Rider locations

| Data | Where | Why |
|---|---|---|
| Current position | Redis GEO set | One small overwrite per ping, and fast radius search |
| Last ping time | Redis sorted set | Silent riders are found by time |
| History | PostgreSQL, at most one point per rider per 30 s | Enough for audits, few writes |

Before each search, a Lua script removes riders who were silent for over 60 seconds. It is atomic,
so a new ping cannot get lost in between. The search itself is `GEOSEARCH ... ASC`.

**Scaling writes:** 10,000 riders pinging every 5 seconds are 2,000 small Redis updates and about
333 PostgreSQL inserts per second, instead of 2,000 inserts. Next steps would be batched history
inserts and one GEO set per city.

## Live tracking

Server-Sent Events, because updates only go one way and browsers reconnect by themselves.

1. A ping is published on the rider's Redis channel, a status change on the order's channel.
2. Each API process has one subscriber connection and subscribes only to channels that an open
   stream needs. Customer and rider can therefore be connected to different processes.
3. A status message only says "something changed". The stream then reads new rows from
   `order_events`, so a lost or repeated message cannot show anything wrong. It also checks with
   every heartbeat (15 s).
4. The event ID is the SSE ID. After a reconnect, `Last-Event-ID` returns exactly what was missed.

Memory stays bounded: positions are skipped for slow clients, a client 256 KB behind is
disconnected, and everything is released when a stream closes.

**ETA** = straight-line distance × 1.3 ÷ 20 km/h, via the restaurant before pickup. Without a
position from the last 60 seconds there is no ETA, only the reason.

## Payment webhook

1. The HMAC-SHA256 covers the **exact bytes received**, before the JSON is validated.
2. Signatures are compared in constant time.
3. The signed time must be within 300 seconds, which stops old captured requests.
4. The event ID is a primary key, which stops repeats within that time (409).
5. The amount must equal the order total (422).
6. Event, payment and log entry are saved in one transaction. A failed event does not use up its
   ID, so a corrected one can be sent again.

## AI support

The LLM phrases answers; it does not decide facts.

- Ownership is checked in the database before anything is sent to Groq.
- The tools take **no arguments**, so the model cannot choose an order or a customer.
- The answer is checked: every number must come from a tool result, and common English statements
  must be true. Otherwise, or if Groq fails or takes over 12 seconds, the customer gets a plain
  answer from the same data.
- Delay reasons are plain code (`delay.ts`): the stage that went over its planned time the most.

## Rate limiting

Requests are counted per account and minute in Redis. Not per IP address, because many riders can
share one. Login is counted per email, 10 a minute. If Redis fails, requests are allowed: an
unavailable service would be worse than an unlimited one.

## Scaling

50,000 orders a day are 0.6 per second on average, and perhaps 3 per second at mealtimes.

| Part | How it grows |
|---|---|
| API | Stateless apart from open streams. Add processes; Redis connects them |
| Worker | Add processes, or raise `concurrency`. Locks keep it safe |
| PostgreSQL | One server is enough here. Later: a connection pooler, a read replica, old events moved out |
| Redis | One server is enough here. Later: separate servers for queue and locations, one GEO set per city |

## Trade-offs

| Decision | Gain | Cost |
|---|---|---|
| Modular monolith | One thing to deploy and debug | Parts cannot use different languages or release times |
| One offer at a time | Fair to the nearest rider, simple to prove correct | Slower than offering to several riders at once |
| Pending offers hold a slot | An accepted offer can always be carried | A silent rider holds a slot for 30 s |
| `SKIP LOCKED` | No waiting, no deadlocks | Under heavy load, an order can go to the second-nearest rider |
| Job added after the commit, plus a sweep | Simpler than an outbox table | A lost job is found after up to 10 s |
| Stateless JWT | No database query per request | A token works until it expires, up to 24 h |
| Fixed-minute rate limits | One counter per account | Up to twice the limit around the turn of a minute |
| Simple ETA | No map service needed, always explainable | Knows nothing about roads and traffic |

## Known limits

- Refunds are only marked, because there is no real payment provider.
- Location history and idempotency records are never deleted.
- In languages other than English, only the numbers in AI answers are checked. The `status`,
  `rider_location` and `delay` fields always come from the database.
