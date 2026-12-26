# Architecture

One deployable Node app with clear modules, backed by Postgres and Redis.

```mermaid
flowchart LR
  C[Customer] -->|REST, SSE| API
  R[Rider] -->|pings, offers| API
  K[Restaurant] -->|status| API
  P[Payment provider] -->|signed webhook| API
  subgraph API[Express app]
    A[Routes, auth, state machine]
    W[Dispatch worker]
    T[Tracking stream]
    S[Support and delay classifier]
  end
  API --> PG[(Postgres: orders, offers, events)]
  API --> RD[(Redis: GEO, queue, pub/sub, rate limits)]
```

## Request flow
1. Customer creates an order (idempotency key); payment webhook marks it paid; restaurant accepts (only if paid), then marks READY.
2. READY puts a job on the BullMQ queue. The worker finds the nearest riders (Redis GEO), skips full ones, and creates a 30 s offer for one rider.
3. The rider accepts; the order gets that rider. A timeout job (and a 5 s sweeper) re-runs dispatch for the next rider.
4. Rider pings and status changes are published on Redis; SSE clients get them with a fresh ETA.

## Data model
- `users` (role, email, password_hash, capacity, lat/lng)
- `orders` (customer, restaurant, rider, status, items, total, drop point, paid_at, `UNIQUE(customer_id, idem_key)`)
- `offers` (order, rider, status PENDING/ACCEPTED/EXPIRED, expires_at; unique index allows one PENDING offer per order)
- `payment_events` (event id primary key, for replays)
- `order_events` (append-only history that support answers come from)
- Redis: `riders:geo` (positions), `riders:seen` (last ping), `order:<id>` pub/sub channels, rate-limit counters.

## The three walkthrough questions
- **Double assignment:** offers and accepts lock the order row, then the rider row (always in that order), and re-check state under the locks. Dispatch uses `SKIP LOCKED` on riders so workers never wait on each other. A partial unique index is a last-resort backstop. Capacity counts active orders plus live offers.
- **Accept after the timeout:** the accept re-reads the offer under lock and compares `expires_at` to the database clock. Late accepts get `409 OFFER_EXPIRED`, and the order is already moving to the next rider.
- **Location writes at scale:** a ping is two O(log N) Redis writes that overwrite the previous position, so memory grows with riders, not pings, and Postgres is never touched. Offline riders are removed by an atomic Lua sweep. For many cities, shard the keys by city.

## Trade-offs
- Redis GEO over PostGIS: faster writes and simpler, but no persistence; positions rebuild within 5 s of the next ping.
- ETA is straight-line distance x 1.3 at 20 km/h: cheap and monotonic, not traffic-aware.
- Item prices come from the client (the brief has no menu); a real system would price from a menu table.
- Fixed-window rate limiter: simple and shared via Redis, but allows bursts at window edges.
- Dispatch is a 5 s sweeper plus a queue: robust to lost jobs, at the cost of a few seconds of latency when no rider is free.
- Support answers use only four read-only tools with ownership checked in code, so the model cannot reach other customers' orders or invent data.
- Free hosting: Render free web service (sleeps when idle, so an uptime monitor hits `/ping`), Render free Key Value for Redis, and Neon free Postgres (no expiry, sleeps after 5 idle minutes, so the first request after a quiet spell is slightly slower). The dispatch sweeper polls Postgres only while orders are active, so an idle app lets Neon sleep and stay inside its free compute allowance.
