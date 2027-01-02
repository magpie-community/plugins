import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { collectMagpie, hiddenFile as defaultHiddenFile, loadHidden, magpieDir, saveHidden } from "./magpie.js";
import { gatewayUrl, gatewayPortFromConfig, readServedModels } from "./gateway.js";
import { emptyChanges, trackModelChanges } from "./changes.js";

const PAGE_ROOT = fileURLToPath(new URL("../page/", import.meta.url));
export const SERVICE_BUILD = "model-pricing@1.1.3";
export const SERVICE_LIMITS = Object.freeze({
  bodyBytes: 64 * 1024,
  bodyBytesMax: 1024 * 1024,
  writeWindowMs: 60_000,
  writeMax: 60,
  requestTimeoutMs: 30_000,
  headersTimeoutMs: 10_000,
  keepAliveTimeoutMs: 5_000,
});
const PROBE_BODY_BYTES = 64 * 1024;
const PROBE_BODY_BYTES_MAX = 1024 * 1024;
const PORT_RETRY_WINDOW_MS = 5_000;
const MAX_TIMER_MS = 2_147_483_647;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function httpError(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function positiveInteger(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback;
}

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  const head = res.req?.method === "HEAD";
  // Early rejections must not leave an unread request body pinning a socket.
  res.req?.resume?.();
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(head ? undefined : body);
}

function assertJsonContentType(req) {
  const contentType = req.headers["content-type"];
  const mediaType = typeof contentType === "string" ? contentType.split(";", 1)[0].trim().toLowerCase() : "";
  if (mediaType !== "application/json") {
    throw httpError(415, "Content-Type 必须为 application/json");
  }
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      req.off("error", onError);
      req.once("error", () => {});
      reject(error);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        req.resume();
        fail(httpError(413, `请求体过大（最多 ${limit} 字节）`));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      if (!chunks.length) {
        fail(httpError(400, "请求体不能为空"));
        return;
      }
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        fail(httpError(400, "JSON 格式无效"));
        return;
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        fail(httpError(400, "JSON 请求体必须是对象"));
        return;
      }
      succeed(value);
    };
    const onError = () => fail(httpError(400, "读取请求体失败"));
    const onAborted = () => fail(httpError(400, "请求体读取被中断"));

    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      fail(httpError(413, `请求体过大（最多 ${limit} 字节）`));
      return;
    }
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}

function normalizedHostname(hostname) {
  return String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
}

function isLoopbackHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function trustedHost(req) {
  const value = req.headers.host;
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = new URL(`http://${value}`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return isLoopbackHostname(normalizedHostname(parsed.hostname)) ? parsed : null;
  } catch {
    return null;
  }
}

function requestOrigin(req) {
  const host = trustedHost(req);
  if (!host) return { allowed: false, header: null };
  const origin = req.headers.origin;
  if (!origin) return { allowed: true, header: null };
  if (origin === "null") return { allowed: true, header: "null" };
  if (typeof origin !== "string") return { allowed: false, header: null };
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { allowed: false, header: null };
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return { allowed: false, header: null };
    }
    if (!isLoopbackHostname(normalizedHostname(parsed.hostname))) return { allowed: false, header: null };
    // Host is already constrained to loopback above. Keep the explicit same-origin
    // check so the policy also reads correctly if the bind address changes later.
    const sameOrigin = parsed.protocol === "http:" && parsed.host.toLowerCase() === host.host.toLowerCase();
    if (!sameOrigin && !isLoopbackHostname(normalizedHostname(parsed.hostname))) {
      return { allowed: false, header: null };
    }
    return { allowed: true, header: parsed.origin };
  } catch {
    return { allowed: false, header: null };
  }
}

// Magpie opens plugin pages in a frame sandboxed to allow-scripts only, so the
// page's origin is opaque ("null") and every fetch to this service is a
// cross-origin request. Answer only trusted preflights and never reflect an
// arbitrary Origin or requested-header list.
function corsHeaders(origin, preflight = false) {
  if (!origin?.header) return {};
  const headers = {
    "access-control-allow-origin": origin.header,
    "access-control-expose-headers": "x-request-id",
    vary: preflight ? "Origin, Access-Control-Request-Method, Access-Control-Request-Headers" : "Origin",
  };
  if (preflight) {
    headers["access-control-allow-methods"] = "GET, HEAD, POST, OPTIONS";
    headers["access-control-allow-headers"] = "x-magpie-key, content-type, accept";
    headers["access-control-allow-private-network"] = "true";
    headers["access-control-max-age"] = "600";
  }
  return headers;
}

function hasKey(req, key) {
  const supplied = req.headers["x-magpie-key"];
  if (typeof supplied !== "string") return false;
  const suppliedBytes = Buffer.from(supplied, "utf8");
  const keyBytes = Buffer.from(key, "utf8");
  return suppliedBytes.length === keyBytes.length && timingSafeEqual(suppliedBytes, keyBytes);
}

function createWriteRateLimiter(windowMs, max) {
  const buckets = new Map();
  let nextSweep = 0;
  return {
    check(ip) {
      const now = Date.now();
      if (now >= nextSweep) {
        for (const [key, bucket] of buckets) {
          if (bucket.resetAt <= now) buckets.delete(key);
        }
        nextSweep = now + windowMs;
      }
      let bucket = buckets.get(ip);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(ip, bucket);
      }
      if (bucket.count >= max) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
      }
      bucket.count += 1;
      return { allowed: true, retryAfter: 0 };
    },
    clear() {
      buckets.clear();
      nextSweep = 0;
    },
  };
}

async function readProbeJson(response, limit) {
  const contentType = response.headers.get("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  const reader = response.body?.getReader?.();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(value));
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
}

export async function probeExistingService(port, {
  attempts = 1,
  delayMs = 0,
  build = "",
  timeoutMs = 1000,
  bodyLimitBytes = PROBE_BODY_BYTES,
  requireReady = true,
} = {}) {
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) return null;
  const count = positiveInteger(attempts, 1, 20);
  const pause = Number.isSafeInteger(delayMs) && delayMs >= 0 ? Math.min(delayMs, 5_000) : 0;
  const timeout = positiveInteger(timeoutMs, 1000, 5_000);
  const bodyLimit = Math.min(positiveInteger(bodyLimitBytes, PROBE_BODY_BYTES), PROBE_BODY_BYTES_MAX);
  for (let attempt = 0; attempt < count; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/_health`, {
        signal: AbortSignal.timeout(timeout),
        redirect: "manual",
      });
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        continue;
      }
      const payload = await readProbeJson(response, bodyLimit);
      if (payload?.ok === true && payload?.plugin === "model-pricing") {
        if (requireReady && payload.ready !== true) continue;
        if (!build || payload.build === build) return payload;
      }
    } catch {
      // The port may still be held by a host that is starting or stopping.
    }
    if (attempt + 1 < count && pause > 0) {
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return null;
}

async function listenServer(server, port, waitMost = PORT_RETRY_WINDOW_MS) {
  const deadline = Date.now() + waitMost;
  let lastError = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });
      return null;
    } catch (error) {
      if (error?.code !== "EADDRINUSE") throw error;
      lastError = error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw error;
      const occupant = await probeExistingService(port, {
        timeoutMs: Math.min(500, Math.max(1, remaining)),
        requireReady: false,
      });
      if (occupant) {
        const mismatch = new Error(
          `port ${port} is occupied by ${occupant.build || "unknown build"}; expected ${SERVICE_BUILD}`,
        );
        mismatch.code = "EADDRINUSE";
        throw mismatch;
      }
      const waitMs = Math.min(100, Math.max(0, deadline - Date.now()));
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (Date.now() >= deadline) throw lastError;
    }
  }
  throw lastError || new Error(`port ${port} did not become available`);
}

function safeStaticPath(pathname) {
  if (pathname === "/" || pathname === "/index.html") return "app.html";
  const name = pathname.replace(/^\/+/, "");
  if (!/^(app\.js|channel-logos\.js|style\.css|icon\.svg|app\.html)$/.test(name)) return null;
  return name;
}

function injectKey(html, key) {
  const serialized = JSON.stringify(key).replace(/</g, "\\u003c");
  return html.replace("</head>", `<script>window.__PAGE_KEY__=${serialized};</script></head>`);
}

function drainRequest(req) {
  if (req?.readableEnded || req?.destroyed) return;
  req.resume();
  req.once("end", () => {});
}

function closeServer(server, graceMs = 1_000) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(forceTimer);
      if (error && error.code !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    };
    const forceTimer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, Math.max(0, graceMs));
    forceTimer.unref?.();
    try {
      server.close((error) => finish(error));
    } catch (error) {
      finish(error);
    }
  });
}

export async function startFeesService(options = {}) {
  const requestedPort = Number(options.port);
  const port = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort < 65536
    ? requestedPort
    : 8793;
  const pageKey = typeof options.pageKey === "string" && options.pageKey
    ? options.pageKey
    : randomBytes(24).toString("hex");
  const intervalCandidate = positiveInteger(options.intervalMs, 60000, MAX_TIMER_MS);
  const intervalMs = intervalCandidate >= 10000 ? intervalCandidate : 60000;
  const bodyLimitCandidate = positiveInteger(options.bodyLimitBytes, SERVICE_LIMITS.bodyBytes);
  const bodyLimitBytes = Math.min(bodyLimitCandidate, SERVICE_LIMITS.bodyBytesMax);
  const writeWindowMs = positiveInteger(options.writeRateLimitWindowMs, SERVICE_LIMITS.writeWindowMs, MAX_TIMER_MS);
  const writeMax = positiveInteger(options.writeRateLimitMax, SERVICE_LIMITS.writeMax);
  const requestTimeoutMs = positiveInteger(options.requestTimeoutMs, SERVICE_LIMITS.requestTimeoutMs, MAX_TIMER_MS);
  const headersTimeoutMs = positiveInteger(options.headersTimeoutMs, SERVICE_LIMITS.headersTimeoutMs, MAX_TIMER_MS);
  const keepAliveTimeoutMs = positiveInteger(options.keepAliveTimeoutMs, SERVICE_LIMITS.keepAliveTimeoutMs, MAX_TIMER_MS);
  const startedAt = Date.now();
  function markActivity() {
    if (typeof options.onActivity !== "function") return;
    try {
      options.onActivity();
    } catch {
      // Activity tracking must never affect request handling.
    }
  }
  const writeRateLimiter = createWriteRateLimiter(writeWindowMs, writeMax);
  const metrics = {
    total: 0,
    active: 0,
    completed: 0,
    clientErrors: 0,
    serverErrors: 0,
    durationTotalMs: 0,
    durationMaxMs: 0,
  };
  let closed = false;
  let cache = null;
  let refreshing = null;
  let lastError = null;
  let writeQueue = Promise.resolve();

  function serializeWrite(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => {});
    return run;
  }

  async function readGateway(base) {
    const first = await readServedModels(base);
    if (first.ok || options.gateway === false) return first;
    // A gateway restart can make one probe fail while the local catalog remains
    // usable. Retry once before degrading to config-only mode.
    const second = await readServedModels(base);
    return second.ok ? second : first;
  }

  function refresh() {
    if (refreshing) return refreshing;
    // collectMagpie touches the filesystem synchronously, so the whole collect
    // runs before `refreshing` could ever be observed as pending. Deriving the
    // settle hook with .finally() keeps the slot correct: without it the
    // assignment below happens after the finally block already fired and the
    // stale promise is handed out forever.
    refreshing = Promise.resolve()
      .then(async () => {
        if (closed) return cache;
        const dir = options.magpieDir;
        const base = options.gatewayUrl || gatewayUrl(`http://127.0.0.1:${gatewayPortFromConfig(magpieDir(dir)) || 3425}`);
        const served = options.gateway === false
          ? { ok: false, reason: "gateway reading is turned off" }
          : await readGateway(base);
        if (closed) return cache;
        if (!served.ok) console.error(`[model-pricing] gateway not read: ${served.reason}`);
        cache = collectMagpie({
          dir,
          hiddenFile: options.hiddenFile,
          served: served.ok ? served.byProvider : null,
        });
        cache.meta.gateway = served.ok ? "magpie" : "config";
        cache.meta.gatewayReason = served.ok ? "" : served.reason;
        cache.changes = trackModelChanges({
          file: options.snapshotFile || undefined,
          data: cache,
          enabled: served.ok,
        });
        lastError = null;
        console.error(`[model-pricing] ${cache.meta.channelCount} channels · ${cache.meta.modelCount} models · ${cache.meta.freeCount} free · ${cache.meta.poolCount} groups`);
        return cache;
      })
      .catch((error) => {
        // Keep the previous successful snapshot when a refresh fails. The next
        // scheduled refresh retries; getData() marks this cache as stale.
        lastError = error;
        console.error(`[model-pricing] refresh failed: ${error.message}`);
        return cache;
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }

  // In-flight refreshes are deduplicated so readers never pile up. A writer
  // must not reuse one, though: it started before the hidden file changed and
  // would hand back the pre-write snapshot. Drain it, then collect again.
  async function reload() {
    if (refreshing) {
      try {
        await refreshing;
      } catch {
        // The next collect reports the failure.
      }
    }
    return refresh();
  }

  async function getData() {
    if (!cache) await refresh();
    if (!cache) {
      return {
        error: true,
        meta: {
          generatedAt: new Date().toISOString(),
          checkedAt: new Date().toISOString(),
          source: "magpie",
          sourceFile: "",
          stale: true,
          staleReason: lastError ? "Magpie 模型目录不可读" : "Magpie 配置不可用",
          channelCount: 0,
          modelCount: 0,
          freeCount: 0,
          unpricedCount: 0,
          hiddenCount: 0,
          poolCount: 0,
        },
        channels: [],
        changes: emptyChanges(),
        hiddenModels: [],
        pools: {},
        groupLabels: {},
      };
    }
    if (!lastError) return cache;
    return {
      ...cache,
      meta: { ...cache.meta, stale: true, staleReason: "Magpie 配置刷新失败，当前显示上次缓存", checkedAt: new Date().toISOString() },
    };
  }

  function healthPayload() {
    const meta = cache?.meta;
    const generatedAt = Date.parse(meta?.generatedAt || "");
    return {
      ok: true,
      ready: Boolean(cache) && !lastError,
      plugin: "model-pricing",
      build: SERVICE_BUILD,
      cache: {
        loaded: Boolean(cache),
        stale: !cache || Boolean(lastError) || meta?.stale === true,
        ageMs: Number.isFinite(generatedAt) ? Math.max(0, Date.now() - generatedAt) : null,
      },
      gateway: meta?.gateway || "unknown",
      counts: {
        channels: meta?.channelCount || 0,
        models: meta?.modelCount || 0,
        free: meta?.freeCount || 0,
        unpriced: meta?.unpricedCount || 0,
        enabled: meta?.enabledCount || 0,
        hidden: meta?.hiddenCount || 0,
        pools: meta?.poolCount || 0,
      },
      requests: {
        total: metrics.total,
        active: Math.max(0, metrics.active - 1),
        clientErrors: metrics.clientErrors,
        serverErrors: metrics.serverErrors,
        avgDurationMs: metrics.completed ? metrics.durationTotalMs / metrics.completed : 0,
        maxDurationMs: metrics.durationMaxMs,
      },
      uptimeMs: Math.max(0, Date.now() - startedAt),
    };
  }

  function readHiddenModels() {
    return new Set(loadHidden(options.hiddenFile || defaultHiddenFile()));
  }

  function writeHiddenModels(models) {
    saveHidden([...models], options.hiddenFile || defaultHiddenFile());
  }

  // Channel ids are case-insensitive in Magpie, but model ids are exact. A
  // wrong-case model spelling is accepted only when it resolves to one
  // canonical model; ambiguous case variants must never pick the first row.
  function sameHiddenEntry(entry, fullId) {
    if (typeof entry !== "string" || typeof fullId !== "string") return false;
    const entryCut = entry.indexOf("/");
    const fullCut = fullId.indexOf("/");
    if (entryCut < 0 || fullCut < 0) return false;
    return entry.slice(0, entryCut).toLowerCase() === fullId.slice(0, fullCut).toLowerCase()
      && entry.slice(entryCut + 1) === fullId.slice(fullCut + 1);
  }

  function sameBareModelEntry(entry, bareModel) {
    return entry === bareModel;
  }

  function providerCaseVariant(provider) {
    if (/[a-z]/.test(provider)) return provider.replace(/[a-z]/, (char) => char.toUpperCase());
    if (/[A-Z]/.test(provider)) return provider.replace(/[A-Z]/, (char) => char.toLowerCase());
    return "";
  }

  function safeFullId(data, channel, model, excluded = "", bareModelIds = null) {
    const modelIds = bareModelIds ?? new Set((data.channels || []).flatMap((entry) => entry.models.map((item) => item.model)));
    const providers = [channel.id, channel.id.toLowerCase(), channel.id.toUpperCase(), providerCaseVariant(channel.id)];
    for (const provider of providers) {
      if (!provider) continue;
      const candidate = `${provider}/${model.model}`;
      if (candidate === excluded || modelIds.has(candidate)) continue;
      return candidate;
    }
    return "";
  }

  function findModel(data, channelId, modelId) {
    const channelKey = channelId.toLowerCase();
    const channel = data?.channels?.find((entry) => entry.id.toLowerCase() === channelKey);
    if (!channel) return null;
    const exact = channel.models.find((entry) => entry.model === modelId);
    const candidates = exact
      ? [exact]
      : channel.models.filter((entry) => entry.model.toLowerCase() === modelId.toLowerCase());
    const model = candidates.length === 1 ? candidates[0] : null;
    return model ? { channel, model, fullId: `${channel.id}/${model.model}` } : null;
  }

  function buildModelIndex(data) {
    const channels = new Map();
    for (const channel of data?.channels || []) {
      const channelKey = channel.id.toLowerCase();
      if (channels.has(channelKey)) continue;
      const models = new Map();
      for (const model of channel.models) {
        if (models.has(model.model)) continue;
        models.set(model.model, { channel, model, fullId: `${channel.id}/${model.model}` });
      }
      channels.set(channelKey, models);
    }
    return channels;
  }

  function findIndexedModel(index, channelId, modelId) {
    return index.get(channelId.toLowerCase())?.get(modelId) || null;
  }

  async function setHidden(input) {
    const channel = typeof input?.channel === "string" ? input.channel.trim() : "";
    const model = typeof input?.model === "string" ? input.model.trim() : "";
    if (!channel || !model || typeof input?.hidden !== "boolean") {
      throw httpError(400, "channel、model 和 hidden 为必填字段，且 hidden 必须为布尔值");
    }
    return serializeWrite(async () => {
      const data = await reload();
      if (!data || lastError) {
        throw httpError(503, "Magpie 数据暂不可用，请稍后重试");
      }
      const target = findModel(data, channel, model);
      if (!target) {
        throw httpError(404, "Magpie 中不存在指定的渠道或模型");
      }
      if (target.model.hidden === input.hidden) return getData();

      const bareModelIds = new Set((data.channels || []).flatMap((entry) => entry.models.map((item) => item.model)));
      const models = new Set(readHiddenModels());
      const removedFullEntries = [...models].filter((entry) => sameHiddenEntry(entry, target.fullId));
      const legacyBareEntries = [...models].filter((entry) =>
        sameBareModelEntry(entry, target.model.model));
      const migratedModels = [];
      if (input.hidden) {
        const fullId = safeFullId(data, target.channel, target.model, "", bareModelIds);
        if (!fullId) {
          throw httpError(409, "隐藏条目会与现有 model ID 冲突，请手动编辑 hidden.json");
        }
        for (const entry of removedFullEntries) models.delete(entry);
        models.add(fullId);
      } else {
        // A slash-containing hidden entry can also be a bare model id. Keep
        // that bare meaning alive when only its full-id meaning is restored.
        for (const entry of removedFullEntries) {
          for (const channel of data.channels) {
            for (const model of channel.models) {
              if (model.model !== entry) continue;
              if (channel.id.toLowerCase() === target.channel.id.toLowerCase()
                && model.model === target.model.model) continue;
              const migrated = safeFullId(data, channel, model, "", bareModelIds);
              if (!migrated) {
                throw httpError(409, "隐藏条目会与现有 model ID 冲突，请手动编辑 hidden.json");
              }
              models.add(migrated);
              migratedModels.push({ channelId: channel.id, modelId: model.model });
            }
          }
        }
        if (legacyBareEntries.length) {
          // A bare ID hides every channel that offers the same model. Preserve
          // that effective state for all other channels before dropping the
          // legacy global rule for the explicitly restored channel.
          for (const channel of data.channels) {
            if (channel.id.toLowerCase() === target.channel.id.toLowerCase()) continue;
            for (const model of channel.models) {
              if (model.model === target.model.model) {
                const migrated = safeFullId(data, channel, model, "", bareModelIds);
                if (!migrated) {
                  throw httpError(409, "隐藏条目会与现有 model ID 冲突，请手动编辑 hidden.json");
                }
                models.add(migrated);
                migratedModels.push({ channelId: channel.id, modelId: model.model });
              }
            }
          }
          // The same legacy entry may additionally be a full id for another
          // provider/model pair. Preserve that meaning with a safe provider
          // spelling when the canonical spelling would recreate the bare rule.
          for (const entry of legacyBareEntries) {
            const cut = entry.indexOf("/");
            if (cut < 0) continue;
            const provider = entry.slice(0, cut);
            const modelId = entry.slice(cut + 1);
            const channel = data.channels.find((item) => item.id.toLowerCase() === provider.toLowerCase());
            const model = channel?.models.find((item) => item.model === modelId);
            if (!channel || !model) continue;
            if (channel.id.toLowerCase() === target.channel.id.toLowerCase()
              && model.model === target.model.model) continue;
            const preserved = safeFullId(data, channel, model, entry, bareModelIds);
            if (!preserved) {
              throw httpError(409, "隐藏条目会与现有 model ID 冲突，请手动编辑 hidden.json");
            }
            models.add(preserved);
            migratedModels.push({ channelId: channel.id, modelId: model.model });
          }
          for (const entry of legacyBareEntries) models.delete(entry);
        }
        for (const entry of removedFullEntries) models.delete(entry);
      }
      writeHiddenModels(models);

      await reload();
      if (lastError) throw httpError(500, "隐藏状态写入后校验失败");
      const verifiedData = await getData();
      const verifiedIndex = buildModelIndex(verifiedData);
      const verified = findIndexedModel(verifiedIndex, target.channel.id, target.model.model);
      if (!verified || verified.model.hidden !== input.hidden) {
        throw httpError(500, "隐藏状态写入后校验失败");
      }
      for (const migrated of migratedModels) {
        const preserved = findIndexedModel(verifiedIndex, migrated.channelId, migrated.modelId);
        if (!preserved || !preserved.model.hidden) {
          throw httpError(500, "隐藏状态写入后校验失败");
        }
      }
      return verifiedData;
    });
  }

  const server = http.createServer(async (req, res) => {
    const requestId = randomBytes(8).toString("hex");
    const requestStartedAt = process.hrtime.bigint();
    res.setHeader("x-request-id", requestId);
    metrics.total += 1;
    metrics.active += 1;
    markActivity();
    let requestSettled = false;
    const finishRequest = () => {
      if (requestSettled) return;
      requestSettled = true;
      metrics.active = Math.max(0, metrics.active - 1);
      metrics.completed += 1;
      const durationMs = Number(process.hrtime.bigint() - requestStartedAt) / 1_000_000;
      metrics.durationTotalMs += durationMs;
      metrics.durationMaxMs = Math.max(metrics.durationMaxMs, durationMs);
      if (res.statusCode >= 500) metrics.serverErrors += 1;
      else if (res.statusCode >= 400) metrics.clientErrors += 1;
      markActivity();
    };
    res.once("finish", finishRequest);
    res.once("close", finishRequest);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("content-security-policy", `default-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:*; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`);

    const origin = requestOrigin(req);
    if (!origin.allowed) {
      drainRequest(req);
      sendJson(res, 403, { error: "Origin 或 Host 不被允许" });
      return;
    }

    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host}`);
    } catch {
      sendJson(res, 400, { error: "请求地址无效" });
      return;
    }

    // CORS is needed only for the Magpie sandbox's API fetches. Static HTML
    // contains the injected page key, so it must never be readable by an
    // arbitrary null-origin fetch from another sandboxed site.
    const isApiPath = url.pathname === "/_health"
      || url.pathname === "/api/data"
      || url.pathname === "/api/models/hide";
    const isPreflight = req.method === "OPTIONS"
      && isApiPath
      && Boolean(origin.header)
      && Boolean(req.headers["access-control-request-method"]);
    if (isApiPath && (req.method !== "OPTIONS" || isPreflight)) {
      for (const [name, value] of Object.entries(corsHeaders(origin, isPreflight))) res.setHeader(name, value);
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "content-length": "0",
        ...(isPreflight ? {} : { allow: "GET, HEAD, POST, OPTIONS" }),
      });
      res.end();
      return;
    }
    try {
      if (url.pathname === "/_health" && req.method === "GET") {
        sendJson(res, 200, healthPayload());
        return;
      }
      if (url.pathname === "/api/data" && req.method === "GET") {
        if (!hasKey(req, pageKey)) {
          sendJson(res, 401, { error: "页面密钥无效" });
          return;
        }
        sendJson(res, 200, await getData());
        return;
      }
      if (url.pathname === "/api/models/hide" && req.method === "POST") {
        if (!hasKey(req, pageKey)) {
          drainRequest(req);
          sendJson(res, 401, { error: "页面密钥无效" });
          return;
        }
        assertJsonContentType(req);
        const rate = writeRateLimiter.check(req.socket.remoteAddress || "unknown");
        if (!rate.allowed) {
          drainRequest(req);
          sendJson(res, 429, { error: "写操作过于频繁，请稍后重试" }, { "retry-after": String(rate.retryAfter) });
          return;
        }
        sendJson(res, 200, await setHidden(await readJson(req, bodyLimitBytes)));
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "请求方法不被允许" }, { allow: "GET, HEAD, POST, OPTIONS" });
        return;
      }
      const relative = safeStaticPath(url.pathname);
      if (!relative) {
        sendJson(res, 404, { error: "资源不存在" });
        return;
      }
      const file = path.join(PAGE_ROOT, relative);
      let content;
      try {
        content = fs.readFileSync(file);
      } catch (error) {
        if (error?.code === "ENOENT") {
          sendJson(res, 404, { error: "资源不存在" });
          return;
        }
        throw error;
      }
      if (relative === "app.html") content = Buffer.from(injectKey(content.toString("utf8"), pageKey));
      res.writeHead(200, {
        "content-type": MIME[path.extname(relative)] || "application/octet-stream",
        "content-length": content.length,
        "cache-control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : content);
      } catch (error) {
        drainRequest(req);
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600
        ? error.status
        : 500;
      const message = error?.expose === true
        ? error.message
        : status < 500 ? "请求处理失败" : "内部服务错误";
      if (status >= 500) console.error(`[model-pricing] request ${requestId} failed: ${error?.message || "unknown error"}`);
      sendJson(res, status, { error: message });
    }
  });
  server.requestTimeout = requestTimeoutMs;
  server.headersTimeout = headersTimeoutMs;
  server.keepAliveTimeout = keepAliveTimeoutMs;

  await listenServer(server, port, options.portWaitMs);
  void refresh();
  const refreshTimer = setInterval(() => {
    void refresh();
  }, intervalMs);
  refreshTimer.unref?.();

  let closePromise = null;
  return {
    server,
    port: server.address().port,
    key: pageKey,
    refresh,
    getData,
    getStats: () => ({ ...metrics }),
    close: () => {
      if (closePromise) return closePromise;
      closed = true;
      clearInterval(refreshTimer);
      writeRateLimiter.clear();
      closePromise = (async () => {
        try {
          // If no useful snapshot exists yet, retain the established behaviour
          // of waiting for the initial refresh rather than closing a blank UI.
          if (refreshing && !cache) await refreshing;
          await closeServer(server, 1_000);
        } finally {
          if (refreshing) await refreshing;
        }
      })();
      return closePromise;
    },
  };
}
