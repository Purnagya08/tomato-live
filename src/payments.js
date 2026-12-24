import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { tx } from './db.js';
import { config } from './config.js';
import { ApiError, parse } from './errors.js';
import { logEvent } from './events.js';

export function verifySignature(header, raw, secret, now = Date.now() / 1000) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match || Math.abs(now - Number(match[1])) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${match[1]}.`).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}

const event = z.object({
  id: z.string().min(1).max(200),
  type: z.literal('payment.succeeded'),
  data: z.object({ order_id: z.string().uuid(), amount: z.number().int() }),
});

export async function webhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifySignature(req.get('x-signature'), raw, config.webhookSecret)) {
    throw new ApiError(401, 'BAD_SIGNATURE', 'Signature check failed');
  }
  let json;
  try { json = JSON.parse(raw); } catch { throw new ApiError(400, 'INVALID_JSON', 'Malformed JSON body'); }
  const { id, data } = parse(event, json);

  const duplicate = await tx(async (db) => {
    const { rows: [order] } = await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [data.order_id]);
    if (!order) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
    const seen = await db.query('SELECT 1 FROM payment_events WHERE id=$1', [id]);
    if (seen.rowCount) return true;
    if (order.total !== data.amount) throw new ApiError(422, 'AMOUNT_MISMATCH', 'Amount does not match');
    if (order.status === 'CANCELLED') throw new ApiError(409, 'ORDER_CANCELLED', 'Order was cancelled');
    await db.query('INSERT INTO payment_events (id, order_id) VALUES ($1,$2)', [id, order.id]);
    await db.query('UPDATE orders SET paid_at=COALESCE(paid_at, now()) WHERE id=$1', [order.id]);
    await logEvent(db, order.id, 'PAID', { event_id: id });
    return false;
  });
  res.json({ received: true, duplicate });
}
