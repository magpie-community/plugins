import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';

let dir: string;
let base: string;
let token: string;
let service: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'magpie-fingerprint-asset-cache-'));
  const uiDir = join(dir, 'ui');
  const dataDir = join(dir, 'data');
  await mkdir(join(uiDir, 'assets/nested'), { recursive: true });
  await mkdir(join(uiDir, 'public'), { recursive: true });
  await mkdir(dataDir);
  await writeFile(
    join(uiDir, 'index.html'),
    '<!doctype html><html><head></head><body></body></html>',
  );
  await writeFile(join(uiDir, 'assets/app-ABCDEFGH.js'), 'export {};');
  await writeFile(join(uiDir, 'assets/style-aB3_-9Zx.css'), 'body {}');
  await writeFile(join(uiDir, 'assets/app-ABCDEFG.js'), 'export {};');
  await writeFile(join(uiDir, 'assets/app-ABCDEFGHI.js'), 'export {};');
  await writeFile(join(uiDir, 'assets/app-12345678.js.map'), '{}');
  await writeFile(join(uiDir, 'assets/nested/app-12345678.js'), 'export {};');
  await writeFile(join(uiDir, 'public/app-12345678.js'), 'export {};');
  await writeFile(join(uiDir, 'app-12345678.js'), 'export {};');
  service = await startServer({ port: 0, dataDir, uiDir, demo: true });
  base = `http://127.0.0.1:${service.port}`;
  const html = await (await fetch(base)).text();
  token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
});

afterAll(async () => {
  await service?.close();
  await rm(dir, { recursive: true, force: true });
});

test('caches only exact Vite-hashed JavaScript and CSS assets as immutable', async () => {
  for (const path of ['/assets/app-ABCDEFGH.js', '/assets/style-aB3_-9Zx.css']) {
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  }
});

test('does not cache non-matching asset names, paths, public files, or misses', async () => {
  for (const path of [
    '/assets/app-ABCDEFG.js',
    '/assets/app-ABCDEFGHI.js',
    '/assets/app-12345678.js.map',
    '/assets/nested/app-12345678.js',
    '/public/app-12345678.js',
    '/app-12345678.js',
  ]) {
    const response = await fetch(base + path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBeNull();
  }
  const missing = await fetch(`${base}/assets/missing-12345678.js`);
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toBeNull();
});

test('keeps no-store boundaries for HTML, health, and API responses', async () => {
  for (const path of ['/', '/index.html', '/_fingerprint/health']) {
    const response = await fetch(base + path);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  const api = await fetch(`${base}/api/bootstrap`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(api.status).toBe(200);
  expect(api.headers.get('cache-control')).toBe('no-store');
});
