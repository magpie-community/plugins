import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { cacheFixture } from './bank-fixture';

const MIB = 1024 * 1024;
let dir: string;
let gateway: ReturnType<typeof Bun.serve>;
/** How much reasoning each reply streams before its numbers; -1 never answers. */
let reasoning = 0;
/** Extra fields on the event that ends a Responses reply. */
let ending: Record<string, unknown> = {};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fingerprint-limits-'));
  await mkdir(join(dir, 'ui'));
  await writeFile(join(dir, 'ui/index.html'), '<head></head>');
  await writeFile(join(dir, 'reference.bin'), cacheFixture());
  gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method !== 'POST')
        return Response.json({
          data:
            path === '/v1/models'
              ? [{ id: 'provider/model', native_endpoints: ['/v1/chat/completions'] }]
              : [],
        });
      const count = Number((await req.text()).match(/\b(\d{2,4})\b/)?.[1] ?? 300);
      const numbers = Array.from({ length: Math.max(count, 400) }, (_, i) => (i * 7) % 356).join(
        ', ',
      );
      const chunk = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
      const thought = 'x'.repeat(32 * 1024);
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(out) {
            if (reasoning < 0) {
              out.enqueue(chunk({ choices: [{ delta: { reasoning_content: 'thinking' } }] }));
              await new Promise((resolve) => req.signal.addEventListener('abort', resolve));
              return;
            }
            if (sent < reasoning) {
              sent += thought.length;
              out.enqueue(
                path.endsWith('/responses')
                  ? chunk({ type: 'response.reasoning_text.delta', delta: thought })
                  : chunk({ choices: [{ delta: { reasoning_content: thought } }] }),
              );
              return;
            }
            out.enqueue(
              path.endsWith('/responses')
                ? chunk({ type: 'response.output_text.delta', delta: numbers }) +
                    chunk({
                      type: 'response.completed',
                      response: { id: 'test', model: 'model', status: 'completed', ...ending },
                    })
                : chunk({ choices: [{ delta: { content: numbers } }] }) +
                    chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
                    'data: [DONE]\n\n',
            );
            out.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
});
afterAll(async () => {
  await gateway.stop(true);
  await rm(dir, { recursive: true, force: true });
});

async function run(
  options: { maxSampleBytes?: number } = {},
  config: Record<string, unknown> = {},
  during?: (api: (path: string, init?: RequestInit) => Promise<Response>, id: string) => unknown,
) {
  const service = await startServer({
    port: 0,
    dataDir: dir,
    uiDir: join(dir, 'ui'),
    gateway: `http://127.0.0.1:${gateway.port}`,
    apiKey: 'gateway-key',
    bankSource: 'http://127.0.0.1:9/',
    ...options,
  });
  try {
    const base = `http://127.0.0.1:${service.port}`;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`${base}/api/${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });
    const response = await api('jobs', {
      method: 'POST',
      body: JSON.stringify({
        targets: [{ model: 'provider/model' }],
        api: 'chat_completions',
        effort: '',
        serviceTier: 'default',
        strict: true,
        targetParallel: 1,
        sampleParallel: 3,
        deadlineSeconds: 30,
        ...config,
      }),
    });
    expect(response.status).toBe(202);
    const { id } = await response.json();
    await during?.(api, id);
    for (;;) {
      const job = await (await api(`jobs/${id}`)).json();
      if (!['queued', 'running'].includes(job.state)) return job;
      await Bun.sleep(20);
    }
  } finally {
    await service.close();
  }
}

test('a reasoning reply over the limit says so, not that its connection closed', async () => {
  reasoning = 3 * MIB;
  const job = await run({ maxSampleBytes: MIB });
  for (const sample of job.results[0].samples) {
    expect(sample.error).toContain('exceeded the 1 MiB response limit');
    expect(sample.state).toBe('failed');
    expect(sample.failure).toBe('over_limit');
  }
  expect(job.results[0].error).toContain('Sample 1: Sample exceeded the 1 MiB response limit');
}, 30_000);

test('several MiB of reasoning pass by default', async () => {
  reasoning = 5 * MIB;
  const job = await run();
  for (const sample of job.results[0].samples) {
    expect(sample.error).toBeNull();
    expect(['complete', 'truncated']).toContain(sample.state);
  }
}, 30_000);

test('a Responses reply may end in one long event', async () => {
  reasoning = 0;
  ending = { output: [{ type: 'reasoning', encrypted_content: 'e'.repeat(MIB) }] };
  const job = await run({}, { api: 'responses' });
  ending = {};
  for (const sample of job.results[0].samples) {
    expect(sample.error).toBeNull();
    expect(['complete', 'truncated']).toContain(sample.state);
  }
}, 30_000);

test('cancelling a run says the user did it', async () => {
  reasoning = -1;
  const job = await run({}, {}, async (api, id) => {
    while ((await (await api(`jobs/${id}`)).json()).state !== 'running') await Bun.sleep(20);
    await Bun.sleep(300);
    await api(`jobs/${id}/cancel`, { method: 'POST' });
  });
  expect(job.state).toBe('cancelled');
  for (const sample of job.results[0].samples) {
    expect(sample.state).toBe('cancelled');
    expect(sample.error).toBe('Cancelled by user');
    expect(sample.failure).toBeUndefined();
  }
}, 30_000);
