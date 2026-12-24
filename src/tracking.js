import Redis from 'ioredis';
import { config } from './config.js';
import { pool } from './db.js';
import { redis } from './redis.js';
import { riderPosition } from './locations.js';
import { etaSeconds } from './eta.js';

const sub = new Redis(config.redisUrl);
const clients = new Map(); // orderId -> Set of open responses on THIS instance
const TERMINAL = ['DELIVERED', 'CANCELLED'];

export async function trackingState(orderId, override) {
  const { rows: [o] } = await pool.query(
    `SELECT o.id, o.status, o.rider_id, o.drop_lat, o.drop_lng, s.lat AS shop_lat, s.lng AS shop_lng
     FROM orders o JOIN users s ON s.id = o.restaurant_id WHERE o.id=$1`, [orderId]);
  if (!o) return null;
  const rider = o.rider_id ? (override ?? await riderPosition(o.rider_id)) : null;
  const tracking = rider && ['READY', 'PICKED_UP'].includes(o.status);
  return {
    order_id: o.id, status: o.status, rider,
    eta_seconds: tracking
      ? etaSeconds(o.status, rider, { lat: o.shop_lat, lng: o.shop_lng }, { lat: o.drop_lat, lng: o.drop_lng })
      : null,
    at: new Date().toISOString(),
  };
}

// Goes through Redis pub/sub, so it reaches viewers on any server instance.
export async function publishOrder(orderId, type, override) {
  try {
    const state = await trackingState(orderId, override);
    if (state) await redis.publish(`order:${orderId}`, JSON.stringify({ type, ...state }));
  } catch (err) {
    console.error('Publish failed:', err.message);
  }
}

const frame = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

sub.psubscribe('order:*');
sub.on('pmessage', (_pattern, channel, message) => {
  const open = clients.get(channel.slice('order:'.length));
  if (!open) return;
  const event = JSON.parse(message);
  for (const res of open) {
    res.write(frame(event.type, event));
    if (TERMINAL.includes(event.status)) res.end();
  }
});

export async function attachClient(orderId, res) {
  res.set({
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
    Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  if (!clients.has(orderId)) clients.set(orderId, new Set());
  clients.get(orderId).add(res); // join before the snapshot so no event is missed

  const state = await trackingState(orderId);
  res.write(frame('snapshot', { type: 'snapshot', ...state }));
  if (TERMINAL.includes(state.status)) return res.end();

  const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
  res.on('close', () => {
    clearInterval(beat);
    const open = clients.get(orderId);
    open?.delete(res);
    if (open?.size === 0) clients.delete(orderId);
  });
}
