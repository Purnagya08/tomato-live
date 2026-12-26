import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { config } from './config.js';
import { pool, tx } from './db.js';
import { ApiError } from './errors.js';
import { nearestRiders } from './locations.js';
import { logEvent } from './events.js';

export const OFFER_MS = 30_000;
const RADIUS_KM = 5;

export const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
export const queue = new Queue('dispatch', {
  connection,
  defaultJobOptions: { removeOnComplete: true, removeOnFail: 100 },
});
// The sweeper only polls Postgres while this key exists, so an idle app lets a serverless database sleep.
const markActive = () => connection.set('dispatch:active', '1', 'EX', 600);
export const enqueueDispatch = async (orderId, delay = 0) => {
  await markActive();
  return queue.add('dispatch', { orderId }, { delay });
};

// Lock order is always order row, then rider row, to avoid deadlocks.
const lockOrder = async (db, id) =>
  (await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id])).rows[0];

const activeOrders = async (db, riderId) => (await db.query(
  "SELECT count(*)::int AS n FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP')",
  [riderId])).rows[0].n;

const liveOffers = async (db, riderId) => (await db.query(
  "SELECT count(*)::int AS n FROM offers WHERE rider_id=$1 AND status='PENDING' AND expires_at > clock_timestamp()",
  [riderId])).rows[0].n;

// Safe to run any number of times for the same order.
export async function dispatch(orderId) {
  const offer = await tx(async (db) => {
    const order = await lockOrder(db, orderId);
    if (!order || order.status !== 'READY' || order.rider_id) return null;

    const expired = await db.query(
      "UPDATE offers SET status='EXPIRED' WHERE order_id=$1 AND status='PENDING' AND expires_at <= clock_timestamp() RETURNING rider_id",
      [orderId]);
    for (const e of expired.rows) await logEvent(db, orderId, 'OFFER_EXPIRED', { rider_id: e.rider_id });
    const live = await db.query("SELECT 1 FROM offers WHERE order_id=$1 AND status='PENDING'", [orderId]);
    if (live.rowCount) return null;

    const { rows: [shop] } = await db.query('SELECT lat, lng FROM users WHERE id=$1', [order.restaurant_id]);
    // restaurants without saved coordinates fall back to the drop point
    const candidates = await nearestRiders(shop.lat ?? order.drop_lat, shop.lng ?? order.drop_lng, RADIUS_KM, 200);
    const { rows: tried } = await db.query(
      "SELECT rider_id FROM offers WHERE order_id=$1 AND created_at > now() - interval '2 minutes'", [orderId]);
    const skip = new Set(tried.map((t) => t.rider_id));
    // One query drops riders already at capacity. Only a hint: the locked check below decides.
    const { rows: roomy } = await db.query(
      `SELECT u.id FROM users u WHERE u.id = ANY($1) AND u.capacity >
         (SELECT count(*) FROM orders o WHERE o.rider_id=u.id AND o.status IN ('READY','PICKED_UP')) +
         (SELECT count(*) FROM offers f WHERE f.rider_id=u.id AND f.status='PENDING' AND f.expires_at > clock_timestamp())`,
      [candidates.map((c) => c.id)]);
    const open = new Set(roomy.map((r) => r.id));

    for (const { id } of candidates) {
      if (skip.has(id) || !open.has(id)) continue;
      // SKIP LOCKED: if another worker is deciding about this rider, move on
      const { rows: [rider] } = await db.query(
        "SELECT capacity FROM users WHERE id=$1 AND role='rider' FOR NO KEY UPDATE SKIP LOCKED", [id]);
      if (!rider) continue;
      if (await activeOrders(db, id) + await liveOffers(db, id) >= rider.capacity) continue;
      const { rows: [created] } = await db.query(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         VALUES ($1,$2, clock_timestamp() + $3 * interval '1 millisecond') RETURNING id`,
        [orderId, id, OFFER_MS]);
      await logEvent(db, orderId, 'OFFER_CREATED', { rider_id: id });
      return created;
    }
    return null;
  });
  if (offer) await enqueueDispatch(orderId, OFFER_MS + 500); // timeout check
  return offer;
}

export const listOffers = async (riderId) => (await pool.query(
  `SELECT f.id AS offer_id, f.order_id FROM offers f JOIN orders o ON o.id = f.order_id
   WHERE f.rider_id=$1 AND f.status='PENDING' AND f.expires_at > clock_timestamp()
     AND o.status='READY' ORDER BY f.created_at`, [riderId])).rows;

export async function acceptOffer(riderId, offerId) {
  return tx(async (db) => {
    const find = 'SELECT * FROM offers WHERE id=$1 AND rider_id=$2';
    const { rows: [first] } = await db.query(find, [offerId, riderId]);
    if (!first) throw new ApiError(404, 'NOT_FOUND', 'Offer not found');

    const order = await lockOrder(db, first.order_id);
    const { rows: [rider] } = await db.query(
      'SELECT capacity FROM users WHERE id=$1 FOR NO KEY UPDATE', [riderId]);
    // re-read under the lock; the first read may be out of date
    const { rows: [offer] } = await db.query(
      'SELECT *, expires_at > clock_timestamp() AS live FROM offers WHERE id=$1 FOR UPDATE', [offerId]);
    const result = { offer_id: offerId, order_id: order.id };

    if (offer.status === 'ACCEPTED') return result; // retried request
    if (offer.status !== 'PENDING' || !offer.live) {
      throw new ApiError(409, 'OFFER_EXPIRED', 'Offer has expired');
    }
    if (order.status !== 'READY' || order.rider_id) {
      throw new ApiError(409, 'ORDER_UNAVAILABLE', 'Order is no longer available');
    }
    if (await activeOrders(db, riderId) >= rider.capacity) {
      throw new ApiError(409, 'AT_CAPACITY', 'You cannot carry more orders');
    }
    await db.query('UPDATE orders SET rider_id=$2, updated_at=now() WHERE id=$1', [order.id, riderId]);
    await db.query("UPDATE offers SET status='ACCEPTED' WHERE id=$1", [offerId]);
    await logEvent(db, order.id, 'RIDER_ASSIGNED', { rider_id: riderId });
    return result;
  });
}

export function startDispatch() {
  const worker = new Worker('dispatch', (job) => dispatch(job.data.orderId), { connection, concurrency: 10 });
  worker.on('failed', (_job, err) => console.error('Dispatch failed:', err.message));

  markActive().catch(() => {}); // after a restart, look for waiting orders once
  setInterval(async () => {
    try {
      if (!(await connection.get('dispatch:active'))) return;
      const { rows } = await pool.query(
        `SELECT id FROM orders o WHERE status='READY' AND rider_id IS NULL AND NOT EXISTS
           (SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status='PENDING' AND f.expires_at > now())
         ORDER BY updated_at LIMIT 200`);
      await Promise.all(rows.map((r) => enqueueDispatch(r.id)));
    } catch (err) {
      console.error('Sweep failed:', err.message);
    }
  }, 5000);
}
