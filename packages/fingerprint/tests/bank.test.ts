import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, utimes, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { cacheFixture } from './bank-fixture';

const config = {
  targets: [{ model: 'vendor/model' }],
  api: 'auto',
  effort: '',
  serviceTier: 'default',
  strict: false,
  targetParallel: 1,
  sampleParallel: 3,
  deadlineSeconds: 10,
};

const DAY = 86_400_000;
async function fixture(
  cached = false,
  downloadable = false,
  builtAt = 'test-snapshot',
  checkedAt = new Date(0),
) {
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-bank-test-'));
  const downloads: { headers: Headers }[] = [];
  const paths: string[] = [];
  let published = builtAt;
  let failChunks = false;
  let corrupt = false;
  let samples = 0;
  const source = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      downloads.push({ headers: new Headers(req.headers) });
      paths.push(new URL(req.url).pathname);
      if (downloadable) {
        const cache = cacheFixture(published);
        const bankLength = cache.readUInt32LE(0);
        if (corrupt) {
          const hash = Buffer.from(
            JSON.parse(cache.subarray(4, 4 + bankLength).toString()).files['shared_detector.bin']
              .sha256,
          );
          cache.fill('0', cache.indexOf(hash), cache.indexOf(hash) + hash.length);
        }
        if (new URL(req.url).pathname.endsWith('/bundle.json'))
          return new Response(cache.subarray(4, 4 + bankLength));
        if (failChunks) return new Response('Unavailable', { status: 503 });
        const bytes = cache.subarray(4 + bankLength);
        // A single-segment Zstandard frame containing one uncompressed block.
        const header = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x20, bytes.length, 0, 0, 0]);
        header.writeUIntLE((bytes.length << 3) | 1, 6, 3);
        return new Response(Buffer.concat([header, bytes]));
      }
      return new Response('Unavailable', { status: 503 });
    },
  });
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/v1/models') return Response.json({ data: [{ id: 'vendor/model' }] });
      if (req.method === 'POST') samples++;
      return Response.json(
        { error: { message: 'Test gateway does not sample' }, data: [] },
        { status: req.method === 'POST' ? 503 : 200 },
      );
    },
  });
  let service: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await mkdir(join(dir, 'ui'));
    await writeFile(join(dir, 'ui/index.html'), '<head></head>');
    if (cached) {
      await writeFile(join(dir, 'reference.bin'), cacheFixture(builtAt));
      await utimes(join(dir, 'reference.bin'), checkedAt, checkedAt);
    }
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir: join(dir, 'ui'),
      gateway: `http://127.0.0.1:${gateway.port}`,
      apiKey: 'gateway-secret',
      bankSource: `http://127.0.0.1:${source.port}/`,
      demo: false,
    });
    const base = `http://127.0.0.1:${service.port}`;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    return {
      base,
      downloads,
      corruptManifest() {
        corrupt = true;
      },
      publish(version: string, unavailable = false) {
        published = version;
        failChunks = unavailable;
      },
      paths,
      cachedAt: async () => (await stat(join(dir, 'reference.bin'))).mtimeMs,
      cachedBytes: () => Bun.file(join(dir, 'reference.bin')).arrayBuffer(),
      samples: () => samples,
      api: (path: string, init: RequestInit = {}) =>
        fetch(`${base}/api/${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
        }),
      async close() {
        await service?.close();
        source.stop(true);
        gateway.stop(true);
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await service?.close();
    source.stop(true);
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

test('bootstrap and invalid jobs do not fetch reference data', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 2; i++) {
      const boot = await (await f.api('bootstrap')).json();
      expect(boot.bank).toBeNull();
      expect(boot.bankStatus.state).toBe('missing');
    }
    expect((await fetch(`${f.base}/api/bank/download`, { method: 'POST' })).status).toBe(401);
    expect((await f.api('jobs', { method: 'POST', body: 'null' })).status).toBe(400);
    expect(f.downloads).toHaveLength(0);
    expect(f.samples()).toBe(0);
    expect((await f.api('bank/download', { method: 'POST' })).status).toBe(503);
    expect(f.downloads).toHaveLength(1);
    expect(f.downloads[0].headers.has('authorization')).toBe(false);
    expect((await f.api('bootstrap')).status).toBe(200);
    expect(f.downloads).toHaveLength(1);
    expect((await f.api('jobs', { method: 'POST', body: JSON.stringify(config) })).status).toBe(
      503,
    );
    expect(f.downloads).toHaveLength(2);
    expect(f.samples()).toBe(0);
  } finally {
    await f.close();
  }
});

// Starts a run and waits for it to end; the test gateway fails every sample.
async function run(f: Awaited<ReturnType<typeof fixture>>) {
  // A batch that has ended leaves the active set only after its last save, so
  // the next one waits for that, not for a duration.
  let created = await f.api('jobs', { method: 'POST', body: JSON.stringify(config) });
  for (let i = 0; created.status === 409 && i < 500; i++) {
    await Bun.sleep(10);
    created = await f.api('jobs', { method: 'POST', body: JSON.stringify(config) });
  }
  expect(created.status).toBe(202);
  const job = await created.json();
  for (let i = 0; i < 500; i++) {
    const current = await (await f.api(`jobs/${job.id}`)).json();
    if (!['queued', 'running'].includes(current.state)) break;
    await Bun.sleep(10);
  }
  return job;
}

test('a snapshot checked within a day is reused without any network request', async () => {
  const f = await fixture(true, true, 'test-snapshot', new Date(Date.now() - DAY / 2));
  f.publish('test-snapshot-new');
  try {
    expect((await (await f.api('bootstrap')).json()).bankStatus.state).toBe('cached');
    expect((await run(f)).bank.builtAt).toBe('test-snapshot');
    expect(f.downloads).toHaveLength(0);
    expect((await (await f.api('bootstrap')).json()).bankStatus.state).toBe('ready');
    expect(f.downloads).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('a run on a snapshot last checked a day ago takes the newer one from the source first', async () => {
  // A cache from before lm-detector added deepseek-v4.1-flash-1214 never
  // learned it: reported by chen on Discord.
  const f = await fixture(true, true);
  f.publish('test-snapshot-new');
  try {
    expect(f.downloads).toHaveLength(0);
    expect((await run(f)).bank.builtAt).toBe('test-snapshot-new');
    expect(f.paths).toEqual(['/bundle.json', '/bundle.json', '/chunks/fixture.zst']);
    expect(f.downloads.some((req) => req.headers.has('authorization'))).toBe(false);
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture('test-snapshot-new'));
    expect((await (await f.api('bootstrap')).json()).bank.builtAt).toBe('test-snapshot-new');
    expect((await run(f)).bank.builtAt).toBe('test-snapshot-new');
    expect(f.downloads).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('a source with the same snapshot only marks the cached one checked', async () => {
  const f = await fixture(true, true);
  try {
    expect((await run(f)).bank.builtAt).toBe('test-snapshot');
    expect(f.paths).toEqual(['/bundle.json']);
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture());
    expect(Date.now() - (await f.cachedAt())).toBeLessThan(DAY / 2);
    await run(f);
    expect(f.downloads).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('an unreachable source leaves an old snapshot scoring, and asks again only later', async () => {
  const f = await fixture(true);
  try {
    expect((await (await f.api('bootstrap')).json()).bankStatus.state).toBe('cached');
    expect((await run(f)).bank.builtAt).toBe('test-snapshot');
    expect(f.paths).toEqual(['/bundle.json']);
    const boot = await (await f.api('bootstrap')).json();
    expect(boot.bankStatus.state).toBe('ready');
    expect(boot.bankUpdate.state).toBe('failed');
    expect((await run(f)).bank.builtAt).toBe('test-snapshot');
    expect(f.downloads).toHaveLength(1);
    expect((await f.api('bank/download', { method: 'POST' })).status).toBe(503);
    expect(f.downloads).toHaveLength(2);
    expect((await (await f.api('bootstrap')).json()).bank.builtAt).toBe('test-snapshot');
    expect(f.downloads).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('an explicit download installs a usable snapshot without sending model requests', async () => {
  const f = await fixture(false, true);
  try {
    expect((await (await f.api('bootstrap')).json()).bankStatus.state).toBe('missing');
    const response = await f.api('bank/download', { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      bankUpdate: { state: 'updated' },
      checkAgainInMs: expect.any(Number),
      bank: { builtAt: 'test-snapshot', modelCount: 0 },
      bankStatus: { state: 'ready' },
    });
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture());
    expect(f.paths).toEqual(['/bundle.json', '/chunks/fixture.zst']);
    expect(f.samples()).toBe(0);
    await f.api('bootstrap');
    expect(f.downloads).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('automatic checks compare manifests, coalesce, and install only newer usable snapshots', async () => {
  const before = '2026-10-01T00:00:00Z';
  const after = '2026-11-01T00:00:00Z';
  const f = await fixture(true, true, before);
  const check = async (force = false) => {
    const result = await f.api(`bank/check${force ? '?force=1' : ''}`, { method: 'POST' });
    expect(result.status).toBe(200);
    return result.json();
  };
  try {
    const same = await Promise.all([check(), check()]);
    expect(same.map((r) => r.bankUpdate.state)).toEqual(['current', 'current']);
    expect(f.paths).toEqual(['/bundle.json']);
    expect((await check()).checkAgainInMs).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(f.downloads).toHaveLength(1);

    f.publish(after, true);
    const failed = await check(true);
    expect(failed.bankUpdate.state).toBe('failed');
    expect(failed.checkAgainInMs).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(failed.bank.builtAt).toBe(before);
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture(before));

    f.publish(after);
    const updated = await check(true);
    expect(updated.bankUpdate.state).toBe('updated');
    expect(updated.bank.builtAt).toBe(after);
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture(after));

    f.publish(before);
    const stale = await check(true);
    expect(stale.bankUpdate.state).toBe('failed');
    expect(stale.bank.builtAt).toBe(after);
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture(after));
    expect(f.downloads.every((req) => !req.headers.has('authorization'))).toBe(true);
    expect(f.samples()).toBe(0);
  } finally {
    await f.close();
  }
});

test('automatic check initializes an empty cache without sending model requests', async () => {
  const f = await fixture(false, true);
  try {
    const response = await f.api('bank/check', { method: 'POST' });
    expect(response.status).toBe(200);
    expect((await response.json()).bankUpdate.state).toBe('updated');
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture());
    expect(f.samples()).toBe(0);
  } finally {
    await f.close();
  }
});

test('the legacy download endpoint also rejects corrupt data and preserves the cache', async () => {
  const f = await fixture(true, true);
  try {
    f.corruptManifest();
    const response = await f.api('bank/download', { method: 'POST' });
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain('checksum mismatch');
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture());
  } finally {
    await f.close();
  }
});

test('manual downloads can replace the same version but cannot downgrade a cached snapshot', async () => {
  const current = '2026-11-01T00:00:00Z';
  const f = await fixture(true, true, current);
  try {
    f.publish('2026-10-01T00:00:00Z');
    const stale = await f.api('bank/download', { method: 'POST' });
    expect(stale.status).toBe(503);
    expect((await stale.json()).error).toContain('older reference snapshot');
    expect(Buffer.from(await f.cachedBytes())).toEqual(cacheFixture(current));
    f.publish(current);
    const same = await f.api('reload-data', { method: 'POST' });
    expect(same.status).toBe(200);
    expect((await same.json()).bankUpdate.state).toBe('updated');
    expect(f.paths.filter((path) => path === '/chunks/fixture.zst')).toHaveLength(2);
    expect(f.samples()).toBe(0);
  } finally {
    await f.close();
  }
});
