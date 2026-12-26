# Tomato Live

Backend for food-order dispatch and live tracking: orders, payments, rider locations, dispatch to the nearest free rider, live tracking with ETA, and an AI support assistant. Design notes are in [ARCHITECTURE.md](ARCHITECTURE.md).

- **Live:** `<add your Render URL>` (API docs at `/docs`, health at `/health`)
- **Stack:** Node 22, Express 5, Postgres, Redis (GEO, BullMQ queue, pub/sub), JWT.

## Setup
```
docker compose up -d        # Postgres on 5433, Redis on 6379
cp .env.example .env
npm install
npm test                    # needs the containers running
npm start                   # http://localhost:3000
npm run simulate            # 200 orders, 100 moving riders
```
`.env.example` lists every variable. `EVAL_HOOKS=true` enables `POST /api/eval/actors`; `SEED_DEMO=true` creates the demo logins below; `ANTHROPIC_API_KEY` (optional) switches support answers to Claude.

## Test logins
All use password `Tomato#Demo1` (created when `SEED_DEMO=true`): `admin@tomato.test`, `customer@tomato.test`, `restaurant@tomato.test`, `rider@tomato.test`. Log in with `POST /api/auth/login`.

## Feature status
| Item | Status |
|---|---|
| M1 Auth, roles, validation, one error format | Done |
| M2 Order state machine, idempotent creation | Done |
| M3 Rider locations (Redis GEO), offline after 60 s | Done |
| M4 Dispatch: nearest rider, 30 s offers, race-safe | Done |
| M5 Live tracking (SSE) with ETA | Done |
| M6 Signed, idempotent payment webhook | Done |
| M7 AI support with tool calls, delay classification | Done (Claude mode needs an API key; rule-based mode otherwise) |
| G1 Dispatch race tests | Done (300 orders vs 100 riders) |
| G2 Simulator | Done (`npm run simulate`) |
| Bonus: rate limiting | Done |
| Bonus: batching, surge-aware assignment | Not done |

## Notes
- Money is an integer in the smallest unit. A repeated webhook event returns 200 with `duplicate: true`.
- Track stream: `GET /api/orders/:id/track` (SSE). Send a Bearer token, or `?token=` from a browser. Events: `snapshot`, `status`, `rider_assigned`, `location`, each with `eta_seconds`.
- Rate limits return 429: auth 20/min per IP, support 20/min per user, order creation 300/min per user.
- Admin tokens from the test hook need `EVAL_ADMINS=true` and are off in production.

## AI usage log
I used AI heavily and ran, tested and committed everything myself, one phase at a time.
- **Claude (Anthropic):** wrote the code for each phase: foundation and payments, rider locations, dispatch, tracking and ETA, AI support, docs and simulator, deployment files, and these documents.
- **Codex:** used once to diagnose a missing-files problem; its replacement code was discarded in favour of the Claude version.
- **What I did:** ran every phase and its manual checks, fixed environment problems (ports, Docker), chose the hosting, and reviewed the results before each commit.
- **In the product:** support answers can use Claude through the Anthropic API; without a key a rule-based path uses the same tools.

## Deploy (free tier)
1. **Neon:** create a free project (region Singapore), copy the direct connection string (it ends in `?sslmode=require`).
2. **Render:** New > Blueprint > pick this repo. When asked for `DATABASE_URL`, paste the Neon string. `render.yaml` sets the other variables and a free Key Value (Redis).
3. Check `/health` (database and Redis) and `/docs`.
4. **Keep awake:** point a free uptime monitor at `/ping` every 5 to 10 minutes, so Render's free web service does not sleep.
