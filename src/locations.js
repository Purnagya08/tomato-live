import { redis } from './redis.js';

const GEO = 'riders:geo'; // where each online rider is
const SEEN = 'riders:seen'; // when each rider last pinged (ms)
export const OFFLINE_AFTER_MS = 60_000;

// Two O(log N) writes per ping, overwriting the last position, so memory grows with riders, not pings.
export async function saveLocation(id, lat, lng, at = Date.now()) {
  await redis.multi().geoadd(GEO, lng, lat, id).zadd(SEEN, at, id).exec();
}

export async function nearestRiders(lat, lng, radiusKm, limit = 10) {
  const hits = await redis.geosearch(
    GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'WITHDIST');
  if (!hits.length) return [];
  const seen = await redis.zmscore(SEEN, ...hits.map(([id]) => id));
  const cutoff = Date.now() - OFFLINE_AFTER_MS;
  return hits
    .filter((_, i) => Number(seen[i]) >= cutoff)
    .slice(0, limit)
    .map(([id, km]) => ({ id, km: Number(km) }));
}

export async function riderPosition(id) {
  const [p] = await redis.geopos(GEO, id);
  return p ? { lat: Number(p[1]), lng: Number(p[0]) } : null;
}

// Lua runs atomically, so a ping cannot land between finding and removing a stale rider.
const SWEEP = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', '(' .. ARGV[1])
for _, id in ipairs(stale) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
return stale
`;
export const sweepOffline = () =>
  redis.eval(SWEEP, 2, GEO, SEEN, Date.now() - OFFLINE_AFTER_MS);
