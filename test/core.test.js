import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkTransition } from '../src/state.js';

process.env.DATABASE_URL ??= 'postgres://unused';
process.env.JWT_SECRET ??= 'test';
process.env.WEBHOOK_SECRET ??= 'test';
const { verifySignature } = await import('../src/payments.js');

test('state machine rejects skips and wrong roles', () => {
  assert.equal(checkTransition('PLACED', 'DELIVERED', 'admin'), 'ILLEGAL_TRANSITION');
  assert.equal(checkTransition('PLACED', 'ACCEPTED', 'customer'), 'FORBIDDEN');
  assert.equal(checkTransition('PLACED', 'ACCEPTED', 'restaurant'), null);
});

test('webhook signature rejects forged and stale events', () => {
  const raw = Buffer.from('{}');
  const header = `t=1000,v1=${createHmac('sha256', 's').update('1000.{}').digest('hex')}`;
  assert.equal(verifySignature(header, raw, 's', 1000), true);
  assert.equal(verifySignature(header, raw, 'wrong', 1000), false);
  assert.equal(verifySignature(header, raw, 's', 2000), false);
});
