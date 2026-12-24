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
Also done: queue-based dispatch, live tracking (SSE).
Next: AI support, API docs.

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
