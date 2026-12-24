# Tomato Live
Order dispatch and live tracking backend.

## Run
    docker compose up -d
    cp .env.example .env
    npm install
    npm start
    npm test

## Status
Done: auth and roles, order state machine, idempotent creation, payment webhook, eval actors, rider locations (Redis GEO, offline after 60 s).
Also done: queue-based dispatch, live tracking (SSE), AI support, API docs, rate limiting, simulator.
Next: deployment.

## Notes
- Money is an integer in the smallest unit (paise).
- A repeated webhook event returns 200 with `duplicate: true` and changes nothing.

## Dispatch
- READY orders are queued; a worker offers each to the nearest rider with spare capacity within 5 km.
- One live offer per order. It expires after 30 s and the next rider is tried.
- Offer and accept lock the order row, then the rider row, so capacity checks cannot race.
- A late accept gets 409 `OFFER_EXPIRED`.
- A 5 s sweeper requeues waiting orders (no rider free, or a lost job).

## Live tracking
`GET /api/orders/:id/track` is a server-sent-events stream (customer, restaurant, assigned rider or admin).
Send `Authorization: Bearer <jwt>`, or `?token=<jwt>` from a browser EventSource.
- `snapshot` on connect, then `status`, `rider_assigned` and `location` events.
- Each event: `{type, order_id, status, rider: {lat, lng} | null, eta_seconds | null, at}`.
- ETA = straight-line distance x 1.3 at 20 km/h; before pickup it includes the leg to the restaurant.
- Events go through Redis pub/sub, so any server instance can serve any viewer.
- The stream closes after DELIVERED or CANCELLED.

## AI support
`POST /api/support/ask` with `{question, order_id?}` (customer or admin).
- The assistant can only use four tools: `list_my_orders`, `get_order_status`, `get_order_timeline`, `classify_delay`.
- Tools read live data and enforce ownership in code, so answers cannot come from another customer's order.
- With `ANTHROPIC_API_KEY` set, Claude plans the tool calls and words the answer; its prompt forbids guessing.
- Without a key, or if the model call fails, a rule-based answerer uses the same tools (`source: "rules"`).
- `GET /api/support/delays` (admin) lists in-flight orders older than 10 min with the step that went wrong.
- Delay codes: PAYMENT_DELAY, RESTAURANT_SLOW_TO_ACCEPT, RESTAURANT_SLOW_TO_PREPARE, NO_RIDER_AVAILABLE,
  RIDERS_NOT_ACCEPTING, PICKUP_DELAY, SLOW_DELIVERY. Thresholds are in `src/classify.js`.
- Every step is recorded in `order_events`, which is what "why is it late?" is answered from.

## API docs, limits and load testing
- Interactive docs: `/docs` (Swagger UI from a CDN); raw spec: `/docs/openapi.json`.
- Rate limits (Redis, shared across instances, return 429 with `Retry-After`): auth 20/min per IP, support 20/min per user, order creation 300/min per user. Rider pings and webhooks are not limited.
- Simulator: `node scripts/simulate.js` creates 200 orders and 100 moving riders (env: `ORDERS`, `RIDERS`, `BASE_URL`) and reports double assignments, capacity breaches and assignment latency.
- Race test: `test/dispatch-race.test.js` runs 300 orders against 100 riders at once.
