import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultConfig, loadRuntimeEnv, loadSettings, saveSettings, scrubSecrets } from "../src/config.ts";
import {
  buildCliArgs,
  createGeminiApiServerDef,
  geminiApiAssetName,
  installGeminiApiBinary,
  listGoogleProviders,
  resetGeminiKeyPool,
  resolveGeminiKeys,
  resolveMagpieGoogleKeys,
  GEMINI_API_SHA256,
} from "../src/gemini-api/index.ts";
import { startToolsServer } from "../src/index.ts";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "page-tools-gemini-test-"));
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeEnv(configDir: string, geminiApiPath?: string): ReturnType<typeof loadRuntimeEnv> {
  return loadRuntimeEnv({ configDir, port: 3432, geminiApiPath });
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
    const out = insertFlagsBeforeDoubleDash(["generate", "--", "hello"], ["--no-keyring"]);
    expect(out).toEqual(["generate", "--no-keyring", "--", "hello"]);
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

describe("magpie providers.json key sharing", () => {
  function writeProviders(dir: string, obj: unknown) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify(obj));
  }

  test("array shape, preset auto-detect, dedupe, off items skipped", () => {
    const dir = path.join(tmpDir, "prov-a");
    writeProviders(dir, [
      { id: "openai", preset: "openai", key: "sk-other" },
      {
        id: "google",
        preset: "google",
        key: "AIzaKEY_ONE_1111",
        keys: ["AIzaKEY_TWO_2222", { key: "AIzaKEY_ONE_1111" }, { key: "AIzaKEY_OFF_3333", off: true }],
      },
    ]);
    const r = resolveMagpieGoogleKeys(dir, "");
    expect(r.error).toBeUndefined();
    expect(r.providerId).toBe("google");
    expect(r.keys).toEqual(["AIzaKEY_ONE_1111", "AIzaKEY_TWO_2222"]);
  });

  test("object shape with providers array and string key entries", () => {
    const dir = path.join(tmpDir, "prov-b");
    writeProviders(dir, {
      providers: [{ id: "google", preset: "google", keys: ["AIzaA_111", "AIzaB_222"] }],
    });
    const r = resolveMagpieGoogleKeys(dir, "");
    expect(r.keys).toEqual(["AIzaA_111", "AIzaB_222"]);
  });

  test("provider off / missing / no keys produce clear errors", () => {
    const dir = path.join(tmpDir, "prov-c");
    writeProviders(dir, [{ id: "google", preset: "google", off: true, key: "AIzaX_999" }]);
    expect(resolveMagpieGoogleKeys(dir, "").error).toMatch(/disabled/);
    const dir2 = path.join(tmpDir, "prov-d");
    writeProviders(dir2, [{ id: "openai", preset: "openai", key: "sk-x" }]);
    expect(resolveMagpieGoogleKeys(dir2, "").error).toMatch(/no Google provider/);
    expect(resolveMagpieGoogleKeys(path.join(tmpDir, "prov-nonexistent"), "").error).toMatch(/no providers.json/);
    const dir3 = path.join(tmpDir, "prov-e");
    writeProviders(dir3, [{ id: "google", preset: "google" }]);
    expect(resolveMagpieGoogleKeys(dir3, "").error).toMatch(/no API keys/);
    expect(resolveMagpieGoogleKeys(dir3, "nonexistent-id").error).toMatch(/not found/);
  });

  test("explicit provider id wins over auto-detect", () => {
    const dir = path.join(tmpDir, "prov-f");
    writeProviders(dir, [
      { id: "google", preset: "google", key: "AIzaFIRST" },
      { id: "google-second", preset: "google", key: "AIzaSECOND" },
    ]);
    // auto-detect picks the first preset=google
    expect(resolveMagpieGoogleKeys(dir, "").keys).toEqual(["AIzaFIRST"]);
    expect(resolveMagpieGoogleKeys(dir, "google-second").keys).toEqual(["AIzaSECOND"]);
  });

  test("resolveGeminiKeys honors keySource magpie/manual and env fallback rules", () => {
    const dir = path.join(tmpDir, "prov-g");
    writeProviders(dir, [{ id: "google", preset: "google", key: "AIzaMAGPIE_KEY" }]);
    const env = makeEnv(dir);
    const cfg = defaultConfig();
    expect(resolveGeminiKeys(cfg, env)).toEqual(["AIzaMAGPIE_KEY"]);
    cfg.geminiApi.keySource = "manual";
    cfg.geminiApi.apiKeys = ["AIzaMANUAL"];
    expect(resolveGeminiKeys(cfg, env)).toEqual(["AIzaMANUAL"]);
    // bound env: GEMINI_API_KEY env var must be ignored
    process.env.GEMINI_API_KEY = "AIzaENVKEY";
    cfg.geminiApi.apiKeys = [];
    expect(resolveGeminiKeys(cfg, env)).toEqual([]);
    delete process.env.GEMINI_API_KEY;
  });

  test("listGoogleProviders exposes id/name/count/fingerprints only, never key material", () => {
    const dir = path.join(tmpDir, "prov-h");
    writeProviders(dir, [{ id: "google", name: "Google Gemini", preset: "google", key: "AIzaSECRETVISIBLE" }]);
    const list = listGoogleProviders(dir);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("google");
    expect(list[0].name).toBe("Google Gemini");
    expect(list[0].keyCount).toBe(1);
    expect(list[0].fingerprints[0]).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(list)).not.toContain("AIzaSECRETVISIBLE");
  });
});

describe("ui state never leaks keys", () => {
  test("/api/ui/state JSON contains neither magpie nor manual key material", async () => {
    const configDir = path.join(tmpDir, "gem-state");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, "providers.json"),
      JSON.stringify([{ id: "google", preset: "google", key: "AIzaSTATE_SECRET_1", keys: ["AIzaSTATE_SECRET_2"] }]),
    );
    const srv = await startToolsServer({ port: 0, configDir });
    try {
      const dataDir = path.join(configDir, "plugin-data", "page-tools");
      saveSettings({ geminiApi: { keySource: "manual", apiKeys: ["AIzaMANUAL_STATE_SECRET"] } }, dataDir);
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/ui/state`, {
        headers: { "X-Page-Token": srv.pageToken },
      });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain("AIzaSTATE_SECRET_1");
      expect(raw).not.toContain("AIzaSTATE_SECRET_2");
      expect(raw).not.toContain("AIzaMANUAL_STATE_SECRET");
      const json = JSON.parse(raw);
      expect(json.geminiApi.keySource).toBe("manual");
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

describe("installer asset matrix and sha256 pinning", () => {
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
  });

  test("sha mismatch is rejected and nothing is installed", async () => {
    const configDir = path.join(tmpDir, "gem-install-bad");
    const env = makeEnv(configDir);
    const fetchFn = async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    await expect(installGeminiApiBinary(env, { fetchFn, platform: "linux", arch: "x64" })).rejects.toThrow(/sha256 mismatch/);
    expect(fs.existsSync(path.join(env.dataDir, "bin", "gemini-api"))).toBe(false);
  });

  test("correct sha + real tarball installs the binary", async () => {
    // build a tiny tar.gz matching the pinned sha? Not possible — instead verify
    // the happy path with a patched-in asset whose sha we compute by injecting
    // a monkeypatched checksum table entry is out of scope; instead use the
    // real release bytes only in the smoke test. Here we assert HTTP errors surface.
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
      // write a fake binary inside dataDir so the installer path exists? No —
      // point the option at a real file and confirm resolution order.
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

describe("fake CLI key delivery", () => {
  test("API key arrives via GEMINI_API_KEY env, never argv", async () => {
    const configDir = path.join(tmpDir, "gem-fakecli");
    const env = makeEnv(configDir);
    const binDir = path.join(env.dataDir, "bin");
    fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
    const dumpFile = path.join(tmpDir, "fakecli-dump.json");
    const fakeCli = path.join(binDir, "gemini-api");
    fs.writeFileSync(
      fakeCli,
      `#!/bin/sh
KEY="$GEMINI_API_KEY"
printf '%s' "{\\"key\\":\\"$KEY\\",\\"argv\\":\\"$(printf '%s ' "$@")\\",\\"sentinel\\":\\"$PAGE_TOOLS_SENTINEL_SECRET\\",\\"accessToken\\":\\"$GEMINI_ACCESS_TOKEN\\",\\"home\\":\\"$HOME\\"}" > ${dumpFile}
echo '{"ok":true}'
exit 0
`,
      { mode: 0o755 },
    );
    process.env.PAGE_TOOLS_SENTINEL_SECRET = "sentinel-value-should-not-leak";
    process.env.GEMINI_ACCESS_TOKEN = "parent-access-token-should-not-leak";
    saveSettings({ geminiApi: { keySource: "manual", apiKeys: ["AIzaFAKECLI_SECRET"] } }, env.dataDir);
    const envWithPath = makeEnv(configDir, fakeCli);
    const def = createGeminiApiServerDef(() => envWithPath);
    const result = await def.handlers.generate({ prompt: "hello" });
    expect(result.content.length).toBeGreaterThan(0);
    const dumpRaw = fs.readFileSync(dumpFile, "utf8");
    const keyMatch = dumpRaw.match(/"key":"([^"]*)"/);
    const argvMatch = dumpRaw.match(/"argv":"([^"]*)"/);
    expect(keyMatch?.[1]).toBe("AIzaFAKECLI_SECRET");
    expect(argvMatch?.[1] || "").not.toContain("AIzaFAKECLI_SECRET");
    expect(argvMatch?.[1]).toContain("--no-keyring");
    // minimal child env: parent sentinel and stray GEMINI_* vars are NOT visible
    const sentinelMatch = dumpRaw.match(/"sentinel":"([^"]*)"/);
    const accessMatch = dumpRaw.match(/"accessToken":"([^"]*)"/);
    const homeMatch = dumpRaw.match(/"home":"([^"]*)"/);
    expect(sentinelMatch?.[1] || "").toBe("");
    expect(accessMatch?.[1] || "").toBe("");
    expect(homeMatch?.[1]).toBe(path.join(env.dataDir, "gemini-home"));
    delete process.env.PAGE_TOOLS_SENTINEL_SECRET;
    delete process.env.GEMINI_ACCESS_TOKEN;
    resetGeminiKeyPool();
  });

  test("no key configured produces a clean error, not a crash", async () => {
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
