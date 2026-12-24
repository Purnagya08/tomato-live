import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });

export async function tx(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export const migrate = () => pool.query(`
  CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    role text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
    email text UNIQUE,
    password_hash text,
    capacity int NOT NULL DEFAULT 2 CHECK (capacity > 0),
    lat double precision,
    lng double precision
  );
  CREATE TABLE IF NOT EXISTS orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL REFERENCES users,
    restaurant_id uuid NOT NULL REFERENCES users,
    rider_id uuid REFERENCES users,
    status text NOT NULL DEFAULT 'PLACED',
    items jsonb NOT NULL,
    total int NOT NULL,
    drop_lat double precision NOT NULL,
    drop_lng double precision NOT NULL,
    paid_at timestamptz,
    idem_key text NOT NULL,
    request_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (customer_id, idem_key)
  );
  CREATE TABLE IF NOT EXISTS payment_events (
    id text PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders,
    received_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS offers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders,
    rider_id uuid NOT NULL REFERENCES users,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','EXPIRED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_live_offer ON offers (order_id) WHERE status = 'PENDING';
  CREATE INDEX IF NOT EXISTS offers_rider ON offers (rider_id, status);
  CREATE INDEX IF NOT EXISTS orders_rider ON orders (rider_id, status);
  CREATE TABLE IF NOT EXISTS order_events (
    id bigserial PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders,
    type text NOT NULL,
    detail jsonb NOT NULL DEFAULT '{}',
    at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, at);
`);
