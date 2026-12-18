import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../src/server.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function status(url, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = get(url, { method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
  });
}

test('page package declares no bridge reads and its scripts reach no network', () => {
  assert.deepEqual(pkg.magpie.permissions, []);
  const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="_magpie\/bridge\.js"><\/script>/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  const boot = readFileSync(new URL('../page/boot.js', import.meta.url), 'utf8');
  assert.doesNotMatch(boot, /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|magpie\.read)\b/);
  const dash = readFileSync(new URL('../page/dashboard.js', import.meta.url), 'utf8');
  for (const m of dash.matchAll(/fetch\(([^,)]+)/g)) {
    assert.match(m[1].trim(), /^api\("/, 'dashboard fetches only its own api/ routes');
  }
});

test('service renders the dashboard with a hashed CSP and a one-time token', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'tidy-page-'));
  const old = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = tmp;
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'sha256-/);
    assert.match(csp, /style-src 'sha256-/);
    assert.match(csp, /frame-ancestors/);
    const html = await res.text();
    assert.match(html, /globals?|globalThis\.__TIDY__/);
    const token = html.match(/"token":"([^"]+)"/)?.[1];
    assert.ok(token && token.length >= 24);

    // Data routes refuse requests without the token, even from loopback.
    assert.equal(await status(`${base}/api/report`), 403);
    assert.equal(await fetch(`${base}/api/fix`, { method: 'POST', body: '{}' }).then((r) => r.status), 403);
    const report = await fetch(`${base}/api/report`, { headers: { 'x-tidy-token': token } });
    assert.equal(report.status, 200);
    const data = await report.json();
    assert.ok(Array.isArray(data.findings));
    assert.ok(data.inventory);

    // Foreign origins and Host headers are refused.
    assert.equal((await fetch(`${base}/`, { headers: { Origin: 'https://elsewhere.example' } })).status, 403);
    assert.equal(await status(`${base}/`, { headers: { Host: 'elsewhere.example' } }), 403);

    // An opaque sandboxed frame (Origin: null) may preflight with the token header.
    const pre = await fetch(`${base}/api/fix`, { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Headers': 'x-tidy-token' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'null');
    assert.match(pre.headers.get('access-control-allow-headers') || '', /X-Tidy-Token/);
    // A bad fix request with the token fails cleanly without touching config.
    const bad = await fetch(`${base}/api/fix`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tidy-token': token }, body: JSON.stringify({ kind: 'nope' }) });
    assert.ok(bad.status === 200 || bad.status === 500);
    assert.equal((await bad.json()).ok, false);
  } finally {
    await new Promise((r) => server.close(r));
    if (old === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = old;
    rmSync(tmp, { recursive: true, force: true });
  }
});
