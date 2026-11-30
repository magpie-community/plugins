import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  getMagpieConfigDir,
  getPluginStateDir,
  loadConfig,
  resolveModelLimit,
} from "../lib/config.mjs";
import { getUsageFilePath, readGatewayOverview } from "../lib/gateway-usage.mjs";

const ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "MAGPIE_CONFIG_DIR",
  "MAGPIE_CONTEXT_STATE_DIR",
];

function withIsolatedEnv(overrides, fn) {
  const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) {
    if (k in overrides) {
      if (overrides[k] === undefined) delete process.env[k];
      else process.env[k] = overrides[k];
    }
  }
  try {
    return fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

describe("config & model limit resolution", () => {
  test("isolates HOME / MAGPIE_CONFIG_DIR / MAGPIE_CONTEXT_STATE_DIR overrides", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-cfg-env-"));
    try {
      withIsolatedEnv(
        {
          HOME: tmp,
          MAGPIE_CONFIG_DIR: undefined,
          MAGPIE_CONTEXT_STATE_DIR: undefined,
        },
        () => {
          expect(getMagpieConfigDir()).toBe(join(tmp, ".config", "magpie"));
          expect(getPluginStateDir()).toBe(join(tmp, ".config", "magpie", "context-window"));
          expect(getUsageFilePath()).toBe(join(tmp, ".config", "magpie", "usage.jsonl"));
        },
      );

      const customCfg = join(tmp, "custom-magpie");
      const customState = join(tmp, "custom-state");
      withIsolatedEnv(
        {
          MAGPIE_CONFIG_DIR: customCfg,
          MAGPIE_CONTEXT_STATE_DIR: customState,
        },
        () => {
          expect(getMagpieConfigDir()).toBe(customCfg);
          expect(getPluginStateDir()).toBe(customState);
          expect(getUsageFilePath()).toBe(join(customCfg, "usage.jsonl"));
        },
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("loadConfig merges valid file & option overrides and ignores invalid types", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-cfg-load-"));
    try {
      writeFileSync(
        join(tmp, "config.json"),
        JSON.stringify({
          warn_ratio: 0.82,
          comfort_tokens: 420000,
          model_limits: {
            "custom-long-model": 512000,
            bad_bool: true,
            bad_empty: "   ",
            bad_neg: -100,
          },
        }),
        "utf-8",
      );

      const loaded = loadConfig(tmp, {
        warn_ratio: 0.9,
        comfort_tokens: false, // ignored
        model_limits: { "override-model": 640000 },
      });
      expect(loaded.warn_ratio).toBe(0.9);
      expect(loaded.comfort_tokens).toBe(420000);
      expect(loaded.model_limits["custom-long-model"]).toBe(512000);
      expect(loaded.model_limits["override-model"]).toBe(640000);
      expect(loaded.model_limits.bad_bool).toBeUndefined();
      expect(loaded.model_limits.bad_empty).toBeUndefined();
      expect(loaded.model_limits.bad_neg).toBeUndefined();

      // Corrupt config.json falls back cleanly to defaults
      writeFileSync(join(tmp, "config.json"), "{not-valid-json", "utf-8");
      const fallback = loadConfig(tmp);
      expect(fallback.warn_ratio).toBe(DEFAULT_CONFIG.warn_ratio);
      expect(fallback.comfort_tokens).toBe(DEFAULT_CONFIG.comfort_tokens);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("resolveModelLimit matches longest key first and respects overrideLimit", () => {
    expect(resolveModelLimit("claude-sonnet-4-5-1m", DEFAULT_CONFIG)).toBe(1000000);
    expect(resolveModelLimit("anthropic/claude-sonnet-4-5", DEFAULT_CONFIG)).toBe(200000);
    expect(resolveModelLimit("google/gemini-2.5-pro", DEFAULT_CONFIG)).toBe(1000000);
    expect(resolveModelLimit("gpt-4o-mini", DEFAULT_CONFIG)).toBe(128000);
    expect(resolveModelLimit("glm-4-plus", DEFAULT_CONFIG)).toBe(128000);
    expect(resolveModelLimit("glm-5", DEFAULT_CONFIG)).toBe(200000);
    expect(resolveModelLimit("unknown-model", DEFAULT_CONFIG)).toBe(200000);
    expect(resolveModelLimit("gpt-4o-mini", DEFAULT_CONFIG, 500000)).toBe(500000);
  });
});

describe("gateway usage.jsonl tail parser", () => {
  test("returns empty overview when usage.jsonl does not exist", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-gw-missing-"));
    try {
      const ov = readGatewayOverview(DEFAULT_CONFIG, { configDir: tmp });
      expect(ov.exists).toBe(false);
      expect(ov.totalRequests).toBe(0);
      expect(ov.latest).toBeNull();
      expect(ov.recent).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("computes per-row independent limitTokens and usageRatio, and skips malformed/non-numeric lines", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-gw-rows-"));
    try {
      const lines = [
        "{broken-json",
        JSON.stringify([1, 2, 3]),
        // Non-numeric / boolean / negative token fields must be skipped
        JSON.stringify({ t: "2026-11-30T01:00:00Z", model: "gpt-4o", in: "not-a-number", out: 100 }),
        JSON.stringify({ t: "2026-11-30T01:00:01Z", model: "gpt-4o", in: true, out: 100 }),
        JSON.stringify({ t: "2026-11-30T01:00:02Z", model: "gpt-4o", in: -50, out: 100 }),
        // Zero-token row skipped
        JSON.stringify({ t: "2026-11-30T01:00:03Z", model: "gpt-4o", in: 0, out: 0 }),
        // Valid row 1: gpt-4o -> limit 128000
        JSON.stringify({
          route_id: 101,
          t: "2026-11-30T01:00:04Z",
          agent: "codex",
          provider: "openai",
          ep: "/v1/responses",
          model: "gpt-4o",
          in: 12000,
          cache_read: 50000,
          cache_write: 2000,
          out: 1000,
          ms: 350,
          status: 200,
        }),
        // Valid row 2: gemini -> limit 1000000
        JSON.stringify({
          route_id: 102,
          t: "2026-11-30T01:00:05Z",
          agent: "antigravity",
          provider: "google",
          ep: "/v1/gemini:generateContent",
          served: "gemini-2.5-pro",
          in: 10000,
          cache_read: 90000,
          cache_write: 0,
          out: 2000,
          ms: 520,
          status: 200,
        }),
        // Out-of-range timestamp still parses row safely with empty createdAt
        JSON.stringify({
          route_id: 103,
          t: 1e20,
          agent: "claude-code",
          ep: "/v1/messages",
          model: "claude-sonnet-4-5",
          in: 2000,
          cache_read: 8000,
          out: 500,
        }),
      ];
      writeFileSync(join(tmp, "usage.jsonl"), `${lines.join("\n")}\n`, "utf-8");

      const ov = readGatewayOverview(DEFAULT_CONFIG, { configDir: tmp });
      expect(ov.exists).toBe(true);
      expect(ov.totalRequests).toBe(3);
      expect(ov.recent.length).toBe(3);

      // Recent is reversed (newest first)
      const [r103, r102, r101] = ov.recent;
      expect(r101.id).toBe(101);
      expect(r101.protocol).toBe("responses");
      expect(r101.usedTokens).toBe(65000);
      expect(r101.limitTokens).toBe(128000);
      expect(r101.usageRatio).toBeCloseTo(65000 / 128000, 6);

      expect(r102.id).toBe(102);
      expect(r102.protocol).toBe("gemini");
      expect(r102.usedTokens).toBe(102000);
      expect(r102.limitTokens).toBe(1000000);
      expect(r102.usageRatio).toBeCloseTo(102000 / 1000000, 6);
      expect(r102.cacheHitRate).toBeCloseTo(90000 / 100000, 6);

      expect(r103.id).toBe(103);
      expect(r103.protocol).toBe("anthropic");
      expect(r103.ts).toBe(0);
      expect(r103.createdAt).toBe("");
      expect(r103.limitTokens).toBe(200000);
      expect(r103.usageRatio).toBeCloseTo(10500 / 200000, 6);

      expect(ov.summary.byAgent.length).toBe(3);
      expect(ov.summary.byModel.length).toBe(3);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("tail-reads only last 512KB of large usage.jsonl and discards partial leading line", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mcw-gw-tail-"));
    try {
      mkdirSync(tmp, { recursive: true });
      const padLine = JSON.stringify({
        route_id: 1,
        t: "2026-11-30T00:00:00Z",
        agent: "pad-agent",
        model: "gpt-4o",
        in: 100,
        out: 10,
        note: "x".repeat(450),
      });
      // Build >650KB file so first rows are well outside the 512KB tail window
      const headLines = Array.from({ length: 1300 }, () => padLine);
      const tailOld = JSON.stringify({
        route_id: 9991,
        t: "2026-11-30T02:00:00Z",
        agent: "tail-agent",
        model: "gpt-5",
        in: 4000,
        cache_read: 6000,
        out: 500,
      });
      const tailNew = JSON.stringify({
        route_id: 9992,
        t: "2026-11-30T02:01:00Z",
        agent: "tail-agent",
        model: "claude-opus-4-1m",
        in: 2000,
        cache_read: 18000,
        out: 1000,
      });
      const content = `${headLines.join("\n")}\n${tailOld}\n${tailNew}\n`;
      expect(Buffer.byteLength(content, "utf-8")).toBeGreaterThan(512 * 1024);
      writeFileSync(join(tmp, "usage.jsonl"), content, "utf-8");

      const ov = readGatewayOverview(DEFAULT_CONFIG, { configDir: tmp });
      expect(ov.exists).toBe(true);
      // Should NOT have parsed all 1302 lines (only tail 512KB)
      expect(ov.totalRequests).toBeLessThan(1302);
      expect(ov.totalRequests).toBeGreaterThan(2);
      expect(ov.latest.id).toBe(9992);
      expect(ov.latest.limitTokens).toBe(1000000);
      expect(ov.recent[1].id).toBe(9991);
      expect(ov.recent[1].limitTokens).toBe(400000);

      // Incremental append triggers cache invalidation and picks up newly appended row
      const appended = JSON.stringify({
        route_id: 9993,
        t: "2026-11-30T02:02:00Z",
        agent: "tail-agent",
        model: "deepseek-chat",
        in: 3000,
        out: 200,
      });
      writeFileSync(join(tmp, "usage.jsonl"), `${content}${appended}\n`, "utf-8");
      const ov2 = readGatewayOverview(DEFAULT_CONFIG, { configDir: tmp, limitOverride: 256000 });
      expect(ov2.latest.id).toBe(9993);
      expect(ov2.latest.limitTokens).toBe(256000);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
