import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pool, tx } from './db.js';
import { requireRole } from './auth.js';
import { ApiError, parse } from './errors.js';
import { STATUSES, checkTransition } from './state.js';
import { enqueueDispatch } from './dispatch.js';
import { attachClient, publishOrder } from './tracking.js';
import { logEvent } from './events.js';
import { limit } from './ratelimit.js';

export const ordersRouter = Router();

const newOrder = z.object({
  restaurant_id: z.string().uuid(),
  items: z.array(z.object({
    name: z.string().min(1).max(100),
    qty: z.number().int().min(1).max(50),
    price: z.number().int().min(1).max(1_000_000),
  })).min(1).max(50),
  drop: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
});

const view = (o) => ({
  id: o.id, status: o.status, total: o.total, items: o.items,
  restaurant_id: o.restaurant_id, rider_id: o.rider_id, paid: Boolean(o.paid_at),
  drop: { lat: o.drop_lat, lng: o.drop_lng },
  created_at: o.created_at, updated_at: o.updated_at,
});

export const owns = (user, o) => user.role === 'admin' ||
  { customer: o.customer_id, restaurant: o.restaurant_id, rider: o.rider_id }[user.role] === user.sub;

async function findOrder(db, id, lock = '') {
  parse(z.string().uuid(), id);
  const { rows } = await db.query(`SELECT * FROM orders WHERE id=$1 ${lock}`, [id]);
  if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  return rows[0];
}

ordersRouter.post('/', requireRole('customer'), limit('orders', 300, 60), async (req, res) => {
  const key = parse(z.string().min(1).max(200), req.get('idempotency-key'));
  const body = parse(newOrder, req.body);
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const total = body.items.reduce((sum, i) => sum + i.qty * i.price, 0);

  const restaurant = await pool.query(
    "SELECT 1 FROM users WHERE id=$1 AND role='restaurant'", [body.restaurant_id]);
  if (!restaurant.rowCount) throw new ApiError(400, 'UNKNOWN_RESTAURANT', 'Restaurant not found');

  // The unique constraint settles concurrent retries: only one insert wins.
  const inserted = await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, items, total, drop_lat, drop_lng, idem_key, request_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (customer_id, idem_key) DO NOTHING RETURNING *`,
    [req.user.sub, body.restaurant_id, JSON.stringify(body.items), total,
      body.drop.lat, body.drop.lng, key, hash]);
  if (inserted.rows[0]) {
    await logEvent(pool, inserted.rows[0].id, 'PLACED');
    return res.status(201).json(view(inserted.rows[0]));
  }

  const { rows: [existing] } = await pool.query(
    'SELECT * FROM orders WHERE customer_id=$1 AND idem_key=$2', [req.user.sub, key]);
  if (existing.request_hash !== hash) {
    throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'Key was used with a different body');
  }
  res.status(200).json(view(existing));
});

ordersRouter.get('/:id', requireRole(), async (req, res) => {
  const order = await findOrder(pool, req.params.id);
  if (!owns(req.user, order)) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  res.json(view(order));
});

ordersRouter.post('/:id/status', requireRole(), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(STATUSES) }), req.body);
  const updated = await tx(async (db) => {
    const order = await findOrder(db, req.params.id, 'FOR UPDATE');
    if (!owns(req.user, order)) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
    const problem = checkTransition(order.status, status, req.user.role);
    if (problem === 'FORBIDDEN') throw new ApiError(403, problem, 'Your role cannot make this change');
    if (problem) throw new ApiError(409, problem, `Cannot go from ${order.status} to ${status}`);
    if (status === 'ACCEPTED' && !order.paid_at) {
      throw new ApiError(409, 'PAYMENT_PENDING', 'Order is not paid yet');
    }
    const { rows } = await db.query(
      'UPDATE orders SET status=$2, updated_at=now() WHERE id=$1 RETURNING *', [order.id, status]);
    await logEvent(db, order.id, status, { by: req.user.role });
    return rows[0];
  });
  if (status === 'READY') {
    // queued after commit; if this fails, the sweeper picks the order up
    await enqueueDispatch(updated.id).catch((err) => console.error(err.message));
  }
  await publishOrder(updated.id, 'status');
  res.json(view(updated));
});

// Server-sent events: snapshot first, then status and location updates with a fresh ETA.
ordersRouter.get('/:id/track', requireRole(), async (req, res) => {
  const order = await findOrder(pool, req.params.id);
  if (!owns(req.user, order)) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  await attachClient(order.id, res);
});
