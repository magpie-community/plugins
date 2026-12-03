import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  CheckinError,
  PLUGIN_NAME,
  runCheckin,
} from "./checkin.mjs";

const UI_DIR = fileURLToPath(new URL("../ui/", import.meta.url));
const PAGE_ICON = fileURLToPath(new URL("../page/icon.svg", import.meta.url));
const PACKAGE_FILE = fileURLToPath(new URL("../package.json", import.meta.url));

const BUILD_FILES = [
  "lib/checkin.mjs",
  "lib/server.mjs",
  "index.mjs",
  "package.json",
  "page/index.html",
  "page/boot.js",
  "page/boot.css",
  "page/icon.svg",
  "ui/index.html",
  "ui/app.js",
  "ui/style.css",
  "ui/bridge.js",
];

export const DEFAULT_PORT = 3485;
export const DEFAULT_COOLDOWN_MS = 0;

let cachedVersion = "";
let cachedBuild = "";

export function version() {
  if (cachedVersion) return cachedVersion;
  try {
    const value = JSON.parse(readFileSync(PACKAGE_FILE, "utf8"));
    cachedVersion = typeof value.version === "string" ? value.version : "0";
  } catch {
    cachedVersion = "0";
  }
  return cachedVersion;
}

// The build is a hash, not just the version: a local edit with the same
// version must not be mistaken for the service already running.
export function buildId() {
  if (cachedBuild) return cachedBuild;
  try {
    const base = new URL("../", import.meta.url);
    const hash = createHash("sha256");
    for (const name of BUILD_FILES) {
      hash.update(name);
      hash.update("\0");
      hash.update(readFileSync(fileURLToPath(new URL(name, base))));
    }
    cachedBuild = hash.digest("hex").slice(0, 16);
  } catch {
    cachedBuild = `version:${version()}`;
  }
  return cachedBuild;
}

function escHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function json(res, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function allowedHost(host, port) {
  const value = String(host || "").toLowerCase();
  return (
    value === `127.0.0.1:${port}` ||
    value === `localhost:${port}` ||
    value === `[::1]:${port}`
  );
}

function allowedOrigin(origin, port) {
  if (!origin) return true;
  // Magpie's page is a sandboxed frame, so its origin is opaque.
  if (origin === "null") return true;
  const value = String(origin).toLowerCase();
  return (
    value === `http://127.0.0.1:${port}` ||
    value === `http://localhost:${port}` ||
    value === `http://[::1]:${port}`
  );
}

function allowNullOrigin(req, res) {
  if (req.headers.origin === "null") {
    res.setHeader("Access-Control-Allow-Origin", "null");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "x-checkin-token, content-type");
    res.setHeader("Access-Control-Max-Age", "600");
    res.setHeader("Vary", "Origin");
  }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseTokens(raw) {
  if (!raw) return {};
  try {
    const value = JSON.parse(Buffer.from(String(raw), "base64").toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (!/^[a-z0-9-]{1,40}$/i.test(key) || typeof item !== "string") continue;
      if (item.length > 160 || !/^[#a-zA-Z0-9%(),.\s/+-]+$/.test(item)) continue;
      out[key] = item;
    }
    return out;
  } catch {
    return {};
  }
}

function tokensCSS(tokens) {
  const lines = [];
  for (const [key, value] of Object.entries(tokens)) {
    lines.push(`  --magpie-${key}: ${value};`);
  }
  return lines.length ? `:root {\n${lines.join("\n")}\n}` : "";
}

function normalizeTheme(value) {
  return value === "dark" ? "dark" : "light";
}

function normalizeLang(value) {
  return String(value || "").toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

function titleFor(lang) {
  return lang === "zh-CN" ? "一键签到" : "One-click check-in";
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function errorStatus(error) {
  switch (error?.code) {
    case "no_exe":
    case "exe_not_found":
    case "bad_exe":
      return 503;
    case "timeout":
      return 504;
    default:
      return 502;
  }
}

async function probeService(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
      signal: AbortSignal.timeout(1200),
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel?.().catch?.(() => {});
      return null;
    }
    const body = await response.json();
    if (!body || body.name !== PLUGIN_NAME) return null;
    return body;
  } catch {
    return null;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dateKey(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const part = (type) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export async function startServer(options = {}) {
  const port = Number(options.port);
  const requestedPort =
    Number.isInteger(port) && port >= 0 && port <= 65535 ? port : DEFAULT_PORT;
  const token = options.token || randomBytes(32).toString("base64url");
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const runner =
    typeof options.runCheckin === "function"
      ? options.runCheckin
      : (input) =>
          runCheckin({
            exe: options.exe,
            timeoutMs: options.timeoutMs,
            args: options.args,
            ...input,
          });

  let boundPort = requestedPort;
  let inflight = null;
  let runningStartedAt = null;
  let rerunRequested = false;
  let last = null;
  let runNumber = 0;
  let stopped = false;

  const runOnce = async (runId, startedAt) => {
    const started = now();
    let body;
    try {
      const result = await runner({});
      const summary = result.summary;
      const total = Math.max(0, Number(summary?.total) || 0);
      const attention = Math.max(0, Number(summary?.needsAttention) || 0);
      // Every signal that says the run was complete has to agree. A
      // runner that one day returns ok:true beside a failed account, an
      // empty list, a timeout or a truncated answer must not be shown as
      // success: the page's job is to tell the truth about other people's
      // credits, so the server re-derives it instead of trusting the flag.
      const verifiedOk =
        result.ok === true &&
        result.commandOk === true &&
        result.completeResult === true &&
        result.timedOut !== true &&
        !result.signal &&
        attention === 0 &&
        total > 0;
      let error = result.error || null;
      if (!verifiedOk && !error) {
        error = {
          code: total === 0 ? "no_accounts" : "attention",
          message:
            total === 0
              ? "没有找到可签到的账号：请先在 Magpie 里登录支持签到的供应商，并确认该账号的签到开关已打开"
              : "有账号需要处理，本次运行不能判定为全部完成",
          detail: (result.warnings || []).join("\n").slice(0, 1600),
        };
      }
      body = {
        ok: verifiedOk,
        runId,
        day: dateKey(now()),
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        durationMs: Math.max(0, now() - started),
        exitCode: result.exitCode ?? null,
        signal: result.signal ?? null,
        timedOut: result.timedOut === true,
        summary,
        accounts: result.accounts || [],
        warnings: result.warnings || [],
        invalidEntries: result.invalidEntries || [],
        commandOk: result.commandOk === true,
        completeResult: result.completeResult === true,
        partial: !verifiedOk && total > 0,
        error,
        stderrTail: result.stderrTail || "",
        stdoutTruncated: result.stdoutTruncated === true,
        stderrTruncated: result.stderrTruncated === true,
      };
    } catch (error) {
      const code = error instanceof CheckinError ? error.code : "internal";
      body = {
        ok: false,
        runId,
        day: dateKey(now()),
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        durationMs: Math.max(0, now() - started),
        error: {
          code,
          message: error?.message || "签到失败",
          detail: String(error?.detail || "").slice(0, 1600),
        },
      };
    }
    return body;
  };

  const startRun = () => {
    const runId = ++runNumber;
    const startedAt = new Date(now()).toISOString();
    const job = { runId, startedAt, promise: null };
    runningStartedAt = startedAt;
    job.promise = runOnce(runId, startedAt);
    inflight = job;
    void job.promise
      .then((result) => {
        last = result;
      })
      .catch(() => {})
      .finally(() => {
        if (rerunRequested && !stopped) {
          rerunRequested = false;
          startRun();
          return;
        }
        if (inflight === job) inflight = null;
        runningStartedAt = null;
      });
    return job;
  };

  const handler = async (req, res) => {
    try {
      const host = req.headers.host || "";
      if (!allowedHost(host, boundPort)) {
        json(res, 403, { ok: false, error: { code: "bad_host", message: "invalid host" } });
        return;
      }

      const url = new URL(req.url || "/", `http://${host}`);
      const pathname = url.pathname;

      if (pathname === "/healthz") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        json(res, 200, {
          ok: true,
          name: PLUGIN_NAME,
          version: version(),
          build: buildId(),
        });
        return;
      }

      if (pathname === "/api/checkin") {
        allowNullOrigin(req, res);
        if (req.method === "OPTIONS") {
          if (!allowedOrigin(req.headers.origin, boundPort)) {
            json(res, 403, { ok: false, error: { code: "bad_origin", message: "invalid origin" } });
            return;
          }
          res.writeHead(204, {
            "Access-Control-Expose-Headers": "",
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        req.resume();
        if (!allowedOrigin(req.headers.origin, boundPort)) {
          json(res, 403, { ok: false, error: { code: "bad_origin", message: "invalid origin" } });
          return;
        }
        if (!safeEqual(req.headers["x-checkin-token"], token)) {
          json(res, 401, { ok: false, error: { code: "bad_token", message: "missing or invalid token" } });
          return;
        }

        if (inflight) {
          // A click made while another run is in progress must not receive
          // the older account snapshot. Ask for one fresh run afterwards.
          rerunRequested = true;
          json(res, 202, {
            ok: true,
            running: true,
            queued: true,
            runId: inflight.runId,
            startedAt: inflight.startedAt,
            message:
              "已有一次签到正在进行；本次点击已排队，结束后会按当前账号重新运行",
            cooldownRemainingMs: 0,
          });
          return;
        }

        const job = startRun();
        const result = await job.promise;
        // A valid answer with nothing to check in is not a transport
        // failure: let the page show the empty state and its guidance.
        const status =
          result.ok ||
          result.accounts?.length ||
          result.error?.code === "no_accounts"
            ? 200
            : errorStatus(result.error);
        json(res, status, { ...result, cooldownRemainingMs: 0 });
        return;
      }

      if (pathname === "/api/status") {
        allowNullOrigin(req, res);
        if (req.method === "OPTIONS") {
          if (!allowedOrigin(req.headers.origin, boundPort)) {
            json(res, 403, { ok: false, error: { code: "bad_origin", message: "invalid origin" } });
            return;
          }
          res.writeHead(204, {
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        if (!allowedOrigin(req.headers.origin, boundPort)) {
          json(res, 403, { ok: false, error: { code: "bad_origin", message: "invalid origin" } });
          return;
        }
        if (!safeEqual(req.headers["x-checkin-token"], token)) {
          json(res, 401, { ok: false, error: { code: "bad_token", message: "missing or invalid token" } });
          return;
        }
        if (last && last.day !== dateKey(now())) last = null;
        json(res, 200, {
          ok: true,
          running: Boolean(inflight),
          startedAt: runningStartedAt,
          runId: inflight?.runId ?? null,
          queued: rerunRequested,
          last,
          cooldownRemainingMs: 0,
        });
        return;
      }

      if (pathname === "/") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        if (!allowedOrigin(req.headers.origin, boundPort)) {
          json(res, 403, { ok: false, error: { code: "bad_origin", message: "invalid origin" } });
          return;
        }
        const theme = normalizeTheme(url.searchParams.get("theme"));
        const lang = normalizeLang(url.searchParams.get("lang"));
        const tokens = parseTokens(url.searchParams.get("tokens"));
        const template = readText(join(UI_DIR, "index.html"));
        const html = template
          .replaceAll("__CHECKIN_TITLE__", escHTML(titleFor(lang)))
          .replaceAll("__CHECKIN_LANG__", escHTML(lang))
          .replaceAll("__CHECKIN_THEME__", escHTML(theme))
          .replaceAll("__CHECKIN_TOKEN__", escHTML(token))
          .replaceAll("__CHECKIN_VERSION__", escHTML(version()))
          .replaceAll("__CHECKIN_TOKENS_CSS__", tokensCSS(tokens));
        const own = `http://127.0.0.1:${boundPort} http://localhost:${boundPort}`;
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            `default-src 'none'; script-src 'self' ${own}; style-src 'self' 'unsafe-inline' ${own}; ` +
            `img-src 'self' data: ${own}; font-src 'self' ${own}; connect-src 'self' ${own}; ` +
            "base-uri 'none'; form-action 'none'",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        });
        res.end(req.method === "HEAD" ? undefined : html);
        return;
      }

      const statics = new Map([
        ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
        ["/bridge.js", ["bridge.js", "text/javascript; charset=utf-8"]],
        ["/style.css", ["style.css", "text/css; charset=utf-8"]],
      ]);
      if (pathname === "/icon.svg") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        const body = readFileSync(PAGE_ICON);
        res.writeHead(200, {
          "Content-Type": "image/svg+xml",
          "Content-Length": body.length,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      if (statics.has(pathname)) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          json(res, 405, { ok: false, error: { code: "method", message: "method not allowed" } });
          return;
        }
        const [file, type] = statics.get(pathname);
        const body = readFileSync(join(UI_DIR, file));
        res.writeHead(200, {
          "Content-Type": type,
          "Content-Length": body.length,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }

      json(res, 404, { ok: false, error: { code: "not_found", message: "not found" } });
    } catch (error) {
      json(res, 500, {
        ok: false,
        error: { code: "internal", message: "签到服务内部错误" },
      });
      console.error(`[checkin] request failed: ${error?.stack || error}`);
    }
  };

  const bind = () =>
    new Promise((resolve, reject) => {
      const instance = createServer(handler);
      const onError = (error) => {
        instance.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        instance.off("error", onError);
        resolve(instance);
      };
      instance.once("error", onError);
      instance.once("listening", onListening);
      instance.listen(requestedPort, "127.0.0.1");
    });

  const closeInstance = (instance) =>
    new Promise((resolve) => {
      if (!instance) {
        resolve();
        return;
      }
      instance.close(() => resolve());
      instance.closeIdleConnections?.();
    });

  if (requestedPort === 0) {
    const instance = await bind();
    boundPort = instance.address().port;
    const close = () => {
      return new Promise((resolve) => {
        stopped = true;
        void closeInstance(instance).then(resolve);
      });
    };
    return {
      port: boundPort,
      token,
      server: instance,
      reused: false,
      close,
    };
  }

  let server = null;
  let bound = false;
  const retryAttempts = 16;
  for (let attempt = 0; attempt < retryAttempts; attempt += 1) {
    try {
      server = await bind();
      bound = true;
      break;
    } catch (error) {
      if (error?.code !== "EADDRINUSE") throw error;
      await delay(100);
    }
  }

  if (bound) {
    boundPort = server.address().port;
    const close = () => {
      return new Promise((resolve) => {
        stopped = true;
        void closeInstance(server).then(resolve);
      });
    };
    return {
      port: boundPort,
      token,
      server,
      reused: false,
      close,
    };
  }

  // A restarted Magpie can overlap the service it replaces. If the holder
  // is this plugin, keep watching and take the port once it lets go. This
  // also covers a host whose reused service is later stopped.
  const running = await probeService(requestedPort);
  if (!running) {
    try {
      server = await bind();
      boundPort = server.address().port;
      return {
        port: boundPort,
        token,
        server,
        reused: false,
        close: () => {
          return new Promise((resolve) => {
            stopped = true;
            void closeInstance(server).then(resolve);
          });
        },
      };
    } catch (error) {
      if (error?.code !== "EADDRINUSE") throw error;
    }
  }
  const probeAgain = running || (await probeService(requestedPort));
  if (!probeAgain || probeAgain.name !== PLUGIN_NAME) {
    throw new Error(`port ${requestedPort} is in use and not by ${PLUGIN_NAME}`);
  }

  let takeover = null;
  let closing = false;
  let polling = null;
  const tryTakeover = async () => {
    if (closing || takeover) return;
    try {
      const current = await probeService(requestedPort);
      if (
        current?.name === PLUGIN_NAME &&
        current.build === buildId()
      ) {
        return;
      }
      if (closing) return;
      const instance = await bind();
      if (closing) {
        await closeInstance(instance);
        return;
      }
      takeover = instance;
      boundPort = instance.address().port;
      clearInterval(timer);
      console.log(`[checkin] took over port ${requestedPort}`);
    } catch (error) {
      if (error?.code !== "EADDRINUSE") {
        clearInterval(timer);
        console.error(`[checkin] could not take over port ${requestedPort}: ${error?.message || error}`);
      }
    }
  };
  const timer = setInterval(() => {
    if (stopped || polling) return;
    polling = tryTakeover().finally(() => {
      polling = null;
    });
  }, 1000);

  return {
    port: requestedPort,
    token,
    server: null,
    reused: true,
    takeover: true,
    close: async () => {
      stopped = true;
      closing = true;
      clearInterval(timer);
      if (polling) await polling;
      await closeInstance(takeover);
    },
  };
}
