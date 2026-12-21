import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgres://unused';
process.env.JWT_SECRET ??= 'test';
process.env.WEBHOOK_SECRET ??= 'test';
const { redis } = await import('../src/redis.js');
const { saveLocation, nearestRiders, sweepOffline } = await import('../src/locations.js');

after(() => redis.quit());

test('nearest first, and silent riders go offline', async () => {
  const [near, far, silent] = [randomUUID(), randomUUID(), randomUUID()];
  await saveLocation(far, 10.02, 10);
  await saveLocation(near, 10.001, 10);
  await saveLocation(silent, 10, 10, Date.now() - 61_000);

  const ids = (await nearestRiders(10, 10, 5)).map((r) => r.id);
  assert.deepEqual(ids, [near, far]);

  await sweepOffline();
  assert.equal(await redis.zscore('riders:seen', silent), null);

  await redis.zrem('riders:geo', near, far);
  await redis.zrem('riders:seen', near, far);
});
