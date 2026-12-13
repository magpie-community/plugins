import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import { snapshotAccess } from '../service/authorization.mjs';

const key = randomBytes(32).toString('hex');
const sign = (nonce, secret = key) => nonce + '.' + createHmac('sha256', secret)
  .update('POST\n/api/refresh\n' + nonce).digest('hex');

test('only a fresh signature for this instance, action and method authorizes a request', () => {
  const service = snapshotAccess(key);
  const nonce = service.issue();
  const proof = sign(nonce);
  const refresh = value => service.accept('POST', '/api/refresh', value);
  for (const value of [null, key, nonce, sign(nonce, 'wrong'), proof + '.', proof.slice(1)]) {
    assert.equal(refresh(value), false);
  }
  assert.equal(snapshotAccess(key).accept('POST', '/api/refresh', proof), false);
  assert.equal(service.accept('GET', '/api/refresh', proof), false);
  assert.equal(service.accept('POST', '/api/clear', proof), false);
  assert.equal(refresh(proof), true);
  assert.equal(refresh(proof), false);
});

test('missing or malformed credentials fail closed', () => {
  for (const value of [undefined, '', 'x'.repeat(64), [key]]) {
    const service = snapshotAccess(value);
    assert.equal(service.issue(), null);
    assert.equal(service.accept('POST', '/api/refresh', sign('0'.repeat(64))), false);
  }
});

test('expired challenges fail even with an unused signature', t => {
  const service = snapshotAccess(key);
  const proof = sign(service.issue());
  const now = performance.now();
  t.mock.method(performance, 'now', () => now + 31000);
  assert.equal(service.accept('POST', '/api/refresh', proof), false);
});
