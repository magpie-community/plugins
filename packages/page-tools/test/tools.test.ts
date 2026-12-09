import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  defaultConfig,
  loadSettings,
  maskSecret,
  normalizeConfig,
  resolveRemoteGateway,
  sanitizeConfigForUi,
  saveSettings,
  scrubSecrets,
} from "../src/config.ts";
import {
  evictExpiredMedia,
  serveFile,
  signMediaToken,
  storeBuffer,
} from "../src/media-store.ts";
import { McpHttpHandler, ActivityLog } from "../src/mcp-http.ts";
import { CodexSseCollector, parseJsonResponse } from "../src/search/tier1-codex.ts";
import {
  AgyCircuitOpenError,
  AgyRateLimitError,
  checkAgyRateLimits,
  classifyAgyNotice,
  defuseSlashCommand,
  getAgyCircuitState,
  pagesOfSearchWeb,
  resetAgyRateState,
  buildHooksJson,
  buildSkillsExcludeList,
  buildToolGateCommand,
} from "../src/search/tier2-agy.ts";
import * as tier2Agy from "../src/search/tier2-agy.ts";
import { buildPerplexityPayload, parsePerplexityResponse } from "../src/search/tier3-perplexity.ts";
import {
  buildCliArgs,
  pickGeminiKey,
  resetGeminiKeyPool,
  resolveCliInput,
  restGeminiKey,
} from "../src/gemini-api/index.ts";
import { detectImageMime, resolveImageModel } from "../src/image/index.ts";
import { createToolsApp, handleRequest, PAGE_TOKEN, startToolsServer } from "../src/index.ts";
import pageToolsPlugin from "../index.mjs";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-tools-test-"));
  process.env.TOOLS_DATA_DIR = tmpDir;
  process.env.TOOLS_PAGE_DIR = tmpDir;
  process.env.TOOLS_PUBLIC_URL = "http://192.168.1.100:3432";
  process.env.TOOLS_MCP_TOKEN = "test-mcp-token-0123456789abcdef";
  delete process.env.PERPLEXITY_API_KEY;
  delete process.env.GEMINI_API_KEY;
  resetAgyRateState();
  resetGeminiKeyPool();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("config", () => {
  test("loadSettings returns defaults when no config file", () => {
    const cfg = loadSettings(tmpDir);
    expect(cfg.search.order).toEqual(["codex", "agy", "perplexity", "magpie"]);
    expect(cfg.search.codex.model).toBe("codex/gpt-6.2-sol");
    expect(cfg.search.agy.maxPerHour).toBe(30);
    expect(cfg.search.agy.minIntervalSec).toBe(0);
    expect(cfg.search.magpie.useLocal).toBe(true);
    expect(cfg.search.magpie.useRemoteFallback).toBe(false);
    expect(cfg.image.defaultModel).toBe("codex/gpt-image-2");
    expect(cfg.geminiApi.apiKeys).toEqual([]);
  });

  test("saveSettings persists and preserves omitted secrets", () => {
    saveSettings({ search: { perplexity: { apiKey: "pplx-secretkey123456" } } }, tmpDir);
    const afterFirst = loadSettings(tmpDir);
    expect(afterFirst.search.perplexity.apiKey).toBe("pplx-secretkey123456");
    saveSettings({ search: { agy: { minIntervalSec: 10 } } }, tmpDir);
    const afterSecond = loadSettings(tmpDir);
    expect(afterSecond.search.perplexity.apiKey).toBe("pplx-secretkey123456");
    expect(afterSecond.search.agy.minIntervalSec).toBe(10);
  });

  test("saveSettings: empty string clears a secret, non-empty replaces", () => {
    saveSettings({ search: { perplexity: { apiKey: "pplx-aaa111" } } }, tmpDir);
    saveSettings({ search: { perplexity: { apiKey: "pplx-bbb222" } } }, tmpDir);
    expect(loadSettings(tmpDir).search.perplexity.apiKey).toBe("pplx-bbb222");
    saveSettings({ search: { perplexity: { apiKey: "" } } }, tmpDir);
    expect(loadSettings(tmpDir).search.perplexity.apiKey).toBe("");
  });

  test("saveSettings: null/undefined secret fields preserve existing value", () => {
    saveSettings({ image: { apiKey: "sk-imgkey123456" } }, tmpDir);
    saveSettings({ image: { apiKey: null, defaultSize: "512x512" } as any }, tmpDir);
    const cfg = loadSettings(tmpDir);
    expect(cfg.image.apiKey).toBe("sk-imgkey123456");
    expect(cfg.image.defaultSize).toBe("512x512");
  });

  test("geminiApi keys: replace, append via apiKeysAdd, clear with []", () => {
    saveSettings({ geminiApi: { apiKeys: ["AIzaKEY-one111"] } }, tmpDir);
    saveSettings({ geminiApi: { apiKeysAdd: ["AIzaKEY-two222"] } as any }, tmpDir);
    expect(loadSettings(tmpDir).geminiApi.apiKeys).toEqual(["AIzaKEY-one111", "AIzaKEY-two222"]);
    saveSettings({ geminiApi: { apiKeysAdd: ["AIzaKEY-one111"] } as any }, tmpDir);
    expect(loadSettings(tmpDir).geminiApi.apiKeys).toHaveLength(2);
    saveSettings({ geminiApi: { apiKeys: ["AIzaKEY-three333"] } }, tmpDir);
    expect(loadSettings(tmpDir).geminiApi.apiKeys).toEqual(["AIzaKEY-three333"]);
    saveSettings({ geminiApi: { apiKeys: [] } }, tmpDir);
    expect(loadSettings(tmpDir).geminiApi.apiKeys).toEqual([]);
  });

  test("config file is written with 0600 inside 0700 data dir", () => {
    saveSettings({ search: { agy: { maxPerHour: 20 } } }, tmpDir);
    const stat = fs.statSync(path.join(tmpDir, "config.json"));
    expect(stat.mode & 0o777).toBe(0o600);
  });

  test("search order reorder persists, invalid tier ids dropped", () => {
    saveSettings({ search: { order: ["perplexity", "codex", "bogus", "agy", "magpie"] } }, tmpDir);
    expect(loadSettings(tmpDir).search.order).toEqual(["perplexity", "codex", "agy", "magpie"]);
  });

  test("maskSecret", () => {
    expect(maskSecret("")).toBe("");
    expect(maskSecret("short")).toBe("***");
    expect(maskSecret("sk-1234567890abcdef")).toBe("sk-1…def");
  });

  test("sanitizeConfigForUi never leaks plaintext secrets", () => {
    saveSettings({
      search: { perplexity: { apiKey: "pplx-topsecretkey999" }, codex: { apiKey: "sk-codexsecretkey999" } },
      image: { apiKey: "sk-imagesecretkey999" },
      geminiApi: { apiKeys: ["AIzaGeminiSecretKey999"] },
    }, tmpDir);
    const cfg = loadSettings(tmpDir);
    const ui = sanitizeConfigForUi(cfg, null);
    const serialized = JSON.stringify(ui);
    expect(serialized).not.toContain("pplx-topsecretkey999");
    expect(serialized).not.toContain("sk-codexsecretkey999");
    expect(serialized).not.toContain("sk-imagesecretkey999");
    expect(serialized).not.toContain("AIzaGeminiSecretKey999");
    expect(ui.search.perplexity.hasApiKey).toBe(true);
    expect(ui.geminiApi.keyCount).toBe(1);
    expect(ui.search.perplexity.preview).toBe(maskSecret("pplx-topsecretkey999"));
  });

  test("scrubSecrets masks key-shaped patterns and configured literals", () => {
    expect(scrubSecrets("failed with key sk-abc123xyz999")).toBe("failed with key ***");
    expect(scrubSecrets("pplx-abcdef123 is bad")).toBe("*** is bad");
    expect(scrubSecrets("AIzaSyDqwerty123")).toBe("***");
    expect(scrubSecrets("Bearer abcdef123456")).toBe("Bearer ***");
    saveSettings({ search: { perplexity: { apiKey: "pplx-unusualshape" } } }, tmpDir);
    expect(scrubSecrets("the key pplx-unusualshape leaked")).toBe("the key *** leaked");
  });

  test("resolveRemoteGateway strips agent/v1 suffixes", () => {
    const mkFile = path.join(tmpDir, "model-keys.json");
    fs.writeFileSync(mkFile, JSON.stringify({ base: "https://gateway.example.com", devices: { server: "sk-srvkey123" } }));
    const r = resolveRemoteGateway("https://gateway.example.com/agent/server/v1", undefined, mkFile);
    expect(r.base).toBe("https://gateway.example.com");
    expect(r.key).toBe("sk-srvkey123");
    expect(r.keySource).toBe("model-keys");
    const r2 = resolveRemoteGateway("https://x.example.com/v1/", "sk-override1", mkFile);
    expect(r2.base).toBe("https://x.example.com");
    expect(r2.keySource).toBe("override");
  });

  test("normalizeConfig clamps numbers and drops garbage", () => {
    const cfg = normalizeConfig({ search: { agy: { minIntervalSec: -5, maxPerHour: 99999 } } });
    expect(cfg.search.agy.minIntervalSec).toBe(0);
    expect(cfg.search.agy.maxPerHour).toBe(500);
    expect(normalizeConfig("junk").search.order).toEqual(defaultConfig().search.order);
  });
});

describe("media-store", () => {
  test("storeBuffer + serveFile roundtrip with valid signature", async () => {
    const rec = storeBuffer(Buffer.from("fakepngdata"), "image/png", undefined, tmpDir, "http://x:3432");
    expect(rec.filename).toMatch(/^[A-Za-z0-9_-]+\.png$/);
    const url = new URL(rec.url);
    const res = serveFile(url.pathname, url.searchParams, tmpDir);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toContain("private");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.toString()).toBe("fakepngdata");
  });

  test("tampered signature rejected", () => {
    const rec = storeBuffer(Buffer.from("x"), "image/png", undefined, tmpDir, "http://x:3432");
    const url = new URL(rec.url);
    const params = new URLSearchParams(url.searchParams);
    const origSig = params.get("sig")!;
    params.set("sig", origSig.slice(0, -1) + (origSig.endsWith("A") ? "B" : "A"));
    const res = serveFile(url.pathname, params, tmpDir);
    expect(res.status).toBe(403);
  });

  test("expired token rejected with 410", () => {
    const rec = storeBuffer(Buffer.from("x"), "image/png", undefined, tmpDir, "http://x:3432");
    const url = new URL(rec.url);
    const pastExp = Date.now() - 1000;
    const params = new URLSearchParams();
    params.set("exp", String(pastExp));
    params.set("sig", signMediaToken(rec.id, "png", pastExp, tmpDir));
    const res = serveFile(url.pathname, params, tmpDir);
    expect(res.status).toBe(410);
  });

  test("wrong id/ext shape rejected", () => {
    const res = serveFile("/files/../../etc/passwd", new URLSearchParams(), tmpDir);
    expect(res.status).toBe(404);
  });

  test("evictExpiredMedia removes expired entries and files", () => {
    const rec = storeBuffer(Buffer.from("data"), "image/png", undefined, tmpDir, "http://x:3432");
    const indexFile = path.join(tmpDir, "files", "index.json");
    const entries = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    entries[0].expiresAt = Date.now() - 1000;
    entries[0].createdAt = Date.now() - 7200_000;
    fs.writeFileSync(indexFile, JSON.stringify(entries));
    evictExpiredMedia(tmpDir);
    expect(fs.existsSync(rec.path)).toBe(false);
    const after = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    expect(after).toHaveLength(0);
  });

  test("unsupported mime type rejected", () => {
    expect(() => storeBuffer(Buffer.from("x"), "application/x-evil", undefined, tmpDir, "http://x")).toThrow();
  });
});

describe("mcp-http", () => {
  function makeHandler() {
    const activity = new ActivityLog();
    const handler = new McpHttpHandler({
      serverName: "test-server",
      tools: [{
        name: "echo",
        description: "echo",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      }],
      handlers: {
        async echo(args) {
          return {
            content: [
              { type: "text", text: String(args.text || "") },
              { type: "image", data: Buffer.from("img").toString("base64"), mimeType: "image/png" },
            ],
          };
        },
      },
    }, activity);
    return { handler, activity };
  }

  const rpc = (body: unknown) => new Request("http://x/mcp/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  test("initialize returns protocol + session id header", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeTruthy();
    const body = await res.json() as any;
    expect(body.result.protocolVersion).toBe("2025-03-26");
    expect(body.result.serverInfo.name).toBe("test-server");
  });

  test("initialize falls back for unsupported protocol version", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({
      jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" },
    }));
    const body = await res.json() as any;
    expect(body.result.protocolVersion).toBe("2025-06-18");
  });

  test("notifications/initialized returns 202 with no body", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(res.status).toBe(202);
  });

  test("ping", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({ jsonrpc: "2.0", id: 9, method: "ping" }));
    const body = await res.json() as any;
    expect(body.result).toEqual({});
    expect(body.id).toBe(9);
  });

  test("tools/list exposes tool schema", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }));
    const body = await res.json() as any;
    expect(body.result.tools).toHaveLength(1);
    expect(body.result.tools[0].name).toBe("echo");
  });

  test("tools/call returns text + image content blocks and records activity", async () => {
    const { handler, activity } = makeHandler();
    const res = await handler.handleHttp(rpc({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "echo", arguments: { text: "hi" } },
    }));
    const body = await res.json() as any;
    expect(body.result.content[0]).toEqual({ type: "text", text: "hi" });
    expect(body.result.content[1].type).toBe("image");
    expect(body.result.content[1].mimeType).toBe("image/png");
    const entries = activity.recent();
    expect(entries).toHaveLength(1);
    expect(entries[0].tool).toBe("echo");
    expect(entries[0].ok).toBe(true);
  });

  test("unknown tool returns isError", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} },
    }));
    const body = await res.json() as any;
    expect(body.result.isError).toBe(true);
  });

  test("handler exception becomes isError result, not a crash", async () => {
    const activity = new ActivityLog();
    const handler = new McpHttpHandler({
      serverName: "t",
      tools: [],
      handlers: {
        async boom() { throw new Error("kaboom sk-secretkey999"); },
      },
    }, activity);
    const res = await handler.handleHttp(rpc({
      jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "boom", arguments: {} },
    }));
    const body = await res.json() as any;
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).not.toContain("sk-secretkey999");
  });

  test("batch array handling", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ]));
    const body = await res.json() as any;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(2);
  });

  test("invalid JSON-RPC shape rejected", async () => {
    const { handler } = makeHandler();
    const res = await handler.handleHttp(rpc({ id: 1, method: "ping" }));
    const body = await res.json() as any;
    expect(body.error.code).toBe(-32600);
  });
});

describe("tier1-codex SSE parsing", () => {
  test("accumulates output_text deltas", () => {
    const c = new CodexSseCollector();
    c.feed('data: {"type":"response.output_text.delta","delta":"Hello"}\n\n');
    c.feed('data: {"type":"response.output_text.delta","delta":" world"}\n\n');
    c.flush();
    expect(c.answer).toBe("Hello world");
  });

  test("counts web_search_call in_progress events", () => {
    const c = new CodexSseCollector();
    c.feed('data: {"type":"response.web_search_call.in_progress"}\n\n');
    c.feed('data: {"type":"response.web_search_call.searching"}\n\n');
    c.feed('data: {"type":"response.web_search_call.completed"}\n\n');
    c.feed('data: {"type":"response.web_search_call.in_progress"}\n\n');
    expect(c.searchCalls).toBe(2);
  });

  test("dedupes url_citation annotations across delta and final response", () => {
    const c = new CodexSseCollector();
    c.feed('data: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://a.com","title":"A"}}\n\n');
    c.feed('data: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://a.com","title":"A"}}\n\n');
    c.feed('data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"x","annotations":[{"type":"url_citation","url":"https://a.com"},{"type":"url_citation","url":"https://b.com"}]}]}]}}\n\n');
    c.flush();
    expect(c.citations.map((x) => x.url)).toEqual(["https://a.com", "https://b.com"]);
    expect(c.completed).toBe(true);
  });

  test("handles chunked multi-line events split across feeds", () => {
    const c = new CodexSseCollector();
    const payload = 'data: {"type":"response.output_text.delta","delta":"split"}\n\n';
    c.feed(payload.slice(0, 20));
    c.feed(payload.slice(20));
    c.flush();
    expect(c.answer).toBe("split");
  });

  test("response.failed records failure", () => {
    const c = new CodexSseCollector();
    c.feed('data: {"type":"response.failed","response":{"error":{"message":"rate limited"}}}\n\n');
    c.flush();
    expect(c.failed).toBe("rate limited");
  });

  test("parseJsonResponse extracts text, citations, search calls from non-stream body", () => {
    const parsed = parseJsonResponse({
      output: [
        { type: "web_search_call" },
        { type: "message", content: [{ type: "output_text", text: "answer", annotations: [{ type: "url_citation", url: "https://c.com" }] }] },
      ],
    });
    expect(parsed.answer).toBe("answer");
    expect(parsed.searchCalls).toBe(1);
    expect(parsed.citations[0].url).toBe("https://c.com");
  });
});

describe("tier2-agy", () => {
  test("pagesOfSearchWeb parses summary and numbered markdown sources", () => {
    const output = `The search for "bun runtime" returned the following results.

Bun is a fast JavaScript runtime.

Sources:
[1] [Bun — JavaScript runtime](https://bun.sh)
[2] [Bun GitHub](https://github.com/oven-sh/bun)
`;
    const parsed = pagesOfSearchWeb(output);
    expect(parsed).not.toBeNull();
    expect(parsed!.summary).toContain("Bun is a fast JavaScript runtime");
    expect(parsed!.sources).toHaveLength(2);
    expect(parsed!.sources[0]).toEqual({ title: "Bun — JavaScript runtime", url: "https://bun.sh" });
  });

  test("pagesOfSearchWeb returns null for unrelated output", () => {
    expect(pagesOfSearchWeb("some random log output")).toBeNull();
    expect(pagesOfSearchWeb("")).toBeNull();
  });

  test("pagesOfSearchWeb handles missing Sources block", () => {
    const parsed = pagesOfSearchWeb('The search for "x" returned nothing useful.');
    expect(parsed).not.toBeNull();
    expect(parsed!.sources).toEqual([]);
  });

  test("defuseSlashCommand inserts word-joiner after leading slash", () => {
    const defused = defuseSlashCommand("/search something");
    expect(defused.startsWith("/⁠")).toBe(true);
    expect(defused).not.toBe("/search something");
    expect(defuseSlashCommand("normal query")).toBe("normal query");
    expect(defuseSlashCommand("  /indented")).toMatch(/^  \/⁠/);
  });

  test("no mutex serialization: withAgyMutex no longer exists", () => {
    expect((tier2Agy as any).withAgyMutex).toBeUndefined();
    expect((tier2Agy as any).mutexChain).toBeUndefined();
  });

  test("rate limit: minIntervalSec 0 allows immediate back-to-back calls", () => {
    const cfg = { enabled: true, minIntervalSec: 0, maxPerHour: 30, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    const { markAgyCall } = tier2Agy as any;
    checkAgyRateLimits(cfg);
    markAgyCall();
    expect(() => checkAgyRateLimits(cfg)).not.toThrow();
  });

  test("rate limit: explicit minIntervalSec > 0 still rejects rapid repeats", () => {
    const cfg = { enabled: true, minIntervalSec: 5, maxPerHour: 30, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    const { markAgyCall } = tier2Agy as any;
    checkAgyRateLimits(cfg);
    markAgyCall();
    expect(() => checkAgyRateLimits(cfg)).toThrow(AgyRateLimitError);
  });

  test("rate limit: minimum interval enforced", () => {
    const cfg = { enabled: true, minIntervalSec: 5, maxPerHour: 30, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    const now = Date.now();
    checkAgyRateLimits(cfg, now);
    tier2Agy.markAgyCall(now);
    expect(() => checkAgyRateLimits(cfg, now + 2000)).toThrow(AgyRateLimitError);
    expect(() => checkAgyRateLimits(cfg, now + 6000)).not.toThrow();
  });

  test("rate limit: hourly cap enforced", () => {
    const cfg = { enabled: true, minIntervalSec: 0, maxPerHour: 3, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    const now = Date.now();
    for (let i = 0; i < 3; i++) {
      checkAgyRateLimits(cfg, now + i * 1000);
      tier2Agy.markAgyCall(now + i * 1000);
    }
    expect(() => checkAgyRateLimits(cfg, now + 4000)).toThrow(AgyRateLimitError);
  });

  test("circuit breaker trips on ToS notice and blocks calls until reset", () => {
    const cls = classifyAgyNotice("⚠ Antigravity is disabled because you violated the Terms of Service", 30);
    expect(cls).toBe("tos");
    expect(getAgyCircuitState().circuitOpen).toBe(true);
    const cfg = { enabled: true, minIntervalSec: 0, maxPerHour: 30, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    expect(() => checkAgyRateLimits(cfg)).toThrow(AgyCircuitOpenError);
    resetAgyRateState();
    expect(getAgyCircuitState().circuitOpen).toBe(false);
    expect(() => checkAgyRateLimits(cfg)).not.toThrow();
  });

  test("circuit breaker trips on PERMISSION_DENIED and Verification Required", () => {
    expect(classifyAgyNotice("Error: PERMISSION_DENIED for consumer", 30)).toBe("tos");
    resetAgyRateState();
    expect(classifyAgyNotice("⚠ Verification Required: complete verification", 30)).toBe("tos");
  });

  test("quota notice sets cooldown with parsed reset time", () => {
    const before = Date.now();
    const cls = classifyAgyNotice("429 quota exceeded. Resets in 2 h 30 m", 30);
    expect(cls).toBe("quota");
    const st = getAgyCircuitState();
    expect(st.circuitOpen).toBe(false);
    const expectedMs = (2 * 3600 + 30 * 60) * 1000;
    expect(st.cooldownUntil).toBeGreaterThan(before + expectedMs - 5000);
    expect(st.cooldownUntil).toBeLessThan(before + expectedMs + 5000);
    const cfg = { enabled: true, minIntervalSec: 0, maxPerHour: 30, timeoutMs: 60000, cooldownMinutesOn429: 30 };
    expect(() => checkAgyRateLimits(cfg)).toThrow(AgyRateLimitError);
  });

  test("tool-gate allows search_web and denies everything else", () => {
    const gatePath = path.join(import.meta.dir, "../src/search/tier2-tool-gate.mjs");
    const allow = spawnSync("node", [gatePath, "search_web"], {
      input: JSON.stringify({ toolCall: { name: "search_web" } }),
      encoding: "utf8",
    });
    expect(JSON.parse(allow.stdout)).toEqual({ decision: "allow" });

    const deny = spawnSync("node", [gatePath, "search_web"], {
      input: JSON.stringify({ toolCall: { name: "read_file" } }),
      encoding: "utf8",
    });
    const denied = JSON.parse(deny.stdout);
    expect(denied.decision).toBe("deny");
    expect(denied.reason).toContain("search_web");

    const denyShell = spawnSync("node", [gatePath, "search_web"], {
      input: JSON.stringify({ toolCall: { name: "run_shell" } }),
      encoding: "utf8",
    });
    expect(JSON.parse(denyShell.stdout).decision).toBe("deny");
  });
});

describe("tier3-perplexity payload validation", () => {
  test("builds minimal valid payload", () => {
    const p = buildPerplexityPayload({ query: "hello" });
    expect(p.query).toBe("hello");
    expect(p.max_results).toBeUndefined();
  });

  test("batch queries up to 5, rejects 6", () => {
    const p = buildPerplexityPayload({ queries: ["a", "b", "c", "d", "e"] });
    expect(Array.isArray(p.query)).toBe(true);
    expect(() => buildPerplexityPayload({ queries: ["a", "b", "c", "d", "e", "f"] })).toThrow(/at most 5/);
  });

  test("rejects mixed allow+block domain filters", () => {
    expect(() => buildPerplexityPayload({ query: "x", domainFilter: ["good.com", "-bad.com"] })).toThrow(/mix/);
    const allowOnly = buildPerplexityPayload({ query: "x", domainFilter: ["a.com", "b.com"] });
    expect(allowOnly.search_domain_filter).toEqual(["a.com", "b.com"]);
    const blockOnly = buildPerplexityPayload({ query: "x", domainFilter: ["-a.com"] });
    expect(blockOnly.search_domain_filter).toEqual(["-a.com"]);
  });

  test("token budget mutually exclusive with context size", () => {
    expect(() => buildPerplexityPayload({ query: "x", contextSize: "low", maxTokens: 1000 })).toThrow(/mutually exclusive/);
    const p = buildPerplexityPayload({ query: "x", maxTokens: 1000, maxTokensPerPage: 512 });
    expect(p.max_tokens).toBe(1000);
    expect(p.search_context_size).toBeUndefined();
  });

  test("max_results bounds", () => {
    expect(() => buildPerplexityPayload({ query: "x", maxResults: 0 })).toThrow();
    expect(() => buildPerplexityPayload({ query: "x", maxResults: 21 })).toThrow();
    expect(buildPerplexityPayload({ query: "x", maxResults: 20 }).max_results).toBe(20);
  });

  test("language filter capped at 10", () => {
    expect(() => buildPerplexityPayload({ query: "x", languageFilter: Array(11).fill("en") })).toThrow(/at most 10/);
  });

  test("requires a query", () => {
    expect(() => buildPerplexityPayload({})).toThrow(/required/);
  });

  test("parsePerplexityResponse normalizes results", () => {
    const items = parsePerplexityResponse({
      results: [
        { title: "T", url: "https://x.com", snippet: "s", date: "2025-01-01" },
        { title: "no-url" },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("T");
  });
});

describe("gemini-api", () => {
  test("resolveCliInput allows files/ URIs verbatim", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-g-"));
    expect(await resolveCliInput("files/abc-123_XyZ", dir)).toBe("files/abc-123_XyZ");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("resolveCliInput allows YouTube URLs verbatim", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-g-"));
    expect(await resolveCliInput("https://www.youtube.com/watch?v=abc123", dir)).toBe("https://www.youtube.com/watch?v=abc123");
    expect(await resolveCliInput("https://youtu.be/abc123", dir)).toBe("https://youtu.be/abc123");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("resolveCliInput decodes data URIs into temp files", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-g-"));
    const out = await resolveCliInput("data:image/png;base64,aGVsbG8=", dir);
    expect(out.startsWith(dir)).toBe(true);
    expect(fs.readFileSync(out).toString()).toBe("hello");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("resolveCliInput rejects local server paths", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-g-"));
    await expect(resolveCliInput("/etc/passwd", dir)).rejects.toThrow(/not allowed/);
    await expect(resolveCliInput("../../secret", dir)).rejects.toThrow(/not allowed/);
    await expect(resolveCliInput("file:///etc/passwd", dir)).rejects.toThrow(/not allowed/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("resolveCliInput rejects private/loopback http URLs", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-g-"));
    await expect(resolveCliInput("http://127.0.0.1/x.png", dir)).rejects.toThrow(/not allowed/);
    await expect(resolveCliInput("http://192.168.1.1/x.png", dir)).rejects.toThrow(/not allowed/);
    await expect(resolveCliInput("http://169.254.169.254/latest", dir)).rejects.toThrow(/not allowed/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("buildCliArgs: generate uses --schema/--stdin/--stream=false correctly", () => {
    const { argv } = buildCliArgs("generate", {
      prompt: "hi", model: "gemini-x", inputs: ["files/a"], system: "sys",
      output_format: "json", jq: ".text", stdin_text: "piped",
    }, "");
    expect(argv).toContain("generate");
    expect(argv).toContain("hi");
    expect(argv).toEqual(expect.arrayContaining(["--model", "gemini-x", "-i", "files/a", "--system", "sys", "--output-format", "json", "--jq", ".text"]));
    expect(argv).toContain("--stdin");
    expect(argv).not.toContain("--stdin-text");
    expect(argv).not.toContain("piped");
    expect(argv).toContain("--stream=false");
    const streamed = buildCliArgs("generate", { prompt: "hi", stream: true }, "").argv;
    expect(streamed).toContain("--stream");
    expect(streamed).not.toContain("--stream=false");
    const schema = buildCliArgs("generate", { prompt: "hi", schema_only: true }, "").argv;
    expect(schema).toContain("--schema");
    expect(schema).not.toContain("--schema-only");
    expect(schema).not.toContain("--stream=false");
    const extra = buildCliArgs("generate", { prompt: "hi", mime_type: "text/plain", previous_interaction_id: "int-1" }, "").argv;
    expect(extra).toEqual(expect.arrayContaining(["--mime-type", "text/plain", "--previous-interaction-id", "int-1"]));
  });

  test("buildCliArgs: image / tts / music / video / analyze / transcribe", () => {
    expect(buildCliArgs("image", { prompt: "p" }, "").argv[0]).toBe("image");
    const tts = buildCliArgs("tts", { text: "hello", voice: "Kore", style: "cheerful" }, "").argv;
    expect(tts).toEqual(expect.arrayContaining(["tts", "hello", "--voice", "Kore", "--style", "cheerful"]));
    expect(buildCliArgs("music", { prompt: "lofi" }, "").argv).toContain("music");
    const video = buildCliArgs("video", { prompt: "v", async: true }, "").argv;
    expect(video).toContain("--async");
    const analyze = buildCliArgs("analyze", { question: "q", mime_type: "image/png" }, "").argv;
    expect(analyze).toEqual(expect.arrayContaining(["analyze", "q", "--mime-type", "image/png"]));
    const transcribe = buildCliArgs("transcribe", { format: "srt", inputs: ["files/x"], no_speakers: true, no_timestamps: true }, "").argv;
    expect(transcribe).toEqual(expect.arrayContaining(["transcribe", "--format", "srt", "--no-speakers", "--no-timestamps"]));
  });

  test("buildCliArgs: agent run positional input, --agent excludes --model, --stream=false default", () => {
    const run = buildCliArgs("agent", { action: "run", input: "research this", agent: "deep-research-preview-04-2026" }, "gemini-default").argv;
    expect(run[0]).toBe("agent");
    expect(run[1]).toBe("run");
    expect(run[2]).toBe("research this");
    expect(run).toEqual(expect.arrayContaining(["--agent", "deep-research-preview-04-2026"]));
    expect(run).not.toContain("--model");
    expect(run).not.toContain("gemini-default");
    expect(run).toContain("--stream=false");
    const runModel = buildCliArgs("agent", { action: "run", input: "x", model: "gemini-2.5-pro" }, "").argv;
    expect(runModel).toEqual(expect.arrayContaining(["--model", "gemini-2.5-pro"]));
    const bg = buildCliArgs("agent", { action: "run", input: "x", background: true }, "").argv;
    expect(bg).not.toContain("--stream=false");
    expect(() => buildCliArgs("agent", { action: "evil" }, "")).toThrow(/action/);
  });

  test("buildCliArgs: files upload positional + display-name, get/delete positional id, register --uris", () => {
    const up = buildCliArgs("files", { action: "upload", file_input: "data:image/png;base64,aa", display_name: "x.png", wait: true }, "").argv;
    expect(up[0]).toBe("files");
    expect(up[1]).toBe("upload");
    expect(up[2]).toBe("data:image/png;base64,aa");
    expect(up).toEqual(expect.arrayContaining(["--display-name", "x.png", "--wait"]));
    expect(up).not.toContain("-i");
    expect(buildCliArgs("files", { action: "upload", file_input: "data:image/png;base64,aa", filename: "y.png" }, "").argv)
      .toEqual(expect.arrayContaining(["--display-name", "y.png"]));
    const get = buildCliArgs("files", { action: "get", id: "files/abc" }, "").argv;
    expect(get).toEqual(["files", "get", "files/abc"]);
    const del = buildCliArgs("files", { action: "delete", id: "files/abc" }, "").argv;
    expect(del).toEqual(["files", "delete", "files/abc"]);
    const reg = buildCliArgs("files", { action: "register", uris: ["gs://a", "gs://b"] }, "").argv;
    expect(reg).toEqual(expect.arrayContaining(["--uris", JSON.stringify(["gs://a", "gs://b"])]));
    const regSingle = buildCliArgs("files", { action: "register", uri: "gs://a" }, "").argv;
    expect(regSingle).toEqual(expect.arrayContaining(["--uris", JSON.stringify(["gs://a"])]));
    expect(() => buildCliArgs("files", { action: "nuke" }, "")).toThrow(/action/);
  });

  test("buildCliArgs: models catalog is bare, list/get use subcommands", () => {
    expect(buildCliArgs("models", { action: "catalog" }, "").argv).toEqual(["models"]);
    expect(buildCliArgs("models", {}, "").argv).toEqual(["models"]);
    expect(buildCliArgs("models", { action: "list" }, "").argv).toEqual(["models", "list"]);
    expect(buildCliArgs("models", { action: "get", model: "gemini-2.5-pro" }, "").argv)
      .toEqual(["models", "get", "gemini-2.5-pro"]);
    expect(buildCliArgs("voices", { action: "list", all: true }, "").argv)
      .toEqual(expect.arrayContaining(["voices", "list", "--all"]));
  });

  test("buildCliArgs: manage validates resource allowlist, usage is top-level --usage flag", () => {
    const ok = buildCliArgs("manage", { resource: "whoami" }, "").argv;
    expect(ok).toEqual(["whoami"]);
    const usage = buildCliArgs("manage", { resource: "usage" }, "").argv;
    expect(usage).toEqual(["--usage"]);
    const creds = buildCliArgs("manage", { resource: "credentials", subcommand: "list", flags: { detailed: true } }, "").argv;
    expect(creds).toEqual(expect.arrayContaining(["credentials", "list", "--detailed"]));
    expect(() => buildCliArgs("manage", { resource: "auth" }, "")).toThrow(/resource/);
    expect(() => buildCliArgs("manage", { resource: "credentials", subcommand: "show; rm -rf /" }, "")).toThrow(/not allowed/);
    expect(() => buildCliArgs("manage", { resource: "credentials", subcommand: "configure" }, "")).toThrow(/not allowed/);
    expect(() => buildCliArgs("manage", { resource: "credentials", flags: { x: "$(evil)" } }, "")).toThrow(/metachar/);
  });

  test("buildCliArgs: unknown tool rejected", () => {
    expect(() => buildCliArgs("nonexistent", {}, "")).toThrow(/unknown/);
  });

  test("key pool rotates and rests failed keys", () => {
    const keys = ["AIzaK1aaaaaaa", "AIzaK2bbbbbbb", "AIzaK3ccccccc"];
    const first = pickGeminiKey(keys);
    expect(keys).toContain(first);
    restGeminiKey(first!);
    const second = pickGeminiKey(keys);
    expect(second).not.toBe(first);
    restGeminiKey(second!);
    restGeminiKey(keys.find((k) => k !== first && k !== second)!);
    expect(pickGeminiKey(keys)).toBeNull();
    const future = Date.now() + 6 * 60 * 1000;
    expect(pickGeminiKey(keys, future)).not.toBeNull();
  });
});

describe("ui api access control", () => {
  const get = (p: string, headers: Record<string, string> = {}) =>
    new Request(`http://127.0.0.1:3432${p}`, { method: "GET", headers });

  test("rejects /api/ui/state for non-loopback peers", async () => {
    const res = await handleRequest(get("/api/ui/state", { "X-Page-Token": PAGE_TOKEN }), false);
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("rejects /healthz for non-loopback peers", async () => {
    const res = await handleRequest(get("/healthz"), false);
    expect(res.status).toBe(403);
  });

  test("allows /healthz on loopback with valid Host", async () => {
    const res = await handleRequest(get("/healthz"), true);
    expect(res.status).toBe(200);
  });

  test("rejects DNS-rebound Host on every route with 403 and no ACAO", async () => {
    for (const [method, p] of [["GET", "/"], ["GET", "/healthz"], ["GET", "/api/ui/state"], ["POST", "/api/ui/config"]] as const) {
      const req = new Request(`http://127.0.0.1:3432${p}`, {
        method,
        headers: { Host: "evil.example:3432", "X-Page-Token": PAGE_TOKEN, "Content-Type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      const res = await handleRequest(req, true);
      expect(res.status).toBe(403);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
  });

  test("OPTIONS preflight returns 204 with CORS headers allowing X-Page-Token", async () => {
    const req = new Request("http://127.0.0.1:3432/api/ui/state", { method: "OPTIONS" });
    const res = await handleRequest(req, true);
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("X-Page-Token");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
  });

  test("rejects /api/ui/* without X-Page-Token (including evil Origin) with 403 and no ACAO", async () => {
    const r1 = await handleRequest(get("/api/ui/state", { Origin: "https://evil.example" }), true);
    expect(r1.status).toBe(403);
    expect(r1.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const r2 = await handleRequest(get("/api/ui/state", { "X-Page-Token": "wrong-token" }), true);
    expect(r2.status).toBe(403);
    expect(r2.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("rejects text/plain POST /api/ui/config with 403 (requires application/json)", async () => {
    const req = new Request("http://127.0.0.1:3432/api/ui/config", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=UTF-8",
        "X-Page-Token": PAGE_TOKEN,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ search: { agy: { maxPerHour: 25 } } }),
    });
    const res = await handleRequest(req, true);
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("POST /api/ui/config accepts application/json with valid X-Page-Token from sandboxed Origin null", async () => {
    const req = new Request("http://127.0.0.1:3432/api/ui/config", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Page-Token": PAGE_TOKEN,
        Origin: "null",
      },
      body: JSON.stringify({ search: { agy: { maxPerHour: 25 } } }),
    });
    const res = await handleRequest(req, true);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const cfg = loadSettings(tmpDir);
    expect(cfg.search.agy.maxPerHour).toBe(25);
  });

  test("PUT /api/ui/config accepted with valid X-Page-Token and application/json", async () => {
    const req = new Request("http://127.0.0.1:3432/api/ui/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Page-Token": PAGE_TOKEN, Origin: "null" },
      body: JSON.stringify({ search: { agy: { maxPerHour: 27 } } }),
    });
    const res = await handleRequest(req, true);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(loadSettings(tmpDir).search.agy.maxPerHour).toBe(27);
  });

  test("GET / injects per-start page token into index.html with no-store and no ACAO", async () => {
    const app = createToolsApp({ pageToken: "tok_test_1234567890abcdef" });
    delete process.env.TOOLS_PAGE_DIR;
    const res = await app.handleRequest(new Request("http://127.0.0.1:3432/"), true);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const html = await res.text();
    expect(html).toContain('<meta name="magpie-page-token" content="tok_test_1234567890abcdef">');
  });

  test("plugin server() starts on ephemeral port 0, serves token-gated UI, and closes cleanly", async () => {
    delete process.env.TOOLS_PAGE_DIR;
    const handle = await pageToolsPlugin.server({ directory: tmpDir }, { port: 0 });
    try {
      expect(handle.ok).toBe(true);
      expect(handle.port).toBeGreaterThan(0);
      const htmlRes = await fetch(`http://127.0.0.1:${handle.port}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("access-control-allow-origin")).toBeNull();
      const html = await htmlRes.text();
      const m = html.match(/name="magpie-page-token"\s+content="([0-9a-f]{64})"/);
      expect(m).toBeTruthy();
      const tok = m![1];

      const unauth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/state`);
      expect(unauth.status).toBe(403);
      expect(unauth.headers.get("access-control-allow-origin")).toBeNull();

      const auth = await fetch(`http://127.0.0.1:${handle.port}/api/ui/state`, {
        headers: { "X-Page-Token": tok, Origin: "null" },
      });
      expect(auth.status).toBe(200);
      expect(auth.headers.get("access-control-allow-origin")).toBe("*");
      const body = await auth.json() as any;
      expect(body.port).toBe(handle.port);
    } finally {
      await handle.close();
    }
  });

  test("ui state masks secrets in response", async () => {
    saveSettings({ search: { perplexity: { apiKey: "pplx-uismokekey99999" } } }, tmpDir);
    const res = await handleRequest(get("/api/ui/state", { "X-Page-Token": PAGE_TOKEN }), true);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("pplx-uismokekey99999");
    const body = JSON.parse(raw);
    expect(body.config.search.perplexity.hasApiKey).toBe(true);
  });

  test("mcp endpoints reject missing/invalid bearer token", async () => {
    const post = (token?: string) => new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect((await handleRequest(post(), true)).status).toBe(401);
    expect((await handleRequest(post("wrong-token"), true)).status).toBe(401);
    expect((await handleRequest(post("test-mcp-token-0123456789abcdef"), true)).status).toBe(200);
  });

  test("mcp endpoints reject non-loopback even with valid token", async () => {
    const req = new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-mcp-token-0123456789abcdef" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect((await handleRequest(req, false)).status).toBe(403);
  });

  test("search tools/list works end-to-end through the mounted server def", async () => {
    const req = new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-mcp-token-0123456789abcdef" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const res = await handleRequest(req, true);
    const body = await res.json() as any;
    const names = body.result.tools.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["web_search", "perplexity_search", "web_fetch", "search_status"]));
  });

  test("gemini-api tools/list exposes all 12 tools", async () => {
    const req = new Request("http://127.0.0.1:3432/mcp/gemini-api", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-mcp-token-0123456789abcdef" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const res = await handleRequest(req, true);
    const body = await res.json() as any;
    expect(body.result.tools).toHaveLength(12);
  });

  test("Mcp-Session-Id request header is preserved in response", async () => {
    const req = new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-mcp-token-0123456789abcdef",
        "Mcp-Session-Id": "client-session-abc",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    const res = await handleRequest(req, true);
    expect(res.headers.get("mcp-session-id")).toBe("client-session-abc");
    const initReq = new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-mcp-token-0123456789abcdef" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    const initRes = await handleRequest(initReq, true);
    expect(initRes.headers.get("mcp-session-id")).toBeTruthy();
    expect(initRes.headers.get("mcp-session-id")).not.toBe("client-session-abc");
  });

  test("search_status runs without any configured backends", async () => {
    const req = new Request("http://127.0.0.1:3432/mcp/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-mcp-token-0123456789abcdef" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_status", arguments: {} } }),
    });
    const res = await handleRequest(req, true);
    const body = await res.json() as any;
    expect(body.result.isError).toBeUndefined();
    const parsed = JSON.parse(body.result.content[0].text);
    expect(parsed.order).toEqual(["codex", "agy", "perplexity", "magpie"]);
    expect(parsed.tiers.agy.circuitOpen).toBe(false);
  });
});

describe("tier2-agy hooks and skills builders", () => {
  test("buildHooksJson uses the real nested agy hook schema", () => {
    const parsed = JSON.parse(buildHooksJson("/abs/path/tier2-tool-gate.mjs"));
    expect(parsed["magpie-agy-tool-gate"].PreToolUse).toHaveLength(1);
    const entry = parsed["magpie-agy-tool-gate"].PreToolUse[0];
    expect(entry.matcher).toBe("*");
    expect(entry.hooks).toHaveLength(1);
    expect(entry.hooks[0].type).toBe("command");
    expect(entry.hooks[0].timeout).toBe(10);
    expect(entry.hooks[0].command).toContain("tier2-tool-gate.mjs");
    expect(entry.hooks[0].command).toContain("search_web");
  });

  test("buildToolGateCommand single-quotes args and uses process.execPath", () => {
    const cmd = buildToolGateCommand("/path with space/tier2-tool-gate.mjs");
    expect(cmd).toContain("'/path with space/tier2-tool-gate.mjs'");
    expect(cmd).toContain("'search_web'");
    expect(cmd.startsWith("'")).toBe(true);
  });

  test("buildSkillsExcludeList covers bundled skills and merges builtin dirs", () => {
    const list = buildSkillsExcludeList("/nonexistent-agy-dir");
    expect(list).toEqual(expect.arrayContaining(["swarm", "plugin", "run-workflow", "generative_ui"]));
    expect(list).not.toContain("*");
    const fakeAgy = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agyfake-"));
    fs.mkdirSync(path.join(fakeAgy, "builtin", "skills", "custom-bundled"), { recursive: true });
    const merged = buildSkillsExcludeList(fakeAgy);
    expect(merged).toContain("custom-bundled");
    fs.rmSync(fakeAgy, { recursive: true, force: true });
  });
});

describe("image model resolution (ChatGPT Image only)", () => {
  test("accepts empty/gpt/codex-prefixed/bare gpt-image models", () => {
    expect(resolveImageModel(undefined, "codex/gpt-image-2")).toBe("codex/gpt-image-2");
    expect(resolveImageModel("", "codex/gpt-image-2")).toBe("codex/gpt-image-2");
    expect(resolveImageModel("gpt", "codex/gpt-image-2")).toBe("codex/gpt-image-2");
    expect(resolveImageModel("codex/gpt-image-2", "codex/gpt-image-2")).toBe("codex/gpt-image-2");
    expect(resolveImageModel("gpt-image-2.5", "codex/gpt-image-2")).toBe("codex/gpt-image-2.5");
  });

  test("rejects non-GPT models", () => {
    for (const bad of ["gemini", "grok", "grok-quality", "google/models/gemini-nano-banana-2.1", "dall-e-3"]) {
      expect(() => resolveImageModel(bad, "codex/gpt-image-2")).toThrow(/only ChatGPT Image models/);
    }
  });
});

describe("image mime detection", () => {
  test("detectImageMime sniffs jpeg/webp/gif/png and data URIs", () => {
    expect(detectImageMime("/9j/4AAQSkZJRgABAQ")).toBe("image/jpeg");
    expect(detectImageMime("UklGRiQAAABXRUJQ")).toBe("image/webp");
    expect(detectImageMime("R0lGODlhAQABAAAA")).toBe("image/gif");
    expect(detectImageMime("iVBORw0KGgoAAAAN")).toBe("image/png");
    expect(detectImageMime("data:image/webp;base64,UklGRiQAAABXRUJQ")).toBe("image/webp");
  });
});

describe("media-store response headers", () => {
  test("files responses carry CORS + content disposition by type", async () => {
    const img = storeBuffer(Buffer.from("x"), "image/png", undefined, tmpDir, "http://x:3432");
    const imgUrl = new URL(img.url);
    const imgRes = serveFile(imgUrl.pathname, imgUrl.searchParams, tmpDir);
    expect(imgRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(imgRes.headers.get("Content-Disposition")).toContain("inline");

    const doc = storeBuffer(Buffer.from("x"), "text/plain", "txt", tmpDir, "http://x:3432");
    const docUrl = new URL(doc.url);
    const docRes = serveFile(docUrl.pathname, docUrl.searchParams, tmpDir);
    expect(docRes.headers.get("Content-Disposition")).toContain("attachment");

    const pdf = storeBuffer(Buffer.from("x"), "application/pdf", "pdf", tmpDir, "http://x:3432");
    const pdfUrl = new URL(pdf.url);
    const pdfRes = serveFile(pdfUrl.pathname, pdfUrl.searchParams, tmpDir);
    expect(pdfRes.headers.get("Content-Disposition")).toContain("inline");
  });
});

describe("resolveRemoteGateway codex override stripping", () => {
  test("user override with /v1 or /agent/<n>/v1 is stripped to base root", () => {
    const mkFile = path.join(tmpDir, "model-keys.json");
    fs.writeFileSync(mkFile, JSON.stringify({ base: "https://gateway.example.com", devices: { server: "sk-srvkey123" } }));
    const a = resolveRemoteGateway("https://gw.example.com/v1", undefined, mkFile);
    expect(a.base).toBe("https://gw.example.com");
    const b = resolveRemoteGateway("https://gw.example.com/agent/pi/v1", undefined, mkFile);
    expect(b.base).toBe("https://gw.example.com");
    const c = resolveRemoteGateway("https://gw.example.com/agent/pi/v1/", undefined, mkFile);
    expect(c.base).toBe("https://gw.example.com");
  });
});

describe("gemini-api keyless offline behavior", () => {
  test("buildCliArgs supports dry_run/schema_only offline shapes", () => {
    const dry = buildCliArgs("generate", { prompt: "hi", dry_run: true }, "").argv;
    expect(dry).toContain("--dry-run");
    expect(dry).not.toContain("--stream=false");
    const cat = buildCliArgs("models", { action: "catalog" }, "").argv;
    expect(cat).toEqual(["models"]);
  });

  test("video/transcribe/image expose the real binary flags", () => {
    const video = buildCliArgs("video", {
      prompt: "v", aspect_ratio: "16:9", resolution: "1080p", resume: "int-1",
      poll_interval: 5, poll_timeout: 600, mime_type: "video/mp4", raw_response: true,
    }, "").argv;
    expect(video).toEqual(expect.arrayContaining([
      "--aspect-ratio", "16:9", "--resolution", "1080p", "--resume", "int-1",
      "--poll-interval", "5s", "--poll-timeout", "600s", "--mime-type", "video/mp4", "--raw-response",
    ]));
    const vidStr = buildCliArgs("video", { prompt: "v", poll_interval: "500ms", poll_timeout: "10m" }, "").argv;
    expect(vidStr).toEqual(expect.arrayContaining(["--poll-interval", "500ms", "--poll-timeout", "10m"]));
    const image = buildCliArgs("image", {
      prompt: "p", aspect_ratio: "1:1", image_size: "1K", output_mime_type: "image/webp",
    }, "").argv;
    expect(image).toEqual(expect.arrayContaining([
      "--aspect-ratio", "1:1", "--image-size", "1K", "--output-mime-type", "image/webp",
    ]));
    const transcribe = buildCliArgs("transcribe", { inputs: ["files/x"], mime_type: "audio/mpeg" }, "").argv;
    expect(transcribe).toEqual(expect.arrayContaining(["--mime-type", "audio/mpeg"]));
  });
});
