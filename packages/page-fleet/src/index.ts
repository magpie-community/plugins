import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import {
  AGENT_NAME_RE,
  DEFAULT_AGENTS,
  DEFAULT_PORT,
  DEVICE_NAME_RE,
  loadConfig,
  parseMcpServers,
  type FleetConfig,
} from "./config.ts";
import {
  getAgentKeys,
  getDevice,
  insertReport,
  listDevices,
  openFleetDb,
  recordPull,
  type DeviceRow,
} from "./db.ts";
import { LedgerPoller } from "./ledger.ts";
import { MagpieAdminClient } from "./magpie-admin.ts";
import { computeDesiredVersion, ModelCatalogService, type DesiredPayload } from "./models.ts";
import { buildOverview, queryReports, queryRequests } from "./overview.ts";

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

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function generateDeviceToken(): { token: string; hash: string; fp: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  const hash = sha256Hex(token);
  return { token, hash, fp: hash.slice(0, 12) };
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

function isSafeAdminRequest(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") return false;
  // A real browser always sends at least one of these for fetch/navigation.
  // The admin API is for local scripts over the Unix socket, never web pages.
  if (req.headers.has("sec-fetch-site") || req.headers.has("sec-fetch-mode")) return false;
  return true;
}

function isJsonContentType(req: Request): boolean {
  return (req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase() === "application/json";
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

export interface FleetApp {
  cfg: FleetConfig;
  db: Database;
  poller: LedgerPoller;
  pageToken: string;
  boundPort?: number;
  handleRequest: (req: Request, isTrustedLocal: boolean, viaAdminSocket?: boolean) => Promise<Response>;
  close: () => void;
}

export function createFleetApp(opts?: {
  port?: number;
  listenLan?: boolean;
  configDir?: string;
  pageToken?: string;
  boundPort?: number;
  magpieLocalUrl?: string;
  magpiePublicUrl?: string;
  fleetPublicUrl?: string;
  mcpServers?: string | string[];
  tlsCertFile?: string;
  tlsKeyFile?: string;
}): FleetApp {
  const cfg = loadConfig({
    port: opts?.port,
    listenLan: opts?.listenLan,
    configDir: opts?.configDir,
    magpieLocalUrl: opts?.magpieLocalUrl,
    magpiePublicUrl: opts?.magpiePublicUrl,
    fleetPublicUrl: opts?.fleetPublicUrl,
    mcpServers: opts?.mcpServers,
    tlsCertFile: opts?.tlsCertFile,
    tlsKeyFile: opts?.tlsKeyFile,
  });
  const db = openFleetDb(cfg.dbPath);
  const magpieAdmin = new MagpieAdminClient(cfg);
  const modelsSvc = new ModelCatalogService(cfg);
  const poller = new LedgerPoller(db, cfg);
  const pageToken = opts?.pageToken || crypto.randomBytes(32).toString("hex");

  function authenticateDevice(req: Request): DeviceRow | null {
    const auth = req.headers.get("authorization") || "";
    if (!auth.startsWith("Bearer ")) return null;
    const token = auth.slice(7).trim();
    if (!token || token.length < 32) return null;
    const candidateHash = sha256Hex(token);
    for (const d of listDevices(db)) {
      if (timingSafeHexEqual(candidateHash, d.token_hash)) return d;
    }
    return null;
  }

  async function handleDesired(device: DeviceRow): Promise<Response> {
    const keys = getAgentKeys(db, device.name);
    const mcpKeys: Record<string, string> = {};
    for (const k of keys) mcpKeys[k.agent] = k.secret;
    const hubUrl = `${cfg.magpiePublicUrl}/mcp/magpie/hub`;
    const models = await modelsSvc.resolveForDevice(device.name, true);
    const generatedAt = new Date().toISOString();
    const version = computeDesiredVersion({
      device: device.name,
      models,
      mcp: { serverName: "magpie", url: hubUrl, keys: mcpKeys },
    });
    recordPull(db, device.name, version, generatedAt);
    const payload: DesiredPayload = {
      version,
      device: device.name,
      generatedAt,
      models,
      mcp: { serverName: "magpie", url: hubUrl, keys: mcpKeys },
    };
    return jsonResponse(payload);
  }

  async function handlePostReport(req: Request, device: DeviceRow): Promise<Response> {
    if (!isJsonContentType(req)) {
      return jsonResponse({ error: "Content-Type must be application/json" }, 415);
    }
    let body: any;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "Body must be a JSON object" }, 400);
    }
    const result = body.result;
    if (!["ok", "partial", "error"].includes(result)) {
      return jsonResponse({ error: "result must be ok, partial, or error" }, 400);
    }
    if (!Array.isArray(body.targets)) {
      return jsonResponse({ error: "targets must be an array" }, 400);
    }
    const id = insertReport(db, {
      device: device.name,
      receivedAt: new Date().toISOString(),
      cliVersion: typeof body.cliVersion === "string" ? body.cliVersion.slice(0, 64) : null,
      version: typeof body.version === "string" ? body.version.slice(0, 128) : null,
      startedAt: typeof body.startedAt === "string" ? body.startedAt.slice(0, 64) : null,
      durationMs: typeof body.durationMs === "number" && Number.isFinite(body.durationMs) ? Math.max(0, Math.floor(body.durationMs)) : null,
      dryRun: Boolean(body.dryRun),
      result,
      error: typeof body.error === "string" ? body.error.slice(0, 1000) : null,
      targets: body.targets.slice(0, 100),
    });
    return jsonResponse({ ok: true, id }, 201);
  }

  async function handleAdminAddDevice(req: Request): Promise<Response> {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!DEVICE_NAME_RE.test(name)) {
      return jsonResponse({ error: "Device name must match ^[a-z][a-z0-9-]{0,31}$" }, 400);
    }
    if (getDevice(db, name)) {
      return jsonResponse({ error: `Device '${name}' already exists` }, 409);
    }
    const rawAgents: unknown[] = Array.isArray(body?.agents) && body.agents.length > 0
      ? body.agents
      : [...DEFAULT_AGENTS];
    const agents: string[] = [];
    for (const a of rawAgents) {
      if (typeof a !== "string" || !AGENT_NAME_RE.test(a.trim())) {
        return jsonResponse({ error: `Invalid agent name: ${String(a)}` }, 400);
      }
      const clean = a.trim();
      if (!agents.includes(clean)) agents.push(clean);
    }

    let deviceMcpServers: string[];
    try {
      if (body?.mcpServers !== undefined) {
        if (!Array.isArray(body.mcpServers) && typeof body.mcpServers !== "string") {
          return jsonResponse({ error: "mcpServers must be an array of Library server names or a comma-separated string" }, 400);
        }
        deviceMcpServers = parseMcpServers(body.mcpServers);
      } else {
        deviceMcpServers = cfg.mcpServers;
      }
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
    }

    const createdMagpieKeys: Array<{ agent: string; id: string; keyName: string; secret: string }> = [];
    try {
      for (const agent of agents) {
        const keyName = `${name}/${agent}`;
        const { id, secret } = await magpieAdmin.createMcpOnlyKey(keyName, deviceMcpServers);
        createdMagpieKeys.push({ agent, id, keyName, secret });
      }
    } catch (err) {
      for (const k of createdMagpieKeys) {
        await magpieAdmin.removeKey(k.id).catch(() => {});
      }
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `Failed to provision magpie keys: ${msg}` }, 502);
    }

    const { hash, fp } = generateDeviceToken();
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      db.query(
        `INSERT INTO devices (name, token_hash, token_fp, agents_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(name, hash, fp, JSON.stringify(agents), now, now);
      const insKey = db.query(
        `INSERT INTO agent_keys (device, agent, magpie_key_id, magpie_key_name, secret, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const k of createdMagpieKeys) {
        insKey.run(name, k.agent, k.id, k.keyName, k.secret, now);
      }
    });
    try {
      tx();
    } catch (err) {
      for (const k of createdMagpieKeys) {
        await magpieAdmin.removeKey(k.id).catch(() => {});
      }
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `Failed to save device: ${msg}` }, 500);
    }

    return jsonResponse({ device: name, agents, tokenFp: fp, keysProvisioned: createdMagpieKeys.length, createdAt: now }, 201);
  }

  function handleAdminListDevices(): Response {
    const devices = listDevices(db).map((d) => {
      let agents: string[] = [];
      try { agents = JSON.parse(d.agents_json); } catch {}
      const keys = getAgentKeys(db, d.name);
      return {
        device: d.name,
        agents,
        tokenFp: d.token_fp,
        keysProvisioned: keys.length,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
        lastPullAt: d.last_pull_at,
        lastPullVersion: d.last_pull_version,
      };
    });
    return jsonResponse({ devices });
  }

  async function handleAdminRevokeDevice(name: string): Promise<Response> {
    const dev = getDevice(db, name);
    if (!dev) return jsonResponse({ error: `Unknown device '${name}'` }, 404);
    const keys = getAgentKeys(db, name);
    const warnings: string[] = [];
    for (const k of keys) {
      try { await magpieAdmin.removeKey(k.magpie_key_id); } catch (err) {
        warnings.push(`${k.magpie_key_name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      db.query("DELETE FROM devices WHERE name = ?").run(name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return jsonResponse({ error: `Failed to revoke device: ${msg}` }, 500);
    }
    return jsonResponse({ device: name, revoked: true, keysRemoved: keys.length, ...(warnings.length ? { warnings } : {}) });
  }

  function handleAdminBundleDevice(name: string): Response {
    const dev = getDevice(db, name);
    if (!dev) return jsonResponse({ error: `Unknown device '${name}'` }, 404);
    const { token, hash, fp } = generateDeviceToken();
    const now = new Date().toISOString();
    db.query("UPDATE devices SET token_hash = ?, token_fp = ?, updated_at = ? WHERE name = ?").run(hash, fp, now, name);
    return jsonResponse({ fleetUrl: cfg.fleetPublicUrl, device: name, token }, 200);
  }

  function serveDashboardStatic(pathname: string): Response {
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
    const filePath = path.resolve(cfg.pageDir, rel);
    if (!filePath.startsWith(path.resolve(cfg.pageDir) + path.sep) || !fs.existsSync(filePath)) {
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

  const app: FleetApp = {
    cfg,
    db,
    poller,
    pageToken,
    boundPort: opts?.boundPort,
    handleRequest: async (req: Request, isTrustedLocal: boolean, viaAdminSocket = false): Promise<Response> => {
      const url = new URL(req.url);
      const p = url.pathname;
      const hostHeader = req.headers.get("host") || url.host;

      // CLI endpoints (/api/v1/*): require device Bearer token (allowed from LAN only when listenLan is enabled).
      if (p.startsWith("/api/v1/")) {
        if (!isTrustedLocal && !cfg.listenLan) {
          return jsonResponse({ error: "Forbidden" }, 403);
        }
        const dev = authenticateDevice(req);
        if (!dev) return jsonResponse({ error: "Unauthorized" }, 401);
        if (p === "/api/v1/desired" && req.method === "GET") return await handleDesired(dev);
        if (p === "/api/v1/reports" && req.method === "POST") return await handlePostReport(req, dev);
        return jsonResponse({ error: "Not Found" }, 404);
      }

      // Admin endpoints are served only by the owner-only Unix socket. The TCP
      // listener deliberately answers 404 so browsers and local processes cannot
      // discover or invoke device management over HTTP.
      if (p.startsWith("/api/admin/")) {
        if (!viaAdminSocket) return jsonResponse({ error: "Not Found" }, 404);
        if (!isSafeAdminRequest(req)) {
          return jsonResponse({ error: "Forbidden (admin API is not available to web pages)" }, 403);
        }
        if (p === "/api/admin/devices" && req.method === "POST" && !isJsonContentType(req)) {
          return jsonResponse({ error: "Content-Type must be application/json" }, 415);
        }
        if (p === "/api/admin/devices" && req.method === "GET") return handleAdminListDevices();
        if (p === "/api/admin/devices" && req.method === "POST") return await handleAdminAddDevice(req);
        const bundleMatch = p.match(/^\/api\/admin\/devices\/([a-z][a-z0-9-]{0,31})\/bundle$/);
        if (bundleMatch && req.method === "POST") return handleAdminBundleDevice(bundleMatch[1]);
        const devMatch = p.match(/^\/api\/admin\/devices\/([a-z][a-z0-9-]{0,31})$/);
        if (devMatch && req.method === "DELETE") return await handleAdminRevokeDevice(devMatch[1]);
        return jsonResponse({ error: "Not Found" }, 404);
      }

      // Every non-CLI, non-admin route requires loopback peer + loopback Host (blocks DNS rebinding).
      if (!isTrustedLocal) {
        return jsonResponse({ error: "Forbidden (loopback only)" }, 403);
      }
      if (!isAllowedLoopbackHost(hostHeader, app.boundPort)) {
        return jsonResponse({ error: "Forbidden host" }, 403);
      }

      if (p === "/healthz" && req.method === "GET") {
        return jsonResponse({ ok: true, time: new Date().toISOString() });
      }

      // Dashboard endpoints: loopback + Host + per-start X-Page-Token.
      if (p.startsWith("/api/ui/")) {
        if (req.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Methods": "GET, OPTIONS",
              "Access-Control-Allow-Headers": "X-Page-Token",
              "Access-Control-Max-Age": "600",
            },
          });
        }
        const supplied = req.headers.get("x-page-token") || "";
        if (!timingSafeEqualStr(supplied, pageToken)) {
          return jsonResponse({ error: "Forbidden (invalid page token)" }, 403);
        }
        const ui = { "Access-Control-Allow-Origin": "*" };
        if (p === "/api/ui/overview" && req.method === "GET") {
          return jsonResponse(await buildOverview(db, cfg, modelsSvc, poller), 200, ui);
        }
        if (p === "/api/ui/reports" && req.method === "GET") {
          const device = url.searchParams.get("device") || "";
          const limit = Number(url.searchParams.get("limit") || "50");
          return jsonResponse(queryReports(db, device, limit), 200, ui);
        }
        if (p === "/api/ui/requests" && req.method === "GET") {
          const device = url.searchParams.get("device") || undefined;
          const agent = url.searchParams.get("agent") || undefined;
          const kind = url.searchParams.get("kind") || undefined;
          const limit = Number(url.searchParams.get("limit") || "100");
          return jsonResponse(queryRequests(db, { device, agent, kind, limit }), 200, ui);
        }
        return jsonResponse({ error: "Not Found" }, 404, ui);
      }

      if (req.method === "GET" && (p === "/" || p === "/index.html" || p === "/app.js" || p === "/style.css" || p === "/icon.svg" || p === "/_magpie/bridge.js")) {
        return serveDashboardStatic(p);
      }

      return jsonResponse({ error: "Not Found" }, 404);
    },
    close: () => {
      poller.stop();
      db.close();
    },
  };

  return app;
}

export async function startFleetServer(opts?: {
  port?: number;
  listenLan?: boolean;
  configDir?: string;
  magpieLocalUrl?: string;
  magpiePublicUrl?: string;
  fleetPublicUrl?: string;
  mcpServers?: string | string[];
  tlsCertFile?: string;
  tlsKeyFile?: string;
}): Promise<{ port: number; pageToken: string; close: () => Promise<void> }> {
  const requestedPort = opts?.port ?? DEFAULT_PORT;
  const app = createFleetApp({
    port: requestedPort,
    listenLan: opts?.listenLan,
    configDir: opts?.configDir,
    magpieLocalUrl: opts?.magpieLocalUrl,
    magpiePublicUrl: opts?.magpiePublicUrl,
    fleetPublicUrl: opts?.fleetPublicUrl,
    mcpServers: opts?.mcpServers,
    tlsCertFile: opts?.tlsCertFile,
    tlsKeyFile: opts?.tlsKeyFile,
  });
  const explicitFleetUrl = opts?.fleetPublicUrl || process.env.FLEET_PUBLIC_URL;
  const explicitMagpiePublicUrl = opts?.magpiePublicUrl || process.env.MAGPIE_PUBLIC_URL;
  const hasTls = Boolean(app.cfg.tlsCertFile && app.cfg.tlsKeyFile);
  const loopbackHost = (host: string) =>
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";

  let tls: { cert: string; key: string } | undefined;
  try {
    if (Boolean(app.cfg.tlsCertFile) !== Boolean(app.cfg.tlsKeyFile)) {
      throw new Error("FLEET_TLS_CERT_FILE and FLEET_TLS_KEY_FILE must be configured together");
    }
    if (app.cfg.listenLan) {
      if (!hasTls) {
        throw new Error("listenLan requires TLS: configure tlsCertFile and tlsKeyFile");
      }
      if (!explicitFleetUrl) {
        throw new Error("listenLan requires an explicit fleetPublicUrl that remote devices can reach");
      }
      if (!explicitMagpiePublicUrl) {
        throw new Error("listenLan requires an explicit non-loopback magpiePublicUrl");
      }
      const fleet = new URL(app.cfg.fleetPublicUrl);
      const magpie = new URL(app.cfg.magpiePublicUrl);
      if (fleet.protocol !== "https:" || loopbackHost(fleet.hostname)) {
        throw new Error("listenLan requires fleetPublicUrl to be a non-loopback https:// URL");
      }
      if (magpie.protocol !== "https:" || loopbackHost(magpie.hostname)) {
        throw new Error("listenLan requires magpiePublicUrl to be a non-loopback https:// URL");
      }
    }
    if (hasTls) {
      tls = {
        cert: fs.readFileSync(app.cfg.tlsCertFile!, "utf8"),
        key: fs.readFileSync(app.cfg.tlsKeyFile!, "utf8"),
      };
    }
  } catch (err) {
    app.close();
    throw err;
  }

  const hostname = app.cfg.listenLan ? "0.0.0.0" : "127.0.0.1";
  const tcpServer = Bun.serve({
    hostname,
    port: requestedPort,
    ...(tls ? { tls } : {}),
    fetch(req, server) {
      const peer = server.requestIP(req)?.address;
      return app.handleRequest(req, isLoopbackIp(peer));
    },
  });
  app.boundPort = tcpServer.port;
  if (!explicitFleetUrl) {
    app.cfg.fleetPublicUrl = `${tls ? "https" : "http"}://127.0.0.1:${tcpServer.port}`;
  }

  let unixServer: ReturnType<typeof Bun.serve> | null = null;
  if (app.cfg.adminSockPath) {
    fs.mkdirSync(path.dirname(app.cfg.adminSockPath), { recursive: true, mode: 0o700 });
    try { fs.chmodSync(path.dirname(app.cfg.adminSockPath), 0o700); } catch {}
    try { fs.unlinkSync(app.cfg.adminSockPath); } catch {}
    unixServer = Bun.serve({
      unix: app.cfg.adminSockPath,
      fetch(req) {
        return app.handleRequest(req, true, true);
      },
    });
    try { fs.chmodSync(app.cfg.adminSockPath, 0o600); } catch {}
  }

  app.poller.start();

  return {
    port: tcpServer.port,
    pageToken: app.pageToken,
    close: async () => {
      app.poller.stop();
      tcpServer.stop(true);
      unixServer?.stop(true);
      if (app.cfg.adminSockPath) {
        try { fs.unlinkSync(app.cfg.adminSockPath); } catch {}
      }
      app.db.close();
    },
  };
}

if (import.meta.main) {
  startFleetServer().then((srv) => {
    console.error(`[page-fleet] listening on port ${srv.port}`);
    const shutdown = () => {
      srv.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }).catch((err) => {
    console.error("[page-fleet] failed to start:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
