import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, rename, unlink, access, stat, utimes } from 'node:fs/promises';
import { basename, join, resolve, relative, isAbsolute, extname } from 'node:path';
import {
  DEFAULT_DATA_URLS,
  loadDetector,
  parseNumbers,
  type Detector,
} from '../vendor/lmfpd-sdk/index.js';
import { options, type Options } from './config';
import { Gateway, accountHeader, decodeHeaderValue } from './gateway';
import { Store } from './store';
import { exportJob, HISTORY_LIMIT } from './history';
import { boundedText, BodyTooLargeError } from './http';
import { normalizeChatStream } from './sse';
import { MAX_SAMPLE_TEXT, MAX_SSE_FRAME, SampleFailure } from './sample-failure';
import { requestHeaders } from './request-headers';
import {
  BANK_CHECK_INTERVAL_MS,
  BANK_RETRY_INTERVAL_MS,
  probeReferenceSource,
  readBankManifest,
  verifyBankDownload,
  type RemoteBank,
} from './reference-bank';
import { serviceIdentity, VERSION } from './service-identity';
import { createJob, runJob } from './detector';
import { demoModels, demoHistory, demoAnalysis } from './demo';
import type {
  Account,
  BankUpdate,
  Job,
  Model,
  Provenance,
  Sample,
  TargetResult,
  RunRequest,
} from './types';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  Response.json(data, { status, headers });
const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isTerminal = (job: Job) => !['queued', 'running'].includes(job.state);
const uuid = () => crypto.randomUUID();
type SampleTicket = {
  job: Job;
  result: TargetResult;
  index: number;
  secret: string;
  /** Aborted when the job is cancelled or its target runs out of time. */
  signal: AbortSignal;
  used: boolean;
  /** The first reason this service ended the sample, which its reader can't see. */
  failure?: Pick<Sample, 'error' | 'failure'>;
  done: Promise<void>;
  finish: () => void;
  headers: Record<string, string>;
};

export async function startServer(input: Options = {}) {
  const opt = options(input);
  const gateway = new Gateway(opt.gateway, opt.apiKey);
  const store = new Store(join(opt.dataDir, opt.demo ? 'demo-jobs' : 'jobs'));
  const token = randomBytes(32).toString('hex');
  const active = new Map<string, AbortController>();
  const tickets = new Map<string, SampleTicket>();
  const listeners = new Map<string, Set<(job: Job) => void>>();
  const cachePath = join(opt.dataDir, 'reference.bin');
  const localSource = Boolean(opt.bankSource && !/^https?:\/\//i.test(opt.bankSource));
  const sources =
    opt.bankSource && !localSource ? [opt.bankSource.replace(/\/+$/, '') + '/'] : DEFAULT_DATA_URLS;
  let detector: Detector | undefined;
  let bankCheck: Promise<void> | undefined;
  let nextBankCheckAt = 0;
  let bankUpdate: BankUpdate = { state: 'idle' };
  let loadedVersion: string | undefined;
  let closed = false,
    creatingJob = false;
  let modelCount: number | undefined;
  const emit = (job: Job) => {
    for (const fn of listeners.get(job.id) || []) fn(job);
  };
  const persist = async (job: Job) => {
    emit(job);
    await store.save(job);
  };
  // A batch's end is told before its last save is on disk, and only then does it leave
  // `active`. A caller acting on that end waits for it here rather than being refused.
  const stillRunning = async (only?: string) => {
    for (;;) {
      const left = [...active.keys()].filter((id) => !only || id === only);
      if (!left.length) return false;
      if (left.some((id) => !isTerminal(store.jobs.get(id)!))) return true;
      await Bun.sleep(5);
    }
  };
  // Only checkBankUpdate writes the snapshot. Running jobs keep their own detector.
  async function loadBank(mode: 'cached' | 'download', remote?: RemoteBank) {
    const temporary = mode === 'download' && !localSource;
    const cache = temporary ? join(opt.dataDir, `reference-refresh-${uuid()}.bin`) : cachePath;
    try {
      const source = localSource ? opt.bankSource : temporary ? remote?.source || sources : [];
      const next = await loadDetector({ source, cache, ttl: Infinity });
      const manifest = localSource
        ? undefined
        : temporary
          ? await verifyBankDownload(cache, next.builtAt, remote)
          : await readBankManifest(cache);
      if (closed) throw new Error('Plugin service stopped');
      if (temporary) {
        if (detector && Date.parse(next.builtAt) < Date.parse(detector.builtAt))
          throw new Error('Source has an older reference snapshot');
        await rename(cache, cachePath);
      }
      detector = next;
      loadedVersion = manifest?.version;
      modelCount = manifest?.modelCount;
    } finally {
      if (temporary) await unlink(cache).catch(() => {});
    }
  }
  async function refreshBank(): Promise<'current' | 'updated'> {
    const failures: string[] = [];
    for (const source of sources) {
      if (closed) throw new Error('Plugin service stopped');
      try {
        const remote = await probeReferenceSource(source);
        if (closed) throw new Error('Plugin service stopped');
        if (detector && remote.version === loadedVersion) {
          const now = new Date();
          await utimes(cachePath, now, now).catch(() => {});
          return 'current';
        }
        if (detector && Date.parse(remote.builtAt) < Date.parse(detector.builtAt))
          throw new Error('Source has an older reference snapshot');
        await loadBank('download', remote);
        return 'updated';
      } catch (error) {
        failures.push(`${source} (${errorText(error)})`);
      }
    }
    throw new Error(`Could not update reference data from ${failures.join(', ')}`);
  }
  // The page, manual actions and a run arriving during a check share one download.
  async function checkBankUpdate(mode: 'auto' | 'run' | 'force' | 'download') {
    if (opt.demo) return;
    if (bankCheck) return bankCheck;
    const force = mode === 'force' || mode === 'download';
    if (!force && (detector || mode === 'auto') && Date.now() < nextBankCheckAt) return;
    bankCheck = (async () => {
      await mkdir(opt.dataDir, { recursive: true, mode: 0o700 });
      if (localSource) {
        if (!detector || force) await loadBank('download');
        bankUpdate = { state: 'local' };
      } else {
        if (!detector) {
          await loadBank('cached').catch(() => {});
          // Persist successful checks across restarts without reading the whole file again.
          if (detector && !force) {
            const checked = await stat(cachePath).catch(() => undefined);
            if (checked && checked.mtimeMs <= Date.now()) {
              nextBankCheckAt = checked.mtimeMs + BANK_CHECK_INTERVAL_MS;
              if (Date.now() < nextBankCheckAt) return;
            }
          }
        }
        if (mode === 'download') {
          await loadBank('download');
          bankUpdate = { state: 'updated' };
        } else bankUpdate = { state: await refreshBank() };
      }
      nextBankCheckAt = Date.now() + BANK_CHECK_INTERVAL_MS;
    })()
      .catch((error) => {
        bankUpdate = { state: 'failed', error: gateway.redact(error) };
        nextBankCheckAt = Date.now() + BANK_RETRY_INTERVAL_MS;
      })
      .finally(() => {
        bankCheck = undefined;
      });
    return bankCheck;
  }
  function bankInfo() {
    return opt.demo
      ? { builtAt: 'Demo reference data', modelCount: 64 }
      : detector
        ? { builtAt: detector.builtAt, modelCount }
        : null;
  }
  async function bankStatus() {
    if (opt.demo || detector) return { state: 'ready' as const };
    const file = localSource ? join(opt.bankSource!, 'unified_bank.json') : cachePath;
    const cached = await access(file).then(
      () => true,
      () => false,
    );
    return { state: cached ? ('cached' as const) : ('missing' as const) };
  }
  async function catalog(): Promise<{ models: Model[]; accounts: Account[]; error?: string }> {
    if (opt.demo) return { models: demoModels, accounts: [] };
    try {
      return await gateway.catalog();
    } catch (e) {
      return { models: [], accounts: [], error: gateway.redact(e) };
    }
  }
  // The SDK talks only to this private, one-shot, job-bound transport. It is
  // never exposed through Magpie's page service and cannot select a URL/model.
  const transport = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.headers.get('host') !== url.host || url.hostname !== '127.0.0.1')
        return new Response('Forbidden', { status: 403 });
      const match = url.pathname.match(
        /^\/sample\/([\w-]+)\/v1\/(responses|chat\/completions|messages)$/,
      );
      const ticket = match ? tickets.get(match[1]) : undefined;
      if (!ticket || req.method !== 'POST' || ticket.used)
        return new Response('Unknown sample', { status: 404 });
      const key =
        req.headers.get('authorization')?.replace(/^Bearer /, '') ||
        req.headers.get('x-api-key') ||
        '';
      if (!equal(key, ticket.secret)) return new Response('Unauthorized', { status: 401 });
      const { job, result, index, signal } = ticket;
      const failed = (e: unknown) => {
        const cause: unknown = signal.aborted ? signal.reason : e;
        return (ticket.failure ??= {
          error: gateway.redact(cause),
          ...(cause instanceof SampleFailure ? { failure: cause.kind } : {}),
        });
      };
      if (signal.aborted) {
        failed(signal.reason);
        return new Response('Unknown sample', { status: 404 });
      }
      ticket.used = true;
      const provenance: Provenance = {
        session: `fp-${uuid()}`,
        requestedModel: result.target.model,
      };
      result.provenance[index] = provenance;
      let finishing: Promise<void> | undefined;
      const finish = () =>
        (finishing ??= (async () => {
          try {
            await gateway.route(provenance);
            emit(job);
          } finally {
            ticket.finish();
          }
        })());
      try {
        const payload = await boundedText(req, 16384);
        if (payload.length > 16384) throw new Error('Sample request too large.');
        const body = JSON.parse(payload);
        if (body.model !== result.target.model)
          throw new Error('Sample model does not match its job.');
        const expected = {
          responses: 'responses',
          chat_completions: 'chat/completions',
          messages: 'messages',
        }[result.api];
        if (match![2] !== expected) throw new Error('Sample protocol does not match its job.');
        const startedAt = Date.now();
        const headers = new Headers(
          gateway.headers({
            'X-Magpie-Session': provenance.session,
            ...(result.target.account
              ? { 'X-Magpie-Account': accountHeader(result.target.account) }
              : {}),
          }),
        );
        for (const name of ['anthropic-version', 'anthropic-beta', 'accept']) {
          const value = req.headers.get(name);
          if (value) headers.set(name, value);
        }
        for (const [name, value] of Object.entries(ticket.headers)) headers.set(name, value);
        const upstream = await fetch(`${gateway.url}/v1/${expected}`, {
          method: 'POST',
          headers,
          body: payload,
          signal,
          redirect: 'error',
          timeout: false,
        });
        provenance.provider = decodeHeaderValue(upstream.headers.get('X-Magpie-Provider'));
        provenance.model = decodeHeaderValue(upstream.headers.get('X-Magpie-Model'));
        provenance.mismatch = !!(
          (provenance.model && provenance.model !== result.target.model) ||
          (provenance.provider && provenance.provider !== result.target.model.split('/')[0])
        );
        if (!upstream.ok || !upstream.body) {
          await upstream.body?.cancel();
          await finish();
          return json(
            {
              error: {
                message: `Magpie returned HTTP ${upstream.status}. Inspect Magpie's request log for details.`,
              },
            },
            upstream.ok ? 502 : upstream.status,
          );
        }
        let ended = false,
          text = '',
          lineBuffer = '',
          totalBytes = 0;
        const responseBody =
          result.api === 'chat_completions' &&
          upstream.headers.get('content-type')?.includes('text/event-stream')
            ? normalizeChatStream(upstream.body, () => {
                provenance.streamNormalization = 'chat-done-after-stop';
              })
            : upstream.body;
        const reader = responseBody.getReader();
        let lastEmit = 0;
        const decoder = new TextDecoder();
        const recordChunk = (bytes: Uint8Array) => {
          const sample = result.samples[index];
          if (!sample) return;
          totalBytes += bytes.byteLength;
          if (totalBytes > opt.maxSampleBytes)
            throw new SampleFailure(
              `Sample exceeded the ${+(opt.maxSampleBytes / 1024 / 1024).toFixed(1)} MiB response limit (maxSampleBytes), reasoning included.`,
              'over_limit',
            );
          sample.state = 'streaming';
          sample.first_byte_ms ??= Date.now() - startedAt;
          lineBuffer += decoder.decode(bytes, { stream: true });
          let newline: number;
          while ((newline = lineBuffer.indexOf('\n')) >= 0) {
            const line = lineBuffer.slice(0, newline).trim();
            lineBuffer = lineBuffer.slice(newline + 1);
            if (!line.startsWith('data:')) continue;
            try {
              const event = JSON.parse(line.slice(5));
              const delta =
                event.choices?.[0]?.delta?.content ??
                (event.type === 'response.output_text.delta' ? event.delta : undefined) ??
                (event.type === 'content_block_delta' ? event.delta?.text : undefined);
              if (typeof delta === 'string') text += delta;
            } catch {
              /* SSE metadata and [DONE] are not sample text. */
            }
          }
          if (text.length > MAX_SAMPLE_TEXT)
            throw new SampleFailure(
              'Sample text exceeded the 100,000 character limit.',
              'over_limit',
            );
          if (lineBuffer.length > MAX_SSE_FRAME)
            throw new SampleFailure('One SSE line exceeded the 4 MiB limit.', 'over_limit');
          sample.raw_text = text;
          sample.count = parseNumbers(text).length;
          if (Date.now() - lastEmit > 150) {
            lastEmit = Date.now();
            emit(job);
          }
        };
        const stream = new ReadableStream<Uint8Array>({
          async pull(out) {
            try {
              const chunk = await reader.read();
              if (chunk.done) {
                ended = true;
                await finish();
                out.close();
              } else {
                recordChunk(chunk.value);
                out.enqueue(chunk.value);
              }
            } catch (e) {
              failed(e);
              await reader.cancel().catch(() => {});
              if (!ended) {
                ended = true;
                await finish();
              }
              out.error(e);
            }
          },
          async cancel() {
            if (!ended) {
              ended = true;
              await reader.cancel().catch(() => {});
              await finish();
            }
          },
        });
        return new Response(stream, {
          headers: {
            'content-type': upstream.headers.get('content-type') || 'text/event-stream',
            'cache-control': 'no-store',
          },
        });
      } catch (e) {
        const { error } = failed(e);
        await finish();
        return json({ error: { message: error } }, 502);
      }
    },
  });

  async function launch(job: Job, engine?: Detector, headers: Record<string, string> = {}) {
    const controller = new AbortController();
    active.set(job.id, controller);
    try {
      if (opt.demo) {
        job.demo = true;
        job.state = 'running';
        await persist(job);
        for (const r of job.results) {
          r.state = 'running';
          for (let i = 0; i < 3; i++) {
            if (controller.signal.aborted) break;
            r.samples[i] = {
              state: 'streaming',
              text: '',
              raw_text: '',
              count: 0,
              expected_count: job.challenges[i].expected_count,
              first_byte_ms: 650,
              response_model: r.target.model.split('/')[1],
              response_id: 'demo',
              error: null,
            };
            emit(job);
            await Bun.sleep(350);
            r.samples[i] = {
              ...r.samples[i],
              state: 'complete',
              text: '137, 42, 291, 65, 188',
              raw_text: '137, 42, 291, 65, 188 (illustrative excerpt)',
              count: job.challenges[i].expected_count,
            };
            r.provenance[i] = {
              session: `demo-${i}`,
              requestedModel: r.target.model,
              model: r.target.model,
              provider: r.target.model.split('/')[0],
            };
            emit(job);
          }
          r.state = controller.signal.aborted ? 'cancelled' : 'completed';
          r.analysis = controller.signal.aborted ? null : demoAnalysis(r.target.model);
          await persist(job);
          if (controller.signal.aborted) break;
        }
        job.state = controller.signal.aborted ? 'cancelled' : 'completed';
        job.finishedAt = new Date().toISOString();
      } else {
        if (!engine) throw new Error('Reference data is not loaded.');
        await runJob(job, {
          detector: engine,
          signal: controller.signal,
          sampleEndpoint: (result, index, signal) => {
            const id = uuid();
            let finish!: () => void;
            const done = new Promise<void>((r) => {
              finish = r;
            });
            const ticket: SampleTicket = {
              job,
              result,
              index,
              secret: randomBytes(32).toString('hex'),
              signal,
              used: false,
              done,
              finish,
              headers,
            };
            tickets.set(id, ticket);
            return {
              baseUrl: `http://127.0.0.1:${transport.port}/sample/${id}/v1`,
              apiKey: ticket.secret,
            };
          },
          afterSample: async (result, index) => {
            const entry = [...tickets.values()].find(
              (t) => t.job === job && t.result === result && t.index === index,
            );
            if (entry?.used) await Promise.race([entry.done, Bun.sleep(3500)]);
            const sample = result.samples[index];
            if (entry?.failure && !['complete', 'truncated'].includes(sample.state)) {
              Object.assign(sample, entry.failure);
              if (controller.signal.aborted) sample.state = 'cancelled';
            }
          },
          onUpdate: () => persist(job),
        });
      }
    } catch (e) {
      job.state = controller.signal.aborted ? 'cancelled' : 'failed';
      job.error = gateway.redact(e);
      job.finishedAt = new Date().toISOString();
    } finally {
      active.delete(job.id);
      if (controller.signal.aborted && !job.error)
        job.error = errorText(controller.signal.reason || 'Cancelled');
      for (const [id, t] of tickets)
        if (t.job === job) {
          t.finish();
          tickets.delete(id);
        }
      for (const r of job.results)
        if (r.state === 'running' || r.state === 'queued') {
          r.state = 'cancelled';
          r.analysis = null;
        }
      await persist(job);
    }
  }
  const uiDir =
    opt.uiDir ||
    resolve(import.meta.dir, basename(import.meta.dir) === 'src' ? '../dist/ui' : 'ui');
  let server: ReturnType<typeof Bun.serve>;
  let initialized = Promise.resolve();
  try {
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: opt.port,
      idleTimeout: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const own = `127.0.0.1:${server.port}`;
        const host = req.headers.get('host');
        if (host !== own && host !== `localhost:${server.port}`)
          return new Response('Invalid host', { status: 403 });
        const origin = req.headers.get('origin');
        if (
          origin &&
          origin !== 'null' &&
          origin !== `http://${own}` &&
          origin !== `http://localhost:${server.port}`
        )
          return new Response('Invalid origin', { status: 403 });
        const cors: Record<string, string> = {
          'access-control-allow-origin': origin || '*',
          'access-control-allow-headers': 'Authorization, Content-Type',
          'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
          vary: 'Origin',
          'cache-control': 'no-store',
        };
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (url.pathname === '/_fingerprint/health' && req.method === 'GET')
          return json(serviceIdentity(opt), 200, cors);
        await initialized;
        const api = url.pathname.startsWith('/api/');
        if (api && !equal(req.headers.get('authorization')?.replace(/^Bearer /, '') || '', token))
          return json({ error: 'Unauthorized' }, 401, cors);
        try {
          let response: Response;
          if (api) {
            const path = url.pathname;
            if (path === '/api/bootstrap' && req.method === 'GET') {
              const { models, accounts, error } = await catalog();
              response = json({
                version: VERSION,
                demo: opt.demo,
                models,
                accounts,
                jobs: store.list(),
                bank: bankInfo(),
                bankStatus: await bankStatus(),
                bankUpdate,
                localBank: localSource,
                autoCheckBank: opt.autoCheckBank,
                gateway: {
                  url: opt.gateway,
                  reachable: error === undefined,
                  ...(error === undefined ? {} : { error }),
                },
              });
            } else if (path === '/api/models' && req.method === 'GET') {
              const { models, accounts } = await catalog();
              response = json({ models, accounts });
            } else if (path === '/api/jobs' && req.method === 'GET') response = json(store.list());
            else if (path === '/api/jobs/clear' && req.method === 'POST') {
              const ids = JSON.parse(await boundedText(req, 16384))?.ids;
              if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string'))
                return json({ error: 'Expected a list of batch IDs.' }, 400, cors);
              // Another window can start a run or change history after confirmation.
              // Never delete a batch the user didn't see, even if the count is unchanged.
              if (
                creatingJob ||
                (await stillRunning()) ||
                creatingJob ||
                ids.length !== store.jobs.size ||
                new Set(ids).size !== ids.length ||
                ids.some((id) => !store.jobs.has(id))
              )
                return json(
                  {
                    code: 'history_changed',
                    error: 'History changed or a batch is running. Refresh and try again.',
                  },
                  409,
                  cors,
                );
              let failed = 0;
              for (const id of ids) {
                try {
                  await store.remove(id);
                } catch {
                  failed++;
                }
              }
              response = json({ jobs: store.list(), failed });
            } else if (path === '/api/jobs' && req.method === 'POST') {
              if (creatingJob || (await stillRunning()) || creatingJob)
                return json({ error: 'A detection batch is already running.' }, 409, cors);
              creatingJob = true;
              try {
                if (store.jobs.size >= HISTORY_LIMIT)
                  return json(
                    {
                      code: 'history_full',
                      error: `History limit reached (${HISTORY_LIMIT} batches). Export and delete older batches first.`,
                    },
                    409,
                    cors,
                  );
                if (Number(req.headers.get('content-length') || 0) > 16384)
                  return json({ error: 'Request too large' }, 413, cors);
                const text = await boundedText(req, 16384);
                const config = JSON.parse(text) as RunRequest;
                const headers = requestHeaders(config.headers);
                const { models, accounts, error } = await catalog();
                if (error !== undefined) return json({ error }, 503, cors);
                // Validate targets against the fresh catalog before any reference download or sampling.
                const job = createJob(config, models, '', accounts);
                if (Object.keys(headers).length) job.config.headerNames = Object.keys(headers);
                await checkBankUpdate('run');
                const engine = detector;
                if (closed) return json({ error: 'Plugin service stopped' }, 503, cors);
                if (!opt.demo && !engine)
                  return json(
                    {
                      error:
                        (bankUpdate.state === 'failed' && bankUpdate.error) ||
                        'Reference data unavailable',
                    },
                    503,
                    cors,
                  );
                job.bank.builtAt = opt.demo ? 'Demo reference data' : engine!.builtAt;
                if (opt.demo) job.demo = true;
                store.jobs.set(job.id, job);
                await store.save(job);
                void launch(job, engine, headers).catch((e) => {
                  job.state = 'failed';
                  job.error = `Could not save task history: ${gateway.redact(e)}`;
                  emit(job);
                });
                response = json(job, 202);
              } finally {
                creatingJob = false;
              }
            } else if (
              req.method === 'POST' &&
              ['/api/bank/check', '/api/bank/download', '/api/reload-data'].includes(path)
            ) {
              const download = path !== '/api/bank/check';
              const force = url.searchParams.get('force') === '1';
              await checkBankUpdate(download ? 'download' : force ? 'force' : 'auto');
              // Existing download clients expect HTTP 503 with an error on failure.
              const error =
                download && bankUpdate.state === 'failed' ? bankUpdate.error : undefined;
              response = json(
                {
                  bank: bankInfo(),
                  bankStatus: await bankStatus(),
                  bankUpdate,
                  checkAgainInMs:
                    opt.demo || localSource ? null : Math.max(0, nextBankCheckAt - Date.now()),
                  error,
                },
                error ? 503 : 200,
              );
            } else {
              const m = path.match(/^\/api\/jobs\/([\w-]+)(?:\/(cancel|events|export))?$/);
              const job = m ? store.jobs.get(m[1]) : undefined;
              if (!job) return json({ error: 'Job not found' }, 404, cors);
              if (m![2] === 'cancel' && req.method === 'POST') {
                active.get(job.id)?.abort(new Error('Cancelled by user'));
                response = json(job);
              } else if (m![2] === 'export' && req.method === 'GET')
                response = new Response(JSON.stringify(exportJob(job), null, 2), {
                  headers: {
                    'content-type': 'application/json',
                    'content-disposition': `attachment; filename="fingerprint-${job.id}.json"`,
                  },
                });
              else if (m![2] === 'events' && req.method === 'GET') {
                if ((listeners.get(job.id)?.size || 0) >= 6)
                  return json({ error: 'Too many event subscribers.' }, 429, cors);
                const encoder = new TextEncoder();
                let release = () => {};
                const stream = new ReadableStream<Uint8Array>({
                  start(out) {
                    let finished = false;
                    let beat: ReturnType<typeof setInterval> | undefined;
                    const send = (j: Job) => {
                      if (finished || ((out.desiredSize ?? 0) <= 0 && !isTerminal(j))) return;
                      try {
                        out.enqueue(
                          encoder.encode(`event: snapshot\ndata: ${JSON.stringify(j)}\n\n`),
                        );
                        if (isTerminal(j)) {
                          finished = true;
                          release();
                          out.close();
                        }
                      } catch {
                        finished = true;
                        release();
                      }
                    };
                    const set = listeners.get(job.id) || new Set();
                    set.add(send);
                    listeners.set(job.id, set);
                    release = () => {
                      if (beat) clearInterval(beat);
                      set.delete(send);
                      if (!set.size) listeners.delete(job.id);
                    };
                    beat = setInterval(() => {
                      if (!finished && (out.desiredSize ?? 0) > 0)
                        try {
                          out.enqueue(encoder.encode(': heartbeat\n\n'));
                        } catch {
                          finished = true;
                          release();
                        }
                    }, 15000);
                    req.signal.addEventListener(
                      'abort',
                      () => {
                        finished = true;
                        release();
                        try {
                          out.close();
                        } catch {}
                      },
                      { once: true },
                    );
                    send(job);
                  },
                  cancel() {
                    release();
                  },
                });
                response = new Response(stream, {
                  headers: {
                    'content-type': 'text/event-stream',
                    'x-accel-buffering': 'no',
                  },
                });
              } else if (!m![2] && req.method === 'GET') response = json(job);
              else if (!m![2] && req.method === 'DELETE') {
                if (await stillRunning(job.id))
                  return json({ error: 'Cancel the running batch before deleting it.' }, 409, cors);
                await store.remove(job.id);
                response = json({ ok: true });
              } else response = json({ error: 'Method not allowed' }, 405);
            }
            for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
            return response;
          }
          if (req.method !== 'GET' && req.method !== 'HEAD')
            return new Response('Method not allowed', { status: 405 });
          if (url.pathname === '/' || url.pathname === '/index.html') {
            const uiOrigin = url.searchParams.get('uiOrigin');
            if (uiOrigin) {
              const parsed = new URL(uiOrigin);
              if (
                !['http:', 'https:'].includes(parsed.protocol) ||
                parsed.hostname.includes('*') ||
                parsed.origin !== uiOrigin
              )
                throw new Error('Invalid UI origin.');
            }
            // This document's own origins, named: in magpie's frame the
            // document is sandboxed to an opaque origin, and WebKitGTK
            // (magpie's Linux window) then matches nothing to 'self', so
            // a policy of 'self' alone loads no script, style or image
            // there and the page stays blank.
            const ownSources = [
              ...new Set([`http://${host}`, ...(uiOrigin ? [uiOrigin] : [])]),
            ].join(' ');
            let html = await readFile(join(uiDir, 'index.html'), 'utf8').catch(
              () =>
                '<!doctype html><title>Build required</title><p>Run bun run build to create the Fingerprint interface.</p>',
            );
            if (url.searchParams.get('wall') === '1')
              html = html.replace('<html ', '<html data-magpie-wall ');
            const boot = JSON.stringify({
              token,
              initialProvider: url.searchParams.get('provider') || '',
              theme: url.searchParams.get('theme') || '',
              lang: url.searchParams.get('lang') || '',
            }).replaceAll('<', '\\u003c');
            const nonce = randomBytes(16).toString('base64');
            const startupScript = `
(() => {
  const timeoutMs = 8000;
  const trackedLinks = new Set();
  let finished = false;
  let timedOut = false;
  let initialized = false;
  let timer;
  let rootObserver;
  let headObserver;

  const queryTheme = window.__FINGERPRINT__?.theme;
  let selectedTheme = queryTheme;
  if (window.parent === window) {
    try {
      selectedTheme = localStorage.getItem('fp-theme') || selectedTheme;
    } catch {}
  }
  if (selectedTheme !== 'light' && selectedTheme !== 'dark') {
    selectedTheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = selectedTheme;

  function trackStylesheets() {
    for (const link of document.querySelectorAll(
      'link[rel="preload"][as="style"], link[rel="stylesheet"]',
    )) {
      if (trackedLinks.has(link)) continue;
      trackedLinks.add(link);
      link.addEventListener('load', scheduleCheck);
      if (link.rel === 'preload') link.rel = 'stylesheet';
    }
  }

  function cssApplied() {
    const links = document.querySelectorAll(
      'link[rel="preload"][as="style"], link[rel="stylesheet"]',
    );
    if (links.length) {
      for (const link of links) if (!link.sheet) return false;
      return true;
    }
    return document.querySelectorAll('style').length > 0;
  }

  function finish() {
    if (finished) return;
    const root = document.getElementById('root');
    if (!root || !root.firstChild || !cssApplied()) return;
    finished = true;
    clearTimeout(timer);
    if (rootObserver) rootObserver.disconnect();
    if (headObserver) headObserver.disconnect();
    root.style.removeProperty('visibility');
    document.getElementById('fingerprint-boot')?.remove();
  }

  function checkReady() {
    if (finished) return;
    trackStylesheets();
    finish();
  }

  function scheduleCheck() {
    checkReady();
    setTimeout(checkReady, 0);
    setTimeout(checkReady, 100);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(checkReady);
  }

  function showFailure() {
    if (finished) return;
    timedOut = true;
    const shell = document.getElementById('fingerprint-boot');
    if (!shell) return;
    shell.setAttribute('aria-busy', 'false');
    const message = document.getElementById('fingerprint-boot-message');
    if (message)
      message.textContent =
        '界面加载超时，请检查连接后重试。 / Failed to load the interface. Check your connection and retry.';
    const retry = document.getElementById('fingerprint-boot-reload');
    if (retry) retry.style.display = 'inline-flex';
  }

  function observeRoot() {
    const root = document.getElementById('root');
    if (!root || rootObserver || typeof MutationObserver !== 'function') return;
    rootObserver = new MutationObserver(scheduleCheck);
    rootObserver.observe(root, { childList: true });
  }

  function observeHead() {
    if (headObserver || !document.head || typeof MutationObserver !== 'function') return;
    headObserver = new MutationObserver(scheduleCheck);
    headObserver.observe(document.head, { childList: true, subtree: true });
  }

  function initialize() {
    if (initialized) return;
    initialized = true;
    trackStylesheets();
    observeHead();
    observeRoot();
    if (timedOut) showFailure();
    scheduleCheck();
  }

  timer = setTimeout(showFailure, timeoutMs);
  trackStylesheets();
  observeHead();
  scheduleCheck();
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  else initialize();
})();`;
            html = html.replace(
              '</head>',
              `<script nonce="${nonce}">window.__FINGERPRINT__=${boot}</script><script nonce="${nonce}">${startupScript}</script></head>`,
            );
            return new Response(html, {
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
                'x-content-type-options': 'nosniff',
                // Opaque sandbox origins cannot reliably match 'self'. The
                // launcher supplies the HTTP(S) origin of Magpie's proxy;
                // it affects this document's CSP only, never API admission.
                // Only magpie's window may frame the page: it carries the
                // token, so a website that laid it over its own could have
                // a sampling job started by a click.
                'content-security-policy': `default-src 'self' ${ownSources}; connect-src 'self' ${ownSources}; script-src 'self' ${ownSources} 'nonce-${nonce}'; style-src 'self' ${ownSources} 'unsafe-inline'; img-src 'self' ${ownSources} data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
              },
            });
          }
          const decoded = decodeURIComponent(url.pathname);
          const file = resolve(uiDir, `.${decoded}`);
          // inside uiDir by the system's own separator: on Windows resolve
          // gives back slashes, and a check for "/" refused every asset
          const inside = relative(resolve(uiDir), file);
          if (!inside || inside.startsWith('..') || isAbsolute(inside) || decoded.includes('..'))
            return new Response('Not found', { status: 404 });
          const asset = Bun.file(file);
          if (!(await asset.exists())) return new Response('Not found', { status: 404 });
          const immutableAsset = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(
            url.pathname,
          );
          const mime: Record<string, string> = {
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.woff2': 'font/woff2',
          };
          return new Response(asset, {
            headers: {
              'content-type': mime[extname(file)] || 'application/octet-stream',
              'access-control-allow-origin': '*',
              'x-content-type-options': 'nosniff',
              ...(immutableAsset
                ? { 'cache-control': 'private, max-age=31536000, immutable' }
                : {}),
            },
          });
        } catch (e) {
          return json(
            { error: gateway.redact(e) },
            e instanceof BodyTooLargeError ? 413 : 400,
            cors,
          );
        }
      },
    });
  } catch (e) {
    transport.stop(true);
    throw e;
  }
  initialized = (async () => {
    // Only the process that owns the listening port may repair persisted jobs.
    await store.load();
    if (opt.demo && !store.jobs.size) {
      const job = demoHistory();
      store.jobs.set(job.id, job);
    }
  })();
  try {
    await initialized;
  } catch (error) {
    server.stop(true);
    transport.stop(true);
    throw error;
  }
  return {
    port: server.port,
    demo: opt.demo,
    async close() {
      if (closed) return;
      closed = true;
      for (const c of active.values()) c.abort(new Error('Plugin service stopped'));
      while (active.size) await Bun.sleep(20);
      await store.flush();
      server.stop(true);
      transport.stop(true);
    },
  };
}
