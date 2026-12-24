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

const one = async (sql, args) => (await pool.query(sql, args)).rows[0];

test('parallel dispatch never exceeds capacity or assigns twice', async () => {
  await migrate();
  const [lat, lng] = [-40 - Math.random(), 100];
  const user = async (role) => (await one(
    'INSERT INTO users (role, capacity, lat, lng) VALUES ($1,1,$2,$3) RETURNING id', [role, lat, lng])).id;
  const [rider, shop, customer] = [await user('rider'), await user('restaurant'), await user('customer')];
  await saveLocation(rider, lat, lng);

  const orders = [];
  for (let i = 0; i < 5; i++) {
    orders.push((await one(
      `INSERT INTO orders (customer_id, restaurant_id, status, items, total, drop_lat, drop_lng, idem_key, request_hash)
       VALUES ($1,$2,'READY','[]',100,$3,$4,$5,'x') RETURNING id`,
      [customer, shop, lat, lng, randomUUID()])).id);
  }

  await Promise.all(orders.map((id) => dispatch(id)));
  const offers = (await pool.query('SELECT id FROM offers WHERE rider_id=$1', [rider])).rows;
  assert.equal(offers.length, 1);

  await Promise.all([acceptOffer(rider, offers[0].id), acceptOffer(rider, offers[0].id)]);
  assert.equal((await one('SELECT count(*)::int AS n FROM orders WHERE rider_id=$1', [rider])).n, 1);

  await pool.query('DELETE FROM offers WHERE order_id = ANY($1)', [orders]);
  await pool.query('DELETE FROM order_events WHERE order_id = ANY($1)', [orders]);
  await pool.query('DELETE FROM orders WHERE id = ANY($1)', [orders]);
  await pool.query('DELETE FROM users WHERE id = ANY($1)', [[rider, shop, customer]]);
  await redis.zrem('riders:geo', rider);
  await redis.zrem('riders:seen', rider);
});
