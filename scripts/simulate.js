// Usage: node scripts/simulate.js   (server must run with EVAL_HOOKS=true)
// Env: BASE_URL, ORDERS=200, RIDERS=100, SPREAD_SECONDS=90, TIMEOUT_SECONDS=300
import { createHmac, randomUUID } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const ORDERS = +(process.env.ORDERS ?? 200), RIDERS = +(process.env.RIDERS ?? 100);
const SPREAD = +(process.env.SPREAD_SECONDS ?? 90), TIMEOUT = +(process.env.TIMEOUT_SECONDS ?? 300);
const SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
const NEAR = { lat: 12.97, lng: 77.59 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (d) => (Math.random() - 0.5) * d;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

async function api(method, path, token, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method, body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const stats = { created: 0, delivered: 0, failed: 0, errors: {}, readyAt: new Map(), latencies: [], assignedBy: new Map(), maxActive: 0 };
const countError = (label, r) => { const k = `${label} ${r.status} ${r.json?.error?.code ?? ''}`; stats.errors[k] = (stats.errors[k] ?? 0) + 1; };

async function pay(order) {
  const raw = JSON.stringify({ id: `evt_${order.id}`, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  await fetch(`${BASE}/api/payments/webhook`, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'x-signature': `t=${t},v1=${v1}` } });
}

async function placeOrder(actors) {
  const customer = pick(actors.customers), shop = pick(actors.restaurants);
  const created = await api('POST', '/api/orders', customer.token, {
    restaurant_id: shop.id, items: [{ name: 'Meal', qty: 1, price: 25000 }],
    drop: { lat: NEAR.lat + jitter(0.04), lng: NEAR.lng + jitter(0.04) },
  }, { 'Idempotency-Key': randomUUID() });
  if (created.status !== 201) return countError('create', created);
  stats.created++;
  const id = created.json.id;
  await pay(created.json);
  await api('POST', `/api/orders/${id}/status`, shop.token, { status: 'ACCEPTED' });
  await sleep(1000 + Math.random() * 2000); // preparation time
  const ready = await api('POST', `/api/orders/${id}/status`, shop.token, { status: 'READY' });
  if (ready.status === 200) stats.readyAt.set(id, Date.now()); else countError('ready', ready);
}

async function deliver(rider, orderId) {
  await sleep(2000);
  await api('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'PICKED_UP' });
  await sleep(4000);
  const done = await api('POST', `/api/orders/${orderId}/status`, rider.token, { status: 'DELIVERED' });
  if (done.status === 200) stats.delivered++; else countError('deliver', done);
}

async function riderLoop(rider, state) {
  const pos = { lat: NEAR.lat + jitter(0.04), lng: NEAR.lng + jitter(0.04) };
  let lastPing = 0;
  rider.active = 0;
  while (!state.done) {
    if (Date.now() - lastPing >= 5000) { // riders drift a little between pings
      lastPing = Date.now(); pos.lat += jitter(0.002); pos.lng += jitter(0.002);
      await api('POST', `/api/riders/${rider.id}/location`, rider.token, pos);
    }
    if (rider.active < rider.capacity) {
      const { json } = await api('GET', `/api/riders/${rider.id}/offers`, rider.token);
      for (const offer of json.offers ?? []) {
        if (rider.active >= rider.capacity) break;
        const res = await api('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token);
        if (res.status !== 200) { countError('accept', res); continue; }
        rider.active++; stats.maxActive = Math.max(stats.maxActive, rider.active);
        if (!stats.assignedBy.has(offer.order_id)) stats.assignedBy.set(offer.order_id, new Set());
        stats.assignedBy.get(offer.order_id).add(rider.id);
        const ready = stats.readyAt.get(offer.order_id);
        if (ready) stats.latencies.push(Date.now() - ready);
        deliver(rider, offer.order_id).finally(() => { rider.active--; });
      }
    }
    await sleep(1000);
  }
}

const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : 0);

const made = await api('POST', '/api/eval/actors', null, { riders: RIDERS, restaurants: 5, customers: 20, near: NEAR, rider_capacity: 2 });
if (made.status !== 201) { console.error('Could not create actors (is EVAL_HOOKS=true?)', made.json); process.exit(2); }
const actors = made.json;
const state = { done: false };
const loops = actors.riders.map((r) => riderLoop(r, state));
console.log(`Simulating ${ORDERS} orders, ${RIDERS} riders (capacity 2) over ~${SPREAD}s...`);
const started = Date.now();
const placing = Array.from({ length: ORDERS }, (_, i) => sleep((i * SPREAD * 1000) / ORDERS).then(() => placeOrder(actors)));
const ticker = setInterval(() => console.log(`  ${Math.round((Date.now() - started) / 1000)}s: created ${stats.created}, delivered ${stats.delivered}`), 15000);
await Promise.all(placing);
while (stats.delivered < stats.created && Date.now() - started < TIMEOUT * 1000) await sleep(1000);
state.done = true; clearInterval(ticker); await Promise.all(loops);

const doubles = [...stats.assignedBy.values()].filter((s) => s.size > 1).length;
const capacityBreaches = stats.maxActive > 2 ? 1 : 0;
console.log(`
Orders created:      ${stats.created}/${ORDERS}
Orders delivered:    ${stats.delivered}
Double assignments:  ${doubles}
Capacity breaches:   ${capacityBreaches} (max carried at once: ${stats.maxActive})
READY -> accepted:   p50 ${pct(stats.latencies, 0.5)} ms, p95 ${pct(stats.latencies, 0.95)} ms
Other responses:     ${JSON.stringify(stats.errors)}`);
process.exit(doubles || capacityBreaches || stats.delivered < stats.created ? 1 : 0);
