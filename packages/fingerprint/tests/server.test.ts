import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { Store } from '../src/store';
import { version, magpie } from '../package.json';
import { demoHistory } from '../src/demo';
import type { Job } from '../src/types';
let dir: string, base: string, token: string, service: Awaited<ReturnType<typeof startServer>>;
const api = (path: string, init: RequestInit = {}) =>
  fetch(`${base}/api/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...init.headers,
    },
  });
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'magpie-fingerprint-test-'));
  await mkdir(join(dir, 'ui'));
  await writeFile(
    join(dir, 'ui/index.html'),
    '<!doctype html><html lang="en"><head></head><body>Test</body>',
  );
  await mkdir(join(dir, 'ui/assets'));
  await writeFile(join(dir, 'ui/assets/app.js'), 'export {};');
  await writeFile(join(dir, 'outside.txt'), 'not served');
  service = await startServer({ port: 0, dataDir: dir, uiDir: join(dir, 'ui'), demo: true });
  base = `http://127.0.0.1:${service.port}`;
  const page = await fetch(base);
  // only magpie's window may put the page, token and all, in a frame
  expect(page.headers.get('content-security-policy')).toEndWith(
    `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
  );
  const html = await page.text();
  token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
});
afterAll(async () => {
  await service?.close();
  await rm(dir, { recursive: true, force: true });
});
test('only a requested wallpaper starts transparent before the bridge is ready', async () => {
  expect(await (await fetch(base)).text()).not.toContain('data-magpie-wall');
  expect(await (await fetch(base + '/?wall=1')).text()).toContain(
    '<html data-magpie-wall lang="en">',
  );
});

test('requires bearer token and rejects cross-site origins and rebinding hosts', async () => {
  expect((await fetch(`${base}/api/bootstrap`)).status).toBe(401);
  expect((await fetch(base, { headers: { origin: 'https://attacker.example' } })).status).toBe(403);
  expect((await fetch(base, { headers: { host: 'attacker.example' } })).status).toBe(403);
  expect((await api('bootstrap', { headers: { origin: 'null' } })).status).toBe(200);
  expect(
    (
      await fetch(`${base}/api/jobs`, { method: 'OPTIONS', headers: { origin: 'null' } })
    ).headers.get('access-control-allow-headers'),
  ).toContain('Authorization');
});
test('allows the native WebKit sandbox to connect only to the validated listener', async () => {
  for (const host of [`127.0.0.1:${service.port}`, `localhost:${service.port}`]) {
    const page = await fetch(base, { headers: { host } });
    const policy = page.headers.get('content-security-policy')!;
    expect(policy.split(';').map((part) => part.trim())).toContain(
      `connect-src 'self' http://${host}`,
    );
    expect(policy).not.toContain('allow-same-origin');
  }
  const preflight = await fetch(`${base}/api/bootstrap`, {
    method: 'OPTIONS',
    headers: {
      origin: 'null',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization',
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('access-control-allow-origin')).toBe('null');
  expect((await api('bootstrap', { headers: { origin: 'null' } })).status).toBe(200);
  expect(
    (await fetch(base, { headers: { host: 'attacker.example' } })).headers.has(
      'content-security-policy',
    ),
  ).toBe(false);
});
test("names its own origins in every fetch directive, since a sandboxed page matches nothing to 'self' in WebKitGTK", async () => {
  const directives = (policy: string) =>
    new Map(
      policy.split(';').map((part) => {
        const [name, ...sources] = part.trim().split(/\s+/);
        return [name, sources] as const;
      }),
    );
  const proxy = 'https://magpie.example:9443';
  for (const [host, query, want] of [
    [`127.0.0.1:${service.port}`, '', [`http://127.0.0.1:${service.port}`]],
    [`localhost:${service.port}`, '', [`http://localhost:${service.port}`]],
    [
      `127.0.0.1:${service.port}`,
      `?uiOrigin=${encodeURIComponent(proxy)}`,
      [`http://127.0.0.1:${service.port}`, proxy],
    ],
  ] as const) {
    const page = await fetch(`${base}/${query}`, { headers: { host } });
    const policy = directives(page.headers.get('content-security-policy')!);
    for (const name of ['default-src', 'script-src', 'style-src', 'img-src', 'connect-src'])
      for (const source of want) expect(policy.get(name)).toContain(source);
    expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
    expect(policy.get('script-src')!.some((s) => s.startsWith("'nonce-"))).toBe(true);
  }
});
test('serves the interface assets on every system, and nothing outside them', async () => {
  const asset = await fetch(`${base}/assets/app.js`);
  expect(asset.status).toBe(200);
  expect(asset.headers.get('content-type')).toBe('text/javascript');
  expect(await asset.text()).toBe('export {};');
  for (const path of [
    '/assets/missing.js',
    '/%2e%2e/outside.txt',
    '/assets/%2e%2e/%2e%2e/outside.txt',
    '/..%5coutside.txt',
  ])
    expect((await fetch(`${base}${path}`)).status).toBe(404);
});
test('demo is explicitly identified; catalog and history never pretend to be measurements', async () => {
  const boot = await (await api('bootstrap')).json();
  expect(boot.demo).toBe(true);
  expect(boot.version).toBe(version);
  expect(boot.autoCheckBank).toBe(magpie.options.autoCheckBank);
  expect((await (await fetch(base + '/_fingerprint/health')).json()).version).toBe(version);
  expect(boot.models.length).toBeGreaterThan(0);
  expect(boot.jobs.every((j: any) => j.demo === true)).toBe(true);
});
test('names the Magpie web proxy origin in sandbox CSP without accepting policy injection', async () => {
  const proxy = 'https://magpie.example:9443';
  const page = await fetch(`${base}/?uiOrigin=${encodeURIComponent(proxy)}`);
  expect(page.headers.get('content-security-policy')).toContain(
    `connect-src 'self' http://127.0.0.1:${service.port} ${proxy}`,
  );
  for (const invalid of [
    'not-an-origin',
    'http://*',
    'https://*.example.com',
    'https://example.com; script-src *',
    'https://example.com/path',
    'https://u:p@example.com',
    'data:text/html,hello',
    'https://example.com/?x=1',
  ]) {
    expect((await fetch(`${base}/?uiOrigin=${encodeURIComponent(invalid)}`)).status).toBe(400);
  }
  expect((await api('bootstrap', { headers: { origin: proxy } })).status).toBe(403);
});
test('creates one batch, streams snapshots, cancels, exports and deletes it', async () => {
  const config = {
    targets: [{ model: 'openai/gpt-5.5' }],
    api: 'auto',
    effort: '',
    serviceTier: 'default',
    strict: false,
    targetParallel: 1,
    sampleParallel: 3,
    deadlineSeconds: 10,
  };
  const created = await api('jobs', { method: 'POST', body: JSON.stringify(config) });
  expect(created.status).toBe(202);
  const job = await created.json();
  expect((await api('jobs', { method: 'POST', body: JSON.stringify(config) })).status).toBe(409);
  const ids = (await (await api('jobs')).json()).map((j: Job) => j.id);
  expect((await api('jobs/clear', { method: 'POST', body: JSON.stringify({ ids }) })).status).toBe(
    409,
  );
  const events = await api(`jobs/${job.id}/events`);
  expect(events.headers.get('content-type')).toContain('text/event-stream');
  const reader = events.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: snapshot');
  await reader.cancel();
  expect((await api(`jobs/${job.id}/cancel`, { method: 'POST' })).status).toBe(200);
  let finished: any;
  for (let i = 0; i < 50; i++) {
    finished = await (await api(`jobs/${job.id}`)).json();
    if (finished.state === 'cancelled') break;
    await Bun.sleep(30);
  }
  expect(finished.state).toBe('cancelled');
  expect(finished.results[0].analysis).toBeNull();
  const exported = await (await api(`jobs/${job.id}/export`)).json();
  expect(exported.schema).toBe('magpie-fingerprint/v1');
  expect(exported.demo).toBe(true);
  expect((await api(`jobs/${job.id}`, { method: 'DELETE' })).status).toBe(200);
  expect((await api(`jobs/${job.id}`)).status).toBe(404);
});
test('full history stays intact until the exact list is cleared, then accepts a new batch', async () => {
  const dataDir = join(dir, 'full');
  const jobs = join(dataDir, 'demo-jobs');
  await mkdir(jobs, { recursive: true });
  const seed = demoHistory();
  const ids = Array.from({ length: 200 }, () => crypto.randomUUID());
  await Promise.all(
    ids.map((id) => writeFile(join(jobs, id + '.json'), JSON.stringify({ ...seed, id }))),
  );
  await writeFile(join(jobs, 'damaged.json'), '{');
  const full = await startServer({ port: 0, dataDir, uiDir: join(dir, 'ui'), demo: true });
  try {
    const url = `http://127.0.0.1:${full.port}`;
    const html = await (await fetch(url)).text();
    const auth = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const post = (path: string, body: unknown) =>
      fetch(url + '/api/' + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const blocked = await post('jobs', seed.config);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).code).toBe('history_full');
    expect((await fetch(url + '/api/jobs/clear', { method: 'POST' })).status).toBe(401);
    expect((await post('jobs/clear', {})).status).toBe(400);
    expect((await post('jobs/clear', { ids: ids.slice(1) })).status).toBe(409);
    expect((await post('jobs/clear', { ids: [...ids.slice(1), ids[1]] })).status).toBe(409);
    expect((await post('jobs/clear', { ids: [...ids.slice(1), 'unseen'] })).status).toBe(409);
    expect(await readdir(jobs)).toHaveLength(201);
    // A file that cannot be removed stays visible for retry.
    const path = join(jobs, ids[0] + '.json');
    await rename(path, path + '.bak');
    await mkdir(path);
    const partial = await (await post('jobs/clear', { ids })).json();
    expect(partial.failed).toBe(1);
    expect(partial.jobs.map((j: Job) => j.id)).toEqual([ids[0]]);
    await rm(path, { recursive: true });
    await rename(path + '.bak', path);
    const cleared = await post('jobs/clear', { ids: [ids[0]] });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ jobs: [], failed: 0 });
    expect(await readdir(jobs)).toEqual(['damaged.json']);
    expect((await post('jobs', seed.config)).status).toBe(202);
  } finally {
    await full.close();
  }
});
test('restart marks unfinished persisted tasks as interrupted and preserves original evidence', async () => {
  const storeDir = join(dir, 'interrupted');
  const a = new Store(storeDir);
  await a.load();
  const j = demoHistory();
  j.id = 'unfinished';
  j.state = 'running';
  j.results[0].state = 'running';
  await a.save(j);
  const b = new Store(storeDir);
  await b.load();
  const recovered = b.jobs.get(j.id)!;
  expect(recovered.state).toBe('interrupted');
  expect(recovered.results[0].analysis).toBeNull();
  expect(recovered.results[0].samples[0].raw_text).toBe(j.results[0].samples[0].raw_text);
});
test('validation fails before starting malformed jobs', async () => {
  expect((await api('jobs', { method: 'POST', body: 'null' })).status).toBe(400);
  expect(
    (
      await api('jobs', {
        method: 'POST',
        body: JSON.stringify({ targets: [{ model: 'unknown/model' }] }),
      })
    ).status,
  ).toBe(400);
});
test('bounds chunked request bodies without trusting Content-Length', async () => {
  const body = new ReadableStream({
    start(out) {
      out.enqueue(new TextEncoder().encode('x'.repeat(20000)));
      out.close();
    },
  });
  const response = await api('jobs', { method: 'POST', body });
  expect(response.status).toBe(413);
});

test('a second host cannot repair jobs belonging to the active service', async () => {
  const job = demoHistory();
  job.id = 'active-owner-job';
  job.state = 'running';
  const path = join(dir, 'demo-jobs', `${job.id}.json`);
  await writeFile(path, JSON.stringify(job));
  try {
    await expect(
      startServer({ port: service.port, dataDir: dir, uiDir: join(dir, 'ui'), demo: true }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(path, 'utf8')).state).toBe('running');
  } finally {
    await rm(path, { force: true });
  }
});
