#!/usr/bin/env node
/**
 * Magpie 账单插件（Account Map & Billing）本地零依赖服务（Node 20+ / Bun 均可运行）。
 * 完全本地优先（Local-First），数据存储在 ~/.config/magpie/magpie-account-map/ledger.json（0600）。
 * 仅监听 127.0.0.1，通过页面注入的一次性随机口令保护所有 /api/* 路由，兼容 WKWebView 沙盒与 magpie web。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PORT,
  DEFAULT_RATES_TO_CNY,
  SUPPORTED_CURRENCIES,
  pluginDataDir,
  resolveGatewayUrl,
  resolveMagpieConfigDir,
} from "./lib/config.mjs";
import { readMagpieLive } from "./lib/magpie-live.mjs";
import {
  createDemoLedger,
  createEmptyLedger,
  LedgerStore,
  normalizeCard,
  normalizeDevice,
  normalizeMaintainer,
  normalizeService,
  normalizeTransaction,
} from "./lib/store.mjs";
import { buildViewModel } from "./lib/view-model.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = PKG.version || "0.3.0";
// 固定只监听回环地址。插件宿主继承 Magpie 的环境变量，HOST / PORT / PAGE_KEY 这类通用名字
// 在开发者的 shell 里很常见，读了它们就可能把账本暴露到局域网，所以模块里不读。
const HOST = "127.0.0.1";
let CONFIG_DIR = resolveMagpieConfigDir(ROOT);
let DATA_DIR = pluginDataDir(CONFIG_DIR);
let LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
let STORE = new LedgerStore(LEDGER_FILE);

const PAGE_KEY = randomBytes(24).toString("hex");
const BUILD_ID = computeBuildId();

const RUNTIME_OPTS = {
  port: DEFAULT_PORT,
  gateway: null,
  gatewayKey: "",
  configDir: null,
};

let GATEWAY_URL = "http://127.0.0.1:3425";

function configureStorage(configDir) {
  CONFIG_DIR = resolveMagpieConfigDir(ROOT, configDir);
  DATA_DIR = pluginDataDir(CONFIG_DIR);
  LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
  STORE = new LedgerStore(LEDGER_FILE);
}

function computeBuildId() {
  const hash = createHash("sha256");
  hash.update(VERSION);
  for (const rel of [
    "server.mjs",
    "lib/config.mjs",
    "lib/store.mjs",
    "lib/magpie-live.mjs",
    "lib/view-model.mjs",
    "static/i18n.js",
    "static/app.js",
  ]) {
    try {
      hash.update(readFileSync(path.join(ROOT, rel)));
    } catch {
      // ignore missing file
    }
  }
  return hash.digest("hex").slice(0, 16);
}

function safeKeyEqual(input) {
  const a = Buffer.from(String(input || ""), "utf8");
  const b = Buffer.from(PAGE_KEY, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(payload));
}

function readRequestBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total <= limit) chunks.push(chunk);
    });
    req.on("end", () => {
      if (total > limit) {
        reject(Object.assign(new Error("请求体过大"), { statusCode: 413 }));
      } else {
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRequestBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("无效的 JSON 请求体"), { statusCode: 400 });
  }
}

function loopbackOrigin(origin, boundPort) {
  if (!boundPort || !origin) return false;
  return (
    origin === `http://127.0.0.1:${boundPort}` ||
    origin === `http://localhost:${boundPort}` ||
    origin === `http://[::1]:${boundPort}`
  );
}

// DNS 重绑定防护：攻击页面把自己的域名重新解析到 127.0.0.1 后，同源 GET 不带 Origin，
// 只能靠 Host 识别。Magpie 桌面端直连与 magpie web 反代（pageservice.go 把 Host 改写为
// 127.0.0.1:<port>）都使用回环主机名，因此只放行回环主机名。
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Host 头可以伪造，所以另外核对连接的真实来源：只服务本机回环地址发来的连接
// （magpie web 反代也是从 127.0.0.1 连过来）。即使将来监听地址被改到所有网卡，局域网也读不到账本。
export function loopbackPeer(socket) {
  const ra = String(socket?.remoteAddress || "");
  return ra === "::1" || ra.startsWith("127.") || ra.startsWith("::ffff:127.");
}

function allowedHost(hostHeader) {
  const host = String(hostHeader || "").trim();
  if (!host || /[@/\\\s]/.test(host)) return false;
  try {
    return ALLOWED_HOSTNAMES.has(new URL(`http://${host}`).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function applyCors(req, res, boundPort) {
  const origin = req.headers.origin;
  if (origin === undefined || origin === "null") {
    res.setHeader("Access-Control-Allow-Origin", "null");
    res.setHeader("Vary", "Origin");
    return true;
  }
  if (loopbackOrigin(origin, boundPort)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    return true;
  }
  return false;
}

function requireAuth(req, res) {
  const headerKey = req.headers["x-plugin-key"] || "";
  const authHeader = String(req.headers.authorization || "");
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (safeKeyEqual(headerKey) || safeKeyEqual(bearer)) return true;
  sendJson(res, 401, { error: "unauthorized" });
  return false;
}

function buildCspHeader(boundPort) {
  const loop = boundPort ? `http://127.0.0.1:${boundPort} http://localhost:${boundPort}` : "";
  // frame-ancestors 只放行 magpie 自己的窗口：macOS / Linux 桌面端运行在 wails://localhost
  // （* 只匹配 http/https/ws/wss，拦得住它，所以单独写 wails:），Windows 是
  // http://wails.localhost，浏览器里是回环地址。别的网站不能把账本页套进自己的框架里骗人点击。
  return [
    `default-src 'self' data: blob: ${loop}`,
    `script-src 'self' 'unsafe-inline' ${loop}`,
    `style-src 'self' 'unsafe-inline' ${loop}`,
    `img-src 'self' data: ${loop}`,
    `connect-src 'self' ${loop}`,
    `font-src 'self' data: ${loop}`,
    "object-src 'none'",
    "base-uri 'none'",
    `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`,
  ]
    .map((s) => s.trim())
    .join("; ");
}

async function buildCurrentState() {
  const [ledger, magpieLive] = await Promise.all([
    STORE.load(),
    readMagpieLive({ gatewayUrl: GATEWAY_URL, gatewayKey: RUNTIME_OPTS.gatewayKey }),
  ]);
  const vm = buildViewModel({ ledger, magpieLive });
  return {
    ...vm,
    meta: {
      ...vm.meta,
      ledgerFile: LEDGER_FILE,
      configDir: CONFIG_DIR,
    },
    version: VERSION,
  };
}

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
};

async function handleApi(req, res, pathname) {
  // 读取全量视图状态
  if (pathname === "/api/state" && req.method === "GET") {
    return sendJson(res, 200, await buildCurrentState());
  }

  // 支付卡 CRUD
  if (pathname === "/api/cards" && req.method === "POST") {
    const body = await readJsonBody(req);
    const { item } = await STORE.upsertEntity("cards", normalizeCard, body);
    return sendJson(res, 200, { ok: true, id: item?.id || "", state: await buildCurrentState() });
  }
  const cardDel = pathname.match(/^\/api\/cards\/([^/]+)$/);
  if (cardDel && req.method === "DELETE") {
    await STORE.deleteEntity("cards", decodeURIComponent(cardDel[1]));
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 付款账号 CRUD + 运维日志
  if (pathname === "/api/maintainers" && req.method === "POST") {
    const body = await readJsonBody(req);
    const { item } = await STORE.upsertEntity("maintainers", normalizeMaintainer, body);
    return sendJson(res, 200, { ok: true, id: item?.id || "", state: await buildCurrentState() });
  }
  const mntDel = pathname.match(/^\/api\/maintainers\/([^/]+)$/);
  if (mntDel && req.method === "DELETE") {
    await STORE.deleteEntity("maintainers", decodeURIComponent(mntDel[1]));
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }
  const noteAdd = pathname.match(/^\/api\/maintainers\/([^/]+)\/notes$/);
  if (noteAdd && req.method === "POST") {
    const body = await readJsonBody(req);
    await STORE.appendMaintainerNote(decodeURIComponent(noteAdd[1]), body.text, body.date);
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }
  const noteDel = pathname.match(/^\/api\/maintainers\/([^/]+)\/notes\/([^/]+)$/);
  if (noteDel && req.method === "DELETE") {
    await STORE.deleteMaintainerNote(
      decodeURIComponent(noteDel[1]),
      decodeURIComponent(noteDel[2]),
    );
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // AI 服务账号 CRUD + 确认续费
  if (pathname === "/api/services" && req.method === "POST") {
    const body = await readJsonBody(req);
    const { item } = await STORE.upsertEntity("services", normalizeService, body);
    return sendJson(res, 200, { ok: true, id: item?.id || "", state: await buildCurrentState() });
  }
  const svcDel = pathname.match(/^\/api\/services\/([^/]+)$/);
  if (svcDel && req.method === "DELETE") {
    await STORE.deleteEntity("services", decodeURIComponent(svcDel[1]));
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }
  const svcRenew = pathname.match(/^\/api\/services\/([^/]+)\/renew$/);
  if (svcRenew && req.method === "POST") {
    const body = await readJsonBody(req);
    await STORE.recordRenewal(decodeURIComponent(svcRenew[1]), body);
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 消费流水 CRUD
  if (pathname === "/api/transactions" && req.method === "POST") {
    const body = await readJsonBody(req);
    const { item } = await STORE.upsertEntity("transactions", normalizeTransaction, body);
    return sendJson(res, 200, { ok: true, id: item?.id || "", state: await buildCurrentState() });
  }
  const txDel = pathname.match(/^\/api\/transactions\/([^/]+)$/);
  if (txDel && req.method === "DELETE") {
    await STORE.deleteEntity("transactions", decodeURIComponent(txDel[1]));
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 维护设备 CRUD
  if (pathname === "/api/devices" && req.method === "POST") {
    const body = await readJsonBody(req);
    const { item } = await STORE.upsertEntity("devices", normalizeDevice, body);
    return sendJson(res, 200, { ok: true, id: item?.id || "", state: await buildCurrentState() });
  }
  const devDel = pathname.match(/^\/api\/devices\/([^/]+)$/);
  if (devDel && req.method === "DELETE") {
    await STORE.deleteEntity("devices", decodeURIComponent(devDel[1]));
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 一键导入本机 Magpie 发现的未建档账号
  if (pathname === "/api/import-magpie" && req.method === "POST") {
    const [ledger, magpieLive] = await Promise.all([
      STORE.load(),
      readMagpieLive({ gatewayUrl: GATEWAY_URL, gatewayKey: RUNTIME_OPTS.gatewayKey }),
    ]);
    const vm = buildViewModel({ ledger, magpieLive });
    const { importedCount } = await STORE.importFromMagpie(vm.unmatchedMagpie || []);
    return sendJson(res, 200, { ok: true, importedCount, state: await buildCurrentState() });
  }

  // 全局设置（汇率、默认展示币种、卡片告警阈值、路由账号作用域开关）
  if (pathname === "/api/settings" && req.method === "POST") {
    const body = await readJsonBody(req);
    await STORE.update((ledger) => {
      const disp = String(body.displayCurrency || "").toUpperCase();
      if (SUPPORTED_CURRENCIES.includes(disp)) {
        ledger.settings.displayCurrency = disp;
      }
      if (typeof body.onlyRouted === "boolean") {
        ledger.settings.onlyRouted = body.onlyRouted;
      }
      if (body.cardWarnThreshold !== undefined) {
        const n = Number(body.cardWarnThreshold);
        if (Number.isFinite(n) && n >= 1 && n <= 50) ledger.settings.cardWarnThreshold = Math.round(n);
      }
      if (body.resetRates) {
        ledger.settings.ratesToCny = { ...DEFAULT_RATES_TO_CNY };
      } else if (body.ratesToCny && typeof body.ratesToCny === "object") {
        for (const [k, v] of Object.entries(body.ratesToCny)) {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) {
            ledger.settings.ratesToCny[String(k).toUpperCase()] = n;
          }
        }
      }
      return ledger;
    });
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 备份导出 / 导入
  if (pathname === "/api/export" && req.method === "GET") {
    const ledger = await STORE.load();
    return sendJson(res, 200, ledger);
  }
  if (pathname === "/api/import" && req.method === "POST") {
    const body = await readJsonBody(req);
    const mode = body.mode === "replace" ? "replace" : "merge";
    const data = body.data || body;
    await STORE.importBackup(data, mode);
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  // 示例数据 / 清空
  if (pathname === "/api/demo" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (body.action === "clear") {
      const cur = await STORE.load();
      await STORE.save(createEmptyLedger({ displayCurrency: body.displayCurrency || cur.settings?.displayCurrency }));
    } else {
      await STORE.save(createDemoLedger(body.lang || "en"));
    }
    return sendJson(res, 200, { ok: true, state: await buildCurrentState() });
  }

  return sendJson(res, 404, { error: "not_found" });
}

async function handleRequest(req, res, getBoundPort) {
  const boundPort = getBoundPort();
  let url;
  try {
    url = new URL(req.url || "/", `http://${HOST}`);
  } catch {
    res.writeHead(400);
    res.end("bad url");
    return;
  }
  const pathname = url.pathname;

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  if (!loopbackPeer(req.socket)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("only connections from this computer are served");
    return;
  }

  if (!allowedHost(req.headers.host)) {
    res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("misdirected request: only loopback hosts are served");
    return;
  }

  if (pathname === "/api/ping") {
    return sendJson(res, 200, {
      service: "magpie-account-map",
      ok: true,
      version: VERSION,
      build: BUILD_ID,
    });
  }

  if (pathname.startsWith("/api/")) {
    if (req.method === "OPTIONS") {
      if (!applyCors(req, res, boundPort)) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "x-plugin-key, content-type, authorization",
        "Access-Control-Max-Age": "86400",
      });
      res.end();
      return;
    }

    if (!applyCors(req, res, boundPort)) {
      return sendJson(res, 403, { error: "cross-origin reads not allowed" });
    }
    if (!requireAuth(req, res)) return;

    try {
      await handleApi(req, res, pathname);
    } catch (err) {
      return sendJson(res, err?.statusCode || 500, {
        ok: false,
        code: err?.code === "ledger_unreadable" ? err.code : undefined,
        error: String(err?.message || err),
      });
    }
    return;
  }

  // 主页面 HTML：注入一次性随机口令
  if (pathname === "/" || pathname === "/index.html") {
    const reqOrigin = req.headers.origin;
    if (reqOrigin && reqOrigin !== "null" && !loopbackOrigin(reqOrigin, boundPort)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("cross-origin read not allowed");
      return;
    }
    try {
      const htmlRaw = await readFile(path.join(ROOT, "static", "index.html"), "utf8");
      const injected = htmlRaw.replace(
        "<!--__BOOT_INJECT__-->",
        `<script>window.__KEY__=${JSON.stringify(PAGE_KEY)};window.__VERSION__=${JSON.stringify(VERSION)};</script>`,
      );
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": buildCspHeader(boundPort),
        "X-Content-Type-Options": "nosniff",
      });
      res.end(injected);
      return;
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Failed to render index.html: " + String(err?.message || err));
      return;
    }
  }

  // 静态资源白名单
  const staticMap = {
    "/styles.css": path.join(ROOT, "static", "styles.css"),
    "/i18n.js": path.join(ROOT, "static", "i18n.js"),
    "/app.js": path.join(ROOT, "static", "app.js"),
    "/brand-icon.png": path.join(ROOT, "static", "brand-icon.png"),
    "/icon.png": path.join(ROOT, "page", "icon.png"),
  };
  const filePath = staticMap[pathname];
  if (filePath && existsSync(filePath)) {
    try {
      const buf = await readFile(filePath);
      const ext = path.extname(filePath);
      res.writeHead(200, {
        "Content-Type": MIME_MAP[ext] || "application/octet-stream",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(buf);
      return;
    } catch {
      res.writeHead(500);
      res.end("read error");
      return;
    }
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
}

async function probeExisting(port) {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/ping`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * 启动本地服务。只用显式传入的选项，不读 PORT / GATEWAY / MAGPIE_KEY 等环境变量：
 * 插件宿主（index.mjs 的 plugin.server）从 Magpie 的插件选项传入端口；
 * 命令行单独运行时由本文件末尾读取环境变量后再传进来。
 */
export async function startServer(options = {}) {
  if (options.port !== undefined) RUNTIME_OPTS.port = Number(options.port);
  if (options.gateway) RUNTIME_OPTS.gateway = options.gateway;
  if (typeof options.gatewayKey === "string") RUNTIME_OPTS.gatewayKey = options.gatewayKey;
  if (options.configDir) {
    RUNTIME_OPTS.configDir = options.configDir;
    configureStorage(options.configDir);
  }

  const port = Number(options.port !== undefined ? options.port : RUNTIME_OPTS.port);
  GATEWAY_URL = resolveGatewayUrl(RUNTIME_OPTS.gateway);

  const server = createServer((req, res) => {
    handleRequest(req, res, () => server.address()?.port || port).catch((err) => {
      console.error("[magpie-account-map] request error:", err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    });
  });

  const bindOnce = (targetPort) =>
    new Promise((resolve, reject) => {
      const onListen = () => {
        cleanup();
        resolve(true);
      };
      const onErr = (err) => {
        cleanup();
        if (err?.code === "EADDRINUSE") resolve(false);
        else reject(err);
      };
      const cleanup = () => {
        server.off("listening", onListen);
        server.off("error", onErr);
      };
      server.once("listening", onListen);
      server.once("error", onErr);
      server.listen(targetPort, HOST);
    });

  let closed = false;
  let takeOverTimer = null;
  const scheduleTakeOver = (targetPort) => {
    const tick = async () => {
      if (closed || server.listening) return;
      try {
        if (await bindOnce(targetPort)) {
          console.log(`[magpie-account-map] took over http://${HOST}:${targetPort}/ after previous host exited`);
          return;
        }
      } catch {
        return;
      }
      if (closed) return;
      takeOverTimer = setTimeout(tick, 1000);
      takeOverTimer.unref?.();
    };
    takeOverTimer = setTimeout(tick, 1000);
    takeOverTimer.unref?.();
  };

  const close = () => {
    closed = true;
    if (takeOverTimer) {
      clearTimeout(takeOverTimer);
      takeOverTimer = null;
    }
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve) => server.close(() => resolve()));
  };

  const deadline = Date.now() + 8000;
  let bound = false;
  let reused = false;

  while (!bound) {
    bound = await bindOnce(port);
    if (bound) break;
    const existing = await probeExisting(port);
    if (existing?.service === "magpie-account-map") {
      await new Promise((r) => setTimeout(r, 1500));
      bound = await bindOnce(port);
      if (bound) break;
      const confirm = await probeExisting(port);
      if (confirm?.service === "magpie-account-map") {
        console.log(
          `[magpie-account-map] port ${port} held by existing instance (build=${confirm.build}); reusing and watching for takeover`,
        );
        scheduleTakeOver(port);
        reused = true;
        break;
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `port ${port} is already in use by another process — change it via: magpie plugin options @magpie-community/page-account-map '{"port": ${port + 1}}'`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  const actualPort = reused ? port : server.address()?.port || port;
  if (!reused) {
    console.log(
      `[magpie-account-map] listening on http://${HOST}:${actualPort}/  gateway=${GATEWAY_URL}  ledger=${LEDGER_FILE}  build=${BUILD_ID}`,
    );
  }
  return options.returnServer ? { port: actualPort, server, pageKey: PAGE_KEY, close } : actualPort;
}

// 命令行单独运行（node server.mjs）：只在这里读取环境变量。监听地址仍固定为 127.0.0.1。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envPort = process.env.PORT ? Number(process.env.PORT) : undefined;
  startServer({
    port: Number.isInteger(envPort) && envPort >= 0 && envPort < 65536 ? envPort : undefined,
    gateway: process.env.GATEWAY || process.env.MAGPIE_GATEWAY || undefined,
    gatewayKey: process.env.MAGPIE_KEY || "",
  }).catch((err) => {
    console.error("[magpie-account-map] fatal:", err?.message || err);
    process.exit(1);
  });
}
