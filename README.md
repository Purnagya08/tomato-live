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
Next: dispatch, tracking, AI support, API docs.

## Notes
- Money is an integer in the smallest unit (paise).
- A repeated webhook event returns 200 with `duplicate: true` and changes nothing.
