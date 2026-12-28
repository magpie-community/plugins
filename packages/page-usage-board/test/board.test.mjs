// 可自定义看板：布局（显隐、排序、宽窄）存在本机服务、重启后还在；「正在路由」把 magpie
// trace 的路由映射成看板的行；「脱敏」按 magpie maskrec 的口径汇总当天记录。
// 夹具照 magpie 的 JSON 字段写（internal/gateway/trace.go、internal/masking/maskrec.go）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeRow, mergeTrace, dots, maskDay, maskingOn, readPrivacy } from '../server.mjs';
import '../static/layout.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BL = globalThis.BoardLayout;
const KEY = 'board-test-key';
const fixture = (f) => readFileSync(path.join(root, 'test', 'fixtures', f), 'utf8');
const trace = () => JSON.parse(fixture('trace.json'));

// ---- 布局 ----

test('the default layout is today\'s board: every old card shown, in order, the new ones hidden', () => {
  const d = BL.normalize(null);
  assert.deepEqual(d.order, ['kpis', 'daily', 'models', 'prov', 'ttft', 'acct', 'cache24', 'flow', 'heat', 'quotas', 'recent', 'routing', 'privacy']);
  assert.deepEqual(d.hidden, ['routing', 'privacy']);
  assert.equal(d.full, false);
  assert.equal(BL.sizeOf(d, 'daily'), 'w');
  assert.equal(BL.sizeOf(d, 'models'), 's');
});

test('a layout from anywhere is cleaned: unknown and repeated ids, bad sizes, a size on a fixed module', () => {
  const l = BL.normalize({ order: ['recent', 'nope', 'recent', 7, 'kpis'], hidden: ['heat', 'heat', 'ghost'], size: { kpis: 's', models: 'w', daily: 'huge', ghost: 'w' }, full: 'yes' });
  assert.equal(l.order[0], 'recent');
  assert.equal(new Set(l.order).size, l.order.length);
  assert.equal(l.order.length, BL.MODULES.length);
  assert.deepEqual(l.size, { models: 'w' });
  assert.equal(l.full, false);
  assert.ok(l.hidden.includes('heat'));
  assert.ok(!l.hidden.includes('ghost'));
});

test('a module added after the layout was saved lands at its default place, hidden if it is new', () => {
  // 0.1.x 没有 routing / privacy：用户存的布局里自然也没有
  const old = { order: ['recent', 'kpis', 'daily', 'models', 'prov', 'ttft', 'acct', 'cache24', 'flow', 'heat', 'quotas'], hidden: ['heat'] };
  const l = BL.normalize(old);
  assert.deepEqual(l.order.slice(0, 4), ['recent', 'routing', 'privacy', 'kpis']);
  assert.ok(!BL.shown(l, 'routing') && !BL.shown(l, 'privacy') && !BL.shown(l, 'heat'));
  assert.ok(BL.shown(l, 'recent'));
});

test('moving, placing, hiding and resizing give a new layout and leave the old one alone', () => {
  const d = BL.defaults();
  const up = BL.move(d, 'recent', -1);
  assert.deepEqual(up.order.slice(9, 11), ['recent', 'quotas']);
  assert.equal(d.order[10], 'recent');
  assert.deepEqual(BL.move(d, 'kpis', -1).order, d.order); // 已在最前
  const placed = BL.place(d, 'privacy', 'kpis', false);
  assert.equal(placed.order[0], 'privacy');
  const after = BL.place(d, 'routing', 'kpis', true);
  assert.deepEqual(after.order.slice(0, 2), ['kpis', 'routing']);
  const shown = BL.toggle(d, 'routing');
  assert.ok(BL.shown(shown, 'routing'));
  assert.ok(!BL.shown(BL.toggle(shown, 'routing'), 'routing'));
  assert.equal(BL.sizeOf(BL.resize(d, 'models'), 'models'), 'w');
  assert.equal(BL.sizeOf(BL.resize(BL.resize(d, 'models'), 'models'), 'models'), 's');
  assert.equal(BL.sizeOf(BL.resize(d, 'kpis'), 'kpis'), 'w');
});

test('the page has one module element for every module in the registry, and loads the registry', () => {
  const html = readFileSync(path.join(root, 'static', 'index.html'), 'utf8');
  const onPage = [...html.matchAll(/<section class="mod[^"]*" data-mod="([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...onPage].sort(), BL.MODULES.map((m) => m.id).sort());
  assert.match(html, /<script src="static\/layout\.js"><\/script>/);
  // 布局文件随包发布、算进构建指纹（换了模块清单，旧服务实例不会被复用）
  const server = readFileSync(path.join(root, 'server.mjs'), 'utf8');
  assert.match(server, /BUILD_FILES = \[[^\]]*'static\/layout\.js'/);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('static'));
});

// ---- 本机服务：布局落盘、重启后还在 ----

function start(dir, extra = {}) {
  const c = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    env: {
      ...process.env,
      PAGE_KEY: KEY,
      USAGE_JSONL: path.join(dir, 'usage.jsonl'),
      GATEWAY: 'http://127.0.0.1:9',
      ATTRIBUTION: 'local',
      MAGPIE_PROVIDERS: path.join(dir, 'no-providers.json'),
      MAGPIE_PROVIDERS_FILE: path.join(dir, 'no-plugin-providers.json'),
      MAGPIE_CONFIG_DIR: dir,
      HOST: '127.0.0.1',
      PORT: '0',
      ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start: ' + out)), 15000);
    c.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/listening on http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    c.stderr.on('data', (d) => { out += d; });
    c.once('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${out}`)); });
  });
  ready.catch(() => {});
  return { c, ready };
}
function stop(s) {
  return new Promise((resolve) => {
    if (s.c.exitCode !== null || s.c.signalCode !== null) return resolve();
    s.c.once('exit', () => resolve());
    s.c.kill('SIGTERM');
    setTimeout(() => { try { s.c.kill('SIGKILL'); } catch {} }, 3000).unref();
  });
}
function call(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, agent: false,
      headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    if (body != null) r.write(body);
    r.end();
  });
}
const put = (port, body, headers = {}) => call(port, '/api/layout', {
  method: 'PUT', body, headers: { 'x-dash-key': KEY, 'content-type': 'application/json', Origin: 'null', ...headers },
});
const tmpDir = (name) => mkdtempSync(path.join(os.tmpdir(), name));

test('a hidden and reordered layout is saved, survives a restart, and reaches the page before its first paint', async (t) => {
  const dir = tmpDir('board-layout-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'usage.jsonl'), '');
  let s = start(dir);
  t.after(() => stop(s));
  let port = await s.ready;

  const first = await call(port, '/api/layout', { headers: { 'x-dash-key': KEY } });
  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(first.body), { layout: BL.defaults(), saved: false });

  let l = BL.defaults();
  l = BL.toggle(l, 'heat'); // 藏起活跃时段
  l = BL.place(l, 'recent', 'kpis', false); // 最近请求挪到最前
  l = BL.toggle(l, 'routing'); // 打开正在路由
  l = BL.resize(l, 'models');
  l = BL.setFull(l, true);
  const saved = await put(port, JSON.stringify({ ...l, extra: 'dropped', order: [...l.order, 'ghost'] }));
  assert.equal(saved.status, 200, saved.body);
  assert.deepEqual(JSON.parse(saved.body).layout, l);

  const file = path.join(dir, 'page-usage-board', 'layout.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), l);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);

  await stop(s);
  s = start(dir);
  port = await s.ready;
  const again = await call(port, '/api/layout', { headers: { 'x-dash-key': KEY } });
  assert.deepEqual(JSON.parse(again.body), { layout: l, saved: true });

  const page = await call(port, '/');
  assert.equal(page.status, 200);
  const m = page.body.match(/window\.__LAYOUT__=(.*?);<\/script>/);
  assert.ok(m, 'the page carries the saved layout');
  assert.deepEqual(JSON.parse(m[1]), l);
  assert.equal(l.order[0], 'recent');
  assert.ok(!BL.shown(l, 'heat') && BL.shown(l, 'routing'));
});

test('saving a layout needs the key, this page\'s origin and JSON, and a refused save leaves the file alone', async (t) => {
  const dir = tmpDir('board-layout-guard-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'usage.jsonl'), '');
  const s = start(dir);
  t.after(() => stop(s));
  const port = await s.ready;
  const good = BL.toggle(BL.defaults(), 'flow');
  assert.equal((await put(port, JSON.stringify(good))).status, 200);

  assert.equal((await put(port, JSON.stringify(BL.defaults()), { 'x-dash-key': 'wrong' })).status, 401);
  assert.equal((await put(port, JSON.stringify(BL.defaults()), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await put(port, '{not json')).status, 400);
  assert.equal((await put(port, JSON.stringify({ order: 'x'.repeat(20000) }))).status, 413);
  const file = path.join(dir, 'page-usage-board', 'layout.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), good);

  // 页面的 PUT 先发预检：方法与 content-type 都得放行
  const pre = await call(port, '/api/layout', { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'PUT' } });
  assert.equal(pre.status, 204);
  assert.match(pre.headers['access-control-allow-methods'], /\bPUT\b/);
  assert.match(pre.headers['access-control-allow-headers'], /content-type/);
});

test('a broken layout file shows the default board and is not written over until the user saves', async (t) => {
  const dir = tmpDir('board-layout-bad-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'usage.jsonl'), '');
  mkdirSync(path.join(dir, 'page-usage-board'));
  writeFileSync(path.join(dir, 'page-usage-board', 'layout.json'), '{"order":["recent"');
  const s = start(dir);
  t.after(() => stop(s));
  const port = await s.ready;
  const r = JSON.parse((await call(port, '/api/layout', { headers: { 'x-dash-key': KEY } })).body);
  assert.deepEqual(r, { layout: BL.defaults(), saved: false });
  assert.match((await call(port, '/')).body, /window\.__LAYOUT__=null;/);
  assert.equal(readFileSync(path.join(dir, 'page-usage-board', 'layout.json'), 'utf8'), '{"order":["recent"');
});

// ---- 正在路由 ----

test('a finished route that fell back shows the account it ended on, masked as magpie masks it', () => {
  const r = routeRow(trace().routes[0]);
  assert.equal(r.agent, 'claude');
  assert.equal(r.asked, 'claude-sonnet-4-5');
  assert.equal(r.served, 'kimi-k2-0905');
  assert.equal(r.provider, 'Kimi Code');
  assert.equal(r.providerId, 'kimi-code');
  assert.equal(r.kind, 'key');
  assert.equal(r.who, 'work key');
  assert.equal(r.account, dots('work key'));
  assert.notEqual(r.account, 'work key');
  assert.equal(r.tries, 2);
  assert.equal(r.fallback, true);
  assert.equal(r.phase, 'done');
  assert.equal(r.status, 200);
  assert.equal(r.failed, false);
  assert.equal(r.ms, 3240);
  assert.equal(r.ttft, 960);
  assert.equal(r.masked, 2);
  // 提示词、会话等 trace 里的其余内容不出服务
  assert.ok(!JSON.stringify(r).includes('secret prompt'));
  assert.ok(!('session' in r));
});

test('a canceled route is canceled, not failed; a provider-level seat has no account', () => {
  const [, canceled, failed, masking] = trace().routes.map(routeRow);
  assert.equal(canceled.canceled, true);
  assert.equal(canceled.failed, false);
  assert.equal(canceled.status, 499);
  assert.equal(canceled.account, dots('bob@corp.io'));
  assert.equal(failed.failed, true);
  assert.equal(failed.status, 500);
  assert.equal(failed.kind, 'provider');
  assert.equal(failed.account, '');
  assert.equal(failed.who, '');
  assert.equal(failed.provider, 'Zhipu');
  // 还在脱敏、没开始尝试：显示排第一的席位
  assert.equal(masking.phase, 'mask');
  assert.equal(masking.provider, 'Claude Max');
  assert.equal(masking.account, dots('alice@example.com'));
  assert.equal(masking.failed, false);
});

test('a route still running reports its phase from the last try', () => {
  const base = trace().routes[0];
  const running = { ...base, done: false, status: 0, ms: 0, ttft: 0, tries: [{ ...base.tries[0], done: false, status: 0, ms: 0, error: '' }] };
  const r = routeRow(running);
  assert.equal(r.phase, 'send');
  assert.equal(r.provider, 'Claude Max');
  assert.equal(r.account, dots('alice@example.com'));
  running.tries[0].ttft = 300;
  assert.equal(routeRow(running).phase, 'stream');
  running.tries[0].done = true;
  running.tries[0].status = 429;
  assert.equal(routeRow(running).phase, 'tried');
  assert.equal(routeRow(running).failed, true);
});

test('masking an account is magpie\'s: stable, keeps @ and dots, hides every other character', () => {
  assert.equal(dots('alice@example.com'), dots('alice@example.com'));
  assert.notEqual(dots('alice@example.com'), dots('alicf@example.com'));
  const m = dots('alice@example.com');
  assert.equal(m.length, 'alice@example.com'.length);
  assert.equal(m.indexOf('@'), 5);
  assert.equal(m.lastIndexOf('.'), 13);
  assert.ok(!m.includes('alice') && !m.includes('example'));
  assert.match(m, /^[aeiounrstlcmdh@.]+$/);
});

test('trace increments merge by id, drop routes the gateway let go, and start over on a new gateway', () => {
  const c = { rows: new Map(), seq: 0, pid: null, totals: null };
  const t = trace();
  mergeTrace(c, t);
  assert.equal(c.seq, 41);
  assert.deepEqual([...c.rows.keys()].sort(), [101, 102, 103, 104]);
  // 下一轮：after=41 只回改过的 104（脱敏完、开始发送），101 已不在 ids 里
  const r104 = { ...t.routes[3], seq: 42, phase: '', tries: [{ id: 'claude-max/alice@example.com', model: 'claude-opus-4-5', start: t.now, done: false }] };
  mergeTrace(c, { object: 'trace', seq: 42, pid: 51234, routes: [r104], ids: [102, 103, 104], totals: t.totals });
  assert.deepEqual([...c.rows.keys()].sort(), [102, 103, 104]);
  assert.equal(c.rows.get(104).phase, 'send');
  // 网关重启：pid 变了，旧行全丢
  mergeTrace(c, { object: 'trace', seq: 1, pid: 777, routes: [{ ...t.routes[2], id: 1, seq: 1 }], ids: [1], totals: { requests: 1 } });
  assert.deepEqual([...c.rows.keys()], [1]);
  assert.equal(c.seq, 1);
});

function fakeGateway(answer) {
  const asked = [];
  const srv = http.createServer((req, res) => {
    asked.push(req.url);
    const body = answer(req.url);
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body || { error: { message: 'not found' } }));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, asked, url: `http://127.0.0.1:${srv.address().port}` })));
}

test('the board service reads routes from the gateway trace and asks only for what changed', async (t) => {
  const dir = tmpDir('board-routing-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'usage.jsonl'), '');
  const tr = trace();
  const gw = await fakeGateway((u) => {
    if (!u.startsWith('/v1/magpie/trace')) return null;
    if (u.includes('after=41')) return { object: 'trace', seq: 41, pid: tr.pid, routes: [], ids: tr.ids, totals: tr.totals };
    return tr;
  });
  t.after(() => gw.srv.close());
  const s = start(dir, { GATEWAY: gw.url });
  t.after(() => stop(s));
  const port = await s.ready;
  const r1 = await call(port, '/api/routing?n=3', { headers: { 'x-dash-key': KEY } });
  assert.equal(r1.status, 200, r1.body);
  const d1 = JSON.parse(r1.body);
  assert.deepEqual(d1.rows.map((r) => r.id), [104, 103, 102]);
  assert.deepEqual(d1.totals, tr.totals);
  const r2 = JSON.parse((await call(port, '/api/routing', { headers: { 'x-dash-key': KEY } })).body);
  assert.deepEqual(r2.rows.map((r) => r.id), [104, 103, 102, 101]);
  const traces = gw.asked.filter((u) => u.startsWith('/v1/magpie/trace'));
  assert.equal(traces[0], '/v1/magpie/trace');
  assert.equal(traces[1], '/v1/magpie/trace?after=41');
  assert.ok(!traces.some((u) => u.includes('wait')), 'never holds a long poll open');
  assert.ok(!r1.body.includes('secret prompt'));
  assert.equal((await call(port, '/api/routing')).status, 401);
});

test('a gateway that does not answer the trace gives an error, not an empty board', async (t) => {
  const dir = tmpDir('board-routing-down-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'usage.jsonl'), '');
  const gw = await fakeGateway(() => null);
  t.after(() => gw.srv.close());
  const s = start(dir, { GATEWAY: gw.url });
  t.after(() => stop(s));
  const port = await s.ready;
  const r = await call(port, '/api/routing', { headers: { 'x-dash-key': KEY } });
  assert.equal(r.status, 502);
  assert.ok(JSON.parse(r.body).error);
});

// ---- 脱敏 ----

test('a day of masking records adds up as magpie\'s privacy page does', () => {
  const d = maskDay(fixture('masking-day.jsonl'));
  assert.equal(d.requests, 3); // 正在写的半行不算
  assert.equal(d.n, 6);
  assert.equal(d.blocked, 1);
  assert.equal(d.warned, 1); // 只提醒、按原样发出的不算进种类
  assert.equal(d.distinct, 3);
  assert.deepEqual(d.kinds, [{ name: 'EMAIL', n: 3 }, { name: 'API_KEY', n: 1 }, { name: 'PASSWORD', n: 1 }]);
});

test('masking is on when either switch is; a settings file that will not parse is unknown, not off', () => {
  assert.deepEqual(maskingOn('{"redact":true}', false), { on: true, secrets: true, personal: false });
  assert.deepEqual(maskingOn('{"redactPersonal":true}', false), { on: true, secrets: false, personal: true });
  assert.deepEqual(maskingOn('{"theme":"dark"}', false), { on: false, secrets: false, personal: false });
  assert.deepEqual(maskingOn('', true), { on: false, secrets: false, personal: false });
  assert.deepEqual(maskingOn('{"redact":tr', false), { on: null, secrets: null, personal: null });
});

test('privacy reads today\'s file by local date and the six days before it', async (t) => {
  const dir = tmpDir('board-privacy-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ redact: true, redactPersonal: true }));
  mkdirSync(path.join(dir, 'masking'));
  writeFileSync(path.join(dir, 'masking', '2026-12-03.jsonl'), fixture('masking-day.jsonl'));
  writeFileSync(path.join(dir, 'masking', '2026-11-28.jsonl'), fixture('masking-day.jsonl').split('\n')[0] + '\n');
  writeFileSync(path.join(dir, 'masking', '2026-11-20.jsonl'), fixture('masking-day.jsonl')); // 七天之外
  const p = await readPrivacy(new Date(2026, 11, 3, 23, 30), dir);
  assert.equal(p.on, true);
  assert.equal(p.today.n, 6);
  assert.equal(p.today.requests, 3);
  assert.deepEqual(p.days.map((d) => d.day), ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(p.days.map((d) => d.n), [0, 3, 0, 0, 0, 0, 6]);
  // 午夜之后是新的一天
  const next = await readPrivacy(new Date(2026, 11, 4, 0, 5), dir);
  assert.equal(next.today.n, 0);
  const empty = tmpDir('board-privacy-empty-');
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const none = await readPrivacy(new Date(2026, 11, 3), empty);
  assert.equal(none.on, false);
  assert.equal(none.today.n, 0);
});
