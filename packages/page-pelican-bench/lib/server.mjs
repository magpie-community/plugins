import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createGateway } from "./gateway.mjs";
import { runBenchmark } from "./core.mjs";
import { createMonitor } from "./monitor.mjs";

const MAX_MODELS = 64;
const UI_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const resources = new Map([
  ["/", ["../ui/index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["../ui/index.html", "text/html; charset=utf-8"]],
  ["/app.mjs", ["../ui/app.mjs", "text/javascript; charset=utf-8"]],
  ["/style.css", ["../ui/style.css", "text/css; charset=utf-8"]],
  ["/core.mjs", ["./core.mjs", "text/javascript; charset=utf-8"]],
  ["/icon.svg", ["../assets/icon.svg", "image/svg+xml"]],
]);

function statusError(status, message) { return Object.assign(new Error(message), { status }); }

async function requestJSON(req) {
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) throw statusError(415, "请求必须是 JSON。");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 160_000) throw statusError(413, "请求体超过安全上限。");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw statusError(400, "请求 JSON 格式不正确。"); }
}

export async function startServer({ port = 3490, gateway = createGateway(), bindTries = 0, dataDir, monitorClock } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("插件端口必须为 1–65535 的整数。");
  const token = randomBytes(32).toString("hex");
  const tokenBuffer = Buffer.from(token);
  let actualPort = port;
  let controller;
  let job;
  let runOptions;
  let closing = false;
  const previews = new Map();
  const previewIds = new Map();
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
    const catalog = new Map((await gateway.listModels()).map((model) => [model.id, model]));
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
  const monitor = await createMonitor({ dataDir, clock: monitorClock, deferStart: true,
    listModels: () => gateway.listModels(), isBusy: () => closing || state.running,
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
  });
  const cors = (req) => req.headers.origin ? {
    "access-control-allow-origin": req.headers.origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-pelican-token",
    vary: "Origin",
  } : {};
  const headers = () => ({ "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  function reply(req, res, status, value, allowCors = true) {
    res.writeHead(status, { ...headers(), ...(allowCors ? cors(req) : {}), "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(value));
  }
  const server = createServer(async (req, res) => {
    const ownHosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`];
    if (!ownHosts.includes(String(req.headers.host || "").toLowerCase())) return reply(req, res, 403, { error: "插件仅允许本机 Magpie 页面访问。" }, false);
    const ownOrigin = `http://${req.headers.host}`;
    if (req.headers.origin && !["null", ownOrigin].includes(req.headers.origin)) return reply(req, res, 403, { error: "请求来源不被允许。" }, false);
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
          return reply(req, res, 200, { models: await gateway.listModels() });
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
        ...(html ? { "content-security-policy": UI_CSP } : {}),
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
  for (let attempt = 0; ; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const failed = (error) => { server.removeListener("listening", listening); reject(error); };
        const listening = () => { server.removeListener("error", failed); resolve(); };
        server.once("error", failed);
        server.once("listening", listening);
        server.listen(port, "127.0.0.1");
      });
      break;
    } catch (error) {
      if (error.code === "EADDRINUSE" && attempt < bindTries) {
        // During Magpie's built-in plugin-host replacement, the retiring host
        // may keep the previous page service open while its last call drains.
        // Keep this new host alive until that port is released instead of
        // failing once after a short fixed window. Log at most every 30s.
        if (attempt === 0 || attempt % 30 === 0) {
          console.warn(`[pelican-lab] port ${port} is still held by the previous service; retrying until it is released`);
        }
        await new Promise((resolve) => { const timer = setTimeout(resolve, 1000); timer.unref(); });
        continue;
      }
      await monitor.close();
      throw new Error(`插件服务无法监听端口 ${port}；可在插件选项中更换 port。`);
    }
  }
  actualPort = server.address().port;
  monitor.start();
  return { port: actualPort, server, async close() {
    closing = true;
    controller?.abort();
    await monitor.close();
    await job;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  } };
}
