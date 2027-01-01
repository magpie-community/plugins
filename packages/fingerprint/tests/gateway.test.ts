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
                {
                  provider: 'vendor',
                  user: 'key-card',
                  name: 'Key',
                  kind: 'balance',
                },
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

test('requests the full provider catalog when Magpie lists bare IDs only', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/models') {
        if (req.headers.get('X-Magpie-Drawers') !== '1') {
          return Response.json({
            data: [
              { id: 'gpt-6.3-astra', owned_by: 'sublane' },
              { id: 'maker/model-a', owned_by: 'vendor' },
              { id: 'fast', owned_by: 'sublane' },
            ],
          });
        }
        return Response.json({
          data: [
            {
              id: 'sublane/gpt-6.3-astra',
              owned_by: 'sublane',
              display_name: 'GPT-6.3 Astra',
              native_endpoints: ['/v1/responses'],
              supported_reasoning_levels: ['low', 'high'],
              modalities: { output: [] },
            },
            { id: 'vendor/gpt-6.3-astra', owned_by: 'vendor' },
            {
              id: 'vendor/maker/model-a',
              owned_by: 'vendor',
              display_name: 'Model A',
              supported_reasoning_levels: [{ effort: 'medium' }],
            },
            { id: 'vendor/maker/model-a', owned_by: 'vendor' },
            { id: 'group/fast', owned_by: 'sublane' },
            { id: 'sublane/gpt-image-1', owned_by: 'sublane', kind: 'image' },
            { id: 'sublane/image-only', modalities: { output: ['image'] } },
          ],
        });
      }
      return Response.json({ data: [] });
    },
  });
  try {
    const { models } = await new Gateway(`http://127.0.0.1:${server.port}`).catalog();
    expect(models).toEqual([
      {
        id: 'sublane/gpt-6.3-astra',
        name: 'GPT-6.3 Astra',
        provider: 'sublane',
        efforts: ['low', 'high'],
        nativeEndpoints: ['/v1/responses'],
      },
      {
        id: 'vendor/gpt-6.3-astra',
        name: 'vendor/gpt-6.3-astra',
        provider: 'vendor',
        efforts: [],
        nativeEndpoints: [],
      },
      {
        id: 'vendor/maker/model-a',
        name: 'Model A',
        provider: 'vendor',
        efforts: ['medium'],
        nativeEndpoints: [],
      },
    ]);
  } finally {
    server.stop(true);
  }
});

test('rejects confirmed routing groups and cannot sample from a stale catalog', async () => {
  const target = 'auto/maker/model';
  const primary = { id: 'vendor/maker/model', owned_by: 'vendor' };
  let mode: 'provider' | 'group' | 'offline' = 'provider';
  let sampleRequests = 0;
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-routing-group-'));
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === '/v1/models') {
        if (mode === 'offline') return new Response(null, { status: 502 });
        const peer =
          req.headers.get('User-Agent') === 'magpie' && req.headers.get('X-Magpie-Drawers') === '1';
        // Every caller is given the same IDs. Only a peer is told what each row is.
        const told = (more: object = {}) => (peer ? { magpie_by: 'routing group', ...more } : {});
        const rows =
          mode === 'provider'
            ? [{ id: target, owned_by: 'auto', magpie_by: 'routing group' }]
            : [
                {
                  id: target,
                  owned_by: 'vendor',
                  ...told({ magpie_cards: ['vendor'] }),
                },
                { id: 'auto/without-cards', owned_by: 'vendor', ...told() },
                {
                  id: 'auto/empty-cards',
                  owned_by: 'vendor',
                  ...told({ magpie_cards: [] }),
                },
                {
                  id: 'office/group/fast',
                  owned_by: 'office',
                  ...told({ magpie_cards: ['office/a'] }),
                },
                { id: 'office/group/old', owned_by: 'office', ...told() },
                { id: 'far/office/auto/model', owned_by: 'far', ...told() },
                {
                  id: 'office/auto/model',
                  owned_by: 'office',
                  ...told({ magpie_by: 'Auto' }),
                },
              ];
        return Response.json({
          data: [primary, { id: 'group/fast' }, ...rows],
        });
      }
      if (req.method === 'POST') sampleRequests++;
      return Response.json({ data: [] });
    },
  });
  let service: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await mkdir(join(dir, 'ui'));
    await writeFile(join(dir, 'ui/index.html'), '<head></head>');
    await writeFile(join(dir, 'reference.bin'), cacheFixture());
    service = await startServer({
      port: 0,
      dataDir: dir,
      uiDir: join(dir, 'ui'),
      gateway: `http://127.0.0.1:${gateway.port}`,
      autoCheckBank: false,
    });
    const base = `http://127.0.0.1:${service.port}`;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const api = (path: string, config?: object) =>
      fetch(`${base}/api/${path}`, {
        method: config ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: config && JSON.stringify(config),
      });
    const config = {
      targets: [{ model: target }],
      api: 'auto',
      effort: '',
      serviceTier: 'default',
      strict: false,
      targetParallel: 1,
      sampleParallel: 3,
      deadlineSeconds: 10,
    };

    const boot = await (await api('bootstrap')).json();
    expect(boot.models.map((model: { id: string }) => model.id)).toEqual([primary.id, target]);
    mode = 'offline';
    const unavailable = await api('jobs', config);
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error).toContain('Magpie model catalog returned HTTP 502');
    mode = 'group';
    const stale = await api('jobs', config);
    expect(stale.status).toBe(400);
    expect((await stale.json()).error).toContain(`unknown model: ${target}`);
    const remote = await api('jobs', {
      ...config,
      targets: [{ model: 'far/office/auto/model' }],
    });
    expect(remote.status).toBe(400);
    expect((await remote.json()).error).toContain('unknown model: far/office/auto/model');
    const { models } = await (await api('models')).json();
    expect(models.map((model: { id: string }) => model.id)).toEqual([
      primary.id,
      'office/auto/model',
    ]);
    expect(await (await api('jobs')).json()).toEqual([]);
    expect(sampleRequests).toBe(0);
  } finally {
    await service?.close();
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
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
    await fetch(url, {
      headers: { 'X-Magpie-Account': accountHeader('北冥') },
    });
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

  const upstreamModel = 'maker/model-标准版';
  const model = `vendor/${upstreamModel}`;
  const wireModel = Buffer.from(model, 'utf8').toString('latin1');
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-utf8-header-'));
  const requested: string[] = [];
  const sample = Array.from({ length: 400 }, (_, i) => (i % 355) + 1).join(', ');
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v1/models') {
        const id = req.headers.get('X-Magpie-Drawers') === '1' ? model : upstreamModel;
        return Response.json({
          data: [
            {
              id,
              owned_by: 'vendor',
              native_endpoints: ['/v1/chat/completions'],
            },
          ],
        });
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const body = (await req.json()) as { model?: string };
        if (body.model !== undefined) requested.push(body.model);
        const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
        return new Response(
          chunk({ choices: [{ delta: { content: sample } }] }) +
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
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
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
    expect(requested).toEqual([model, model, model]);
    expect(job.results[0].state).toBe('completed');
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

// A provider kept to some agents is refused by the caller's name, for the
// catalog and for each sample alike (plugins#3047). Rows and details here are
// what Magpie v0.1.8050 answers a gateway key: the same IDs for every name but
// the kept providers, and magpie_by and native_endpoints for a peer only.
test('lists what the plugin itself may use, with the details a peer is told', async () => {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const agent = req.headers.get('User-Agent') ?? '';
      asked.push(`${url.pathname} ${agent.replace(/\/\d+\.\d+\.\d+$/, '/<version>')}`);
      if (url.pathname !== '/v1/models') return Response.json({ data: [] });
      const peer = agent === 'magpie';
      const row = (id: string, by: string, more: object = {}) => ({
        id,
        owned_by: id.slice(0, id.indexOf('/')),
        ...more,
        ...(peer ? { magpie_by: by, native_endpoints: ['/v1/responses'] } : {}),
      });
      return Response.json({
        data: [
          row('auto/shared', 'routing group', { owned_by: 'open' }),
          row('open/shared', 'Open'),
          ...(peer ? [row('peers/only', 'Peers')] : []),
          ...(peer
            ? []
            : [
                row('codex/gpt-6.3', 'Codex'),
                row('auto/kept', 'routing group', { owned_by: 'codex' }),
                row('auto/own', 'Auto'),
              ]),
        ],
      });
    },
  });
  try {
    const { models } = await new Gateway(`http://127.0.0.1:${server.port}`, 'key').catalog();
    expect(models.map((m) => [m.id, m.nativeEndpoints])).toEqual([
      ['open/shared', ['/v1/responses']],
      ['codex/gpt-6.3', []],
      ['auto/own', []],
    ]);
    expect(asked).toEqual([
      '/v1/models page-fingerprint/<version>',
      '/v1/models magpie',
      '/v1/magpie/quotas page-fingerprint/<version>',
    ]);
  } finally {
    server.stop(true);
  }
});

test('asks once where Magpie tells the plugin the details itself', async () => {
  const asked: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== '/v1/models') return Response.json({ data: [] });
      asked.push(req.headers.get('User-Agent') ?? '');
      return Response.json({
        data: [
          { id: 'codex/gpt-6.3', owned_by: 'codex', magpie_by: 'Codex' },
          { id: 'auto/gpt-6.3', owned_by: 'codex', magpie_by: 'routing group' },
        ],
      });
    },
  });
  try {
    const { models } = await new Gateway(`http://127.0.0.1:${server.port}`).catalog();
    expect(models.map((m) => m.id)).toEqual(['codex/gpt-6.3']);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^page-fingerprint\/\d+\.\d+\.\d+$/);
  } finally {
    server.stop(true);
  }
});
