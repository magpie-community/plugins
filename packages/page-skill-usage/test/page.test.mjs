import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { get } from 'node:http';
import { startServer } from '../src/server.mjs';

test('dashboard returns aggregate data and rejects cross-origin or non-loopback hosts', async () => {
  const server = await startServer({
    port: 0,
    snapshot: async () => ({
      generatedAt: Date.parse('2026-12-16T01:00:00Z'), timeZone: 'Asia/Shanghai',
      coverage: [{ agent: 'codex', enabled: true, files: 7, errors: 0, skipped: 0 }],
      rows: [{ name: '</script><img src=x>', assigned: [], days: {} }],
    }),
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const result = await fetch(url);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.match(result.headers.get('content-security-policy'), /script-src 'sha256-/u);
    const html = await result.text();
    assert.match(html, /技能排行/u);
    assert.match(html, /\\u003c\/script>\\u003cimg/u);
    assert.doesNotMatch(html, /<img src=x>/u);

    assert.equal((await fetch(url, { headers: { Origin: 'https://elsewhere.example' } })).status, 403);
    const status = await new Promise((resolve, reject) => {
      get(url, { headers: { Host: 'elsewhere.example' } }, (response) => {
        resolve(response.statusCode);
        response.resume();
      }).on('error', reject);
    });
    assert.equal(status, 403);
    assert.equal((await fetch(new URL('/api/raw', url))).status, 404);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});

test('directory changes require the dashboard token and keep settings writes separate from reads', async () => {
  const roots = [];
  const server = await startServer({ port: 0,
    snapshot: async () => ({ coverage: [], origins: [], rows: [] }),
    directories: {
      read: async () => roots,
      change: async (action) => {
        roots.push({ id: 'custom-one', path: action.path });
        return roots;
      },
    },
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const html = await (await fetch(url)).text();
    const token = html.match(/globalThis\.skillUsageToken = "([^\"]+)"/)?.[1];
    assert.ok(token);
    const endpoint = new URL('api/sources', url);
    const body = JSON.stringify({ type: 'add', path: '/tmp/agents' });
    const headers = { 'Content-Type': 'application/json', Origin: 'null' };
    assert.equal((await fetch(endpoint, { method: 'POST', headers, body })).status, 403);
    const changed = await fetch(endpoint, { method: 'POST', body, headers: { ...headers, 'X-Skill-Usage-Token': token } });
    assert.equal(changed.status, 200);
    assert.equal(changed.headers.get('access-control-allow-origin'), 'null');
    assert.deepEqual(await changed.json(), { roots: [{ id: 'custom-one', path: '/tmp/agents' }] });
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
