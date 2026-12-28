// Optional integration check using an already-installed Chromium, without npm
// browser dependencies, an online Magpie instance, or any real model requests.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { MIN_MONITOR_INTERVAL_MS } from "../lib/monitor.mjs";
import { startServer } from "../lib/server.mjs";

const chrome = process.env.PELICAN_TEST_CHROME;
if (!chrome) throw new Error("Set PELICAN_TEST_CHROME to an existing Chromium executable.");
const profile = await mkdtemp(join(tmpdir(), "pelican-chrome-test-"));
const out = process.env.PELICAN_TEST_OUTPUT_DIR
  ? pathToFileURL(`${resolve(process.env.PELICAN_TEST_OUTPUT_DIR)}${sep}`) : new URL("../verification/", import.meta.url);
await mkdir(out, { recursive: true });
let browser;
let socket;
let service;
let proxy;
const pending = new Map();
const contexts = new Map();
const exceptions = [];
const logs = [];
let seq = 0;
let session;
let readyContext;
const prefix = "/_magpie/plugin/mock-page-capability/_magpie/service/";
const models = [
  { id: "mock/svg", name: "SVG 动画选手", provider: "Mock" },
  { id: "mock/html", name: "HTML 动画选手", provider: "Mock" },
  { id: "mock/error", name: "错误隔离选手", provider: "Mock" },
];
const generations = new Map();
let clockNow = Date.now();
let timerId = 0;
const monitorTimers = new Map();
const monitorClock = {
  now: () => clockNow,
  setTimeout(callback, delay) { const id = ++timerId; monitorTimers.set(id, { callback, at: clockNow + delay }); return id; },
  clearTimeout(id) { monitorTimers.delete(id); },
};
async function advanceMonitor(milliseconds) {
  clockNow += milliseconds;
  const due = [...monitorTimers].filter(([, timer]) => timer.at <= clockNow);
  for (const [id, timer] of due) { monitorTimers.delete(id); await timer.callback(); }
}
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 330"><rect width="500" height="330" fill="#fff6e9"/><text x="40" y="130" font-size="36">鹈鹕骑车（测试样本）</text><circle cx="130" cy="235" r="45" fill="none" stroke="#ec7a3b" stroke-width="8"><animate attributeName="r" values="42;48;42" dur="2s" repeatCount="indefinite"/></circle><circle cx="350" cy="235" r="45" fill="none" stroke="#ec7a3b" stroke-width="8"/></svg>';
const html = `<!doctype html><html><head><style>body{background:#ecf5f0;font:22px system-ui;padding:30px}.wheel{display:inline-block;animation:spin 2s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}</style></head><body><h2 id="model-check">HTML / JS 动画样本</h2><p class="wheel">🚲</p><script>document.documentElement.dataset.jsRan="yes";try{void parent.document.body;document.documentElement.dataset.parentBlocked="no"}catch{document.documentElement.dataset.parentBlocked="yes"}fetch('https://example.invalid/forbidden').catch(()=>document.documentElement.dataset.fetchBlocked="yes");</script></body></html>`;

function command(method, params = {}, targetSession = session) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20_000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params, ...(targetSession ? { sessionId: targetSession } : {}) }));
  });
}

async function evaluate(expression, contextId) {
  const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true,
    ...(contextId ? { contextId } : {}) });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

const waitExpression = (condition) => `new Promise((resolve,reject)=>{const started=Date.now();const timer=setInterval(()=>{try{if(${condition}){clearInterval(timer);resolve(true)}else if(Date.now()-started>12000){clearInterval(timer);reject(new Error("UI wait timeout"))}}catch(error){clearInterval(timer);reject(error)}},40)})`;
const framesOf = (tree) => [tree.frame, ...(tree.childFrames || []).flatMap(framesOf)];
async function contextForUrl(predicate) {
  const frames = framesOf((await command("Page.getFrameTree")).frameTree);
  const frame = frames.find((frame) => predicate(frame.url));
  assert.ok(frame, `Frame not found: ${frames.map((f) => f.url.slice(0, 100)).join(",")}`);
  const context = [...contexts.values()].find((context) => context.auxData?.frameId === frame.id && context.auxData?.isDefault);
  assert.ok(context, `Default execution context not found for ${frame.url.slice(0, 100)}`);
  return context.id;
}

try {
  service = await startServer({ port: 0, monitorClock, gateway: {
    requestMode: "chat",
    listModels: async () => models,
    generate: async ({ model, signal, onText }) => {
      generations.set(model.id, (generations.get(model.id) || 0) + 1);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 120);
        signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
      if (model.id === "mock/error" && generations.get(model.id) < 3) throw new Error("用于验收的供应商失败样本");
      onText(model.id === "mock/html" ? html : svg);
      return { finishReason: "stop" };
    },
  } });
  proxy = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><html><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body,iframe{width:100%;height:100%;margin:0;border:0}</style><iframe id="app" sandbox="allow-scripts" src="${prefix}"></iframe></html>`);
    }
    if (!req.url.startsWith(prefix)) { res.writeHead(404); return res.end(); }
    const upstream = request({ host: "127.0.0.1", port: service.port, path: `/${req.url.slice(prefix.length)}`,
      method: req.method, agent: false, headers: { ...req.headers, host: `127.0.0.1:${service.port}` } }, (response) => {
      const headers = { ...response.headers };
      if (String(headers["content-type"]).startsWith("text/html")) {
        headers["content-security-policy"] = [headers["content-security-policy"] || "", "sandbox allow-scripts; frame-ancestors 'self'"].filter(Boolean);
      }
      res.writeHead(response.statusCode, headers);
      response.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${proxy.address().port}`;
  browser = spawn(chrome, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
    "--disable-site-isolation-trials", "--disable-features=IsolateOrigins,site-per-process", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(new Error("Chromium launch timed out")), 15_000);
    browser.on("error", reject);
    browser.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chromium exited with ${code}: ${text.slice(-1000)}`)); });
    browser.stderr.on("data", (data) => {
      text += data.toString();
      const match = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  socket = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(new Error(JSON.stringify(message.error)));
      else callback?.resolve(message.result);
    } else if (message.method === "Runtime.executionContextCreated") contexts.set(message.params.context.id, message.params.context);
    else if (message.method === "Runtime.executionContextDestroyed") contexts.delete(message.params.executionContextId);
    else if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails);
    else if (message.method === "Runtime.consoleAPICalled") logs.push(message.params.args.map((arg) => arg.value || arg.description).join(" "));
    else if (message.method === "Log.entryAdded") logs.push(message.params.entry.text);
  };
  const { targetId } = await command("Target.createTarget", { url: "about:blank" }, null);
  session = (await command("Target.attachToTarget", { targetId, flatten: true }, null)).sessionId;
  await command("Runtime.enable");
  await command("Page.enable");
  await command("Log.enable");
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url: base });
  await evaluate(waitExpression(`document.querySelector('#app')?.contentWindow`));
  // Wait on the trusted page's DOM via its execution context, not cross-origin DOM access.
  const ready = await new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      try {
        const context = await contextForUrl((url) => url === base + prefix);
        if (await evaluate(`document.querySelectorAll('#model-list .model-row').length === 3 && document.getElementById('monitor-status').textContent==='已暂停'`, context)) { clearInterval(timer); resolve(context); }
      } catch { /* Navigation/contexts are still settling. */ }
      if (Date.now() - started > 15_000) { clearInterval(timer); reject(new Error("Native sandbox page failed to load models")); }
    }, 80);
  });
  readyContext = ready;
  assert.equal(await evaluate("document.getElementById('start-button').disabled", ready), true);
  assert.equal(await evaluate("document.getElementById('request-mode').textContent.includes('中性 Chat Completions')", ready), true);
  await command("Page.captureScreenshot", { format: "png" }).then(async ({ data }) => {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(new URL("desktop-empty.png", out), Buffer.from(data, "base64"));
  });
  await evaluate(`document.getElementById('select-visible').click(); document.getElementById('start-button').click();`, ready);
  await evaluate(waitExpression(`document.querySelectorAll('.result-card[data-status="completed"]').length===2 && document.querySelectorAll('.result-card[data-status="failed"]').length===1`), ready);
  // Let the trusted page create isolated data: documents.
  await evaluate(`new Promise(resolve=>setTimeout(resolve,300))`, ready);
  const htmlContext = await contextForUrl((url) => url.startsWith("data:text/html") && decodeURIComponent(url).includes("model-check"));
  const checks = await evaluate(`({ran:document.documentElement.dataset.jsRan,parentBlocked:document.documentElement.dataset.parentBlocked,fetchBlocked:document.documentElement.dataset.fetchBlocked,url:location.protocol,referrer:document.referrer,token:document.querySelector('meta[name="pelican-token"]')?.content||null})`, htmlContext);
  assert.deepEqual(checks, { ran: "yes", parentBlocked: "yes", fetchBlocked: "yes", url: "data:", referrer: "", token: null });
  await evaluate(`document.querySelector('.raw-details').open=true`, ready);
  await evaluate(waitExpression(`document.querySelector('.raw-output').textContent.includes('<svg')`), ready);
  assert.equal(await evaluate("[...document.querySelectorAll('iframe')].every(f=>f.getAttribute('sandbox')==='allow-scripts')", ready), true);
  const round = await evaluate(`({cards:document.querySelectorAll('.result-card').length,complete:document.querySelectorAll('.result-card[data-status="completed"]').length,failed:document.querySelectorAll('.result-card[data-status="failed"]').length})`, ready);
  const { writeFile } = await import("node:fs/promises");
  const screenshot = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(new URL("desktop-results.png", out), Buffer.from(screenshot.data, "base64"));
  // Exercise both retry buttons. Only the failed row is billed by the mock,
  // while successful frames must remain the same DOM nodes across attempts.
  await evaluate(`window.savedSuccessFrame=document.querySelector('.result-card[data-status="completed"] iframe');document.querySelector('.result-card[data-status="failed"] .retry-model-button').click();`, ready);
  await evaluate(waitExpression(`document.querySelector('.result-card[data-status="failed"] .result-attempt')?.textContent==='重试 1 次' && !document.getElementById('retry-failed-button').disabled`), ready);
  assert.equal(await evaluate(`window.savedSuccessFrame===document.querySelector('.result-card[data-status="completed"] iframe')`, ready), true);
  await evaluate(`document.getElementById('retry-failed-button').click()`, ready);
  await evaluate(waitExpression(`document.querySelectorAll('.result-card[data-status="completed"]').length===3 && !document.getElementById('start-button').disabled`), ready);
  assert.deepEqual(Object.fromEntries(generations), { "mock/svg": 1, "mock/html": 1, "mock/error": 3 });
  assert.equal(await evaluate(`window.savedSuccessFrame===document.querySelector('.result-card[data-status="completed"] iframe')`, ready), true);
  // Save a distinct one-model roster and prove neither save nor the confirmation
  // prompt starts a generation. All timer advances below use the fake clock.
  await evaluate(`document.getElementById('monitor-config-details').open=true;document.querySelector('#monitor-model-list .model-row input').click();`, ready);
  assert.equal(await evaluate(`document.getElementById('monitor-interval').min`, ready), "60");
  for (const minutes of [5, 59, 60.5, 10081]) {
    await evaluate(`document.getElementById('monitor-interval').value='${minutes}';document.getElementById('monitor-interval').dispatchEvent(new Event('input'));`, ready);
    assert.equal(await evaluate(`document.getElementById('monitor-interval').checkValidity()`, ready), false);
    assert.equal(await evaluate(`document.getElementById('monitor-save').disabled`, ready), true);
  }
  await evaluate(`document.getElementById('monitor-interval').value='60';document.getElementById('monitor-interval').dispatchEvent(new Event('input'));document.getElementById('monitor-save').click();`, ready);
  await evaluate(waitExpression(`!document.getElementById('monitor-toggle').disabled && document.getElementById('monitor-saved-summary').textContent.includes('1 个模型')`), ready);
  assert.equal(await evaluate(`document.querySelectorAll('#model-list .model-row input:checked').length`, ready), 3);
  assert.equal([...generations.values()].reduce((a, b) => a + b, 0), 5);
  await evaluate(`document.getElementById('monitor-toggle').click()`, ready);
  assert.equal(await evaluate(`document.getElementById('monitor-confirm').hidden`, ready), false);
  assert.equal(await evaluate(`document.getElementById('monitor-risk-warning').textContent.includes('订阅或服务条款可能不允许自动化调用') && document.getElementById('monitor-risk-warning').textContent.includes('封禁账号') && document.getElementById('monitor-confirm-enable').textContent.includes('费用与封禁风险')`, ready), true);
  assert.equal(monitorTimers.size, 0);
  await evaluate(`document.getElementById('monitor-confirm-enable').click()`, ready);
  await evaluate(waitExpression(`document.getElementById('monitor-status').textContent==='已开启'`), ready);
  assert.equal(monitorTimers.size, 1);
  assert.equal([...generations.values()].reduce((a, b) => a + b, 0), 5);
  await advanceMonitor(MIN_MONITOR_INTERVAL_MS - 1);
  assert.equal([...generations.values()].reduce((a, b) => a + b, 0), 5);
  await advanceMonitor(1);
  await evaluate(waitExpression(`document.querySelectorAll('#monitor-history .monitor-round').length===1 && document.getElementById('monitor-health-count').textContent==='1 个' && document.getElementById('round-status').textContent.includes('巡检')`), ready);
  await evaluate(waitExpression(`document.querySelector('#monitor-health .monitor-record-artwork')`), ready);
  await evaluate(`document.querySelector('#monitor-health .monitor-record-artwork').click()`, ready);
  await evaluate(waitExpression(`document.getElementById('preview-modal').open && document.querySelector('#modal-mount iframe')?.src.startsWith('data:text/html')`), ready);
  assert.equal(await evaluate(`document.querySelector('#modal-mount iframe').getAttribute('sandbox')`, ready), "allow-scripts");
  await evaluate(`document.getElementById('close-modal').click()`, ready);
  assert.deepEqual(Object.fromEntries(generations), { "mock/svg": 2, "mock/html": 1, "mock/error": 3 });
  assert.equal(await evaluate(`document.querySelectorAll('#model-list .model-row input:checked').length`, ready), 3);
  await evaluate(`document.getElementById('monitor-toggle').click()`, ready);
  await evaluate(waitExpression(`document.getElementById('monitor-status').textContent==='已暂停'`), ready);
  await advanceMonitor(2 * MIN_MONITOR_INTERVAL_MS);
  assert.equal([...generations.values()].reduce((a, b) => a + b, 0), 6);
  const monitorScreenshot = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(new URL("desktop-monitor.png", out), Buffer.from(monitorScreenshot.data, "base64"));
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate("innerWidth", ready), 390);
  const overflow = await evaluate("document.documentElement.scrollWidth > innerWidth", ready);
  assert.equal(overflow, false);
  const mobile = await command("Page.captureScreenshot", { format: "png" });
  await writeFile(new URL("mobile.png", out), Buffer.from(mobile.data, "base64"));
  assert.equal(exceptions.length, 0, `Unhandled browser errors: ${JSON.stringify(exceptions)}`);
  const report = { sampleOnly: true, noRealModelCalls: true, nativeProxyPrefixAndSandbox: "passed", neutralChatModeLabel: "passed", round, preview: checks,
    singleAndBatchRetry: "passed", successFramePreserved: true, monitorConfirmationAndPause: "passed", monitorMinimumOneHour: "passed", automationTermsAndBanRiskWarning: "passed", scheduledRoundAndHealth: "passed", independentRosters: true,
    mobileHorizontalOverflow: overflow, unhandledBrowserErrors: exceptions.length };
  await writeFile(new URL("browser-report.json", out), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (readyContext) console.error("UI diagnostics", await evaluate(`({body:document.body.innerText,cards:[...document.querySelectorAll('.result-card')].map(c=>c.dataset.status),startDisabled:document.getElementById('start-button').disabled})`, readyContext).catch(() => null));
  console.error("Browser diagnostics", JSON.stringify({ exceptions, logs }, null, 2));
  throw error;
} finally {
  socket?.close();
  if (browser && browser.exitCode === null) {
    browser.kill("SIGTERM");
    await new Promise((resolve) => browser.once("exit", resolve));
  }
  if (proxy) { proxy.closeAllConnections(); await new Promise((resolve) => proxy.close(resolve)); }
  await service?.close();
  assert.equal(dirname(resolve(profile)), resolve(tmpdir()));
  assert.ok(basename(profile).startsWith("pelican-chrome-test-"));
  await rm(profile, { recursive: true });
}
