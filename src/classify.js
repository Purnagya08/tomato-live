// [code, from event, to event, allowed seconds]
export const PHASES = [
  ['PAYMENT_DELAY', 'PLACED', 'PAID', 300],
  ['RESTAURANT_SLOW_TO_ACCEPT', 'PAID', 'ACCEPTED', 300],
  ['RESTAURANT_SLOW_TO_PREPARE', 'ACCEPTED', 'READY', 1200],
  ['NO_RIDER_AVAILABLE', 'READY', 'RIDER_ASSIGNED', 120],
  ['PICKUP_DELAY', 'RIDER_ASSIGNED', 'PICKED_UP', 600],
  ['SLOW_DELIVERY', 'PICKED_UP', 'DELIVERED', 1800],
];

// Pure function: same events in, same answer out, so it is easy to test and to trust.
export function classifyDelay(status, events, now = new Date()) {
  if (status === 'CANCELLED') return { delayed: false, primary: null, reasons: [] };
  const first = (type) => events.find((e) => e.type === type)?.at;
  const reasons = [];
  for (const [code, from, to, limit] of PHASES) {
    const start = first(from);
    if (!start) continue;
    const end = first(to) ?? now; // a phase still in progress counts up to now
    const seconds = Math.round((new Date(end) - new Date(start)) / 1000);
    if (seconds > limit) reasons.push({ code, seconds, threshold_seconds: limit });
  }
  const expired = events.filter((e) => e.type === 'OFFER_EXPIRED').length;
  if (expired >= 2) reasons.push({ code: 'RIDERS_NOT_ACCEPTING', seconds: null, threshold_seconds: null, offers_expired: expired });
  reasons.sort((a, b) => (b.seconds ?? 0) / (b.threshold_seconds || 1) - (a.seconds ?? 0) / (a.threshold_seconds || 1));
  return { delayed: reasons.length > 0, primary: reasons[0]?.code ?? null, reasons };
}
