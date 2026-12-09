import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PORT,
  ensureMcpToken,
  loadRuntimeEnv,
  loadSettings,
  readModelKeys,
  resolveRemoteGateway,
  sanitizeConfigForUi,
  saveSettings,
  scrubSecrets,
  type RuntimeEnv,
} from "./config.ts";
import { serveFile } from "./media-store.ts";
import { activityLog, McpHttpHandler } from "./mcp-http.ts";
import { createSearchServerDef, unifiedWebSearch } from "./search/index.ts";
import {
  cancelAgyLogin,
  finishAgyLogin,
  getAgyStatus,
  installAgyBinary,
  logoutAgy,
  resetAgyCircuit,
  startAgyLogin,
} from "./search/tier2-agy.ts";
import { callMagpieWebSearch } from "./search/tier4-magpie.ts";
import { createImageServerDef } from "./image/index.ts";
import {
  createGeminiApiServerDef,
  getGeminiApiStatus,
  installGeminiApiBinary,
} from "./gemini-api/index.ts";
import { SkillCatalog } from "./skills/catalog.ts";
import { createSkillsServerDef } from "./skills/index.ts";

const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackIp(ip: string | undefined | null): boolean {
  if (!ip) return false;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

export function isAllowedLoopbackHost(hostHeader: string | null, expectedPort?: number): boolean {
  const host = String(hostHeader || "").trim();
  if (!host || /[@/\\\s]/.test(host)) return false;
  try {
    const u = new URL(`http://${host}`);
    if (!ALLOWED_HOSTNAMES.has(u.hostname.toLowerCase())) return false;
    if (expectedPort !== undefined && expectedPort > 0) {
      const p = u.port ? Number(u.port) : 80;
      if (p !== expectedPort) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function timingSafeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

const SERVICE_BRIDGE_JS = `(() => {
  const themed = [];
  const watched = [];
  let themeState = { dark: matchMedia("(prefers-color-scheme: dark)").matches, lang: navigator.language || "en", tokens: {}, wall: false };
  function paint(t) {
    if (!t) return;
    themeState = t;
    const root = document.documentElement;
    root.dataset.theme = t.dark ? "dark" : "light";
    root.style.colorScheme = t.dark ? "dark" : "light";
    if (t.lang) root.lang = t.lang;
    for (const [k, v] of Object.entries(t.tokens || {})) {
      if (v) root.style.setProperty("--magpie-" + k, v);
    }
    if (t.wall) {
      root.style.background = "transparent";
      if (document.body) document.body.style.background = "transparent";
    }
  }
  let resolveReady;
  const ready = new Promise((r) => { resolveReady = r; });
  let settled = false;
  const finish = (t) => {
    if (t) paint(t);
    if (!settled) { settled = true; resolveReady(themeState); }
  };
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.magpie !== 1) return;
    if (d.id === 1 && d.result) {
      finish(d.result.theme || d.result);
      return;
    }
    if (d.event === "theme" && d.data) {
      paint(d.data);
      for (const fn of themed) { try { fn(d.data); } catch {} }
    } else if (d.event === "visibility" && d.data) {
      window.magpie.visible = Boolean(d.data.visible);
      for (const fn of watched) { try { fn(window.magpie.visible); } catch {} }
    }
  });
  window.magpie = {
    __magpieServiceMode: true,
    ready,
    get theme() { return themeState; },
    service: new URL("./", location.href).href,
    visible: true,
    onTheme(fn) { themed.push(fn); },
    onVisibility(fn) { watched.push(fn); },
  };
  if (window.parent && window.parent !== window) {
    try { window.parent.postMessage({ magpie: 1, id: 1, method: "hello" }, "*"); } catch {}
    setTimeout(() => finish(themeState), 400);
  } else {
    finish(themeState);
  }
})();
`;

export interface ToolsServiceContext {
  pageToken: string;
  boundPort?: number;
  getEnv: () => RuntimeEnv;
  handleRequest: (req: Request, isTrustedLocal: boolean) => Promise<Response>;
}

export function createToolsApp(opts?: {
  pageToken?: string;
  boundPort?: number;
  configDir?: string;
  port?: number;
}): ToolsServiceContext {
  const pageToken = opts?.pageToken || crypto.randomBytes(32).toString("hex");
  const getEnv = () => loadRuntimeEnv({ port: opts?.port, configDir: opts?.configDir });
  const initialEnv = getEnv();

  const searchHandler = new McpHttpHandler(createSearchServerDef(initialEnv.dataDir));
  const imageHandler = new McpHttpHandler(createImageServerDef(initialEnv.dataDir));
  const geminiApiHandler = new McpHttpHandler(createGeminiApiServerDef(initialEnv.dataDir));
  const skillsCatalog = new SkillCatalog(() => getEnv().skillsDir);
  const skillsHandler = new McpHttpHandler(createSkillsServerDef(skillsCatalog));

  const ctx: ToolsServiceContext = {
    pageToken,
    boundPort: opts?.boundPort,
    getEnv,
    handleRequest: async (req: Request, isTrustedLocal: boolean): Promise<Response> => {
      const url = new URL(req.url);
      const p = url.pathname;
      const curEnv = getEnv();

      // Enforce loopback Host on every route to prevent DNS rebinding.
      const hostHeader = req.headers.get("host") || url.host;
      if (!isAllowedLoopbackHost(hostHeader, ctx.boundPort)) {
        return jsonResponse({ error: "Forbidden host" }, 403);
      }

      if (p === "/healthz" && req.method === "GET") {
        if (!isTrustedLocal) return jsonResponse({ error: "Forbidden" }, 403);
        return jsonResponse({
          ok: true,
          time: new Date().toISOString(),
          skills: {
            count: skillsCatalog.list().length,
            generation: skillsCatalog.generation?.id ?? null,
            errors: skillsCatalog.errors.length,
          },
        });
      }

      // MCP endpoints: loopback only + Bearer token.
      if (p === "/mcp/search" || p === "/mcp/image" || p === "/mcp/gemini-api" || p === "/mcp/skills") {
        if (!isTrustedLocal) return jsonResponse({ error: "Forbidden (loopback only)" }, 403);
        if (req.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
        const token = curEnv.mcpToken;
        const auth = req.headers.get("authorization") || "";
        if (!token || !auth.startsWith("Bearer ") || !timingSafeTokenEqual(auth.slice(7).trim(), token)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        if (p === "/mcp/search") return searchHandler.handleHttp(req);
        if (p === "/mcp/image") return imageHandler.handleHttp(req);
        if (p === "/mcp/skills") return skillsHandler.handleHttp(req);
        return geminiApiHandler.handleHttp(req);
      }

      // Signed media files: HMAC signature is the capability.
      if (p.startsWith("/files/") && req.method === "GET") {
        return serveFile(p, url.searchParams, curEnv.dataDir);
      }

      // UI API: loopback + per-start X-Page-Token + JSON Content-Type for mutations.
      // CORS Access-Control-Allow-Origin is granted ONLY after the token passes, so
      // unauthenticated cross-origin web pages get 403 with no ACAO header.
      if (p.startsWith("/api/ui/")) {
        if (!isTrustedLocal) return jsonResponse({ error: "Forbidden (loopback only)" }, 403);
        if (req.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
              "Access-Control-Allow-Headers": "Content-Type, X-Page-Token",
              "Access-Control-Max-Age": "600",
            },
          });
        }
        const supplied = req.headers.get("x-page-token") || "";
        if (!timingSafeTokenEqual(supplied, pageToken)) {
          return jsonResponse({ error: "Forbidden (invalid page token)" }, 403);
        }
        if (req.method === "POST" || req.method === "PUT") {
          const ct = (req.headers.get("content-type") || "").toLowerCase();
          if (!ct.includes("application/json")) {
            return jsonResponse({ error: "Forbidden (Content-Type must be application/json)" }, 403);
          }
        }
        return handleUiApi(req, url, curEnv, ctx.boundPort);
      }

      // Static Control Panel UI on loopback (no ACAO; injects per-start pageToken into index.html).
      if (req.method === "GET" && (p === "/" || p === "/index.html" || p === "/app.js" || p === "/style.css" || p === "/icon.svg" || p === "/_magpie/bridge.js")) {
        if (!isTrustedLocal) return new Response("Forbidden", { status: 403 });
        return serveStatic(p, curEnv.pageDir, pageToken);
      }

      return jsonResponse({ error: "Not Found" }, 404);
    },
  };

  return ctx;
}

function serveStatic(pathname: string, pageDir: string, pageToken: string): Response {
  if (pathname === "/_magpie/bridge.js") {
    return new Response(SERVICE_BRIDGE_JS, {
      status: 200,
      headers: {
        "Content-Type": "text/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (rel.includes("..") || rel.includes("\\") || !STATIC_MIME[path.extname(rel)]) {
    return new Response("Not Found", { status: 404 });
  }
  const filePath = path.resolve(pageDir, rel);
  if (!filePath.startsWith(path.resolve(pageDir) + path.sep)) {
    return new Response("Not Found", { status: 404 });
  }
  if (!fs.existsSync(filePath)) {
    return new Response("Not Found", { status: 404 });
  }
  const headers: Record<string, string> = {
    "Content-Type": STATIC_MIME[path.extname(rel)],
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (rel === "index.html") {
    const html = fs.readFileSync(filePath, "utf8").replace("__MAGPIE_PAGE_TOKEN__", pageToken);
    headers["Content-Security-Policy"] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: http: https:; connect-src 'self'; media-src 'self' http: https:";
    return new Response(html, { status: 200, headers });
  }
  return new Response(fs.readFileSync(filePath), { status: 200, headers });
}

async function buildUiState(dd: string, curEnv: RuntimeEnv, boundPort?: number) {
  const cfg = loadSettings(dd);
  const modelKeys = readModelKeys(curEnv.modelKeysFile);
  return {
    port: boundPort ?? curEnv.port,
    config: sanitizeConfigForUi(cfg, modelKeys),
    mcps: {
      search: { tools: 4 },
      image: { tools: 3 },
      geminiApi: { tools: 12 },
      skills: { tools: 3 },
    },
    agy: getAgyStatus(dd),
    geminiApi: getGeminiApiStatus(dd),
    activity: activityLog.recent(50),
  };
}

async function readJsonBody(req: Request): Promise<any> {
  try {
    const raw = await req.text();
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function handleUiApi(req: Request, url: URL, curEnv: RuntimeEnv, boundPort?: number): Promise<Response> {
  const p = url.pathname;
  const dd = curEnv.dataDir;
  const ui = { "Access-Control-Allow-Origin": "*" };

  if (p === "/api/ui/state" && req.method === "GET") {
    return jsonResponse(await buildUiState(dd, curEnv, boundPort), 200, ui);
  }

  if (p === "/api/ui/config" && (req.method === "POST" || req.method === "PUT")) {
    const body = await readJsonBody(req);
    try {
      saveSettings(body, dd);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 400, ui);
    }
    return jsonResponse(await buildUiState(dd, curEnv, boundPort), 200, ui);
  }

  if (p === "/api/ui/agy/install" && req.method === "POST") {
    try {
      const r = await installAgyBinary(dd);
      return jsonResponse({ ok: true, ...r, agy: getAgyStatus(dd) }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 500, ui);
    }
  }

  if (p === "/api/ui/agy/login/start" && req.method === "POST") {
    try {
      const r = await startAgyLogin(dd);
      return jsonResponse(r, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 500, ui);
    }
  }

  if (p === "/api/ui/agy/login/finish" && req.method === "POST") {
    const body = await readJsonBody(req);
    try {
      const status = await finishAgyLogin(String(body.code || ""), dd);
      return jsonResponse({ ok: true, agy: status }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 500, ui);
    }
  }

  if (p === "/api/ui/agy/login/cancel" && req.method === "POST") {
    cancelAgyLogin();
    return jsonResponse({ ok: true }, 200, ui);
  }

  if (p === "/api/ui/agy/logout" && req.method === "POST") {
    logoutAgy(dd);
    return jsonResponse({ ok: true, agy: getAgyStatus(dd) }, 200, ui);
  }

  if (p === "/api/ui/agy/reset-circuit" && req.method === "POST") {
    resetAgyCircuit();
    return jsonResponse({ ok: true, agy: getAgyStatus(dd) }, 200, ui);
  }

  if (p === "/api/ui/gemini-api/install" && req.method === "POST") {
    try {
      const r = await installGeminiApiBinary(dd);
      return jsonResponse({ ok: true, ...r, geminiApi: getGeminiApiStatus(dd) }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 500, ui);
    }
  }

  if (p === "/api/ui/test/search" && req.method === "POST") {
    const body = await readJsonBody(req);
    const query = String(body.query || "").trim();
    if (!query) return jsonResponse({ error: "query is required" }, 400, ui);
    const backend = typeof body.backend === "string" ? body.backend : "auto";
    try {
      const cfg = loadSettings(dd);
      const { outcome, trace } = await unifiedWebSearch(query, backend as any, 6, cfg, dd);
      return jsonResponse({
        ok: true,
        tier: outcome.tier,
        elapsedMs: outcome.elapsedMs,
        answer: outcome.answer.slice(0, 4000),
        sources: outcome.sources.slice(0, 10),
        trace,
      }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 200, ui);
    }
  }

  if (p === "/api/ui/test/fetch" && req.method === "POST") {
    const body = await readJsonBody(req);
    const fetchUrl = String(body.url || "").trim();
    if (!/^https?:\/\//i.test(fetchUrl)) return jsonResponse({ error: "valid url required" }, 400, ui);
    try {
      const cfg = loadSettings(dd);
      const remote = resolveRemoteGateway(undefined, undefined, curEnv.modelKeysFile, curEnv.modelDevice);
      const r = await callMagpieWebSearch("web_fetch", { url: fetchUrl, max_chars: 4000 }, cfg.search.magpie, {
        localUrl: curEnv.magpieLocalUrl,
        remoteBase: remote.base,
        remoteKey: remote.key,
      });
      return jsonResponse({ ok: true, via: r.via, elapsedMs: r.elapsedMs, text: r.text.slice(0, 3000) }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 200, ui);
    }
  }

  if (p === "/api/ui/test/image" && req.method === "POST") {
    const body = await readJsonBody(req);
    const prompt = String(body.prompt || "").trim();
    if (!prompt) return jsonResponse({ error: "prompt is required" }, 400, ui);
    try {
      const started = Date.now();
      const def = createImageServerDef(dd);
      const result = await def.handlers.generate_image({
        prompt,
        ...(typeof body.model === "string" && body.model ? { model: body.model } : {}),
        ...(typeof body.size === "string" && body.size ? { size: body.size } : {}),
      });
      const textBlock = result.content.find((c) => c.type === "text");
      const meta = textBlock && textBlock.type === "text" ? JSON.parse(textBlock.text) : {};
      return jsonResponse({ ok: true, elapsedMs: Date.now() - started, ...meta }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 200, ui);
    }
  }

  if (p === "/api/ui/test/gemini-api" && req.method === "POST") {
    try {
      const def = createGeminiApiServerDef(dd);
      const started = Date.now();
      const result = await def.handlers.models({ action: "list" });
      const textBlock = result.content.find((c) => c.type === "text");
      const out = textBlock && textBlock.type === "text" ? textBlock.text : "";
      const modelCount = (out.match(/gemini/gi) || []).length;
      return jsonResponse({
        ok: true,
        elapsedMs: Date.now() - started,
        modelCount,
        preview: out.slice(0, 1500),
      }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err)) }, 200, ui);
    }
  }

  return jsonResponse({ error: "Not Found" }, 404, ui);
}

// Default module-level app instance for unit tests and direct CLI invocation.
const defaultApp = createToolsApp();
export const PAGE_TOKEN = defaultApp.pageToken;
export const handleRequest = defaultApp.handleRequest;

export async function startToolsServer(opts?: {
  port?: number;
  configDir?: string;
}): Promise<{ port: number; pageToken: string; close: () => Promise<void> }> {
  const requestedPort = opts?.port ?? DEFAULT_PORT;
  const app = createToolsApp({ port: requestedPort, configDir: opts?.configDir });
  const env = app.getEnv();
  fs.mkdirSync(env.dataDir, { recursive: true, mode: 0o700 });
  if (!env.mcpToken) {
    ensureMcpToken(process.env.TOOLS_MCP_TOKEN_FILE || path.join(env.dataDir, "tools-mcp-token"));
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: requestedPort,
    fetch(req, srv) {
      const peer = srv.requestIP(req)?.address;
      return app.handleRequest(req, isLoopbackIp(peer));
    },
  });
  app.boundPort = server.port;
  return {
    port: server.port,
    pageToken: app.pageToken,
    close: async () => {
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  startToolsServer().then((srv) => {
    console.error(`[page-tools] listening on http://127.0.0.1:${srv.port}`);
    const shutdown = () => {
      srv.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }).catch((err) => {
    console.error(`[page-tools] failed to start:`, err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
