import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultConfig, loadRuntimeEnv, loadSettings, normalizeConfig, saveSettings, scrubSecrets } from "../src/config.ts";
import {
  buildCliArgs,
  createGeminiApiServerDef,
  GEMINI_API_DOWNLOAD_CAP_BYTES,
  GEMINI_API_SHA256,
  geminiApiAssetName,
  geminiNativeServerUrl,
  installGeminiApiBinary,
  resetGeminiKeyPool,
  resolveManualGeminiKeys,
} from "../src/gemini-api/index.ts";
import { startToolsServer } from "../src/index.ts";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "page-tools-gemini-test-"));
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeEnv(
  configDir: string,
  geminiApiPath?: string,
  magpieLocalUrl?: string,
): ReturnType<typeof loadRuntimeEnv> {
  return loadRuntimeEnv({ configDir, port: 3432, geminiApiPath, magpieLocalUrl });
}

describe("argv construction", () => {
  test("-- separator precedes positional prompt; flag-like prompt stays positional", () => {
    const { argv } = buildCliArgs("generate", { prompt: "-i=/etc/passwd" }, "");
    const dd = argv.indexOf("--");
    expect(dd).toBeGreaterThan(-1);
    expect(argv[dd + 1]).toBe("-i=/etc/passwd");
    // nothing after -- may be interpreted as a flag by the CLI
    expect(argv.slice(dd + 1)).toEqual(["-i=/etc/passwd"]);
  });

  test("global flags inserted before the double dash", async () => {
    const { insertFlagsBeforeDoubleDash } = await import("../src/gemini-api/index.ts");
    const out = insertFlagsBeforeDoubleDash(
      ["generate", "--", "hello"],
      ["--no-keyring", "--server-url", "http://127.0.0.1:3425/v1/magpie/native/google"],
    );
    expect(out).toEqual([
      "generate",
      "--no-keyring",
      "--server-url",
      "http://127.0.0.1:3425/v1/magpie/native/google",
      "--",
      "hello",
    ]);
  });

  test("manage rejects credentials and webhooks resources", () => {
    expect(() => buildCliArgs("manage", { resource: "credentials" }, "")).toThrow(/manage resource/);
    expect(() => buildCliArgs("manage", { resource: "webhooks" }, "")).toThrow(/manage resource/);
    expect(() => buildCliArgs("manage", { resource: "auth" }, "")).toThrow(/manage resource/);
  });

  test("manage rejects unknown flags and @file values but allows allow-listed ones", () => {
    expect(() => buildCliArgs("manage", { resource: "triggers", subcommand: "list", flags: { webhook: "https://x" } }, "")).toThrow(/not allowed/);
    expect(() => buildCliArgs("manage", { resource: "triggers", subcommand: "list", flags: { "api-key": "x" } }, "")).toThrow(/not allowed/);
    expect(() => buildCliArgs("manage", { resource: "environments", subcommand: "create", flags: { "custom-config": "@/etc/passwd" } }, "")).toThrow(/@file|file path/i);
    const ok = buildCliArgs("manage", { resource: "triggers", subcommand: "list", flags: { all: true, "page-size": 10 } }, "");
    expect(ok.argv).toContain("--all");
    expect(ok.argv).toContain("--page-size");
  });

  test("manage usage maps to the global --usage flag", () => {
    const { argv } = buildCliArgs("manage", { resource: "usage" }, "");
    expect(argv).toContain("--usage");
  });
});

describe("per-tool toggles", () => {
  test("manage hidden by default; reappears when enabled; disabled tool call errors", async () => {
    const configDir = path.join(tmpDir, "gem-toggle");
    const env = makeEnv(configDir);
    const def = createGeminiApiServerDef(() => env);
    const names = def.tools.map((t) => t.name);
    expect(names).toHaveLength(12);
    expect(names).not.toContain("manage");
    expect(names).toContain("generate");

    saveSettings({ geminiApi: { tools: { manage: true, generate: false } } }, env.dataDir);
    const names2 = def.tools.map((t) => t.name);
    expect(names2).toContain("manage");
    expect(names2).not.toContain("generate");

    await expect(def.handlers.generate({ prompt: "hi" })).rejects.toThrow(/disabled/);
    resetGeminiKeyPool();
  });
});

describe("magpie native route and config validation", () => {
  test("defaults to native route pointing at /v1/magpie/native/google", () => {
    const dir = path.join(tmpDir, "native-default");
    const env = makeEnv(dir, undefined, "http://127.0.0.1:4425");
    const cfg = defaultConfig();
    expect(cfg.geminiApi.keySource).toBe("native");
    expect(cfg.geminiApi.nativeProvider).toBe("google");
    expect(geminiNativeServerUrl(env, cfg)).toBe("http://127.0.0.1:4425/v1/magpie/native/google");
  });

  test("legacy keySource 'magpie' normalizes to 'native'", () => {
    const cfg = normalizeConfig({ geminiApi: { keySource: "magpie", magpieProvider: "openai" } });
    expect(cfg.geminiApi.keySource).toBe("native");
    expect(cfg.geminiApi.nativeProvider).toBe("google");
  });

  test("invalid nativeProvider is rejected by saveSettings, UI config API, and URL builder", async () => {
    const configDir = path.join(tmpDir, "native-invalid");
    const srv = await startToolsServer({ port: 0, configDir });
    try {
      for (const bad of ["../admin", "google/extra", "a?b=1", "a#b", "has space", "..", "-leading"]) {
        const res = await fetch(`http://127.0.0.1:${srv.port}/api/ui/config`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Page-Token": srv.pageToken },
          body: JSON.stringify({ geminiApi: { nativeProvider: bad } }),
        });
        expect(res.status).toBe(400);
      }
      // empty string resets to "google"
      const okEmpty = await fetch(`http://127.0.0.1:${srv.port}/api/ui/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Page-Token": srv.pageToken },
        body: JSON.stringify({ geminiApi: { nativeProvider: "" } }),
      });
      expect(okEmpty.status).toBe(200);
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      expect(loadSettings(dataDir).geminiApi.nativeProvider).toBe("google");

      // valid custom id is accepted
      const okCustom = await fetch(`http://127.0.0.1:${srv.port}/api/ui/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Page-Token": srv.pageToken },
        body: JSON.stringify({ geminiApi: { nativeProvider: "google-work" } }),
      });
      expect(okCustom.status).toBe(200);
      expect(loadSettings(dataDir).geminiApi.nativeProvider).toBe("google-work");

      // direct URL builder guard
      const env = makeEnv(configDir);
      const tampered = defaultConfig();
      tampered.geminiApi.nativeProvider = "../models";
      expect(() => geminiNativeServerUrl(env, tampered)).toThrow(/invalid Magpie native provider/);
    } finally {
      await srv.close();
    }
  });

  test("resolveManualGeminiKeys honors apiKeys and ignores env GEMINI_API_KEY when bound", () => {
    const dir = path.join(tmpDir, "manual-keys");
    const env = makeEnv(dir);
    const cfg = defaultConfig();
    cfg.geminiApi.keySource = "manual";
    cfg.geminiApi.apiKeys = ["AIzaMANUAL"];
    expect(resolveManualGeminiKeys(cfg, env)).toEqual(["AIzaMANUAL"]);
    // bound env: GEMINI_API_KEY env var must be ignored
    process.env.GEMINI_API_KEY = "AIzaENVKEY";
    cfg.geminiApi.apiKeys = [];
    expect(resolveManualGeminiKeys(cfg, env)).toEqual([]);
    delete process.env.GEMINI_API_KEY;
  });
});

describe("ui state never leaks keys", () => {
  test("/api/ui/state JSON contains neither gatewayKey nor manual key material", async () => {
    const configDir = path.join(tmpDir, "gem-state");
    fs.mkdirSync(configDir, { recursive: true });
    // Even if providers.json exists in configDir, page-tools never reads or leaks it.
    fs.writeFileSync(
      path.join(configDir, "providers.json"),
      JSON.stringify([{ id: "google", preset: "google", key: "AIzaPROVIDERS_SHOULD_NOT_BE_READ" }]),
    );
    const srv = await startToolsServer({ port: 0, configDir });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      saveSettings(
        {
          geminiApi: {
            keySource: "manual",
            gatewayKey: "sk-magpie-gateway-secret-123456",
            apiKeys: ["AIzaMANUAL_STATE_SECRET"],
          },
        },
        dataDir,
      );
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/ui/state`, {
        headers: { "X-Page-Token": srv.pageToken },
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain("AIzaPROVIDERS_SHOULD_NOT_BE_READ");
      expect(raw).not.toContain("sk-magpie-gateway-secret-123456");
      expect(raw).not.toContain("AIzaMANUAL_STATE_SECRET");
      const json = JSON.parse(raw);
      expect(json.geminiApi.keySource).toBe("manual");
      expect(json.config.geminiApi.hasGatewayKey).toBe(true);
      expect(json.config.geminiApi.manualKeyCount).toBe(1);
    } finally {
      await srv.close();
    }
  });

  test("scrubSecrets removes exact key literals", () => {
    const out = scrubSecrets("failed with AIzaEXACT_KEY_123456789 status 401", ["AIzaEXACT_KEY_123456789"]);
    expect(out).not.toContain("AIzaEXACT_KEY_123456789");
    // AIza pattern scrubbed even without a literal
    expect(scrubSecrets("key AIzaSomeKeyAbcd123 was rejected")).not.toContain("AIzaSomeKeyAbcd123");
  });
});

describe("installer asset matrix, download cap, and sha256 pinning", () => {
  test("asset names per platform/arch", () => {
    expect(geminiApiAssetName("darwin", "arm64")).toBe("gemini-api_Darwin_arm64.tar.gz");
    expect(geminiApiAssetName("darwin", "x64")).toBe("gemini-api_Darwin_x86_64.tar.gz");
    expect(geminiApiAssetName("linux", "arm64")).toBe("gemini-api_Linux_arm64.tar.gz");
    expect(geminiApiAssetName("linux", "x64")).toBe("gemini-api_Linux_x86_64.tar.gz");
    expect(geminiApiAssetName("win32", "arm64")).toBe("gemini-api_Windows_arm64.zip");
    expect(geminiApiAssetName("win32", "x64")).toBe("gemini-api_Windows_x86_64.zip");
    expect(() => geminiApiAssetName("freebsd", "x64")).toThrow(/unsupported/);
    for (const asset of Object.keys(GEMINI_API_SHA256)) {
      expect(GEMINI_API_SHA256[asset]).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(GEMINI_API_DOWNLOAD_CAP_BYTES).toBeGreaterThanOrEqual(20 * 1024 * 1024);
    expect(GEMINI_API_DOWNLOAD_CAP_BYTES).toBeLessThanOrEqual(64 * 1024 * 1024);
  });

  test("sha mismatch is rejected and nothing is installed", async () => {
    const configDir = path.join(tmpDir, "gem-install-bad");
    const env = makeEnv(configDir);
    const fetchFn = async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    await expect(installGeminiApiBinary(env, { fetchFn, platform: "linux", arch: "x64" })).rejects.toThrow(/sha256 mismatch/);
    expect(fs.existsSync(path.join(env.dataDir, "bin", "gemini-api"))).toBe(false);
  });

  test("oversized Content-Length is rejected before buffering", async () => {
    const configDir = path.join(tmpDir, "gem-install-cap-header");
    const env = makeEnv(configDir);
    const fetchFn = async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-length": String(GEMINI_API_DOWNLOAD_CAP_BYTES + 1) },
      });
    await expect(installGeminiApiBinary(env, { fetchFn, platform: "linux", arch: "x64" })).rejects.toThrow(/too large/);
    expect(fs.existsSync(path.join(env.dataDir, "bin", "gemini-api"))).toBe(false);
  });

  test("oversized streamed body without Content-Length is aborted mid-stream", async () => {
    const configDir = path.join(tmpDir, "gem-install-cap-stream");
    const env = makeEnv(configDir);
    let chunksSent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent++;
        controller.enqueue(new Uint8Array(1024));
        if (chunksSent >= 100) controller.close();
      },
    });
    const fetchFn = async () => new Response(stream, { status: 200 });
    await expect(
      installGeminiApiBinary(env, { fetchFn, platform: "linux", arch: "x64", maxBytes: 4096 }),
    ).rejects.toThrow(/too large/);
    expect(chunksSent).toBeLessThan(20);
    expect(fs.existsSync(path.join(env.dataDir, "bin", "gemini-api"))).toBe(false);
  });

  test("HTTP errors surface cleanly", async () => {
    const configDir = path.join(tmpDir, "gem-install-http");
    const env = makeEnv(configDir);
    const fetchFn = async () => new Response("nope", { status: 404 });
    await expect(installGeminiApiBinary(env, { fetchFn })).rejects.toThrow(/HTTP 404/);
  });
});

describe("binaryPath is not UI-writable", () => {
  test("UI config POST of geminiApi.binaryPath has no effect; plugin option wins", async () => {
    const configDir = path.join(tmpDir, "gem-binpath");
    const srv = await startToolsServer({ port: 0, configDir });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      const fakeCli = path.join(tmpDir, "fake-cli-opt");
      fs.writeFileSync(fakeCli, "#!/bin/sh\necho hi\n", { mode: 0o755 });

      // attempt to set binaryPath through the UI config API
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/ui/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Page-Token": srv.pageToken },
        body: JSON.stringify({ geminiApi: { binaryPath: fakeCli } }),
      });
      expect(res.status).toBe(200);
      const cfg = loadSettings(dataDir) as any;
      expect(cfg.geminiApi.binaryPath).toBeUndefined();

      // without the plugin option there is no binary
      const envNoOpt = loadRuntimeEnv({ configDir, port: srv.port });
      const { geminiApiBinaryPath } = await import("../src/gemini-api/index.ts");
      expect(geminiApiBinaryPath(envNoOpt)).toBeNull();

      // the plugin option wins when valid
      const envOpt = loadRuntimeEnv({ configDir, port: srv.port, geminiApiPath: fakeCli });
      expect(envOpt.geminiApiPath).toBe(fakeCli);
      expect(geminiApiBinaryPath(envOpt)).toBe(fakeCli);

      // invalid option values are ignored
      expect(loadRuntimeEnv({ configDir, port: srv.port, geminiApiPath: "relative/path" }).geminiApiPath).toBeUndefined();
      expect(loadRuntimeEnv({ configDir, port: srv.port, geminiApiPath: "/nonexistent/abs" }).geminiApiPath).toBeUndefined();
    } finally {
      await srv.close();
    }
  });
});

describe("key rotation round-robin", () => {
  test("3 keys rotate across consecutive picks; rested keys are skipped", async () => {
    const { pickGeminiKey, restGeminiKey, resetGeminiKeyPool } = await import("../src/gemini-api/index.ts");
    resetGeminiKeyPool();
    const keys = ["k1", "k2", "k3"];
    const picks = [pickGeminiKey(keys), pickGeminiKey(keys), pickGeminiKey(keys)];
    expect(new Set(picks).size).toBe(3);
    // a rested key is skipped
    restGeminiKey("k1");
    for (let i = 0; i < 6; i++) {
      expect(pickGeminiKey(keys)).not.toBe("k1");
    }
    resetGeminiKeyPool();
  });
});

describe("fake CLI execution: native route, manual keys, and output scrubbing", () => {
  function writeDumpCli(binPath: string, dumpFile: string, echoStdout: string) {
    fs.mkdirSync(path.dirname(binPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      binPath,
      `#!/bin/sh
printf '%s' "{\\"key\\":\\"$GEMINI_API_KEY\\",\\"hasKey\\":\\"\${GEMINI_API_KEY:+yes}\\",\\"argv\\":\\"$(printf '%s ' "$@")\\",\\"sentinel\\":\\"$PAGE_TOOLS_SENTINEL_SECRET\\",\\"accessToken\\":\\"$GEMINI_ACCESS_TOKEN\\",\\"home\\":\\"$HOME\\"}" > ${dumpFile}
printf '%s\\n' ${echoStdout}
exit 0
`,
      { mode: 0o755 },
    );
  }

  test("native mode passes --server-url to Magpie native route, leaves GEMINI_API_KEY unset on loopback, and ignores providers.json", async () => {
    const configDir = path.join(tmpDir, "gem-fakecli-native");
    fs.mkdirSync(configDir, { recursive: true });
    // Put a decoy providers.json in configDir to confirm it is never read.
    fs.writeFileSync(
      path.join(configDir, "providers.json"),
      JSON.stringify([{ id: "google", preset: "google", key: "AIzaDECOY_MUST_NOT_PASS" }]),
    );
    const env = makeEnv(configDir, undefined, "http://127.0.0.1:4567");
    const dumpFile = path.join(tmpDir, "fakecli-native-dump.json");
    const fakeCli = path.join(env.dataDir, "bin", "gemini-api");
    writeDumpCli(fakeCli, dumpFile, `'{"ok":true}'`);

    process.env.PAGE_TOOLS_SENTINEL_SECRET = "sentinel-value-should-not-leak";
    process.env.GEMINI_ACCESS_TOKEN = "parent-access-token-should-not-leak";
    process.env.GEMINI_API_KEY = "AIzaPARENT_SHOULD_NOT_LEAK";
    const envWithPath = makeEnv(configDir, fakeCli, "http://127.0.0.1:4567");
    const def = createGeminiApiServerDef(() => envWithPath);
    const result = await def.handlers.generate({ prompt: "hello" });
    expect(result.content.length).toBeGreaterThan(0);

    const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
    expect(dump.hasKey).toBe("");
    expect(dump.key).toBe("");
    expect(dump.argv).toContain("--server-url http://127.0.0.1:4567/v1/magpie/native/google");
    expect(dump.argv).toContain("--no-keyring");
    expect(dump.argv).toContain("--no-interactive");
    expect(dump.argv.indexOf("--server-url")).toBeLessThan(dump.argv.indexOf("-- hello"));
    expect(dump.sentinel).toBe("");
    expect(dump.accessToken).toBe("");
    expect(dump.home).toBe(path.join(env.dataDir, "gemini-home"));

    delete process.env.PAGE_TOOLS_SENTINEL_SECRET;
    delete process.env.GEMINI_ACCESS_TOKEN;
    delete process.env.GEMINI_API_KEY;
  });

  test("native mode with gatewayKey passes it via GEMINI_API_KEY env only and scrubs it from success output", async () => {
    const configDir = path.join(tmpDir, "gem-fakecli-native-gwkey");
    const env = makeEnv(configDir, undefined, "http://127.0.0.1:4568");
    const dumpFile = path.join(tmpDir, "fakecli-native-gwkey-dump.json");
    const fakeCli = path.join(env.dataDir, "bin", "gemini-api");
    // Simulate a CLI that accidentally prints the gateway key in a successful response
    writeDumpCli(fakeCli, dumpFile, `"echoed-secret:$GEMINI_API_KEY"`);

    saveSettings(
      {
        geminiApi: {
          keySource: "native",
          nativeProvider: "google-alt",
          gatewayKey: "gw-custom-secret-token-999",
        },
      },
      env.dataDir,
    );
    const envWithPath = makeEnv(configDir, fakeCli, "http://127.0.0.1:4568");
    const def = createGeminiApiServerDef(() => envWithPath);
    const result = await def.handlers.generate({ prompt: "hello" });

    const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
    expect(dump.key).toBe("gw-custom-secret-token-999");
    expect(dump.argv).not.toContain("gw-custom-secret-token-999");
    expect(dump.argv).toContain("--server-url http://127.0.0.1:4568/v1/magpie/native/google-alt");

    const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(text).toContain("echoed-secret:***");
    expect(text).not.toContain("gw-custom-secret-token-999");
  });

  test("manual mode omits --server-url, delivers key via GEMINI_API_KEY env only, and scrubs success output", async () => {
    const configDir = path.join(tmpDir, "gem-fakecli-manual");
    const env = makeEnv(configDir);
    const dumpFile = path.join(tmpDir, "fakecli-manual-dump.json");
    const fakeCli = path.join(env.dataDir, "bin", "gemini-api");
    writeDumpCli(fakeCli, dumpFile, `"ok key=$GEMINI_API_KEY"`);

    saveSettings({ geminiApi: { keySource: "manual", apiKeys: ["AIzaFAKECLI_SECRET"] } }, env.dataDir);
    const envWithPath = makeEnv(configDir, fakeCli);
    const def = createGeminiApiServerDef(() => envWithPath);
    const result = await def.handlers.generate({ prompt: "hello" });

    const dump = JSON.parse(fs.readFileSync(dumpFile, "utf8"));
    expect(dump.key).toBe("AIzaFAKECLI_SECRET");
    expect(dump.argv).not.toContain("AIzaFAKECLI_SECRET");
    expect(dump.argv).not.toContain("--server-url");
    expect(dump.argv).toContain("--no-keyring");

    const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(text).not.toContain("AIzaFAKECLI_SECRET");
    expect(text).toContain("ok key=***");
    resetGeminiKeyPool();
  });

  test("a settings patch never reaches the prototype every object shares", () => {
    const env = makeEnv(path.join(tmpDir, "gem-proto"));
    const patch = JSON.parse('{"__proto__":{"pageToolsLeak":"yes"},"geminiApi":{"__proto__":{"pageToolsLeak":"yes"},"tools":{"generate":false}},"constructor":{"pageToolsLeak":"yes"}}');
    try {
      saveSettings(patch, env.dataDir);
      expect(({} as any).pageToolsLeak).toBeUndefined();
      expect((Object as any).pageToolsLeak).toBeUndefined();
      expect(loadSettings(env.dataDir).geminiApi.tools.generate).toBe(false);
    } finally {
      delete (Object.prototype as any).pageToolsLeak;
      delete (Object as any).pageToolsLeak;
    }
  });

  test("manual mode with no key configured produces a clean error, not a crash", async () => {
    const configDir = path.join(tmpDir, "gem-nokey");
    const env = makeEnv(configDir);
    const binDir = path.join(env.dataDir, "bin");
    fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
    const fakeCli = path.join(binDir, "gemini-api");
    fs.writeFileSync(fakeCli, "#!/bin/sh\necho hi\n", { mode: 0o755 });
    saveSettings({ geminiApi: { keySource: "manual" } }, env.dataDir);
    const envWithPath = makeEnv(configDir, fakeCli);
    const def = createGeminiApiServerDef(() => envWithPath);
    await expect(def.handlers.generate({ prompt: "hi" })).rejects.toThrow(/no Gemini API keys/);
    resetGeminiKeyPool();
  });
});
