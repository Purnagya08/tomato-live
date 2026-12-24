import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.loadEnvFile('.env'); // needs Postgres and Redis running
const { pool, migrate } = await import('../src/db.js');
const { redis } = await import('../src/redis.js');
const { saveLocation } = await import('../src/locations.js');
const { dispatch, acceptOffer, queue, connection } = await import('../src/dispatch.js');

after(async () => {
  await queue.close();
  await Promise.all([connection.quit(), redis.quit(), pool.end()]);
});

test('100 riders (capacity 2), 300 orders, all parallel: no double assignment, no overload', { timeout: 120_000 }, async () => {
  await migrate();
  const [lat, lng] = [-60 - Math.random(), 100];
  const ins = async (role, cap) => (await pool.query(
    'INSERT INTO users (role, capacity, lat, lng) VALUES ($1,$2,$3,$4) RETURNING id', [role, cap, lat, lng])).rows[0].id;
  const shop = await ins('restaurant', 2), customer = await ins('customer', 2);
  const riders = (await pool.query(
    "INSERT INTO users (role, capacity, lat, lng) SELECT 'rider', 2, $1, $2 FROM generate_series(1,100) RETURNING id", [lat, lng])).rows.map((r) => r.id);
  await Promise.all(riders.map((id) => saveLocation(id, lat + (Math.random() - 0.5) * 0.02, lng + (Math.random() - 0.5) * 0.02)));
  const orders = (await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, status, items, total, drop_lat, drop_lng, idem_key, request_hash)
     SELECT $1,$2,'READY','[]',100,$3,$4, gen_random_uuid()::text,'x' FROM generate_series(1,300) RETURNING id`,
    [customer, shop, lat, lng])).rows.map((o) => o.id);

  for (let round = 0; round < 15; round++) {
    await Promise.all(orders.map((id) => dispatch(id)));
    const { rows: pending } = await pool.query(
      "SELECT id, rider_id FROM offers WHERE order_id = ANY($1) AND status='PENDING'", [orders]);
    if (!pending.length) break;
    await Promise.all(pending.map((o) => acceptOffer(o.rider_id, o.id))); // everyone accepts at once
  }

  const dupes = await pool.query(
    "SELECT order_id FROM offers WHERE order_id = ANY($1) AND status='ACCEPTED' GROUP BY order_id HAVING count(*) > 1", [orders]);
  const overloaded = await pool.query(
    'SELECT rider_id FROM orders WHERE rider_id = ANY($1) GROUP BY rider_id HAVING count(*) > 2', [riders]);
  const assigned = (await pool.query('SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND rider_id IS NOT NULL', [orders])).rows[0].n;
  assert.equal(dupes.rowCount, 0);
  assert.equal(overloaded.rowCount, 0);
  assert.equal(assigned, 200); // 100 riders x capacity 2; the other 100 orders keep waiting

  await pool.query('DELETE FROM offers WHERE order_id = ANY($1)', [orders]);
  await pool.query('DELETE FROM order_events WHERE order_id = ANY($1)', [orders]);
  await pool.query('DELETE FROM orders WHERE id = ANY($1)', [orders]);
  await pool.query('DELETE FROM users WHERE id = ANY($1)', [[...riders, shop, customer]]);
  await redis.zrem('riders:geo', ...riders);
  await redis.zrem('riders:seen', ...riders);
});
