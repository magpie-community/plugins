import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createGateway } from "./gateway.mjs";
import { runBenchmark } from "./core.mjs";
import { createMonitor } from "./monitor.mjs";
import { abortable, identityOf, newerThan, publishOwner, requestHandover, stoppedError, validCandidate, waitForRetry } from "./lifecycle.mjs";

const MAX_MODELS = 64;
function uiCsp(port) {
  // Desktop Magpie loads the plugin page inside a sandboxed iframe
  // (`sandbox="allow-scripts"`) directly from 127.0.0.1:<port>, whose parent
  // window is wails://localhost (macOS/Linux) or http://wails.localhost
  // (Windows). List the bound loopback origins alongside 'self' so WebKit
  // resolves assets and ./api/* fetches from the opaque sandbox origin, and
  // allow Magpie desktop and local loopback hosts in frame-ancestors without
  // opening framing to arbitrary remote origins.
  const own = `http://127.0.0.1:${port} http://localhost:${port}`;
  return [
    "default-src 'none'",
    `script-src 'self' ${own} 'unsafe-inline'`,
    `style-src 'self' ${own} 'unsafe-inline'`,
    `img-src 'self' ${own} data: blob:`,
    `connect-src 'self' ${own}`,
    `frame-src 'self' ${own} data:`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
  ].join("; ");
}
const resources = new Map([
  ["/", ["../ui/index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["../ui/index.html", "text/html; charset=utf-8"]],
  ["/app.mjs", ["../ui/app.mjs", "text/javascript; charset=utf-8"]],
  ["/style.css", ["../ui/style.css", "text/css; charset=utf-8"]],
  ["/core.mjs", ["./core.mjs", "text/javascript; charset=utf-8"]],
  ["/icon.svg", ["../assets/icon.svg", "image/svg+xml"]],
]);

function statusError(status, message) { return Object.assign(new Error(message), { status }); }

async function requestJSON(req, maxSize = 160_000) {
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) throw statusError(415, "请求必须是 JSON。");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxSize) throw statusError(413, "请求体超过安全上限。");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw statusError(400, "请求 JSON 格式不正确。"); }
}

export async function startServer({ port = 3490, gateway = createGateway(), bindTries = 0, dataDir, monitorClock,
  signal, identity = identityOf() } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("插件端口必须为 1–65535 的整数。");
  const token = randomBytes(32).toString("hex");
  const tokenBuffer = Buffer.from(token);
  let actualPort = port;
  let controller;
  let job;
  let runOptions;
  let closing = false;
  let ready = false;
  let monitor;
  let monitorInit;
  let initializing;
  let closingPromise;
  let bindAttempt;
  let highestCandidate = identity;
  const lifetime = new AbortController();
  const listModels = () => abortable(() => gateway.listModels(), lifetime.signal);
  const previews = new Map();
  const previewIds = new Map();
  const sockets = new Set();
  let state = { id: null, source: "manual", running: false, startedAt: null, endedAt: null, records: [] };
  function publicState() {
    return { id: state.id, source: state.source, running: state.running, startedAt: state.startedAt, endedAt: state.endedAt,
      ...(state.error ? { error: state.error } : {}),
      records: state.records.map((record, index) => {
        if (record.status === "completed" && record.artwork?.kind && !previewIds.has(index)) {
          const id = randomBytes(24).toString("hex");
          previewIds.set(index, id);
          previews.set(id, record.artwork);
        }
        return { model: record.model, status: record.status, attempt: record.attempt, outputLength: record.output.length,
          error: record.error, artwork: record.artwork ? { kind: record.artwork.kind, error: record.artwork.error } : null,
          previewId: previewIds.get(index) || null, startedAt: record.startedAt, endedAt: record.endedAt,
          finishReason: record.finishReason, usage: record.usage };
      }),
    };
  }
  function checkAvailable() {
    if (closing) throw statusError(503, "插件服务正在关闭。");
    if (state.running) throw statusError(409, "已有一轮测试正在运行；请等待完成或先停止。");
  }
  async function validatedModels(options) {
    if (!options || !Array.isArray(options.models) || !options.models.length || options.models.length > MAX_MODELS
      || options.models.some((model) => typeof model !== "string")) throw statusError(400, "请选择 1–64 个实际模型。");
    if (typeof options.prompt !== "string" || !options.prompt.trim() || options.prompt.length > 32_000) throw statusError(400, "题目不能为空且不能超过 32,000 字符。");
    if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 8) throw statusError(400, "并发数应为 1–8。");
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 60_000 || options.timeoutMs > 3_600_000) throw statusError(400, "等待上限应为 1–60 分钟。");
    const catalog = new Map((await listModels()).map((model) => [model.id, model]));
    const models = [...new Set(options.models)].map((id) => catalog.get(id));
    if (models.some((model) => !model)) throw statusError(400, "所选模型不在当前 Magpie 目录中，请刷新模型列表。");
    return models;
  }
  function execute(models, options, source, indices) {
    checkAvailable();
    const retry = Array.isArray(indices);
    const attempts = retry ? indices.map((index) => state.records[index].attempt + 1) : models.map(() => 1);
    if (retry) {
      for (const index of indices) {
        const id = previewIds.get(index);
        if (id) previews.delete(id);
        previewIds.delete(index);
      }
      state.source = "retry";
      state.running = true;
      state.endedAt = null;
      delete state.error;
    } else {
      previews.clear();
      previewIds.clear();
      // These parameters are copied once; retry never reads mutable UI inputs.
      runOptions = Object.freeze({ prompt: options.prompt, concurrency: options.concurrency, timeoutMs: options.timeoutMs });
      state = { id: randomBytes(12).toString("hex"), source, running: true,
        startedAt: Date.now(), endedAt: null, records: [] };
    }
    controller = new AbortController();
    const selected = retry ? indices : models.map((_, index) => index);
    const selectedIndices = new Set(selected);
    const retainedOutputChars = retry ? state.records.reduce((total, row, index) =>
      total + (selectedIndices.has(index) ? 0 : row.output.length), 0) : 0;
    // runBenchmark publishes the complete selected queue synchronously, then
    // this merges only those rows. Successful siblings and their preview ids
    // remain untouched throughout a retry, including while rows are queued.
    job = runBenchmark({ models, ...runOptions, signal: controller.signal,
      maxTotalOutputChars: Math.max(1, 6_000_000 - retainedOutputChars),
      generate: (input) => gateway.generate(input),
      onChange: (records) => {
        records.forEach((record, index) => { state.records[selected[index]] = { ...record, attempt: attempts[index] }; });
      },
    }).catch(() => {
      state.error = "测试队列遇到内部错误，请重新打开页面后再试。";
      for (const index of selected) {
        const row = state.records[index];
        if (row && ["queued", "running"].includes(row.status)) {
          state.records[index] = { ...row, status: "failed", error: state.error, endedAt: Date.now() };
        }
      }
    }).finally(() => {
      state.running = false;
      state.endedAt = Date.now();
    });
    return job;
  }
  const monitorOptions = { dataDir, clock: monitorClock, deferStart: true,
    listModels, isBusy: () => closing || state.running,
    run: async (options) => {
      checkAvailable();
      const models = await validatedModels(options);
      // Catalog/body reads can race a manual request. Re-check atomically at
      // execution so the monitor skips rather than replacing the winning job.
      const scheduledJob = execute(models, options, "scheduled");
      const scheduledState = state;
      await scheduledJob;
      return { id: scheduledState.id, startedAt: scheduledState.startedAt, endedAt: scheduledState.endedAt,
        error: scheduledState.error, records: scheduledState.records };
    },
  };
  const cors = (req) => req.headers.origin ? {
    "access-control-allow-origin": req.headers.origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-pelican-token",
    vary: "Origin",
  } : {};
  // A page capability belongs to this listener, not merely to its port. Do not
  // let browser/fetch keep-alive pools retain a retired generation's connection.
  const headers = () => ({ "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    connection: "close" });
  function reply(req, res, status, value, allowCors = true) {
    res.writeHead(status, { ...headers(), ...(allowCors ? cors(req) : {}), "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(value));
  }
  const server = http.createServer(async (req, res) => {
    const ownHosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`];
    if (!ownHosts.includes(String(req.headers.host || "").toLowerCase())) return reply(req, res, 403, { error: "插件仅允许本机 Magpie 页面访问。" }, false);
    const ownOrigin = `http://${req.headers.host}`;
    // This protocol is only for cooperating plugin hosts. Page capabilities,
    // browser Origins and Magpie's native proxy cannot authorize retirement.
    if (req.url === "/internal/handover") {
      const supplied = Buffer.from(String(req.headers["x-pelican-control"] || ""));
      const expected = Buffer.from(identity.controlToken);
      if (req.method !== "POST" || req.headers.origin || supplied.length !== expected.length
        || !timingSafeEqual(supplied, expected)) return reply(req, res, 403, { error: "接管请求未获授权。" }, false);
      try {
        const candidate = await requestJSON(req, 2048);
        if (!validCandidate(candidate) || candidate.receiver !== identity.instanceId
          || candidate.parentPid !== identity.parentPid) throw statusError(400, "接管请求格式不正确。");
        if (candidate.instanceId !== highestCandidate.instanceId && !newerThan(candidate, highestCandidate)) {
          return reply(req, res, 409, { error: "已有更新的鹈鹕实例。" }, false);
        }
        if (!newerThan(candidate, identity)) return reply(req, res, 409, { error: "不能由旧实例接管。" }, false);
        highestCandidate = candidate;
        reply(req, res, 202, { retiring: true }, false);
        void close().catch(() => {});
      } catch (error) { reply(req, res, error.status || 400, { error: "接管请求格式不正确。" }, false); }
      return;
    }
    if (req.headers.origin && !["null", ownOrigin].includes(req.headers.origin)) return reply(req, res, 403, { error: "请求来源不被允许。" }, false);
    if (closing || !ready) return reply(req, res, 503, { error: "鹈鹕服务正在接管，请稍后重新打开页面。" });
    try {
      const url = new URL(req.url, ownOrigin);
      const path = url.pathname;
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...headers(), ...cors(req) });
        return res.end();
      }
      if (path.startsWith("/api/")) {
        const supplied = Buffer.from(String(req.headers["x-pelican-token"] || ""));
        if (supplied.length !== tokenBuffer.length || !timingSafeEqual(supplied, tokenBuffer)) {
          return reply(req, res, 403, { error: "插件页面凭证已失效，请重新打开“鹈鹕骑车”页。" });
        }
        if (req.method === "GET" && path === "/api/models") {
          return reply(req, res, 200, { models: await listModels(), requestMode: gateway.requestMode || "custom" });
        }
        if (req.method === "GET" && path === "/api/state") return reply(req, res, 200, publicState());
        if (req.method === "GET" && path === "/api/monitor") return reply(req, res, 200, monitor.snapshot());
        if (req.method === "GET" && path === "/api/monitor/artwork") {
          const model = url.searchParams.get("model");
          if (!model) throw statusError(400, "必须指定模型 ID。");
          const artwork = monitor.artwork(model);
          if (!artwork) throw statusError(404, "该模型尚无可保留的完整鹈鹕作品。");
          return reply(req, res, 200, { artwork });
        }
        if (req.method === "POST" && path === "/api/monitor") {
          return reply(req, res, 200, await monitor.save(await requestJSON(req)));
        }
        if (req.method === "POST" && path === "/api/monitor/toggle") {
          const options = await requestJSON(req);
          return reply(req, res, 200, await monitor.toggle(options?.enabled));
        }
        if (req.method === "GET" && path === "/api/output") {
          const index = url.searchParams.get("index") || "";
          if (url.searchParams.get("job") !== state.id || !/^(0|[1-9]\d{0,2})$/.test(index)
            || !state.records[Number(index)]) throw statusError(404, "此结果已过期，请查看当前轮次。");
          return reply(req, res, 200, { output: state.records[Number(index)].output });
        }
        if (req.method === "POST" && path === "/api/cancel") {
          await requestJSON(req);
          controller?.abort();
          return reply(req, res, 200, publicState());
        }
        if (req.method === "POST" && path === "/api/retry") {
          checkAvailable();
          const options = await requestJSON(req);
          checkAvailable();
          if (!options || typeof options.job !== "string" || options.job !== state.id || !runOptions) {
            throw statusError(409, "此轮结果已过期，请查看当前轮次后再重试。");
          }
          if (!Array.isArray(options.indices) || !options.indices.length || options.indices.length > MAX_MODELS
            || new Set(options.indices).size !== options.indices.length
            || options.indices.some((index) => !Number.isInteger(index) || index < 0 || index >= state.records.length)) {
            throw statusError(400, "重试序号必须是当前轮次内不重复的有效模型序号。");
          }
          if (options.indices.some((index) => !["failed", "timeout", "no-artwork", "cancelled"].includes(state.records[index].status))) {
            throw statusError(400, "只能重试失败、超时、无完整作品或已停止的模型；成功作品不会重新调用。");
          }
          execute(options.indices.map((index) => state.records[index].model), runOptions, "retry", options.indices);
          return reply(req, res, 202, publicState());
        }
        if (req.method === "POST" && path === "/api/run") {
          checkAvailable();
          const options = await requestJSON(req);
          const models = await validatedModels(options);
          // Re-check after asynchronous body/catalog reads to avoid two tabs racing.
          execute(models, options, "manual");
          return reply(req, res, 202, publicState());
        }
        return reply(req, res, 404, { error: "不存在的插件接口。" });
      }
      const preview = path.match(/^\/preview\/([a-f0-9]{48})\/payload$/);
      if (req.method === "GET" && preview) {
        const artwork = previews.get(preview[1]);
        if (!artwork) throw statusError(404, "预览已过期；请重新查看当前轮次的作品。");
        // The random per-artwork id is a read-only capability. It grants no model
        // execution, state read, gateway credential or access to another artwork.
        return reply(req, res, 200, { kind: artwork.kind, code: artwork.code });
      }
      const resource = resources.get(path);
      if (req.method !== "GET" || !resource) return reply(req, res, 404, { error: "页面不存在。" }, false);
      let body = await readFile(new URL(resource[0], import.meta.url));
      const html = resource[1].startsWith("text/html");
      if (html) body = Buffer.from(body.toString("utf8").replaceAll("__PELICAN_TOKEN__", token));
      // No CORS on the HTML: other websites must never read its session token.
      res.writeHead(200, { ...headers(), ...(!html ? cors(req) : {}), "content-type": resource[1],
        ...(html ? { "content-security-policy": uiCsp(actualPort) } : {}),
      });
      res.end(body);
    } catch (error) {
      if (!res.headersSent) reply(req, res, error.status || 500, { error: error.status ? error.message
        : "插件暂时无法完成请求。请检查 Magpie 网关是否运行、配置目录权限是否正确。" });
      else res.end();
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 64;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    // A native accept may have happened just before retirement while its JS
    // event is delivered after the shutdown drain snapshot.
    if (closing) socket.destroy();
  });
  // Quiesce first, settle all old monitor mutations, then release the port.
  // New owners restore monitor.json only after binding, never a pre-bind stale
  // snapshot. Unrelated pending host RPCs are neither awaited nor terminated.
  function close() {
    if (closingPromise) return closingPromise;
    closing = true;
    lifetime.abort(stoppedError());
    controller?.abort();
    const monitorAtClose = monitor;
    const monitorClosed = monitor?.close({ flush: true });
    closingPromise = (async () => {
      let failed = false;
      const settle = async (work) => { try { await work; } catch { failed = true; } };
      await settle(monitorClosed);
      // A failed flush must not skip the remaining shutdown barriers. An EOF
      // during owner-file I/O must not release the port while that stale write
      // can still race a successor's ownership record.
      await settle(initializing?.catch((error) => { if (error.name !== "AbortError") throw error; }));
      if (monitor !== monitorAtClose) await settle(monitor?.close({ flush: true }));
      await settle(job);
      if (failed) console.error("[pelican-lab] 巡检记录未能完整保存；已停止旧调度，接管仅能恢复最近成功保存的记录。请检查插件数据目录权限。");
      signal?.removeEventListener("abort", stop);
      // A bind that is still in flight is a shutdown barrier. Retirement may
      // arrive before the listening event, so the listener can appear after
      // this point; it must be released before the port is considered free.
      // A rejected bind (port taken, or retirement during listen) is expected
      // here; it must not be reported as a failed persistence flush.
      try { await bindAttempt; } catch { /* the bind outcome is already known */ }
      // Do not depend on runtime-specific closeAllConnections semantics. Drain
      // the actual accepted sockets before reporting this listener closed;
      // never act on any other plugin's process/socket.
      const drained = [...sockets].map((socket) => new Promise((resolve) => {
        socket.once("close", resolve);
        socket.destroy();
      }));
      if (server.listening) {
        const closed = new Promise((resolve) => server.close(resolve));
        server.closeAllConnections();
        await Promise.all([closed, ...drained]);
      } else await Promise.all(drained);
    })();
    return closingPromise;
  }
  const stop = () => { void close().catch(() => {}); };
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  try {
    for (let attempt = 0; ; attempt++) {
      lifetime.signal.throwIfAborted();
      try {
        await (bindAttempt = new Promise((resolve, reject) => {
          const failed = (error) => { server.removeListener("listening", listening); reject(error); };
          const listening = () => {
            server.removeListener("error", failed);
            // The unified shutdown owns the actual release, so that startup
            // cannot reject before the late listener is fully closed.
            if (closing) reject(stoppedError());
            else resolve();
          };
          server.once("error", failed);
          server.once("listening", listening);
          server.listen(port, "127.0.0.1");
        }));
        break;
      } catch (error) {
        if (error.code === "EADDRINUSE" && attempt < bindTries) {
          await requestHandover({ dataDir, port, identity, signal: lifetime.signal });
          if (attempt === 0 || attempt % 30 === 0) {
            console.warn(`[pelican-lab] port ${port} is occupied; requesting cooperative handover (legacy/foreign services are never stopped)`);
          }
          await waitForRetry(lifetime.signal);
          continue;
        }
        if (error.code !== "EADDRINUSE") throw error;
        throw new Error(`插件服务无法监听端口 ${port}；未能完成安全接管，旧版本或其他程序仍占用端口。请检查 Magpie 宿主状态或更换 port。`);
      }
    }
    actualPort = server.address().port;
    lifetime.signal.throwIfAborted();
    initializing = (async () => {
      await publishOwner(dataDir, identity, actualPort);
      lifetime.signal.throwIfAborted();
      monitorInit = createMonitor(monitorOptions);
      monitor = await monitorInit;
      lifetime.signal.throwIfAborted();
    })();
    await initializing;
    lifetime.signal.throwIfAborted();
    ready = true;
    monitor.start();
    lifetime.signal.throwIfAborted();
    return { port: actualPort, server, close };
  } catch (error) {
    await close();
    throw error;
  }
}
