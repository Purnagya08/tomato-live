import { Router } from 'express';
import { z } from 'zod';
import { pool } from './db.js';
import { requireRole } from './auth.js';
import { ApiError, parse } from './errors.js';
import { loadEvents } from './events.js';
import { classifyDelay } from './classify.js';
import { limit } from './ratelimit.js';
import { trackingState } from './tracking.js';

export const supportRouter = Router();
const DONE = ['DELIVERED', 'CANCELLED'];

// Access rules live here in code, never in the prompt: the model cannot read other people's orders.
async function loadOrder(user, id) {
  if (!z.string().uuid().safeParse(id).success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid order id');
  const { rows: [o] } = await pool.query('SELECT * FROM orders WHERE id=$1', [id]);
  if (!o || (user.role !== 'admin' && o.customer_id !== user.sub)) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  return o;
}

const TOOLS = [
  { name: 'list_my_orders', description: "List the customer's most recent orders (id, status, created_at).",
    input_schema: { type: 'object', properties: {} } },
  { name: 'get_order_status', description: 'Current status, payment, rider assignment, live rider location and ETA of one order.',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] } },
  { name: 'get_order_timeline', description: 'Timestamped history of everything that happened to one order.',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] } },
  { name: 'classify_delay', description: 'Which step of the order exceeded its normal time, from the timeline.',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] } },
];

async function runTool(user, name, input = {}) {
  try {
    if (name === 'list_my_orders') {
      const { rows } = await pool.query(
        `SELECT id, status, created_at FROM orders WHERE ($1 OR customer_id=$2)
         ORDER BY created_at DESC LIMIT 5`, [user.role === 'admin', user.sub]);
      return { orders: rows };
    }
    const order = await loadOrder(user, input.order_id);
    if (name === 'get_order_status') {
      const s = await trackingState(order.id);
      return { order_id: order.id, status: order.status, paid: Boolean(order.paid_at),
        rider_assigned: Boolean(order.rider_id), rider_location: s.rider, eta_seconds: s.eta_seconds,
        last_update: order.updated_at };
    }
    const events = await loadEvents(pool, order.id);
    if (name === 'get_order_timeline') return { events };
    if (name === 'classify_delay') return classifyDelay(order.status, events);
    return { error: `Unknown tool ${name}` };
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Lookup failed' };
  }
}

const SYSTEM = `You are Tomato's order support assistant. Answer ONLY from tool results.
Always call a tool before stating anything about an order. If a tool returns no data or an error,
say you could not find it. Never guess a status, time or reason. Keep answers to 2-3 short sentences.
If the customer gives no order id, call list_my_orders and use their latest active order.`;

async function askModel(user, question, orderId) {
  const messages = [{ role: 'user', content: orderId ? `${question}\n(Order id: ${orderId})` : question }];
  const used = [];
  for (let round = 0; round < 6; round++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5', max_tokens: 600, system: SYSTEM, tools: TOOLS, messages }),
    });
    if (!res.ok) throw new Error(`model returned ${res.status}`);
    const { content } = await res.json();
    messages.push({ role: 'assistant', content });
    const calls = content.filter((b) => b.type === 'tool_use');
    if (!calls.length) return { answer: content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), used };
    const results = [];
    for (const c of calls) {
      used.push(c.name);
      results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(await runTool(user, c.name, c.input)) });
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error('too many tool rounds');
}

const STATUS_TEXT = {
  PLACED: (s) => (s.paid ? 'is paid and waiting for the restaurant to accept it' : 'is placed and waiting for payment'),
  ACCEPTED: () => 'has been accepted and is being prepared',
  READY: (s) => (s.rider_assigned ? 'is ready and a rider is on the way to collect it' : 'is ready and we are finding a rider'),
  PICKED_UP: (s) => `is on its way to you${s.eta_seconds != null ? `, about ${Math.max(1, Math.round(s.eta_seconds / 60))} min away` : ''}`,
  DELIVERED: () => 'was delivered',
  CANCELLED: () => 'was cancelled',
};
const REASON_TEXT = {
  PAYMENT_DELAY: 'payment took longer than usual to confirm',
  RESTAURANT_SLOW_TO_ACCEPT: 'the restaurant was slow to accept it',
  RESTAURANT_SLOW_TO_PREPARE: 'the restaurant is taking longer than usual to prepare it',
  NO_RIDER_AVAILABLE: 'it took a while to find a free rider nearby',
  RIDERS_NOT_ACCEPTING: 'several riders did not accept it in time',
  PICKUP_DELAY: 'the rider is taking longer than usual to reach the restaurant',
  SLOW_DELIVERY: 'the delivery trip is taking longer than usual',
};

// Same tools, plain rules: used when no API key is set or the model call fails.
async function askRules(user, question, orderId) {
  const used = [];
  let id = orderId;
  if (!id) {
    used.push('list_my_orders');
    const { orders } = await runTool(user, 'list_my_orders');
    const pick = orders.find((o) => !DONE.includes(o.status)) ?? orders[0];
    if (!pick) return { answer: "I couldn't find any orders on your account.", used, order_id: null };
    id = pick.id;
  }
  used.push('get_order_status');
  const s = await runTool(user, 'get_order_status', { order_id: id });
  if (s.error) return { answer: `I couldn't find that order: ${s.error}.`, used, order_id: id };
  let answer = `Your order ${STATUS_TEXT[s.status](s)}.`;
  if (/late|delay|why|slow|long|still/i.test(question) && !DONE.includes(s.status)) {
    used.push('classify_delay');
    const c = await runTool(user, 'classify_delay', { order_id: id });
    answer += c.delayed
      ? ` It is running late because ${REASON_TEXT[c.primary]}.`
      : ' I can see no delay: every step so far is within its normal time.';
  }
  return { answer, used, order_id: id };
}

supportRouter.post('/ask', requireRole('customer', 'admin'), limit('support', 20, 60), async (req, res) => {
  const { question, order_id } = parse(z.object({
    question: z.string().min(3).max(500), order_id: z.string().uuid().optional(),
  }), req.body);
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const out = await askModel(req.user, question, order_id);
      return res.json({ ...out, order_id: order_id ?? null, source: 'model' });
    } catch (err) {
      console.error('Support model failed, using rules:', err.message);
    }
  }
  res.json({ ...(await askRules(req.user, question, order_id)), source: 'rules' });
});

// For ops: every in-flight order older than 10 minutes, with the step that went wrong.
supportRouter.get('/delays', requireRole('admin'), async (req, res) => {
  const { rows: orders } = await pool.query(
    `SELECT id, status, created_at FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')
     AND created_at < now() - interval '10 minutes' ORDER BY created_at LIMIT 100`);
  const { rows: events } = await pool.query(
    'SELECT order_id, type, at FROM order_events WHERE order_id = ANY($1) ORDER BY at, id', [orders.map((o) => o.id)]);
  const delays = [];
  for (const o of orders) {
    const c = classifyDelay(o.status, events.filter((e) => e.order_id === o.id));
    if (c.delayed) delays.push({ order_id: o.id, status: o.status, ...c });
  }
  res.json({ delays });
});
