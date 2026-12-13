import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import plugin from '../service/index.mjs';
import manifest from '../package.json' with { type: 'json' };

const dir = join(process.env.XDG_DATA_HOME, 'magpie', 'routing-map');
const captured = '2026-01-15T12:00:00Z';
const saved = JSON.stringify({
  schemaVersion: 1, status: 'empty',
  source: { kind: 'magpie', version: '0.1.6199', timezone: 'UTC', collectedAt: captured },
  capabilities: { topology: { status: 'empty' } },
  snapshot: { captured, keys: [], groups: [], models: {}, providers: {}, usage: {}, details: {}, keyDetails: {} },
});
mkdirSync(dir, { recursive: true, mode: 0o700 });
writeFileSync(join(dir, 'routing-snapshot.json'), saved, { flag: 'wx', mode: 0o600 });

const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const port = probe.port;
await probe.stop(true);
const key = randomBytes(32).toString('hex');
await plugin.server({}, { [manifest.magpie.page.service.option]: port, routingMapSecret: key });
const base = 'http://127.0.0.1:' + port;
const page = await fetch(base);
assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
assert.match(await page.text(), /data-routing-map-service/);
const read = headers => fetch(base + '/api/snapshot', { headers });
assert.equal((await read({ Origin: 'https://example.org' })).status, 403);
const Origin = 'null';
assert.equal((await read({ Origin })).status, 401);
const { nonce } = await (await fetch(base + '/api/challenge', { headers: { Origin } })).json();
const signature = createHmac('sha256', key).update('GET\n/api/snapshot\n' + nonce).digest('hex');
const headers = { Origin, 'X-Routing-Map-Proof': nonce + '.' + signature };
assert.equal(await (await read(headers)).text(), saved);
assert.equal((await read(headers)).status, 401);
process.exit(0);
