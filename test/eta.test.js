import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, etaSeconds } from '../src/eta.js';

test('haversine: one degree of latitude is about 111 km', () => {
  const km = haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  assert.ok(Math.abs(km - 111.2) < 0.5);
});

test('eta drops after pickup and shrinks as the rider approaches', () => {
  const shop = { lat: 12.97, lng: 77.59 };
  const drop = { lat: 13.0, lng: 77.62 };
  const far = { lat: 12.95, lng: 77.57 };
  const near = { lat: 12.96, lng: 77.58 };
  assert.ok(etaSeconds('READY', near, shop, drop) < etaSeconds('READY', far, shop, drop));
  assert.ok(etaSeconds('PICKED_UP', shop, shop, drop) < etaSeconds('READY', shop, shop, drop) + 1);
});
