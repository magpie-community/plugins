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
import { createGeminiApiServerDef, getGeminiApiStatus, installGeminiApiBinary } from "./gemini-api/index.ts";
import { createImageServerDef, fetchImageModels } from "./image/index.ts";
import { ActivityLog, McpHttpHandler } from "./mcp-http.ts";
import { serveFile } from "./media-store.ts";
import { createSearchServerDef, unifiedWebSearch } from "./search/index.ts";
import { callMagpieWebSearch } from "./search/tier4-magpie.ts";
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
  magpieLocalUrl?: string;
  publicUrl?: string;
  geminiApiPath?: string;
}): ToolsServiceContext {
  const pageToken = opts?.pageToken || crypto.randomBytes(32).toString("hex");

  const ctx: ToolsServiceContext = {
    pageToken,
    boundPort: opts?.boundPort,
    getEnv: () =>
      loadRuntimeEnv({
        port: ctx.boundPort ?? opts?.port,
        configDir: opts?.configDir,
        magpieLocalUrl: opts?.magpieLocalUrl,
        publicUrl: opts?.publicUrl,
        geminiApiPath: opts?.geminiApiPath,
      }),
    handleRequest: async () => new Response("Not Ready", { status: 503 }),
  };

  const getEnv = () => ctx.getEnv();
  const activity = new ActivityLog(getEnv);
  const searchHandler = new McpHttpHandler(createSearchServerDef(getEnv), activity, getEnv);
  const skillsCatalog = new SkillCatalog(() => getEnv().skillsDir);
  const skillsHandler = new McpHttpHandler(createSkillsServerDef(skillsCatalog), activity, getEnv);
  const imageHandler = new McpHttpHandler(createImageServerDef(getEnv), activity, getEnv);
  const geminiHandler = new McpHttpHandler(createGeminiApiServerDef(getEnv), activity, getEnv);

  ctx.handleRequest = async (req: Request, isTrustedLocal: boolean): Promise<Response> => {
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
    if (p === "/mcp/search" || p === "/mcp/skills" || p === "/mcp/image" || p === "/mcp/gemini-api") {
      if (!isTrustedLocal) return jsonResponse({ error: "Forbidden (loopback only)" }, 403);
      if (req.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);
      const token = curEnv.mcpToken;
      const auth = req.headers.get("authorization") || "";
      if (!token || !auth.startsWith("Bearer ") || !timingSafeTokenEqual(auth.slice(7).trim(), token)) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (p === "/mcp/search") return searchHandler.handleHttp(req);
      if (p === "/mcp/skills") return skillsHandler.handleHttp(req);
      if (p === "/mcp/image") return imageHandler.handleHttp(req);
      return geminiHandler.handleHttp(req);
    }

    // Signed media files: Host check already applied above; signature/expiry
    // enforced inside serveFile.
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
      return handleUiApi(req, url, curEnv, skillsCatalog, activity, ctx.boundPort);
    }

    // Static Control Panel UI on loopback (no ACAO; injects per-start pageToken into index.html).
    if (
      req.method === "GET" &&
      (p === "/" || p === "/index.html" || p === "/app.js" || p === "/style.css" || p === "/icon.svg" || p === "/_magpie/bridge.js")
    ) {
      if (!isTrustedLocal) return new Response("Forbidden", { status: 403 });
      return serveStatic(p, curEnv.pageDir, pageToken);
    }

    return jsonResponse({ error: "Not Found" }, 404);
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
    // only magpie's window may frame it: the page carries the token, and a
    // website could lay it over its own and have its buttons clicked
    headers["Content-Security-Policy"] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; " +
      `frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`;
    return new Response(html, { status: 200, headers });
  }
  return new Response(fs.readFileSync(filePath), { status: 200, headers });
}

async function buildUiState(
  curEnv: RuntimeEnv,
  skillsCatalog: SkillCatalog,
  activity: ActivityLog,
  boundPort?: number,
) {
  const cfg = loadSettings(curEnv.dataDir);
  const modelKeys = readModelKeys(curEnv.modelKeysFile);
  const skillsList = skillsCatalog.listWithMeta();
  const geminiStatus = await getGeminiApiStatus(curEnv).catch(() => null);
  return {
    port: boundPort ?? curEnv.port,
    publicUrl: curEnv.publicUrl,
    config: sanitizeConfigForUi(cfg, modelKeys, curEnv.modelDevice, Boolean(curEnv.configDir)),
    mcps: {
      search: { tools: 4 },
      skills: { tools: 3 },
      image: { tools: 3 },
      "gemini-api": { tools: Object.values(cfg.geminiApi.tools).filter(Boolean).length },
    },
    geminiApi: geminiStatus,
    skills: {
      dir: curEnv.skillsDir,
      count: skillsList.length,
      generation: skillsCatalog.generation?.id ?? null,
      errors: skillsCatalog.errors.length,
      items: skillsList.map((m) => ({
        server: m.server,
        name: m.skill,
        description: typeof m.entry.frontmatter.description === "string" ? m.entry.frontmatter.description : "",
        files: Math.max(0, m.entry.resources.length - 1),
      })),
    },
    activity: activity.recent(50),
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

async function handleUiApi(
  req: Request,
  url: URL,
  curEnv: RuntimeEnv,
  skillsCatalog: SkillCatalog,
  activity: ActivityLog,
  boundPort?: number,
): Promise<Response> {
  const p = url.pathname;
  const dd = curEnv.dataDir;
  const ui = { "Access-Control-Allow-Origin": "*" };

  if (p === "/api/ui/state" && req.method === "GET") {
    return jsonResponse(await buildUiState(curEnv, skillsCatalog, activity, boundPort), 200, ui);
  }

  if (p === "/api/ui/config" && (req.method === "POST" || req.method === "PUT")) {
    const body = await readJsonBody(req);
    try {
      saveSettings(body, dd);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err), [], curEnv) }, 400, ui);
    }
    return jsonResponse(await buildUiState(curEnv, skillsCatalog, activity, boundPort), 200, ui);
  }

  if (p === "/api/ui/image/models" && req.method === "GET") {
    try {
      const cfg = loadSettings(dd);
      const models = await fetchImageModels(curEnv, cfg, { force: url.searchParams.get("refresh") === "1" });
      return jsonResponse({ ok: true, models, defaultModel: cfg.image.defaultModel }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err), [], curEnv) }, 200, ui);
    }
  }

  if (p === "/api/ui/gemini-api/install" && req.method === "POST") {
    try {
      const result = await installGeminiApiBinary(curEnv);
      return jsonResponse({ ok: true, ...result }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err), [], curEnv) }, 200, ui);
    }
  }

  if (p === "/api/ui/test/search" && req.method === "POST") {
    const body = await readJsonBody(req);
    const query = String(body.query || "").trim();
    if (!query) return jsonResponse({ error: "query is required" }, 400, ui);
    const backend = typeof body.backend === "string" ? body.backend : "auto";
    if (!["auto", "codex", "perplexity", "magpie"].includes(backend)) {
      return jsonResponse({ error: "backend must be auto, codex, perplexity, or magpie" }, 400, ui);
    }
    try {
      const cfg = loadSettings(dd);
      const { outcome, trace } = await unifiedWebSearch(query, backend as any, 6, cfg, curEnv);
      return jsonResponse({
        ok: true,
        tier: outcome.tier,
        elapsedMs: outcome.elapsedMs,
        answer: outcome.answer.slice(0, 4000),
        sources: outcome.sources.slice(0, 10),
        trace,
      }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err), [], curEnv) }, 200, ui);
    }
  }

  if (p === "/api/ui/test/fetch" && req.method === "POST") {
    const body = await readJsonBody(req);
    const fetchUrl = String(body.url || "").trim();
    let parsed: URL;
    try {
      parsed = new URL(fetchUrl);
    } catch {
      return jsonResponse({ error: "valid http(s) url required" }, 400, ui);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return jsonResponse({ error: "valid http(s) url required" }, 400, ui);
    }
    try {
      const cfg = loadSettings(dd);
      const remote = resolveRemoteGateway(
        cfg.search.codex.baseUrl || undefined,
        cfg.search.codex.apiKey || undefined,
        curEnv.modelKeysFile,
        curEnv.modelDevice,
      );
      const r = await callMagpieWebSearch("web_fetch", { url: parsed.toString(), max_chars: 4000 }, cfg.search.magpie, {
        localUrl: curEnv.magpieLocalUrl,
        remoteBase: remote.base,
        remoteKey: remote.key,
      });
      return jsonResponse({ ok: true, via: r.via, elapsedMs: r.elapsedMs, text: r.text.slice(0, 3000) }, 200, ui);
    } catch (err) {
      return jsonResponse({ error: scrubSecrets(err instanceof Error ? err.message : String(err), [], curEnv) }, 200, ui);
    }
  }

  return jsonResponse({ error: "Not Found" }, 404, ui);
}

export async function startToolsServer(opts?: {
  port?: number;
  configDir?: string;
  magpieLocalUrl?: string;
  publicUrl?: string;
  geminiApiPath?: string;
}): Promise<{ port: number; pageToken: string; close: () => Promise<void> }> {
  const requestedPort = opts?.port ?? DEFAULT_PORT;
  const app = createToolsApp({
    port: requestedPort,
    configDir: opts?.configDir,
    magpieLocalUrl: opts?.magpieLocalUrl,
    publicUrl: opts?.publicUrl,
    geminiApiPath: opts?.geminiApiPath,
  });
  const env = app.getEnv();
  fs.mkdirSync(env.dataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(env.dataDir, 0o700);
  } catch {}
  if (!env.mcpToken) {
    const tokenFile = opts?.configDir
      ? path.join(env.dataDir, "tools-mcp-token")
      : (process.env.TOOLS_MCP_TOKEN_FILE || path.join(env.dataDir, "tools-mcp-token"));
    ensureMcpToken(tokenFile);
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
