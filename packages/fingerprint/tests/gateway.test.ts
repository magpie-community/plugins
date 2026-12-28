import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Gateway, accountHeader, decodeHeaderValue } from '../src/gateway';
import { startServer } from '../src/server';
import { cacheFixture } from './bank-fixture';

test('catalog reads cached local and remote subscription accounts without leaking quota data', async () => {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      paths.push(url.pathname + url.search);
      return Response.json(
        url.pathname === '/v1/models'
          ? { data: [{ id: 'vendor/model' }] }
          : {
              data: [
                {
                  provider: 'vendor',
                  user: 'local-account',
                  name: 'Vendor',
                  alias: 'Local',
                  balance: '$42',
                  secret: 'excluded',
                },
                {
                  provider: 'vendor',
                  user: 'remote-account',
                  name: 'Vendor',
                  kind: 'subscription',
                },
                { provider: 'vendor', user: 'key-card', name: 'Key', kind: 'balance' },
                { provider: 'vendor', kind: 'subscription' },
              ],
            },
      );
    },
  });
  try {
    const { accounts } = await new Gateway(`http://127.0.0.1:${server.port}`).catalog();
    expect(paths).toContain('/v1/magpie/quotas?kept=1');
    expect(accounts).toEqual([
      { provider: 'vendor', id: 'local-account', name: 'Local' },
      // name is the provider's; an account with no alias is named by its user
      { provider: 'vendor', id: 'remote-account', name: 'remote-account' },
    ]);
  } finally {
    server.stop(true);
  }
});

// Magpie names a request without a User-Agent after the gateway key, and a
// provider kept to some agents refuses that name for both the catalog and the
// samples (plugins#3047), so the catalog asks as the plugin itself.
test('the catalog asks as the plugin, so a provider can allow it', async () => {
  let seen = '';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      seen = req.headers.get('user-agent') ?? '';
      return Response.json({ data: [{ id: 'codex/gpt-5' }] });
    },
  });
  try {
    const { models } = await new Gateway(`http://127.0.0.1:${server.port}`).catalog();
    expect(seen).toMatch(/^page-fingerprint\/\d+\.\d+\.\d+/);
    expect(models.map((m) => m.id)).toEqual(['codex/gpt-5']);
  } finally {
    server.stop(true);
  }
});

// fetch refuses a header value that isn't ASCII (StockRabbit's 北冥,
// plugins#615): such a name goes percent-encoded, an ASCII one as it is
test('X-Magpie-Account carries a name that is not ASCII percent-encoded', async () => {
  expect(accountHeader('北冥')).toBe('%E5%8C%97%E5%86%A5');
  expect(decodeURIComponent(accountHeader('北冥'))).toBe('北冥');
  expect(accountHeader('csmlovenn@gmail.com')).toBe('csmlovenn@gmail.com');
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      seen.push(req.headers.get('x-magpie-account') || '');
      return new Response('ok');
    },
  });
  try {
    const url = `http://127.0.0.1:${server.port}/`;
    // the reporter's error, raw
    const raw = await (async () => fetch(url, { headers: { 'X-Magpie-Account': '北冥' } }))().then(
      () => '',
      (e) => String(e),
    );
    expect(raw).toMatch(/invalid/i);
    await fetch(url, { headers: { 'X-Magpie-Account': accountHeader('北冥') } });
    expect(seen).toEqual(['%E5%8C%97%E5%86%A5']);
  } finally {
    server.stop(true);
  }
});

test('X-Magpie-Model and X-Magpie-Provider decode raw UTF-8 wire bytes without flagging a false mismatch', async () => {
  expect(decodeHeaderValue(null)).toBeUndefined();
  expect(decodeHeaderValue('')).toBeUndefined();
  expect(decodeHeaderValue('vendor/model-v1')).toBe('vendor/model-v1');
  expect(decodeHeaderValue('vendor/model%20raw')).toBe('vendor/model%20raw');
  expect(decodeHeaderValue('\xff')).toBe('\xff');

  const model = 'vendor/model-标准版';
  const wireModel = Buffer.from(model, 'utf8').toString('latin1');
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-utf8-header-'));
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/models')
        return Response.json({
          data: [{ id: model, native_endpoints: ['/v1/chat/completions'] }],
        });
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
        return new Response(
          chunk({ choices: [{ delta: { content: '1, 2, 3' } }] }) +
            chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
            'data: [DONE]\n\n',
          {
            headers: {
              'content-type': 'text/event-stream',
              'X-Magpie-Provider': 'vendor',
              'X-Magpie-Model': wireModel,
            },
          },
        );
      }
      return Response.json({ data: [] });
    },
  });
  let service: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    // Raw fetch exposes the header as an ISO-8859-1 ByteString (mojibake)
    const probe = await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`, {
      method: 'POST',
      body: '{}',
    });
    expect(probe.headers.get('X-Magpie-Model')).not.toBe(model);
    expect(decodeHeaderValue(probe.headers.get('X-Magpie-Model'))).toBe(model);
    await probe.body?.cancel();

    await mkdir(join(dir, 'ui'));
    await writeFile(join(dir, 'ui/index.html'), '<head></head>');
    await writeFile(join(dir, 'reference.bin'), cacheFixture());
    await utimes(join(dir, 'reference.bin'), new Date(), new Date());
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir: join(dir, 'ui'),
      gateway: `http://127.0.0.1:${gateway.port}`,
      apiKey: 'gateway-secret',
      bankSource: 'http://127.0.0.1:9/',
      demo: false,
    });
    const base = `http://127.0.0.1:${service.port}`;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`${base}/api/${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });

    const created = await api('jobs', {
      method: 'POST',
      body: JSON.stringify({
        targets: [{ model }],
        api: 'chat_completions',
        effort: '',
        serviceTier: 'default',
        strict: false,
        targetParallel: 1,
        sampleParallel: 3,
        deadlineSeconds: 10,
      }),
    });
    expect(created.status).toBe(202);
    const { id } = await created.json();
    let job: any;
    for (let i = 0; i < 500; i++) {
      job = await (await api(`jobs/${id}`)).json();
      if (!['queued', 'running'].includes(job.state)) break;
      await Bun.sleep(10);
    }
    expect(job.results[0].provenance).toHaveLength(3);
    for (const item of job.results[0].provenance) {
      expect(item.provider).toBe('vendor');
      expect(item.model).toBe(model);
      expect(item.mismatch).toBe(false);
    }
    expect(String(job.results[0].error ?? '')).not.toContain('does not match the requested target');
  } finally {
    await service?.close();
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
});
