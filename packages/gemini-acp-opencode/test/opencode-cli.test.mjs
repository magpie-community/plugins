import { after, before, describe, it } from "node:test"
import { spawn } from "node:child_process"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  applyLightweightOpencodeEnv,
  applySystemProxyEnv,
  catalogCachePath,
  cleanModelName,
  createIsolatedWorkspace,
  deleteOrphanSession,
  deleteSessionCli,
  ensureLoopbackNoProxy,
  FALLBACK_MODELS,
  findOpencodeCli,
  formatRpcError,
  invalidateOpencodeCliCache,
  killProcessTree,
  killProcessTreeSync,
  LIGHTWEIGHT_OPENCODE_ENV,
  parseAuthList,
  parseWinSystemProxy,
  pickResolvedCandidate,
  probeAcpCatalog,
  probeAuth,
  readCachedCatalog,
  removeDirSafe,
  removeDirSyncSafe,
  resolveCmdShim,
  stripAnsi,
  warmWinSystemProxy,
  writeCachedCatalog,
} from "../lib/opencode-cli.mjs"
import * as opencodeV1 from "../opencode.mjs"
import { MOCK_ACP_PATH, withEnv, withTempDir } from "./helpers/test-utils.mjs"

describe("lib/opencode-cli.mjs & opencode.mjs", () => {
  const previousStateDir = process.env.OPENCODE_ACP_STATE_DIR
  const previousAccountsDir = process.env.OPENCODE_ACP_ACCOUNTS_DIR
  let stateDir
  let accountsRoot
  before(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-catalog-state-"))
    accountsRoot = path.join(stateDir, "accounts")
    process.env.OPENCODE_ACP_STATE_DIR = stateDir
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = accountsRoot
  })
  after(async () => {
    if (previousStateDir === undefined) delete process.env.OPENCODE_ACP_STATE_DIR
    else process.env.OPENCODE_ACP_STATE_DIR = previousStateDir
    if (previousAccountsDir === undefined) delete process.env.OPENCODE_ACP_ACCOUNTS_DIR
    else process.env.OPENCODE_ACP_ACCOUNTS_DIR = previousAccountsDir
    await removeDirSafe(stateDir)
  })

  it("strips ANSI codes, cleans model names, and formats JSON-RPC errors across all payload shapes", () => {
    assert.equal(stripAnsi("\x1b[32mGoogle AI Plan\x1b[0m"), "Google AI Plan")
    assert.equal(stripAnsi(null), "")
    assert.equal(cleanModelName("Google AI Plan / Gemini 4 Neon", "gemini-4-neon"), "Gemini 4 Neon")
    assert.equal(cleanModelName("Gemini 4 Carbon", "gemini-4-carbon"), "Gemini 4 Carbon")
    assert.equal(cleanModelName("", "gemini-4-hydrogen"), "gemini-4-hydrogen")

    assert.equal(formatRpcError(null), "ACP error")
    assert.equal(formatRpcError("raw failure"), "raw failure")
    assert.equal(
      formatRpcError({
        code: -32603,
        message: "Internal error",
        data: { message: "RESOURCE_EXHAUSTED: quota exceeded" },
      }),
      "Internal error: RESOURCE_EXHAUSTED: quota exceeded",
    )
    assert.equal(
      formatRpcError({
        code: -32603,
        message: "Internal error",
        data: { error: "Upstream 503" },
      }),
      "Internal error: Upstream 503",
    )
    assert.equal(
      formatRpcError({
        code: -32603,
        message: "Internal error",
        data: { code: "ECONNRESET" },
      }),
      "Internal error: {\"code\":\"ECONNRESET\"}",
    )
    assert.equal(
      formatRpcError({
        code: -32603,
        message: "Internal error",
        data: "Authentication required",
      }),
      "Internal error: Authentication required",
    )
    assert.equal(
      formatRpcError({
        code: -32600,
        message: "Duplicate error",
        data: { details: "Duplicate error" },
      }),
      "Duplicate error",
    )
    assert.equal(FALLBACK_MODELS.length, 6)
    assert.equal(FALLBACK_MODELS[0].id, "gemini-helium")
    assert.deepEqual(FALLBACK_MODELS[0].efforts, ["minimal", "low", "medium", "high", "xhigh"])
    assert.equal(typeof opencodeV1.default?.server, "function")
  })

  it("parses opencode auth list output accurately", () => {
    const sample = [
      "\x1b[90m┌  Credentials\x1b[0m",
      "│",
      "●  Google AI Plan (user@example.com) oauth stored",
      "●  OpenAI api stored",
      "└",
    ].join("\n")

    const parsed = parseAuthList(sample)
    assert.equal(parsed.signedIn, true)
    assert.equal(parsed.email, "user@example.com")
    assert.equal(parsed.entries.length, 2)
    assert.equal(parsed.entries[0].isGooglePlan, true)

    const empty = parseAuthList("┌ Credentials\n│ No credentials configured\n│ No credentials stored\n└")
    assert.equal(empty.signedIn, false)
    assert.equal(empty.email, "")
  })

  it("parses Windows WinINET system proxy settings (including ProxyOverride & schemes) and injects proxy env safely", () => {
    assert.equal(parseWinSystemProxy(""), null)
    assert.equal(parseWinSystemProxy("ProxyEnable REG_DWORD 0x1\n"), null)

    const regSingle = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    http://127.0.0.1:7897",
      "    ProxyOverride  REG_SZ    *.corp.local;10.0.0.1;<local>",
    ].join("\r\n")
    const parsedSingle = parseWinSystemProxy(regSingle)
    assert.deepEqual(parsedSingle, {
      httpProxy: "http://127.0.0.1:7897",
      httpsProxy: "http://127.0.0.1:7897",
      noProxy: "*.corp.local,10.0.0.1,127.0.0.1,localhost,::1",
    })

    const regDisabled = regSingle.replace("0x1", "0x0")
    assert.equal(parseWinSystemProxy(regDisabled), null)

    const regMulti = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      "    ProxyEnable    REG_DWORD    1",
      "    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080",
    ].join("\n")
    assert.deepEqual(parseWinSystemProxy(regMulti), {
      httpProxy: "http://127.0.0.1:7890",
      httpsProxy: "http://127.0.0.1:7891",
      noProxy: "127.0.0.1,localhost,::1",
    })

    const injected = applySystemProxyEnv({ PATH: "/bin" }, parsedSingle)
    assert.equal(injected.HTTPS_PROXY, "http://127.0.0.1:7897")
    assert.equal(injected.HTTP_PROXY, "http://127.0.0.1:7897")
    assert.ok(injected.NO_PROXY.includes("127.0.0.1"))

    const preserved = { HTTPS_PROXY: "http://custom:9999" }
    assert.equal(applySystemProxyEnv(preserved, parsedSingle), preserved)

    const preservedLower = { http_proxy: "http://lower:8888" }
    assert.equal(applySystemProxyEnv(preservedLower, parsedSingle), preservedLower)

    const optedOut = { OPENCODE_ACP_NO_SYSTEM_PROXY: "1" }
    assert.equal(applySystemProxyEnv(optedOut, parsedSingle), optedOut)
  })

  it("resolves OPENCODE_ACP_BIN and Windows .cmd shims (including missing/broken shim fallbacks)", { timeout: 30_000 }, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oc-shim-test-"))
    try {
      const targetDir = path.join(tmp, "node_modules", "opencode-win32-x64", "bin")
      fs.mkdirSync(targetDir, { recursive: true })
      const fakeExe = path.join(targetDir, "opencode.exe")
      fs.writeFileSync(fakeExe, "MZ")
      const shim = path.join(tmp, "opencode.cmd")
      fs.writeFileSync(shim, `@ECHO off\r\n"%~dp0\\node_modules\\opencode-win32-x64\\bin\\opencode.exe" %*\r\n`)

      const brokenShim = path.join(tmp, "broken.cmd")
      fs.writeFileSync(brokenShim, `@ECHO off\r\n"%~dp0\\missing\\opencode.exe" %*\r\n`)

      if (process.platform === "win32") {
        assert.equal(path.normalize(resolveCmdShim(shim)), path.normalize(fakeExe))
        assert.equal(resolveCmdShim(brokenShim), brokenShim)
        assert.equal(resolveCmdShim(path.join(tmp, "nonexistent.cmd")), path.join(tmp, "nonexistent.cmd"))
      } else {
        assert.equal(resolveCmdShim(shim), shim)
      }

      await withEnv({ OPENCODE_ACP_BIN: MOCK_ACP_PATH }, () => {
        assert.equal(findOpencodeCli(), MOCK_ACP_PATH)
      })
    } finally {
      removeDirSyncSafe(tmp)
    }
    assert.equal(fs.existsSync(tmp), false)
  })

  it("creates isolated workspaces with strict tool sandboxing and cleans them up safely", { timeout: 30_000 }, async () => {
    const dir = createIsolatedWorkspace("Custom system instructions")
    try {
      assert.ok(path.basename(dir).startsWith("magpie-google-ai-plan-"))
      const cfgPath = path.join(dir, "opencode.json")
      assert.equal(fs.existsSync(cfgPath), true)
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
      assert.deepEqual(cfg.permission, {
        "*": "deny",
        "bridge*": "allow",
      })
      assert.equal("skills" in cfg, false, "opencode.json must omit invalid skills:false field")
      assert.equal(cfg.agent.build.prompt, "Custom system instructions")

      const noInstrDir = createIsolatedWorkspace("")
      try {
        const cfg2 = JSON.parse(fs.readFileSync(path.join(noInstrDir, "opencode.json"), "utf8"))
        assert.match(cfg2.agent.build.prompt, /helpful AI assistant/)
      } finally {
        await removeDirSafe(noInstrDir)
      }
    } finally {
      await removeDirSafe(dir)
      await removeDirSafe(null)
      removeDirSyncSafe(null)
    }
    assert.equal(fs.existsSync(dir), false)
  })

  it("injects lightweight OpenCode env flags by default while respecting explicit overrides", () => {
    const defaults = applyLightweightOpencodeEnv({ PATH: "/usr/bin" }, "linux")
    for (const [k, v] of Object.entries(LIGHTWEIGHT_OPENCODE_ENV)) {
      assert.equal(defaults[k], v)
    }
    assert.equal(defaults.PATH, "/usr/bin")

    const overriddenLinux = applyLightweightOpencodeEnv({
      OPENCODE_DISABLE_FILEWATCHER: "0",
      OPENCODE_DISABLE_MODELS_FETCH: "false",
    }, "linux")
    assert.equal(overriddenLinux.OPENCODE_DISABLE_FILEWATCHER, "0")
    assert.equal(overriddenLinux.OPENCODE_DISABLE_MODELS_FETCH, "false")
    assert.equal(overriddenLinux.OPENCODE_DISABLE_AUTOUPDATE, "1")
    assert.equal(overriddenLinux.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS, "1")

    const overriddenWin = applyLightweightOpencodeEnv({
      opencode_disable_filewatcher: "0",
    }, "win32")
    assert.equal(overriddenWin.opencode_disable_filewatcher, "0")
    assert.equal(overriddenWin.OPENCODE_DISABLE_FILEWATCHER, undefined)
    assert.equal(overriddenWin.OPENCODE_DISABLE_AUTOUPDATE, "1")
  })

  it("probes auth status, discovers Google AI plan models via probeAcpCatalog, and handles disk catalog cache TTL/corruption", { timeout: 30_000 }, async () => {
    await withTempDir("oc-cli-probe-", async dir => {
      const cacheFile = path.join(dir, "nested", "catalog.json")

      await withEnv(
        {
          OPENCODE_ACP_CATALOG_CACHE: null,
        },
        async () => {
          assert.equal(path.basename(catalogCachePath(null)), "google-ai-plan-catalog.json")
        },
      )

      await withEnv(
        {
          OPENCODE_ACP_CATALOG_CACHE: cacheFile,
          MOCK_ACP_SIGNED_OUT: null,
          MOCK_ACP_AUTH_STDERR_FAIL: null,
          MOCK_ACP_CATALOG_FAIL: null,
        },
        async () => {
          assert.equal(catalogCachePath(), cacheFile)
          assert.equal(readCachedCatalog(), null)

          // Signed-in probeAuth defaults to --standalone to avoid spawning a persistent background opencode service daemon
          const authLogFile = path.join(dir, "auth-probe.log")
          const okAuth = await withEnv({ MOCK_ACP_LOG: authLogFile }, () => probeAuth(MOCK_ACP_PATH))
          assert.equal(okAuth.signedIn, true)
          assert.equal(okAuth.email, "test-user@example.com")
          const authLogs = fs
            .readFileSync(authLogFile, "utf8")
            .trim()
            .split(/\r?\n/)
            .map(l => JSON.parse(l))
          assert.equal(authLogs.at(-1)?.event, "auth_list")
          assert.equal(authLogs.at(-1)?.standalone, true)

          // Signed-out probeAuth
          await withEnv({ MOCK_ACP_SIGNED_OUT: "1" }, async () => {
            const outAuth = await probeAuth(MOCK_ACP_PATH)
            assert.equal(outAuth.signedIn, false)
          })

          // CLI stderr error probeAuth
          await withEnv({ MOCK_ACP_AUTH_STDERR_FAIL: "1" }, async () => {
            const errAuth = await probeAuth(MOCK_ACP_PATH)
            assert.equal(errAuth.signedIn, false)
            assert.match(errAuth.error, /keyring locked/)
          })

          // probeAcpCatalog filters strictly to google-ai-plan/* and probes per-model efforts
          const models = await probeAcpCatalog(MOCK_ACP_PATH)
          assert.deepEqual(
            models.map(m => m.id),
            ["gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-3.5-flash-lite", "gemini-no-effort"],
          )
          assert.equal(models.find(m => m.id === "gemini-helium").name, "Gemini Helium")
          assert.deepEqual(models.find(m => m.id === "gemini-helium").efforts, [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
          ])
          assert.deepEqual(models.find(m => m.id === "gemini-3.5-flash-lite").efforts, [
            "minimal",
            "low",
            "medium",
            "high",
          ])
          assert.deepEqual(models.find(m => m.id === "gemini-no-effort").efforts, [])

          // Failed probeAcpCatalog rejects cleanly and cleans up temp workspace
          await withEnv({ MOCK_ACP_CATALOG_FAIL: "1" }, async () => {
            await assert.rejects(() => probeAcpCatalog(MOCK_ACP_PATH), /Catalog probe failed/)
          })

          // Disk catalog cache write, read, expiry, version mismatch, and corrupt JSON
          writeCachedCatalog(models, "user@example.com")
          const cached = readCachedCatalog()
          assert.equal(cached.email, "user@example.com")
          assert.equal(cached.models.length, 5)

          // Expired cache (> 24h)
          fs.writeFileSync(
            cacheFile,
            JSON.stringify({ version: 1, fetchedAt: Date.now() - 25 * 60 * 60 * 1000, models }),
          )
          assert.equal(readCachedCatalog(), null)

          // Wrong version
          fs.writeFileSync(cacheFile, JSON.stringify({ version: 99, fetchedAt: Date.now(), models }))
          assert.equal(readCachedCatalog(), null)

          // Corrupt JSON
          fs.writeFileSync(cacheFile, "{not-valid-json")
          assert.equal(readCachedCatalog(), null)
        },
      )
    })
  })

  it("terminates spawned child processes cleanly via killProcessTree and killProcessTreeSync", { timeout: 30_000 }, async () => {
    // No-op on invalid PIDs
    await killProcessTree(null)
    await killProcessTree(-5)
    killProcessTreeSync(null)
    killProcessTreeSync(0)

    const sleeper1 = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    })
    const exit1 = new Promise(resolve => sleeper1.once("close", resolve))
    await killProcessTree(sleeper1.pid)
    await exit1

    const sleeper2 = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    })
    const exit2 = new Promise(resolve => sleeper2.once("close", resolve))
    killProcessTreeSync(sleeper2.pid)
    await exit2
  })

  it("treats already-deleted sessions and removed profile dirs as pruned during orphan cleanup", { timeout: 30_000 }, async () => {
    assert.equal(await deleteSessionCli(MOCK_ACP_PATH, ""), false)
    assert.equal(await deleteSessionCli(MOCK_ACP_PATH, "--bad-flag"), false)
    assert.equal(await deleteSessionCli(MOCK_ACP_PATH, "ses_ok"), true)
    assert.equal(await deleteSessionCli(MOCK_ACP_PATH, "ses_not_found"), true)
    assert.equal(await deleteSessionCli(MOCK_ACP_PATH, "ses_delete_fail"), false)

    await withTempDir("oc-orphan-del-", async dir => {
      const missingProfile = path.join(dir, "gone-profile")
      assert.equal(await deleteOrphanSession(MOCK_ACP_PATH, { sessionId: "ses_delete_fail", accountDir: missingProfile }), true)
      assert.equal(fs.existsSync(missingProfile), false)

      const existingProfile = path.join(dir, "live-profile")
      fs.mkdirSync(existingProfile, { recursive: true })
      assert.equal(await deleteOrphanSession(MOCK_ACP_PATH, { sessionId: "ses_not_found", accountDir: existingProfile }), true)
      assert.equal(await deleteOrphanSession(MOCK_ACP_PATH, { sessionId: "ses_delete_fail", accountDir: existingProfile }), false)
    })
  })

  it("caches findOpencodeCli across env changes and file removal, disables LSP/formatter in isolated workspaces, and warms Windows proxy non-blocking", { timeout: 30_000 }, async () => {
    await withTempDir("oc-cli-cache-", async dir => {
      const binA = path.join(dir, "fake-opencode-a.mjs")
      const binB = path.join(dir, "fake-opencode-b.mjs")
      fs.writeFileSync(binA, "#!/usr/bin/env node\n")
      fs.writeFileSync(binB, "#!/usr/bin/env node\n")

      invalidateOpencodeCliCache()
      await withEnv({ OPENCODE_ACP_BIN: binA, OPENCODE_BIN: null }, () => {
        assert.equal(findOpencodeCli(), binA)
        // Cached hit returns immediately
        assert.equal(findOpencodeCli(), binA)
        // Deleting the binary invalidates cached hit on next lookup
        fs.unlinkSync(binA)
        assert.notEqual(findOpencodeCli(), binA)
      })

      await withEnv({ OPENCODE_ACP_BIN: binB, OPENCODE_BIN: null }, () => {
        assert.equal(findOpencodeCli(), binB)
      })

      invalidateOpencodeCliCache()
      // warmWinSystemProxy should never throw regardless of platform or explicit proxy env
      warmWinSystemProxy({ HTTPS_PROXY: "http://127.0.0.1:7890" })
      warmWinSystemProxy({})

      const wsDir = createIsolatedWorkspace("Test prompt")
      const wsWithModel = createIsolatedWorkspace("Test prompt", "", { model: "google-ai-plan/gemini-3.1-pro-preview" })
      try {
        const cfg = JSON.parse(fs.readFileSync(path.join(wsDir, "opencode.json"), "utf8"))
        assert.equal(cfg.lsp, false)
        assert.equal(cfg.formatter, false)
        assert.equal(cfg.model, undefined)

        const cfgModel = JSON.parse(fs.readFileSync(path.join(wsWithModel, "opencode.json"), "utf8"))
        assert.equal(cfgModel.model, "google-ai-plan/gemini-3.1-pro-preview")
      } finally {
        await removeDirSafe(wsDir)
        await removeDirSafe(wsWithModel)
      }
    })
  })

  it("resolves pnpm/npm shims cross-platform (win32 vs linux) and guarantees loopback NO_PROXY entries", async () => {
    await withTempDir("oc-cross-plat-", async dir => {
      const binDir = path.join(dir, "pnpm")
      const exeDir = path.join(binDir, "global", "opencode-windows-x64", "bin")
      fs.mkdirSync(exeDir, { recursive: true })

      const fakeExe = path.join(exeDir, "opencode.exe")
      const posixShim = path.join(binDir, "opencode")
      const cmdShim = path.join(binDir, "opencode.cmd")
      const ps1Shim = path.join(binDir, "opencode.ps1")
      const dirNamedOpencode = path.join(dir, "opencode")
      const customCmd = path.join(dir, "custom.cmd")

      fs.mkdirSync(dirNamedOpencode, { recursive: true })
      fs.writeFileSync(fakeExe, "MZ-fake-exe")
      fs.writeFileSync(posixShim, "#!/bin/sh\nexec \"$(dirname \"$0\")/global/opencode-windows-x64/bin/opencode.exe\" \"$@\"\n")
      fs.writeFileSync(cmdShim, `@ECHO off\r\n"%~dp0\\global\\opencode-windows-x64\\bin\\opencode.exe" %*\r\n`)
      fs.writeFileSync(ps1Shim, "#!/usr/bin/env pwsh\n")
      fs.writeFileSync(customCmd, "@ECHO off\r\nnode app.js %*\r\n")

      // Windows: skips directories, skips POSIX #!/bin/sh shim and .ps1, resolves sibling .cmd -> opencode.exe directly
      assert.equal(pickResolvedCandidate([dirNamedOpencode, posixShim, ps1Shim, cmdShim], "win32"), fakeExe)
      assert.equal(pickResolvedCandidate([posixShim], "win32"), fakeExe)
      assert.equal(pickResolvedCandidate([ps1Shim, customCmd], "win32"), customCmd)
      assert.equal(resolveCmdShim(cmdShim, "win32"), fakeExe)

      // Linux: skips directories, preserves extensionless #!/bin/sh executable, never unwraps .cmd shims
      assert.equal(pickResolvedCandidate([dirNamedOpencode, posixShim], "linux"), posixShim)
      assert.equal(resolveCmdShim(cmdShim, "linux"), cmdShim)

      // Cross-platform ensureLoopbackNoProxy
      const winEmpty = ensureLoopbackNoProxy({}, "win32")
      assert.equal(winEmpty.NO_PROXY, "127.0.0.1,localhost,::1")
      assert.equal(winEmpty.no_proxy, undefined)

      const winCased = ensureLoopbackNoProxy({ No_Proxy: "corp.local,LOCALHOST" }, "win32")
      assert.equal(winCased.No_Proxy, "corp.local,LOCALHOST,127.0.0.1,::1")
      assert.equal(winCased.NO_PROXY, undefined)

      const winWildcard = ensureLoopbackNoProxy({ NO_PROXY: "*" }, "win32")
      assert.equal(winWildcard.NO_PROXY, "*")

      const linuxEmpty = ensureLoopbackNoProxy({}, "linux")
      assert.equal(linuxEmpty.NO_PROXY, "127.0.0.1,localhost,::1")
      assert.equal(linuxEmpty.no_proxy, "127.0.0.1,localhost,::1")

      const linuxMerged = ensureLoopbackNoProxy({ NO_PROXY: "internal.svc", no_proxy: "10.0.0.1,localhost" }, "linux")
      assert.equal(linuxMerged.NO_PROXY, "internal.svc,10.0.0.1,localhost,127.0.0.1,::1")
      assert.equal(linuxMerged.no_proxy, "internal.svc,10.0.0.1,localhost,127.0.0.1,::1")

      const linuxWildcard = ensureLoopbackNoProxy({ no_proxy: "*,foo" }, "linux")
      assert.equal(linuxWildcard.NO_PROXY, "*")
      assert.equal(linuxWildcard.no_proxy, "*")
    })
  })

  it("skips fixed system paths when OPENCODE_ACP_NO_SYSTEM_BIN=1", { skip: process.platform === "win32" }, async () => {
    await withTempDir("oc-nosys-", async dir => {
      const xdg = path.join(dir, "xdg")
      const ownBin = path.join(xdg, "magpie-opencode", "opencode")
      await withEnv({
        HOME: dir,
        XDG_DATA_HOME: xdg,
        PATH: "/usr/bin:/bin",
        OPENCODE_ACP_BIN: undefined,
        OPENCODE_BIN: undefined,
        OPENCODE_ACP_NO_SYSTEM_BIN: "1",
      }, () => {
        invalidateOpencodeCliCache()
        assert.equal(findOpencodeCli(), null)
        fs.mkdirSync(path.dirname(ownBin), { recursive: true })
        fs.writeFileSync(ownBin, "#!/bin/sh\n", { mode: 0o755 })
        invalidateOpencodeCliCache()
        assert.equal(findOpencodeCli(), ownBin)
      })
      invalidateOpencodeCliCache()
    })
  })
})
