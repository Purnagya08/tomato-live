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
`);
