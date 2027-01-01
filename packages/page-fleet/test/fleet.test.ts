import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { DEFAULT_AGENTS, loadConfig } from "../src/config.ts";
import { computeDesiredVersion, normalizeMagpieModels } from "../src/models.ts";
import { createFleetApp, startFleetServer } from "../src/index.ts";
import pageFleetPlugin from "../index.mjs";

let tmpDir: string;
let fakeServers: Array<ReturnType<typeof Bun.serve>> = [];

const ENV_KEYS = [
  "FLEET_DATA_DIR",
  "FLEET_DB",
  "FLEET_ADMIN_SOCK",
  "FLEET_PAGE_DIR",
  "FLEET_PORT",
  "FLEET_LISTEN_LAN",
  "FLEET_PUBLIC_URL",
  "FLEET_TLS_CERT_FILE",
  "FLEET_TLS_KEY_FILE",
  "MAGPIE_LOCAL_URL",
  "MAGPIE_PUBLIC_URL",
  "MAGPIE_ADMIN_KEY_FILE",
  "MODEL_KEYS_FILE",
  "LEDGER_POLL_MS",
  "MODEL_CACHE_TTL_MS",
];

// fleet.db syncs every commit (WAL, synchronous=FULL): a test opens it with
// about ten fsyncs, and on a disk busy with other writes one fsync took 300ms
// and more, past bun's 5s (#2287). These tests check what fleet.db holds, not
// whether a disk kept it, so on Linux they write to RAM (/dev/shm, where fsync
// is free).
const scratch = (() => {
  if (process.platform !== "linux") return os.tmpdir();
  try { fs.accessSync("/dev/shm", fs.constants.W_OK); return "/dev/shm"; } catch { return os.tmpdir(); }
})();

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(scratch, "page-fleet-test-"));
  fakeServers = [];
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  for (const server of fakeServers) {
    try { server.stop(true); } catch {}
  }
  fakeServers = [];
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writePrivate(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
}

function adminRequest(pathname: string, init: RequestInit = {}): Request {
  return new Request(`http://127.0.0.1:3431${pathname}`, init);
}

function unixRequest(
  socketPath: string,
  pathname: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: pathname,
        method: init.method || "GET",
        headers: init.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(init.body);
  });
}

async function startFakeMagpie() {
  const libraryTools = [
    { server: "github", tool: "create_issue", hubName: "github__create_issue" },
    { server: "fs", tool: "read", hubName: "fs__read" },
  ];
  const allowedByKey = (key: { mcp: string[] }, entry: { server: string; tool: string }) => {
    // Mirrors magpie's internal/access/mcp.go + internal/gateway/hub_mcp.go:
    // an empty mcp list allows all Library servers; a non-empty list matches
    // exact Library server names ("github") or "<server>/<tool>" entries.
    if (!key.mcp || key.mcp.length === 0) return true;
    return key.mcp.includes(entry.server) || key.mcp.includes(`${entry.server}/${entry.tool}`);
  };
  const keys: Array<{ id: string; name: string; models: string[]; mcp: string[] }> = [
    { id: "user-personal", name: "laptop/personal", models: ["*"], mcp: [] },
  ];
  const calls: Array<{ action: string; body: any }> = [];
  let nextKey = 1;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/mcp/magpie/hub" && req.method === "POST") {
        const auth = req.headers.get("authorization") || "";
        const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        const key = keys.find((k) => `secret-${k.id}` === token);
        if (!key) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const rpc = await req.json() as { id?: unknown; method?: string; params?: any };
        if (rpc.method === "initialize") {
          return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-06-18" } });
        }
        if (rpc.method === "tools/list") {
          const tools = libraryTools
            .filter((t) => allowedByKey(key, t))
            .map((t) => ({ name: t.hubName, description: `${t.server}/${t.tool}` }));
          return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { tools } });
        }
        if (rpc.method === "tools/call") {
          const name = String(rpc.params?.name || "");
          const entry = libraryTools.find((t) => t.hubName === name);
          if (!entry || !allowedByKey(key, entry)) {
            return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: "tool not allowed" } });
          }
          return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: `ok:${name}` }] } });
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: {} });
      }
      if (url.pathname === "/v1/models" && req.method === "GET") {
        return Response.json({
          data: [
            {
              id: "google/models/gemini-test",
              display_name: "Gemini Test",
              context_window: 1000000,
              max_output_tokens: 65536,
              modalities: ["text", "image"],
            },
          ],
        });
      }
      if (url.pathname === "/v1/magpie/usage/requests" && req.method === "GET") {
        return Response.json({ rows: [], next_cursor: "start", has_more: false });
      }
      if (url.pathname === "/v1/magpie/admin/gateway-keys" && req.method === "GET") {
        return Response.json({ keys });
      }
      if (url.pathname === "/v1/magpie/admin/gateway-keys/add-key" && req.method === "POST") {
        const body = await req.json() as { name: string };
        const id = `key-${nextKey++}`;
        const key = { id, name: body.name, models: [], mcp: [] };
        keys.push(key);
        calls.push({ action: "add-key", body });
        return Response.json({ secret: `secret-${id}`, keys });
      }
      if (url.pathname === "/v1/magpie/admin/gateway-keys/models-key" && req.method === "POST") {
        const body = await req.json() as { key: string; models: string[] };
        const key = keys.find((k) => k.id === body.key);
        if (key) key.models = body.models;
        calls.push({ action: "models-key", body });
        return Response.json({ keys });
      }
      if (url.pathname === "/v1/magpie/admin/gateway-keys/mcp-key" && req.method === "POST") {
        const body = await req.json() as { key: string; mcp: string[] };
        const key = keys.find((k) => k.id === body.key);
        if (key) key.mcp = body.mcp;
        calls.push({ action: "mcp-key", body });
        return Response.json({ keys });
      }
      if (url.pathname === "/v1/magpie/admin/gateway-keys/remove-key" && req.method === "POST") {
        const body = await req.json() as { key: string };
        const idx = keys.findIndex((k) => k.id === body.key);
        if (idx >= 0) keys.splice(idx, 1);
        calls.push({ action: "remove-key", body });
        return Response.json({ keys });
      }
      return Response.json({ error: "Not Found" }, { status: 404 });
    },
  });
  fakeServers.push(server);
  return { server, url: `http://127.0.0.1:${server.port}`, keys, calls };
}

function configureFakeMagpie(fake: Awaited<ReturnType<typeof startFakeMagpie>>): string {
  const dataDir = path.join(tmpDir, "plugin-data", "page-fleet");
  writePrivate(path.join(dataDir, "magpie-admin-key"), "admin-key\n");
  writePrivate(
    path.join(dataDir, "model-keys.json"),
    JSON.stringify({ base: fake.url, reader: "reader-key", devices: { laptop: "model-key" } }),
  );
  return dataDir;
}

describe("models normalization and version hashing", () => {
  test("normalizeMagpieModels strips provider/models/ prefix and skips groups", () => {
    const models = normalizeMagpieModels({
      data: [
        { id: "group/default" },
        { id: "google/models/gemini-4-hydrogen", context_window: 1000000, max_output_tokens: 65536, modalities: ["text", "image"], reasoning_levels: ["low", "high"] },
      ],
    });
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe("google/gemini-4-hydrogen");
    expect(models[0].reasoning).toBe(true);
    expect(models[0].input).toContain("image");
  });

  test("computeDesiredVersion is deterministic and order-insensitive", () => {
    const base = {
      device: "laptop",
      models: { available: false },
      mcp: { serverName: "magpie", url: "http://127.0.0.1:3425/mcp/magpie/hub", keys: { pi: "a", claude: "b" } },
    };
    const reordered = {
      device: "laptop",
      models: { available: false },
      mcp: { serverName: "magpie", url: "http://127.0.0.1:3425/mcp/magpie/hub", keys: { claude: "b", pi: "a" } },
    };
    expect(computeDesiredVersion(base)).toBe(computeDesiredVersion(reordered));
  });
});

describe("configuration", () => {
  test("default agents match the nine bundled CLI clients", () => {
    expect(DEFAULT_AGENTS).toHaveLength(9);
    expect(DEFAULT_AGENTS).toContain("zed");
    expect(DEFAULT_AGENTS).toContain("dsh");
  });

  test("magpieLocalUrl is configurable instead of hard-coded", () => {
    const cfg = loadConfig({ configDir: tmpDir, magpieLocalUrl: "http://127.0.0.1:4444/" });
    expect(cfg.magpieLocalUrl).toBe("http://127.0.0.1:4444");
  });
});

describe("fleet access control and security probes", () => {
  test("rejects non-loopback peers and DNS-rebound Host with 403 and no ACAO", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const nonLoop = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", { headers: { "X-Page-Token": app.pageToken } }),
        false,
      );
      expect(nonLoop.status).toBe(403);
      expect(nonLoop.headers.get("Access-Control-Allow-Origin")).toBeNull();

      for (const p of ["/", "/healthz", "/api/ui/overview"]) {
        const rebound = await app.handleRequest(
          new Request(`http://127.0.0.1:3431${p}`, {
            headers: { Host: "evil.example:3431", "X-Page-Token": app.pageToken },
          }),
          true,
        );
        expect(rebound.status).toBe(403);
        expect(rebound.headers.get("Access-Control-Allow-Origin")).toBeNull();
      }

      const tcpAdmin = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/admin/devices", { headers: { Host: "evil.example:3431" } }),
        true,
        false,
      );
      expect(tcpAdmin.status).toBe(404);
      expect(tcpAdmin.headers.get("Access-Control-Allow-Origin")).toBeNull();
    } finally {
      app.close();
    }
  });

  test("rejects /api/ui/* without X-Page-Token (including evil Origin) with 403 and no ACAO", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const r1 = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", { headers: { Origin: "https://evil.example" } }),
        true,
      );
      expect(r1.status).toBe(403);
      expect(r1.headers.get("Access-Control-Allow-Origin")).toBeNull();

      const r2 = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/reports", { headers: { "X-Page-Token": "wrong" } }),
        true,
      );
      expect(r2.status).toBe(403);
      expect(r2.headers.get("Access-Control-Allow-Origin")).toBeNull();
    } finally {
      app.close();
    }
  });

  test("serves index.html with injected page token and no ACAO, then allows sandboxed Origin: null with X-Page-Token", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const htmlRes = await app.handleRequest(new Request("http://127.0.0.1:3431/"), true);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
      expect(htmlRes.headers.get("Access-Control-Allow-Origin")).toBeNull();
      const html = await htmlRes.text();
      expect(html).toContain(`<meta name="magpie-page-token" content="${app.pageToken}">`);

      const ovRes = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/ui/overview", {
          headers: { "X-Page-Token": app.pageToken, Origin: "null" },
        }),
        true,
      );
      expect(ovRes.status).toBe(200);
      expect(ovRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const ov = await ovRes.json() as any;
      expect(ov.devices).toEqual([]);
    } finally {
      app.close();
    }
  });

  test("admin API is socket-only and rejects browser headers and non-JSON mutations", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const tcp = await app.handleRequest(adminRequest("/api/admin/devices"), true, false);
      expect(tcp.status).toBe(404);

      const socket = await app.handleRequest(adminRequest("/api/admin/devices"), true, true);
      expect(socket.status).toBe(200);

      const evilOrigin = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
          body: JSON.stringify({ name: "laptop", agents: ["claude"] }),
        }),
        true,
        true,
      );
      expect(evilOrigin.status).toBe(403);

      const fetchMeta = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
          body: JSON.stringify({ name: "laptop", agents: ["claude"] }),
        }),
        true,
        true,
      );
      expect(fetchMeta.status).toBe(403);

      const textPlain = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({ name: "laptop", agents: ["claude"] }),
        }),
        true,
        true,
      );
      expect(textPlain.status).toBe(415);
    } finally {
      app.close();
    }
  });

  test("data directory and SQLite files are private", async () => {
    const app = createFleetApp({ configDir: tmpDir, port: 3431, boundPort: 3431 });
    try {
      const dir = path.dirname(app.cfg.dbPath);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(app.cfg.dbPath).mode & 0o777).toBe(0o600);
      for (const suffix of ["-wal", "-shm"]) {
        const file = `${app.cfg.dbPath}${suffix}`;
        if (fs.existsSync(file)) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      }
    } finally {
      app.close();
    }
  });
});

describe("admin lifecycle and desired payload", () => {
  test("provisions scoped keys, serves desired secrets, and revokes only recorded key ids", async () => {
    const fake = await startFakeMagpie();
    configureFakeMagpie(fake);
    const app = createFleetApp({
      configDir: tmpDir,
      port: 3431,
      boundPort: 3431,
      listenLan: true,
      magpieLocalUrl: fake.url,
      magpiePublicUrl: "https://magpie.example",
      fleetPublicUrl: "https://fleet.example",
    });
    try {
      const created = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "laptop", agents: ["claude"] }),
        }),
        true,
        true,
      );
      expect(created.status).toBe(201);

      const provisioned = fake.keys.find((k) => k.name === "laptop/claude");
      expect(provisioned).toBeTruthy();

      // Verify provisioned key sees Library tools through /mcp/magpie/hub
      const hubList = await fetch(`${fake.url}/mcp/magpie/hub`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer secret-${provisioned!.id}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(hubList.status).toBe(200);
      const hubTools = ((await hubList.json()) as any).result.tools.map((t: any) => t.name);
      expect(hubTools).toEqual(["github__create_issue", "fs__read"]);

      expect(provisioned!.models).toEqual(["-"]);
      expect(provisioned!.mcp).toEqual([]);
      expect(fake.calls.some((c) => c.action === "models-key" && c.body.models?.[0] === "-")).toBe(true);
      expect(fake.calls.some((c) => c.action === "mcp-key")).toBe(false);

      const bundled = await app.handleRequest(
        adminRequest("/api/admin/devices/laptop/bundle", { method: "POST" }),
        true,
        true,
      );
      expect(bundled.status).toBe(200);
      const bundle = await bundled.json() as any;
      expect(bundle.fleetUrl).toBe("https://fleet.example");
      expect(typeof bundle.token).toBe("string");

      const desiredRes = await app.handleRequest(
        new Request("http://127.0.0.1:3431/api/v1/desired", {
          headers: { Authorization: `Bearer ${bundle.token}` },
        }),
        false,
      );
      expect(desiredRes.status).toBe(200);
      const desired = await desiredRes.json() as any;
      expect(desired.mcp.url).toBe("https://magpie.example/mcp/magpie/hub");
      expect(desired.mcp.keys.claude).toBe(`secret-${provisioned!.id}`);
      expect(desired.models.available).toBe(true);
      expect(desired.models.apiKey).toBe("model-key");

      const revoked = await app.handleRequest(
        adminRequest("/api/admin/devices/laptop", { method: "DELETE" }),
        true,
        true,
      );
      expect(revoked.status).toBe(200);
      const revokeBody = await revoked.json() as any;
      expect(revokeBody.keysRemoved).toBe(1);
      expect(fake.keys.some((k) => k.id === provisioned!.id)).toBe(false);
      expect(fake.keys.some((k) => k.id === "user-personal" && k.name === "laptop/personal")).toBe(true);
    } finally {
      app.close();
    }
  });

  test("optional mcpServers allow-list scopes hub tools to named Library servers and tools", async () => {
    const fake = await startFakeMagpie();
    configureFakeMagpie(fake);
    const app = createFleetApp({
      configDir: tmpDir,
      port: 3431,
      boundPort: 3431,
      magpieLocalUrl: fake.url,
      mcpServers: "github",
    });
    try {
      const addDefault = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "dev-a", agents: ["claude"] }),
        }),
        true,
        true,
      );
      expect(addDefault.status).toBe(201);
      const keyA = fake.keys.find((k) => k.name === "dev-a/claude")!;
      expect(keyA.models).toEqual(["-"]);
      expect(keyA.mcp).toEqual(["github"]);

      const listA = await (
        await fetch(`${fake.url}/mcp/magpie/hub`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer secret-${keyA.id}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        })
      ).json() as any;
      expect(listA.result.tools.map((t: any) => t.name)).toEqual(["github__create_issue"]);

      const deniedCall = await (
        await fetch(`${fake.url}/mcp/magpie/hub`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer secret-${keyA.id}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "fs__read" } }),
        })
      ).json() as any;
      expect(deniedCall.error).toBeTruthy();

      // Per-device override can narrow to a single server/tool entry
      const addOverride = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "dev-b", agents: ["claude"], mcpServers: ["fs/read"] }),
        }),
        true,
        true,
      );
      expect(addOverride.status).toBe(201);
      const keyB = fake.keys.find((k) => k.name === "dev-b/claude")!;
      const listB = await (
        await fetch(`${fake.url}/mcp/magpie/hub`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer secret-${keyB.id}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        })
      ).json() as any;
      expect(listB.result.tools.map((t: any) => t.name)).toEqual(["fs__read"]);

      // Invalid allow-list entry is rejected
      const bad = await app.handleRequest(
        adminRequest("/api/admin/devices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "dev-c", agents: ["claude"], mcpServers: ["bad server name"] }),
        }),
        true,
        true,
      );
      expect(bad.status).toBe(400);
    } finally {
      app.close();
    }
  });
});

describe("server lifecycle", () => {
  test("plugin server() uses the bound ephemeral port in bundles and keeps admin off TCP", async () => {
    const fake = await startFakeMagpie();
    const dataDir = configureFakeMagpie(fake);
    const handle = await pageFleetPlugin.server(
      { directory: tmpDir },
      { port: 0, listenLan: false, magpieLocalUrl: fake.url },
    );
    try {
      expect(handle.ok).toBe(true);
      expect(handle.port).toBeGreaterThan(0);

      const htmlRes = await fetch(`http://127.0.0.1:${handle.port}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
      expect(htmlRes.headers.get("content-security-policy")).toEndWith(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`);
      const html = await htmlRes.text();
      const m = html.match(/name="magpie-page-token"\s+content="([0-9a-f]{64})"/);
      expect(m).toBeTruthy();
      const tok = m![1];

      const unauth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/overview`);
      expect(unauth.status).toBe(403);
      expect(unauth.headers.get("access-control-allow-origin")).toBeNull();

      const auth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/overview`, {
        headers: { "X-Page-Token": tok, Origin: "null" },
      });
      expect(auth.status).toBe(200);
      expect(auth.headers.get("access-control-allow-origin")).toBe("*");
      const body = await auth.json() as any;
      expect(Array.isArray(body.devices)).toBe(true);

      const tcpAdmin = await fetch(`http://127.0.0.1:${handle.port}/api/admin/devices`);
      expect(tcpAdmin.status).toBe(404);

      const socketPath = path.join(dataDir, "admin.sock");
      expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
      const socketList = await unixRequest(socketPath, "/api/admin/devices");
      expect(socketList.status).toBe(200);

      const socketCreate = await unixRequest(socketPath, "/api/admin/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "laptop", agents: ["claude"] }),
      });
      expect(socketCreate.status).toBe(201);

      const socketBundle = await unixRequest(socketPath, "/api/admin/devices/laptop/bundle", {
        method: "POST",
      });
      expect(socketBundle.status).toBe(200);
      const bundle = JSON.parse(socketBundle.body);
      expect(bundle.fleetUrl).toBe(`http://127.0.0.1:${handle.port}`);
    } finally {
      await handle.close();
    }
  });

  test("LAN mode refuses plain HTTP and missing reachable URLs", async () => {
    await expect(startFleetServer({ configDir: tmpDir, port: 0, listenLan: true })).rejects.toThrow(/requires TLS/);
    await expect(
      startFleetServer({
        configDir: tmpDir,
        port: 0,
        listenLan: true,
        tlsCertFile: "cert.pem",
        tlsKeyFile: "key.pem",
        magpiePublicUrl: "https://magpie.example",
      }),
    ).rejects.toThrow(/fleetPublicUrl/);
    await expect(
      startFleetServer({
        configDir: tmpDir,
        port: 0,
        listenLan: true,
        tlsCertFile: "cert.pem",
        tlsKeyFile: "key.pem",
        fleetPublicUrl: "https://fleet.example",
        magpiePublicUrl: "http://127.0.0.1:3425",
      }),
    ).rejects.toThrow(/magpiePublicUrl/);
  });
});
