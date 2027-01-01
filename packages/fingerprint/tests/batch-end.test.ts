import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server';
import { Store } from '../src/store';
import type { Job } from '../src/types';
import { cacheFixture } from './bank-fixture';

const ended = (job: { state: string }) => !['queued', 'running'].includes(job.state);

// A batch's end is told while its last save is still being written. That save is held here,
// so the calls after it always land in the gap.
test('a batch told as ended lets the next one start and can be deleted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fingerprint-batch-end-'));
  let answer!: () => void;
  const asked = new Promise<void>((r) => (answer = r));
  const chunk = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
  const gateway = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (req.method !== 'POST')
        return Response.json({
          data: new URL(req.url).pathname === '/v1/models' ? [{ id: 'provider/model' }] : [],
        });
      await asked;
      return new Response(
        chunk({ choices: [{ delta: { content: '1, 2, 3' } }] }) +
          chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const save = Store.prototype.save;
  let held = 0;
  Store.prototype.save = async function (this: Store, job: Job) {
    await save.call(this, job);
    if (!ended(job)) return;
    held++;
    await Bun.sleep(400);
  };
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
      apiKey: 'gateway-key',
      bankSource: 'http://127.0.0.1:9/',
    });
    const base = `http://127.0.0.1:${service.port}`;
    const html = await (await fetch(base)).text();
    const token = JSON.parse(html.match(/window\.__FINGERPRINT__=(.*?)<\/script>/)![1]).token;
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`${base}/api/${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });
    const start = () =>
      api('jobs', {
        method: 'POST',
        body: JSON.stringify({
          targets: [{ model: 'provider/model' }],
          api: 'chat_completions',
          effort: '',
          serviceTier: 'default',
          strict: false,
          targetParallel: 1,
          sampleParallel: 3,
          deadlineSeconds: 20,
        }),
      });
    const end = async (id: string) => {
      for (let i = 0; i < 4000; i++) {
        if (ended(await (await api(`jobs/${id}`)).json())) return;
        await Bun.sleep(5);
      }
      throw new Error('the batch never ended');
    };

    const first = await start();
    expect(first.status).toBe(202);
    const { id } = await first.json();
    // One that is really running still refuses both.
    expect((await start()).status).toBe(409);
    expect((await api(`jobs/${id}`, { method: 'DELETE' })).status).toBe(409);

    answer();
    await end(id);
    const second = await start();
    expect(second.status).toBe(202);
    const next = await second.json();

    await end(next.id);
    expect((await api(`jobs/${next.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(held).toBeGreaterThan(1);
    // Its last save, the one made after the end was told, doesn't bring the file back.
    await service.close();
    service = undefined;
    expect((await readdir(join(dir, 'jobs'))).filter((f) => f.endsWith('.json'))).toEqual([
      `${id}.json`,
    ]);
  } finally {
    answer();
    Store.prototype.save = save;
    await service?.close();
    gateway.stop(true);
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
