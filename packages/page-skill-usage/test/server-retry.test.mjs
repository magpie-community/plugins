import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { startServer } from '../src/server.mjs';

const retry = { fastMs: 20, fastLimit: 2, slowMs: 20 };

test('startServer keeps retrying while the port is occupied and binds once it is freed', async () => {
  const occupant = createServer(() => {});
  await new Promise((resolve) => occupant.listen(0, '127.0.0.1', resolve));
  const port = occupant.address().port;

  const pending = startServer({ port, snapshot: async () => ({}), retry });
  let settled = false;
  pending.then(() => {
    settled = true;
  });

  // 占用超过快重试窗口（进入慢速后台重试）期间不 resolve 也不 reject
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(settled, false);

  await new Promise((resolve) => occupant.close(resolve));
  const server = await pending;
  assert.equal(server.address().port, port);
  server.close();
});

test('startServer binds immediately when the port is free', async () => {
  const server = await startServer({ port: 0, snapshot: async () => ({}), retry });
  assert.equal(typeof server.address().port, 'number');
  server.close();
});
