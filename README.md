# Tomato Live

Backend for food-order dispatch and live tracking. A customer places and pays for an order, the restaurant prepares it, the nearest free rider is offered the delivery, and the customer watches the rider move live with an ETA that keeps updating. Built to handle many orders at once without ever assigning one order to two riders or giving a rider more than they can carry.

- **Live API:** https://tomato-live-rlbi.onrender.com
- **Interactive docs (Swagger):** https://tomato-live-rlbi.onrender.com/docs
- **Health:** `/health` (checks Postgres and Redis) and `/ping` (instant, no database)
- **Design notes:** [ARCHITECTURE.md](ARCHITECTURE.md)

**Stack:** Node 22, Express 5, Postgres (Neon), Redis (GEO, BullMQ queue, pub/sub, rate limits), JWT, Zod, Docker.

## Try it in two minutes

1. Open `/docs`.
2. Call `POST /api/auth/login` with a [test login](#test-logins) and copy the `token`.
3. Click **Authorize**, paste the token, and try the other endpoints.

The live demo is on free hosting. If it has been idle, the first request can take up to a minute; a monitor pings `/ping` every 5 minutes to keep it awake.

## Test logins

All four use the password `Tomato#Demo1`:

| Role | Email |
|---|---|
| Admin | `admin@tomato.test` |
| Customer | `customer@tomato.test` |
| Restaurant | `restaurant@tomato.test` |
| Rider | `rider@tomato.test` |

They are created at startup when `SEED_DEMO=true`. For automated testing, `POST /api/eval/actors` creates any number of riders, restaurants and customers with ready-made tokens (see [Test hooks](#test-hooks)).

## Feature status

| Item | Status | Notes |
|---|---|---|
| M1 Auth, roles, validation, one error format | Done | JWT, four roles, Zod validation, errors always `{"error":{"code","message","details"}}` |
| M2 Order state machine, idempotent creation | Done | Illegal moves return 409; `Idempotency-Key` header |
| M3 Rider locations | Done | Redis GEO; riders silent for 60 s go offline |
| M4 Dispatch | Done | Queue worker, nearest rider, 30 s offers, race-safe |
| M5 Live tracking with ETA | Done | Server-sent events |
| M6 Payments | Done | Signed webhook, replay-safe, gates order acceptance |
| M7 AI support and delay classification | Done | Tool-based answers; Claude mode needs an API key (see below) |
| G1 Dispatch race tests | Done | 300 orders vs 100 riders, all in parallel |
| G2 Simulator | Done | 200 orders, 100 moving riders |
| Bonus: rate limiting | Done | Redis, shared across instances |
| Bonus: batching, surge-aware assignment | Not done | |

## How it works

**Order lifecycle**

| From | To | Who can do it |
|---|---|---|
| PLACED | ACCEPTED | restaurant, admin (only after payment succeeded) |
| PLACED | CANCELLED | customer, restaurant, admin |
| ACCEPTED | READY | restaurant, admin |
| ACCEPTED | CANCELLED | restaurant, admin |
| READY | PICKED_UP | assigned rider, admin |
| READY | CANCELLED | admin |
| PICKED_UP | DELIVERED | assigned rider, admin |

Anything else returns `409 ILLEGAL_TRANSITION`; the wrong role returns `403`. Status changes lock the order row, so two simultaneous requests cannot both succeed.

**Idempotent orders:** the same customer sending the same `Idempotency-Key` with the same body gets the same order back (`200`, no duplicate). The same key with a different body returns `409`. A database unique constraint settles concurrent retries.

**Payments:** the mock provider calls `POST /api/payments/webhook` with header `X-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. The server checks the signature in constant time against the raw bytes, rejects timestamps more than 5 minutes old, requires the amount to equal the order total, and stores each event id so a replay changes nothing (`200`, `duplicate: true`).

**Rider locations:** each ping is two Redis writes (a GEO position and a last-seen time) that overwrite the previous one, so storage grows with riders, not pings. A background sweep removes riders silent for 60 seconds.

**Dispatch:** when an order becomes READY it is queued (never handled inside the HTTP request). The worker finds riders within 5 km of the restaurant, skips full ones, and offers the order to the nearest. The rider has 30 seconds to accept; after that the offer expires and the next rider is tried. Safety comes from locking in a fixed order (order row, then rider row), re-checking everything under the locks, `SKIP LOCKED` so workers never wait on each other, a unique index allowing one live offer per order, and counting both active orders and live offers against a rider's capacity. A late accept returns `409 OFFER_EXPIRED`. A 5-second sweeper re-queues orders that are still waiting.

**Live tracking:** `GET /api/orders/:id/track` is a server-sent-events stream for the order's customer, restaurant, assigned rider or an admin. Send `Authorization: Bearer <jwt>`, or `?token=<jwt>` from a browser. Events: `snapshot` (on connect), `status`, `rider_assigned`, `location`. Each carries `status`, the rider position and `eta_seconds`. ETA is straight-line distance x 1.3 at 20 km/h and includes the leg to the restaurant before pickup. Events travel over Redis pub/sub, so any server instance can serve any viewer. The stream closes after DELIVERED or CANCELLED.

**AI support:** `POST /api/support/ask` with `{"question": "...", "order_id": "..."}` (order id optional). The assistant can only use four read-only tools: `list_my_orders`, `get_order_status`, `get_order_timeline`, `classify_delay`. Each tool reads live data and checks ownership in code, so answers cannot come from another customer's order and cannot be invented. Every step of an order is recorded in `order_events`, and a deterministic classifier names the step that ran over its normal time. Delay codes: `PAYMENT_DELAY`, `RESTAURANT_SLOW_TO_ACCEPT`, `RESTAURANT_SLOW_TO_PREPARE`, `NO_RIDER_AVAILABLE`, `RIDERS_NOT_ACCEPTING`, `PICKUP_DELAY`, `SLOW_DELIVERY`. `GET /api/support/delays` (admin) lists in-flight orders older than 10 minutes with the step that went wrong. With `ANTHROPIC_API_KEY` set, Claude chooses the tool calls and words the answer; without a key, or if the model call fails, a rule-based answerer uses the same tools (the response says `"source": "rules"` or `"model"`). The deployed demo runs in rule-based mode.

**Rate limits** (429 with `Retry-After`): login and register 20/min per IP, support questions 20/min per user, order creation 300/min per user. Rider pings and the payment webhook are not limited.

## API overview

Full details and request bodies are in `/docs`.

| Method and path | Who | Purpose |
|---|---|---|
| `POST /api/auth/register` | anyone | Create a customer, restaurant or rider account |
| `POST /api/auth/login` | anyone | Get a JWT |
| `POST /api/orders` | customer | Create an order (`Idempotency-Key` header required) |
| `GET /api/orders/:id` | owner, admin | Get an order |
| `POST /api/orders/:id/status` | restaurant, rider, customer, admin | Move an order along |
| `GET /api/orders/:id/track` | owner, admin | Live tracking stream (SSE) |
| `POST /api/payments/webhook` | payment provider | Signed payment event |
| `POST /api/riders/:id/location` | the rider | Location ping (every 5 s) |
| `GET /api/riders/:id/offers` | the rider | Live offers: `{"offers":[{"offer_id","order_id"}]}` |
| `POST /api/riders/:id/offers/:offerId/accept` | the rider | Accept an offer |
| `POST /api/support/ask` | customer, admin | Ask about an order |
| `GET /api/support/delays` | admin | Delayed in-flight orders with causes |
| `POST /api/eval/actors` | test hook | Create riders, restaurants, customers |

## Test hooks

- `POST /api/eval/actors` with `{"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2}` returns `{"riders": [{"id","token","capacity"}], "restaurants": [{"id","token"}], "customers": [{"id","token"}]}`. Enabled with `EVAL_HOOKS=true`. New riders start online at the `near` point.
- Payment webhook secret is `whsec_aiopen_r2_test` (set via `WEBHOOK_SECRET`).
- Order JSON includes `id`, `status` and `total`.
- Admin tokens from the hook need `EVAL_ADMINS=true` and are off on the deployment.

## Run locally

You need Node 22 or newer and Docker.

```bash
docker compose up -d        # Postgres on port 5433, Redis on 6379
cp .env.example .env
npm install
npm test                    # needs the containers running
npm start                   # http://localhost:3000
npm run simulate            # 200 orders, 100 moving riders (server must be running)
```

**Environment variables** (see `.env.example`):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `REDIS_URL` | Redis connection string (default `redis://localhost:6379`) |
| `JWT_SECRET` | Signs login tokens |
| `WEBHOOK_SECRET` | Payment webhook signing secret |
| `PORT` | HTTP port (default 3000) |
| `EVAL_HOOKS` | `true` enables `POST /api/eval/actors` |
| `EVAL_ADMINS` | `true` lets that hook create admin tokens (local testing only) |
| `SEED_DEMO` | `true` creates the demo logins at startup |
| `ANTHROPIC_API_KEY` | Optional: Claude-powered support answers |
| `ANTHROPIC_MODEL` | Optional: model name for support answers |

## Testing

`npm test` runs 10 tests:

- State machine: illegal moves and wrong roles are rejected
- Webhook signature: forged, wrong-secret and stale events are rejected
- Rider locations: nearest-first ordering and offline detection
- Dispatch: parallel dispatch never exceeds capacity or assigns twice
- Dispatch race: 300 orders against 100 riders (capacity 2) all at once; no order has two riders, no rider has more than two, exactly 200 get assigned
- ETA: distance maths, and the ETA shrinks as the rider approaches
- Delay classification: on-time orders, the step that overran most, repeated expired offers

`npm run simulate` creates 200 orders over about 90 seconds with 100 riders that ping every 5 seconds, accept offers, pick up and deliver. It reports double assignments, capacity breaches and assignment latency. Results from my runs:

| Where | Delivered | Double assignments | Capacity breaches | Ready to accepted (p50 / p95) |
|---|---|---|---|---|
| Laptop (Docker Postgres and Redis) | 200 of 200 | 0 | 0 | about 0.6 s / 1.0 s |
| Live (Render free tier, Neon) | 200 of 200 | 0 | 0 | about 1.9 s / 4.5 s |

## Deployment

Free tier throughout:

- **Render** runs the app (Docker, from `Dockerfile` and `render.yaml`) and a Key Value store for Redis.
- **Neon** hosts Postgres (no expiry on the free plan, sleeps after 5 idle minutes).
- **UptimeRobot** pings `/ping` every 5 minutes so Render's free service does not sleep. `/ping` never touches the database, and the dispatch sweeper polls Postgres only while orders are active, so Neon can sleep when the app is idle.

To redeploy from scratch: create a free Neon project, then in Render choose New, Blueprint, select this repo, and paste the Neon connection string when asked for `DATABASE_URL`.

## Project structure

```
src/
  server.js      app setup, routes, startup
  auth.js        register, login, JWT roles
  orders.js      order API and state changes
  state.js       legal order transitions
  payments.js    signed webhook
  riders.js      location pings, offers, accept
  locations.js   Redis GEO storage and offline sweep
  dispatch.js    queue worker, offers, safe accept
  tracking.js    SSE stream and Redis pub/sub
  eta.js         distance and ETA
  support.js     AI support tools and endpoints
  classify.js    delay classification
  events.js      order event history
  ratelimit.js   Redis rate limiter
  openapi.js, docs.js    API docs
  db.js, redis.js, config.js, errors.js, seed.js, eval.js
scripts/simulate.js
test/            unit and integration tests
```

## Limitations and trade-offs

- Item prices come from the client, because the brief has no menu. A real system would price from a menu table.
- ETA is straight-line distance with a fixed speed, not traffic-aware.
- Rate limiting is a fixed window, which allows short bursts at window edges.
- Redis GEO is not persistent; positions rebuild within one ping (5 s) after a restart.
- Not built: batching two orders to one rider, and surge-aware assignment.
- Claude-powered support answers are implemented but need an API key; the live demo uses the rule-based path.
- The demo logins and the test hook are intentionally open for evaluation. A production deployment would remove them.
- On free hosting the first request after a long idle period can be slow.

## AI usage log

I used AI as a pair programmer and worked through the project in phases, running and committing each one myself.

- **Claude (Anthropic):** generated the first version of most of the code: auth and payments, rider locations, dispatch, tracking and ETA, AI support, docs, simulator and deployment files, and drafts of these documents.
- **Codex:** used once to diagnose files missing from my project; I discarded its replacement code.
- **What I did:** ran every phase and checked it by hand (idempotent retries, signed webhooks, live SSE tracking, cross-customer access checks), ran the 300-order race test and 200-order simulator locally and against the live deployment, fixed environment problems (Docker, ports, DNS), chose and set up the free hosting (Render, Neon, UptimeRobot), and reviewed each phase before committing.
- **In the product:** support answers can use Claude through the Anthropic API; without a key a rule-based path uses the same tools.