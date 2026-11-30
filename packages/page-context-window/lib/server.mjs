import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getActiveConversationId,
  isValidConvId,
  listBrainTranscripts,
  parseTranscript,
  readActiveState,
  resolveActiveConversation,
  resolveSessionTranscriptPath,
} from "./antigravity.mjs";
import { loadConfig, resolveModelLimit } from "./config.mjs";
import { readGatewayOverview } from "./gateway-usage.mjs";
import { getHudStatus, startHud, stopHud } from "./hud.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = dirname(__dirname);
export const DEFAULT_PORT = 3489;

const MAX_BODY_BYTES = 16 * 1024;
const MAX_DRAIN_BYTES = 256 * 1024;
const MAX_DATE_MS = 8.64e15;
const ALLOWED_HUD_ACTIONS = new Set(["start", "stop", "toggle"]);

function safeIsoString(ms, fallback = null) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) {
    return fallback;
  }
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

function isValidToken(candidate, expected) {
  if (typeof candidate !== "string" || !expected) return false;
  const a = Buffer.from(candidate, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAllowedHost(hostHeader, boundPort) {
  if (typeof hostHeader !== "string" || !hostHeader) return false;
  const h = hostHeader.toLowerCase().trim();
  return (
    h === `127.0.0.1:${boundPort}` ||
    h === `localhost:${boundPort}` ||
    h === `[::1]:${boundPort}`
  );
}

function isAllowedOrigin(originHeader) {
  if (!originHeader) return true;
  const trimmed = originHeader.trim();
  if (!trimmed || trimmed === "null") return true;
  if (trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\")) {
    return false;
  }
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return false;
  }
  if (u.protocol !== "http:") return false;
  if (u.username || u.password) return false;
  if (u.pathname !== "/" || u.search || u.hash) return false;
  // 禁止协议双斜杠后出现任何路径斜杠（RFC 6454 Origin 无路径）
  if (trimmed.indexOf("/", u.protocol.length + 2) !== -1) return false;
  const host = u.hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

function buildSecurityHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; "),
  };
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...buildSecurityHeaders("application/json; charset=utf-8"),
    ...extraHeaders,
  });
  res.end(body);
}

function readBoundedJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        if (total > MAX_DRAIN_BYTES) {
          finish({ ok: false, tooLarge: true, data: {} });
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return finish({ ok: false, tooLarge: true, data: {} });
      try {
        const text = Buffer.concat(chunks).toString("utf-8").trim();
        finish({ ok: true, tooLarge: false, data: text ? JSON.parse(text) : {} });
      } catch {
        finish({ ok: false, tooLarge: false, data: {} });
      }
    });
    req.on("error", () => finish({ ok: false, tooLarge, data: {} }));
  });
}

function parseQueryLimit(url) {
  const raw = url.searchParams.get("limit") ?? url.searchParams.get("limitOverride") ?? "";
  if (!raw || !raw.trim()) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function convKey(id) {
  return process.platform === "win32" ? String(id || "").toLowerCase() : String(id || "");
}

function buildAntigravityOverview(url, cfg) {
  const followActive = url.searchParams.get("followActive") === "1" || url.searchParams.get("followActive") === "true";
  const rawConv = url.searchParams.get("conv") ?? url.searchParams.get("conversationId") ?? "";
  const reqId = followActive ? "" : rawConv.trim();
  const limitOverride = parseQueryLimit(url);
  const sortMode = url.searchParams.get("sort") === "usage" ? "usage" : "recent";

  const target = resolveActiveConversation(reqId);
  const activeState = readActiveState();
  const rawActiveId = activeState?.activeConversationId || getActiveConversationId() || "";
  const activeId = isValidConvId(rawActiveId) ? rawActiveId : "";

  let activeSession = null;
  let latestStep = null;
  let history = [];
  let compactions = [];
  let comfortExceeded = false;
  let totalSteps = 0;

  if (target.hasLogs && target.parsed && target.parsed.lastEntry) {
    const parsed = target.parsed;
    const last = parsed.lastEntry;
    const model = last.model || parsed.lastModel || "auto";
    const limitTokens = resolveModelLimit(model, cfg, limitOverride);
    const usedTokens = last.usedTokens || 0;
    const usageRatio = limitTokens > 0 ? usedTokens / limitTokens : 0;

    activeSession = {
      exists: true,
      conversationId: target.conversationId,
      source: target.source,
      title: parsed.firstUserText || target.conversationId.slice(0, 8),
      model,
      usedTokens,
      limitTokens,
      usageRatio,
      promptTokens: last.promptTokens || 0,
      uncachedInputTokens: last.uncachedInputTokens || 0,
      cacheReadTokens: last.cacheReadTokens || 0,
      outputTokens: last.outputTokens || 0,
      cacheHitRate: last.cacheHitRate || 0,
      isPostCheckpoint: last.type === "CHECKPOINT",
      turnCount: parsed.turnCount,
      stepCount: parsed.stepCount,
      checkpointCount: parsed.checkpointCount,
      cumulative: parsed.cumulative,
      history: parsed.history,
      compactions: parsed.compactions || [],
      updatedAt: safeIsoString(parsed.mtimeMs, ""),
    };
    latestStep = {
      ...last,
      limitTokens,
      usageRatio,
    };
    history = parsed.history;
    compactions = parsed.compactions || [];
    comfortExceeded = usedTokens >= cfg.comfort_tokens;
    totalSteps = parsed.stepCount;
  }

  const brainItems = listBrainTranscripts();
  const convMap = new Map();
  for (const item of brainItems) {
    convMap.set(convKey(item.conversationId), {
      conversationId: item.conversationId,
      transcriptPath: item.transcriptPath || "",
      mtimeMs: item.mtimeMs || 0,
    });
  }

  // 将 active_state 中尚未生成日志或 0 步的会话与当前选中空会话纳入列表
  const extraIds = [];
  if (activeId) extraIds.push(activeId);
  if (reqId && isValidConvId(reqId)) extraIds.push(reqId);
  if (activeState?.sessions && typeof activeState.sessions === "object") {
    for (const cid of Object.keys(activeState.sessions)) {
      if (isValidConvId(cid)) extraIds.push(cid);
    }
  }
  for (const cid of extraIds) {
    const key = convKey(cid);
    if (!convMap.has(key)) {
      const sess = activeState?.sessions?.[cid];
      const rawTs = sess?.updatedTs ?? activeState?.updatedTs ?? 0;
      const candMs =
        typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0
          ? Math.round(rawTs < 1e12 ? rawTs * 1000 : rawTs)
          : 0;
      const mtimeMs =
        candMs > 0 && candMs <= MAX_DATE_MS ? candMs : activeState?._normalizedTsMs || 0;
      const resolvedTp = resolveSessionTranscriptPath(cid, activeState);
      convMap.set(key, {
        conversationId: cid,
        transcriptPath: resolvedTp || "",
        mtimeMs,
      });
    }
  }

  const activeKey = convKey(activeId);
  const reqKey = convKey(reqId);
  const targetKey = convKey(target.conversationId);
  const conversations = [];
  const allEntries = Array.from(convMap.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const item of allEntries) {
    const itemKey = convKey(item.conversationId);
    const parsed = item.transcriptPath ? parseTranscript(item.transcriptPath) : null;
    const hasLogs = Boolean(parsed && parsed.lastEntry && parsed.stepCount > 0);
    if (hasLogs) {
      const model = parsed.lastEntry.model || parsed.lastModel || "auto";
      const limitTokens = resolveModelLimit(model, cfg, 0);
      const usedTokens = parsed.lastEntry.usedTokens;
      conversations.push({
        conversationId: item.conversationId,
        mtime: item.mtimeMs,
        transcriptPath: item.transcriptPath,
        hasLogs: true,
        title: parsed.firstUserText || item.conversationId.slice(0, 8),
        model,
        usedTokens,
        limitTokens,
        usageRatio: limitTokens > 0 ? usedTokens / limitTokens : 0,
        cacheHitRate: parsed.lastEntry.cacheHitRate,
        turnCount: parsed.turnCount,
        stepCount: parsed.stepCount,
        isActive: Boolean(activeKey && activeKey === itemKey),
        updatedAt: safeIsoString(item.mtimeMs, null),
      });
    } else {
      const isPendingTarget =
        (activeKey && itemKey === activeKey) ||
        (reqKey && itemKey === reqKey) ||
        (targetKey && itemKey === targetKey) ||
        Boolean(item.transcriptPath);
      if (!isPendingTarget) continue;
      conversations.push({
        conversationId: item.conversationId,
        mtime: item.mtimeMs,
        transcriptPath: item.transcriptPath || "",
        hasLogs: false,
        title: parsed?.firstUserText || item.conversationId.slice(0, 8),
        model: parsed?.lastModel || "auto",
        usedTokens: 0,
        limitTokens: resolveModelLimit("auto", cfg, 0),
        usageRatio: 0,
        cacheHitRate: 0,
        turnCount: parsed?.turnCount || 0,
        stepCount: 0,
        isActive: Boolean(activeKey && activeKey === itemKey),
        updatedAt: safeIsoString(item.mtimeMs, null),
      });
    }
  }

  if (sortMode === "usage") {
    conversations.sort((a, b) => b.usedTokens - a.usedTokens);
  }
  const limitedConversations = conversations.slice(0, 25);

  const exists = target.source !== "none" || limitedConversations.length > 0;

  return {
    exists,
    source: target.source,
    conversationId: target.conversationId,
    selectedConversationId: target.selectedConversationId,
    hasLogs: target.hasLogs,
    active: activeSession,
    conversations: limitedConversations,
    latest: latestStep,
    history,
    compactions,
    comfortThreshold: cfg.comfort_tokens,
    comfortExceeded,
    totalSteps,
    activeConversationId: activeId,
  };
}

function escapeHtmlAttr(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function injectSessionToken(html, token) {
  return html.replace("<head>", `<head>\n  <meta name="cw-token" content="${escapeHtmlAttr(token)}">`);
}

function readStaticAsset(filePath) {
  try {
    return readFileSync(filePath, "utf-8");
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "EISDIR")) {
      return null;
    }
    throw err;
  }
}

export function createRequestHandler({
  pluginRoot = PLUGIN_ROOT,
  options = {},
  configDir = "",
  sessionToken = randomBytes(32).toString("hex"),
  getPort = () => DEFAULT_PORT,
} = {}) {
  const webDir = join(pluginRoot, "web");

  return async (req, res) => {
    const boundPort = getPort();
    const hostHeader = req.headers.host || "";
    if (!isAllowedHost(hostHeader, boundPort)) {
      sendJson(res, 403, { error: "forbidden_host" });
      return;
    }

    const originHeader = req.headers.origin || "";
    if (!isAllowedOrigin(originHeader)) {
      sendJson(res, 403, { error: "forbidden_origin" });
      return;
    }
    const cleanOrigin = originHeader.trim();

    const url = new URL(req.url || "/", `http://127.0.0.1:${boundPort}`);
    const pathname = url.pathname;

    // 兼容沙箱 opaque origin ("null") 与 Magpie 代理跨端口回环请求
    if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
      const headers = {
        ...buildSecurityHeaders("text/plain; charset=utf-8"),
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-CW-Token",
        "Access-Control-Max-Age": "600",
      };
      if (cleanOrigin) {
        headers["Access-Control-Allow-Origin"] = cleanOrigin;
        headers.Vary = "Origin";
      }
      if (req.headers["access-control-request-private-network"] === "true") {
        headers["Access-Control-Allow-Private-Network"] = "true";
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const apiCorsHeaders = cleanOrigin
      ? { "Access-Control-Allow-Origin": cleanOrigin, Vary: "Origin" }
      : {};

    if (req.method === "GET") {
      if (pathname === "/" || pathname === "/index.html") {
        // HTML 永不返回 CORS 头，确保只有同源或宿主 iframe 内的脚本能读取内嵌的 sessionToken
        const html = readStaticAsset(join(webDir, "index.html"));
        if (html === null) {
          sendJson(res, 404, { error: "not_found" });
          return;
        }
        res.writeHead(200, buildSecurityHeaders("text/html; charset=utf-8"));
        res.end(injectSessionToken(html, sessionToken));
        return;
      }
      if (pathname === "/style.css") {
        const css = readStaticAsset(join(webDir, "style.css"));
        if (css === null) {
          sendJson(res, 404, { error: "not_found" });
          return;
        }
        res.writeHead(200, buildSecurityHeaders("text/css; charset=utf-8"));
        res.end(css);
        return;
      }
      if (pathname === "/i18n.js") {
        const js = readStaticAsset(join(webDir, "i18n.js"));
        if (js === null) {
          sendJson(res, 404, { error: "not_found" });
          return;
        }
        res.writeHead(200, buildSecurityHeaders("application/javascript; charset=utf-8"));
        res.end(js);
        return;
      }
      if (pathname === "/app.js") {
        const js = readStaticAsset(join(webDir, "app.js"));
        if (js === null) {
          sendJson(res, 404, { error: "not_found" });
          return;
        }
        res.writeHead(200, buildSecurityHeaders("application/javascript; charset=utf-8"));
        res.end(js);
        return;
      }
      if (pathname === "/api/health") {
        sendJson(res, 200, { ok: true }, apiCorsHeaders);
        return;
      }
    }

    // 其余 /api/* 接口强制校验进程级随机口令（抗 CSRF / 跨站探测）
    if (pathname.startsWith("/api/")) {
      const provided = String(req.headers["x-cw-token"] || "");
      if (!isValidToken(provided, sessionToken)) {
        sendJson(res, 403, { error: "forbidden_token" }, apiCorsHeaders);
        return;
      }
    }

    if (req.method === "GET") {
      if (pathname === "/api/overview") {
        const cfg = loadConfig(pluginRoot, options);
        const limitOverride = parseQueryLimit(url);
        const agy = buildAntigravityOverview(url, cfg);
        const gateway = readGatewayOverview(cfg, { configDir, limitOverride, maxRows: 80 });
        const hud = await getHudStatus();

        sendJson(
          res,
          200,
          {
            config: cfg,
            antigravity: agy,
            gateway,
            hud,
          },
          apiCorsHeaders,
        );
        return;
      }
      if (pathname === "/api/hud") {
        const status = await getHudStatus();
        sendJson(res, 200, { ok: true, ...status }, apiCorsHeaders);
        return;
      }
    }

    if (req.method === "POST") {
      if (pathname === "/api/hud") {
        const parsed = await readBoundedJson(req);
        if (parsed.tooLarge) {
          sendJson(res, 413, { ok: false, error: "payload_too_large" }, {
            ...apiCorsHeaders,
            Connection: "close",
          });
          req.resume();
          return;
        }
        if (!parsed.ok || !parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
          sendJson(res, 400, { ok: false, error: "invalid_json" }, apiCorsHeaders);
          return;
        }
        const rawAction = parsed.data.action === undefined ? "toggle" : parsed.data.action;
        if (typeof rawAction !== "string" || !ALLOWED_HUD_ACTIONS.has(rawAction)) {
          sendJson(res, 400, { ok: false, error: "invalid_action" }, apiCorsHeaders);
          return;
        }
        const action = rawAction;
        const current = await getHudStatus();
        if (!current.supported) {
          sendJson(
            res,
            501,
            { ok: false, ...current, action, error: "unsupported_platform" },
            apiCorsHeaders,
          );
          return;
        }
        if (action === "start" || (action === "toggle" && !current.running)) {
          const result = await startHud(pluginRoot);
          sendJson(res, result.error ? 500 : 200, { ok: !result.error, ...result, action }, apiCorsHeaders);
          return;
        }
        if (action === "stop" || (action === "toggle" && current.running)) {
          const result = await stopHud();
          sendJson(res, result.error ? 500 : 200, { ok: !result.error, ...result, action }, apiCorsHeaders);
          return;
        }
      }
    }

    sendJson(res, 404, { error: "not_found" }, apiCorsHeaders);
  };
}

export async function startServer({
  port = DEFAULT_PORT,
  pluginRoot = PLUGIN_ROOT,
  options = {},
  configDir = "",
  sessionToken = randomBytes(32).toString("hex"),
} = {}) {
  let boundPort = port;
  const handler = createRequestHandler({
    pluginRoot,
    options,
    configDir,
    sessionToken,
    getPort: () => boundPort,
  });

  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      }
    });
  });

  const tryListen = () =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : port);
      });
    });

  let listening = false;
  let readyResolve;
  const ready = new Promise((r) => {
    readyResolve = r;
  });

  try {
    boundPort = await tryListen();
    listening = true;
    readyResolve(boundPort);
  } catch (err) {
    if (err?.code !== "EADDRINUSE") throw err;
    (async () => {
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        try {
          boundPort = await tryListen();
          listening = true;
          readyResolve(boundPort);
          return;
        } catch {
          // 继续等待端口释放
        }
      }
      readyResolve(null);
    })();
  }

  return {
    port: boundPort,
    sessionToken,
    listening,
    ready,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
