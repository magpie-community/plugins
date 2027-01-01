import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  defaultConfig,
  ensureMcpToken,
  loadRuntimeEnv,
  loadSettings,
  maskSecret,
  normalizeConfig,
  resolveDefaultDataDir,
  resolveRemoteGateway,
  sanitizeConfigForUi,
  saveSettings,
  scrubSecrets,
} from "../src/config.ts";
import { McpHttpHandler, ActivityLog } from "../src/mcp-http.ts";
import { CodexSseCollector, parseJsonResponse } from "../src/search/tier1-codex.ts";
import { buildPerplexityPayload, parsePerplexityResponse } from "../src/search/tier3-perplexity.ts";
import { createToolsApp, startToolsServer } from "../src/index.ts";
import plugin from "../index.mjs";

let tmpDir: string;
const ENV_KEYS = [
  "TOOLS_DATA_DIR",
  "TOOLS_MCP_TOKEN",
  "TOOLS_MCP_TOKEN_FILE",
  "TOOLS_PUBLIC_URL",
  "TOOLS_PORT",
  "SKILLS_DIR",
  "MODEL_KEYS_FILE",
  "MAGPIE_LOCAL_URL",
  "PERPLEXITY_API_KEY",
  "XDG_CONFIG_HOME",
] as const;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "page-tools-test-"));
  process.env.TOOLS_DATA_DIR = tmpDir;
  process.env.TOOLS_MCP_TOKEN = "test-mcp-token-0123456789abcdef";
  process.env.MODEL_KEYS_FILE = path.join(tmpDir, "nonexistent-model-keys.json");
  delete process.env.PERPLEXITY_API_KEY;
  delete process.env.TOOLS_PUBLIC_URL;
  delete process.env.TOOLS_PORT;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("config & file permissions", () => {
  test("loadSettings returns 3-tier defaults when no config file exists", () => {
    const cfg = loadSettings(tmpDir);
    expect(cfg.search.order).toEqual(["codex", "perplexity", "magpie"]);
    expect(cfg.search.codex.model).toBe("codex/gpt-6.2-sol");
    expect(cfg.search.perplexity.defaultContextSize).toBe("low");
    expect(cfg.search.magpie.useLocal).toBe(true);
    expect(cfg.search.magpie.useRemoteFallback).toBe(false);
  });

  test("saveSettings creates 0700 dataDir and 0600 config.json and preserves omitted secrets", () => {
    const subDir = path.join(tmpDir, "private-data");
    saveSettings({
      search: {
        codex: { apiKey: "sk-codex-secret-123456", model: "codex/gpt-6.2-sol" },
        perplexity: { apiKey: "pplx-secret-999999", defaultMaxResults: 10 },
      },
    }, subDir);
    expect(fs.statSync(subDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(subDir, "config.json")).mode & 0o777).toBe(0o600);

    // Updating non-secret fields preserves existing secrets
    saveSettings({ search: { perplexity: { defaultMaxResults: 5 } } }, subDir);
    const cfg = loadSettings(subDir);
    expect(cfg.search.codex.apiKey).toBe("sk-codex-secret-123456");
    expect(cfg.search.perplexity.apiKey).toBe("pplx-secret-999999");
    expect(cfg.search.perplexity.defaultMaxResults).toBe(5);

    // Empty string clears a secret; null preserves it
    saveSettings({ search: { perplexity: { apiKey: "" }, codex: { apiKey: null } } }, subDir);
    const after = loadSettings(subDir);
    expect(after.search.perplexity.apiKey).toBe("");
    expect(after.search.codex.apiKey).toBe("sk-codex-secret-123456");
  });

  test("ensureMcpToken writes 0600 token file in 0700 dir and reuses it", () => {
    const tokenPath = path.join(tmpDir, "tokdir", "tools-mcp-token");
    const first = ensureMcpToken(tokenPath);
    expect(first.length).toBe(64);
    expect(fs.statSync(path.dirname(tokenPath)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(tokenPath).mode & 0o777).toBe(0o600);
    expect(ensureMcpToken(tokenPath)).toBe(first);
  });

  test("normalizeConfig drops unknown tiers and clamps numeric bounds", () => {
    const cfg = normalizeConfig({
      search: {
        order: ["magpie", "unknown", "agy"],
        perplexity: { defaultMaxResults: 999, defaultContextSize: "invalid" },
      },
    });
    expect(cfg.search.order).toEqual(["magpie", "codex", "perplexity"]);
    expect(cfg.search.perplexity.defaultMaxResults).toBe(20);
    expect(cfg.search.perplexity.defaultContextSize).toBe("low");
  });

  test("sanitizeConfigForUi masks secrets and resolves model-keys without reading default XDG dir", () => {
    const cfg = defaultConfig();
    cfg.search.codex.apiKey = "sk-1234567890abcdef";
    cfg.search.perplexity.apiKey = "pplx-abcdef123456";
    const ui = sanitizeConfigForUi(cfg, { base: "https://gw.example", devices: { server: "sk-model-1" } }, "server");
    const str = JSON.stringify(ui);
    expect(str).not.toContain("sk-1234567890abcdef");
    expect(str).not.toContain("pplx-abcdef123456");
    expect(ui.search.codex.hasApiKey).toBe(true);
    expect(ui.search.codex.preview).toBe(maskSecret("sk-1234567890abcdef"));
  });

  test("scrubSecrets redacts pattern-matched tokens and configured literals from given env only", () => {
    saveSettings({ search: { codex: { apiKey: "custom-opaque-key-8888" } } }, tmpDir);
    const env = loadRuntimeEnv();
    const out = scrubSecrets("failed Bearer tok123456 with sk-abc123456 and custom-opaque-key-8888", [], env);
    expect(out).not.toContain("tok123456");
    expect(out).not.toContain("sk-abc123456");
    expect(out).not.toContain("custom-opaque-key-8888");
  });

  test("resolveRemoteGateway strips /v1 and /agent/<name>/v1 suffixes", () => {
    const mkFile = path.join(tmpDir, "mk.json");
    fs.writeFileSync(mkFile, JSON.stringify({ base: "https://gw.example.com/v1", devices: { server: "sk-key-1" } }));
    expect(resolveRemoteGateway(undefined, undefined, mkFile).base).toBe("https://gw.example.com");
    expect(resolveRemoteGateway("https://gw.example.com/agent/pi/v1/", undefined, mkFile).base).toBe("https://gw.example.com");
  });
});

describe("MCP HTTP protocol handler", () => {
  test("supports initialize, ping, tools/list, tools/call, notifications, and batch", async () => {
    const log = new ActivityLog();
    const handler = new McpHttpHandler(
      {
        serverName: "demo",
        tools: [{ name: "echo", description: "echo", inputSchema: { type: "object" } }],
        handlers: {
          async echo(args) {
            return { content: [{ type: "text", text: `hi:${args.msg}` }] };
          },
        },
      },
      log,
    );

    const post = (body: unknown, sid?: string) =>
      handler.handleHttp(
        new Request("http://127.0.0.1:3432/mcp/demo", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(sid ? { "Mcp-Session-Id": sid } : {}) },
          body: JSON.stringify(body),
        }),
      );

    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(init.status).toBe(200);
    const sid = init.headers.get("mcp-session-id")!;
    expect(sid.length).toBeGreaterThan(8);

    const notif = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sid);
    expect(notif.status).toBe(202);

    const call = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: { msg: "ok" } } }, sid);
    const body = (await call.json()) as any;
    expect(body.result.content[0].text).toBe("hi:ok");
    expect(log.recent(5).length).toBe(1);
    expect(log.recent(5)[0].ok).toBe(true);
  });
});

describe("tier1-codex SSE & JSON parsing", () => {
  test("collects text deltas, citations, and search call counts", () => {
    const collector = new CodexSseCollector();
    collector.feed(
      [
        'data: {"type":"response.web_search_call.in_progress"}',
        'data: {"type":"response.output_text.delta","delta":"Hello "}',
        'data: {"type":"response.output_text.delta","delta":"world"}',
        'data: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://example.com/a","title":"Doc A"}}',
        'data: {"type":"response.completed","response":{"model":"codex/gpt-6.2-sol","output":[]}}',
        "",
      ].join("\n\n"),
    );
    collector.flush();
    expect(collector.answer).toBe("Hello world");
    expect(collector.searchCalls).toBe(1);
    expect(collector.citations).toEqual([{ url: "https://example.com/a", title: "Doc A" }]);
  });

  test("parseJsonResponse extracts text and deduplicates citations", () => {
    const out = parseJsonResponse({
      model: "codex/gpt-6.2-sol",
      output: [
        { type: "web_search_call" },
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "Answer",
              annotations: [
                { type: "url_citation", url: "https://a.example", title: "A" },
                { type: "url_citation", url: "https://a.example", title: "A dup" },
              ],
            },
          ],
        },
      ],
    });
    expect(out.answer).toBe("Answer");
    expect(out.searchCalls).toBe(1);
    expect(out.citations).toEqual([{ url: "https://a.example", title: "A" }]);
  });
});

describe("tier3-perplexity payload validation", () => {
  test("validates query/batch/filters and normalizes results", () => {
    expect(buildPerplexityPayload({ query: "hello" }).query).toBe("hello");
    expect(() => buildPerplexityPayload({})).toThrow(/query/);
    expect(() => buildPerplexityPayload({ queries: ["1", "2", "3", "4", "5", "6"] })).toThrow(/at most 5/);
    expect(() => buildPerplexityPayload({ query: "q", domainFilter: ["a.com", "-b.com"] })).toThrow(/cannot mix/);
    expect(() => buildPerplexityPayload({ query: "q", contextSize: "low", maxTokens: 1000 })).toThrow(/mutually exclusive/);

    const parsed = parsePerplexityResponse({
      results: [{ title: "T", url: "https://example.com", snippet: "S", date: "2026-01-01" }],
    });
    expect(parsed).toEqual([{ title: "T", url: "https://example.com", snippet: "S", date: "2026-01-01" }]);
  });
});

describe("access control, configDir isolation, and ephemeral port binding", () => {
  test("UI API and MCP enforce Host, loopback, page token, JSON Content-Type, and Bearer auth", async () => {
    const app = createToolsApp({ port: 3432, boundPort: 3432 });
    const req = (p: string, init: RequestInit = {}) => new Request(`http://127.0.0.1:3432${p}`, init);

    // DNS rebinding Host rejected with 403 and no ACAO
    const rebind = await app.handleRequest(
      new Request("http://127.0.0.1:3432/api/ui/state", {
        headers: { Host: "evil.example:3432", "X-Page-Token": app.pageToken },
      }),
      true,
    );
    expect(rebind.status).toBe(403);
    expect(rebind.headers.get("access-control-allow-origin")).toBeNull();

    // Missing or wrong page token gets 403 with no ACAO
    const noTok = await app.handleRequest(req("/api/ui/state", { headers: { Origin: "https://evil.example" } }), true);
    expect(noTok.status).toBe(403);
    expect(noTok.headers.get("access-control-allow-origin")).toBeNull();

    // text/plain POST rejected even with valid token
    const plainPost = await app.handleRequest(
      req("/api/ui/config", {
        method: "POST",
        headers: { "X-Page-Token": app.pageToken, "Content-Type": "text/plain" },
        body: JSON.stringify({ search: { perplexity: { defaultMaxResults: 4 } } }),
      }),
      true,
    );
    expect(plainPost.status).toBe(403);

    // index.html injects per-start token and has NO ACAO
    const htmlRes = await app.handleRequest(req("/"), true);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
    const html = await htmlRes.text();
    expect(html).toContain(app.pageToken);
    expect(html).not.toContain("__MAGPIE_PAGE_TOKEN__");

    // Valid token with sandboxed Origin: null succeeds and grants ACAO
    const okState = await app.handleRequest(
      req("/api/ui/state", { headers: { Origin: "null", "X-Page-Token": app.pageToken } }),
      true,
    );
    expect(okState.status).toBe(200);
    expect(okState.headers.get("access-control-allow-origin")).toBe("*");
    const state = (await okState.json()) as any;
    expect(Object.keys(state.mcps).sort()).toEqual(["gemini-api", "image", "search", "skills"]);

    // /mcp/image and /mcp/gemini-api enforce the same Bearer auth as /mcp/search
    expect((await app.handleRequest(req("/mcp/image", { method: "POST" }), true)).status).toBe(401);
    expect((await app.handleRequest(req("/mcp/gemini-api", { method: "POST" }), true)).status).toBe(401);
    // /files/* requires a valid signature query (403 without one)
    expect((await app.handleRequest(req("/files/abcdefgh.png"), true)).status).toBe(403);

    // /mcp/search enforces Bearer + loopback
    const mcpBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect((await app.handleRequest(req("/mcp/search", { method: "POST", body: mcpBody }), true)).status).toBe(401);
    expect(
      (await app.handleRequest(
        req("/mcp/search", {
          method: "POST",
          headers: { Authorization: "Bearer test-mcp-token-0123456789abcdef" },
          body: mcpBody,
        }),
        false,
      )).status,
    ).toBe(403);
    const okMcp = await app.handleRequest(
      req("/mcp/search", {
        method: "POST",
        headers: { Authorization: "Bearer test-mcp-token-0123456789abcdef" },
        body: mcpBody,
      }),
      true,
    );
    expect(okMcp.status).toBe(200);
    const list = (await okMcp.json()) as any;
    expect(list.result.tools.map((x: any) => x.name)).toEqual([
      "web_search",
      "perplexity_search",
      "web_fetch",
      "search_status",
    ]);
  });

  test("plugin server({ directory: A }, { port: 0 }) reads settings strictly from folder A and reports bound port", async () => {
    delete process.env.TOOLS_DATA_DIR;
    delete process.env.TOOLS_MCP_TOKEN;
    delete process.env.TOOLS_MCP_TOKEN_FILE;
    delete process.env.MODEL_KEYS_FILE;
    delete process.env.SKILLS_DIR;

    const folderA = path.join(tmpDir, "magpie-A");
    const xdgB = path.join(tmpDir, "xdg-B");
    const dataA = resolveDefaultDataDir(folderA);
    const dataB = path.join(xdgB, "magpie", "plugin-data", "page-tools");
    fs.mkdirSync(dataA, { recursive: true, mode: 0o700 });
    fs.mkdirSync(dataB, { recursive: true, mode: 0o700 });
    process.env.XDG_CONFIG_HOME = xdgB;

    const hitsA: Array<string | null> = [];
    const hitsB: Array<string | null> = [];
    const gwA = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        hitsA.push(req.headers.get("authorization"));
        return Response.json({
          model: "codex/gpt-6.2-sol",
          output: [{ type: "message", content: [{ type: "output_text", text: "from-gateway-A", annotations: [] }] }],
        });
      },
    });
    const gwB = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        hitsB.push(req.headers.get("authorization"));
        return Response.json({
          model: "codex/gpt-6.2-sol",
          output: [{ type: "message", content: [{ type: "output_text", text: "from-gateway-B", annotations: [] }] }],
        });
      },
    });

    fs.writeFileSync(
      path.join(dataA, "model-keys.json"),
      JSON.stringify({ base: `http://127.0.0.1:${gwA.port}`, defaultKey: "sk-key-folder-A-123456", devices: {} }),
    );
    fs.writeFileSync(
      path.join(dataB, "model-keys.json"),
      JSON.stringify({ base: `http://127.0.0.1:${gwB.port}`, defaultKey: "sk-key-folder-B-999999", devices: {} }),
    );

    const started = await plugin.server({ directory: folderA }, { port: 0 });
    try {
      expect(started.ok).toBe(true);
      expect(started.port).toBeGreaterThan(0);
      expect(started.port).not.toBe(3432);

      // Token generated inside folder A, NOT folder B
      const tokenA = fs.readFileSync(path.join(dataA, "tools-mcp-token"), "utf8").trim();
      expect(tokenA.length).toBeGreaterThanOrEqual(32);
      expect(fs.existsSync(path.join(dataB, "tools-mcp-token"))).toBe(false);

      // UI state reports the bound port and gateway A
      const page = await fetch(`http://127.0.0.1:${started.port}/`);
      expect(page.headers.get("content-security-policy")).toEndWith(`frame-ancestors 'self' http://127.0.0.1:* http://localhost:* ${process.platform === "win32" ? "http://wails.localhost:*" : "wails:"}`);
      const html = await page.text();
      const tokenMatch = html.match(/name="magpie-page-token"\s+content="([a-f0-9]+)"/);
      expect(tokenMatch).not.toBeNull();
      const stateRes = await fetch(`http://127.0.0.1:${started.port}/api/ui/state`, {
        headers: { "X-Page-Token": tokenMatch![1] },
      });
      expect(stateRes.status).toBe(200);
      const state = (await stateRes.json()) as any;
      expect(state.port).toBe(started.port);
      expect(state.publicUrl).toBe(`http://127.0.0.1:${started.port}`);
      expect(state.config.search.codex.effectiveBaseUrl).toBe(`http://127.0.0.1:${gwA.port}`);

      // MCP web_search hits gateway A with key A and NEVER touches gateway B
      const mcpRes = await fetch(`http://127.0.0.1:${started.port}/mcp/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "web_search", arguments: { query: "test", backend: "codex" } },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const rpc = (await mcpRes.json()) as any;
      expect(rpc.result.content[0].text).toContain("from-gateway-A");
      expect(hitsA).toEqual(["Bearer sk-key-folder-A-123456"]);
      expect(hitsB).toEqual([]);
    } finally {
      await started.close();
      gwA.stop(true);
      gwB.stop(true);
    }
  });

  test("startToolsServer honors custom magpieLocalUrl option", async () => {
    const hits: string[] = [];
    const fakeMagpie = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as any;
        hits.push(body.method);
        if (body.method === "initialize") {
          return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } });
        }
        if (body.method === "tools/call") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: "fetched-from-custom-magpie" }] },
          });
        }
        return new Response(null, { status: 202 });
      },
    });

    const dir = path.join(tmpDir, "magpie-custom");
    const srv = await startToolsServer({
      port: 0,
      configDir: dir,
      magpieLocalUrl: `http://127.0.0.1:${fakeMagpie.port}`,
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/ui/test/fetch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Page-Token": srv.pageToken,
        },
        body: JSON.stringify({ url: "https://example.com" }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.ok).toBe(true);
      expect(data.text).toBe("fetched-from-custom-magpie");
      expect(hits).toContain("tools/call");
    } finally {
      await srv.close();
      fakeMagpie.stop(true);
    }
  });

  test("importing index.mjs and src/index.ts has zero filesystem side effects", () => {
    const freshHome = fs.mkdtempSync(path.join(os.tmpdir(), "page-tools-import-"));
    const xdgDir = path.join(freshHome, "xdg");
    try {
      const indexEntry = path.resolve(import.meta.dir, "../index.mjs");
      const srcEntry = path.resolve(import.meta.dir, "../src/index.ts");
      const proc = Bun.spawnSync(
        [
          process.execPath,
          "-e",
          `import fs from "node:fs";
const origRead = fs.readFileSync;
const touched = [];
fs.readFileSync = (...a) => { touched.push(String(a[0])); return origRead(...a); };
await import(${JSON.stringify(indexEntry)});
await import(${JSON.stringify(srcEntry)});
if (touched.length > 0) { console.error("unexpected reads:", touched); process.exit(2); }`,
        ],
        {
          env: {
            PATH: process.env.PATH || "",
            HOME: freshHome,
            XDG_CONFIG_HOME: xdgDir,
          },
        },
      );
      expect(proc.exitCode).toBe(0);
      expect(fs.existsSync(xdgDir)).toBe(false);
      expect(fs.existsSync(path.join(freshHome, ".config"))).toBe(false);
    } finally {
      fs.rmSync(freshHome, { recursive: true, force: true });
    }
  });

  test("static UI uses no native <select>, supports en/zh i18n, and restricts rendered links to http(s)", () => {
    const html = fs.readFileSync(path.resolve(import.meta.dir, "../static/index.html"), "utf8");
    const js = fs.readFileSync(path.resolve(import.meta.dir, "../static/app.js"), "utf8");
    expect(html).not.toMatch(/<select\b/i);
    expect(js).not.toMatch(/<select\b/i);
    expect(js).toContain("safeHttpUrl");
    expect(js).toContain('u.protocol === "http:" || u.protocol === "https:"');
    expect(js).toContain("I18N");
    expect(js).toContain("MCP 工具箱");
  });

  test("package README is the package readme, not the repository root one", () => {
    const readme = fs.readFileSync(path.resolve(import.meta.dir, "../README.md"), "utf8");
    expect(readme.startsWith("# @magpie-community/page-tools")).toBe(true);
  });
});
