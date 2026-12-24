import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDelay } from '../src/classify.js';

const at = (m) => new Date(Date.UTC(2026, 0, 1, 12, m)).toISOString();
const ev = (type, m) => ({ type, at: at(m) });

test('on-time order has no delay', () => {
  const events = [ev('PLACED', 0), ev('PAID', 1), ev('ACCEPTED', 2), ev('READY', 12)];
  assert.equal(classifyDelay('READY', events, new Date(at(13))).delayed, false);
});

test('picks the step that overran the most', () => {
  const events = [ev('PLACED', 0), ev('PAID', 1), ev('ACCEPTED', 2), ev('READY', 40), ev('RIDER_ASSIGNED', 41)];
  const out = classifyDelay('READY', events, new Date(at(42)));
  assert.equal(out.primary, 'RESTAURANT_SLOW_TO_PREPARE');
});

test('counts a phase still in progress, and repeated expired offers', () => {
  const events = [ev('PLACED', 0), ev('PAID', 1), ev('ACCEPTED', 2), ev('READY', 5), ev('OFFER_EXPIRED', 6), ev('OFFER_EXPIRED', 7)];
  const out = classifyDelay('READY', events, new Date(at(20)));
  assert.deepEqual(out.reasons.map((r) => r.code).sort(), ['NO_RIDER_AVAILABLE', 'RIDERS_NOT_ACCEPTING']);
});
