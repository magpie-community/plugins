import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import {
  accountEnv,
  accountKeyOf,
  accountsDir,
  cancelPendingOAuthLogin,
  credentialIdOfAuth,
  currentAccount,
  currentAccountEnv,
  dropProfile,
  emailOfAuth,
  ensureProfileDir,
  findMatchingProfiles,
  inAccount,
  isKeptProfileId,
  isValidProfileId,
  isExistingProfileDir,
  keptProfileIdFor,
  toolHomes,
  newProfile,
  parseExportedCredentials,
  profileDirOf,
  profileIdOfAuth,
  profileMetaPath,
  readProfileMeta,
  sameAccount,
  startOAuthLogin,
  subOfAuth,
  withSelectAccountPrompt,
  writeProfileMeta,
} from "../lib/accounts.mjs"
import {
  catalogCachePath,
  exportGoogleCredentials,
  importCredentials,
  killProcessTree,
  listCachedAccountCatalogs,
  parseAuthListJson,
  probeAuth,
  readCachedCatalog,
  spawnOpencode,
  writeCachedCatalog,
} from "../lib/opencode-cli.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MOCK_CLI = path.resolve(__dirname, "fixtures", "mock-opencode-acp.mjs")

describe("lib/accounts.mjs & multi-account CLI helpers", () => {
  let tmpRoot = ""
  const savedEnv = {}
  const envKeys = [
    "OPENCODE_ACP_ACCOUNTS_DIR",
    "OPENCODE_ACP_CATALOG_CACHE",
    "MOCK_ACP_AUTH_FILE",
    "MOCK_ACP_LOG",
    "MOCK_ACP_LEGACY_TEXT_AUTH",
    "MOCK_OAUTH_BOOT_POLLS",
    "MOCK_OAUTH_PENDING_POLLS",
    "MOCK_OAUTH_MODE",
    "MOCK_OAUTH_OUTCOME",
    "MOCK_OAUTH_EMAIL",
    "MOCK_OAUTH_SUB",
    "MOCK_OAUTH_NO_INTEGRATION",
    "MOCK_OAUTH_START_FAIL",
    "MOCK_ACP_EXPORT_FAIL",
    "MOCK_ACP_IMPORT_FAIL",
  ]

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-accounts-test-"))
    for (const k of envKeys) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    process.env.OPENCODE_ACP_ACCOUNTS_DIR = path.join(tmpRoot, "accounts")
  })

  afterEach(async () => {
    await cancelPendingOAuthLogin()
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it("preserves mise homes, deduplicates Windows env keys, and verifies profile directories", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-profile-check-"))
    try {
      const file = path.join(dir, "file")
      fs.writeFileSync(file, "")
      assert.equal(isExistingProfileDir(dir), true)
      assert.equal(isExistingProfileDir(file), false)
      assert.equal(isExistingProfileDir(path.join(dir, "missing")), false)
      const parent = { Path: "C:\\Windows", xdg_data_home: dir, mise_config_dir: "mise-config", MISE_CACHE_DIR: "mise-cache" }
      const env = accountEnv(dir, parent, "win32")
      assert.equal(env.Path, "C:\\Windows")
      assert.equal(env.xdg_data_home, undefined)
      assert.equal(env.mise_config_dir, undefined)
      assert.equal(env.XDG_DATA_HOME, path.join(dir, "data"))
      assert.equal(env.MISE_DATA_DIR, path.join(dir, "mise"))
      assert.equal(env.MISE_CONFIG_DIR, "mise-config")
      assert.equal(env.MISE_CACHE_DIR, "mise-cache")
      assert.equal(toolHomes({ XDG_STATE_HOME: dir }, "linux").MISE_STATE_DIR, path.join(dir, "mise"))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("validates profile IDs, isolates XDG dirs without mutating HOME, and scopes concurrent AsyncLocalStorage contexts", { timeout: 30_000 }, async () => {
    assert.equal(isValidProfileId("a1b2c3d4e5f60708"), true)
    assert.equal(isValidProfileId("../escape"), false)
    assert.equal(isValidProfileId("SHORT"), false)
    assert.equal(isValidProfileId("abc/def12345"), false)
    assert.equal(profileDirOf("../escape"), null)

    const dir = accountsDir()
    assert.equal(dir, path.resolve(path.join(tmpRoot, "accounts")))
    assert.equal(accountsDir({ XDG_STATE_HOME: path.join(tmpRoot, "xdg-state") }), path.join(tmpRoot, "xdg-state", "magpie-google-ai-plan", "accounts"))

    const p1 = newProfile()
    const p2 = newProfile()
    assert.notEqual(p1.id, p2.id)
    for (const sub of ["data", "config", "state", "cache"]) {
      assert.equal(fs.existsSync(path.join(p1.dir, sub)), true)
    }

    const baseEnv = { HOME: "/real/home", USERPROFILE: "C:\\Real\\Home", PATH: "/usr/bin" }
    const isoEnv = accountEnv(p1.dir, baseEnv)
    assert.equal(isoEnv.HOME, "/real/home")
    assert.equal(isoEnv.USERPROFILE, "C:\\Real\\Home")
    assert.equal(isoEnv.XDG_DATA_HOME, path.join(p1.dir, "data"))
    assert.equal(isoEnv.XDG_CONFIG_HOME, path.join(p1.dir, "config"))
    assert.equal(isoEnv.XDG_STATE_HOME, path.join(p1.dir, "state"))
    assert.equal(isoEnv.XDG_CACHE_HOME, path.join(p1.dir, "cache"))
    assert.equal(accountEnv(null, baseEnv).XDG_DATA_HOME, undefined)

    assert.equal(accountKeyOf(), "default")
    assert.equal(currentAccountEnv(baseEnv), baseEnv)

    const [r1, r2] = await Promise.all([
      inAccount({ profileId: p1.id, dir: p1.dir, email: "a@example.com" }, async () => {
        await new Promise(r => setTimeout(r, 20))
        return {
          key: accountKeyOf(),
          data: currentAccountEnv(baseEnv).XDG_DATA_HOME,
          cache: catalogCachePath(),
        }
      }),
      inAccount({ profileId: p2.id, dir: p2.dir, email: "b@example.com" }, async () => {
        await new Promise(r => setTimeout(r, 5))
        return {
          key: accountKeyOf(),
          data: currentAccountEnv(baseEnv).XDG_DATA_HOME,
          cache: catalogCachePath(),
        }
      }),
    ])
    assert.equal(r1.key, `profile:${p1.id}`)
    assert.equal(r2.key, `profile:${p2.id}`)
    assert.equal(r1.data, path.join(p1.dir, "data"))
    assert.equal(r2.data, path.join(p2.dir, "data"))
    assert.equal(r1.cache, path.join(p1.dir, "catalog.json"))
    assert.equal(r2.cache, path.join(p2.dir, "catalog.json"))

    inAccount({ profileId: p1.id, dir: p1.dir }, () => {
      writeCachedCatalog([{ id: "m1", acpId: "google-ai-plan/m1", name: "M1", efforts: ["high"] }], "a@example.com")
      assert.equal(readCachedCatalog()?.models?.[0]?.id, "m1")
    })
    inAccount({ profileId: p2.id, dir: p2.dir }, () => {
      assert.equal(readCachedCatalog(), null)
    })

    dropProfile(p1.dir)
    dropProfile(p2.dir)
    assert.equal(fs.existsSync(p1.dir), false)
    assert.equal(fs.existsSync(p2.dir), false)
  })

  it("matches accounts accurately with sameAccount and extracts metadata helpers", () => {
    const a = { accountId: "Alice@Example.com", metadata: { email: "Alice@Example.com", sub: "sub-1", profileId: "aaaaaaaa11111111", credentialId: "cred_1" } }
    const aRenamed = { accountId: "alice-new@example.com", metadata: { email: "alice-new@example.com", sub: "sub-1", profileId: "bbbbbbbb22222222" } }
    const b = { accountId: "bob@example.com", metadata: { email: "bob@example.com", sub: "sub-2", profileId: "cccccccc33333333" } }
    const emailOnlyA = { metadata: { email: "alice@example.com" } }
    const emailOnlyB = { accountId: "BOB@example.com" }
    const profOnly1 = { metadata: { profileId: "aaaaaaaa11111111" } }
    const profOnly2 = { metadata: { profileId: "bbbbbbbb22222222" } }

    assert.equal(profileIdOfAuth(a), "aaaaaaaa11111111")
    assert.equal(emailOfAuth(a), "Alice@Example.com")
    assert.equal(subOfAuth(a), "sub-1")
    assert.equal(credentialIdOfAuth(a), "cred_1")

    assert.equal(sameAccount(a, aRenamed), true)
    assert.equal(sameAccount(a, b), false)
    assert.equal(sameAccount(a, emailOnlyA), true)
    assert.equal(sameAccount(a, emailOnlyB), false)
    assert.equal(sameAccount(profOnly1, profOnly1), true)
    assert.equal(sameAccount(profOnly1, profOnly2), false)
    assert.equal(sameAccount({}, {}), undefined)
    assert.equal(sameAccount(null, a), undefined)
  })

  it("parses auth list JSON and exported credentials while filtering non-google-ai-plan entries", () => {
    const jsonOut = JSON.stringify([
      { id: "openai", name: "OpenAI", connections: [{ id: "c0", label: "other@example.com", method: "api" }] },
      {
        id: "google-ai-plan",
        name: "Google AI plan",
        connections: [
          { type: "credential", id: "cred_1", label: "alice@example.com", method: "oauth" },
          { type: "credential", id: "cred_2", label: "bob@example.com", method: "oauth" },
        ],
      },
    ])
    const parsedList = parseAuthListJson(jsonOut)
    assert.equal(parsedList.signedIn, true)
    assert.equal(parsedList.email, "alice@example.com")
    assert.equal(parsedList.credentialId, "cred_1")
    assert.equal(parsedList.accounts.length, 2)
    assert.equal(parsedList.accounts[1].email, "bob@example.com")

    assert.equal(parseAuthListJson("[]").signedIn, false)
    assert.equal(parseAuthListJson("not json"), null)

    const exported = parseExportedCredentials(JSON.stringify([
      {
        id: "cred_other",
        integrationID: "openai",
        label: "other",
        active: true,
        value: { type: "api", key: "sk-test" },
      },
      {
        id: "cred_g1",
        integrationID: "google-ai-plan",
        label: "alice@example.com",
        active: false,
        value: { type: "oauth", metadata: { email: "alice@example.com", sub: "sub-a" } },
      },
    ]))
    assert.equal(exported.length, 1)
    assert.equal(exported[0].id, "cred_g1")
    assert.equal(exported[0].email, "alice@example.com")
    assert.equal(exported[0].sub, "sub-a")
    assert.equal(exported[0].active, false)
    assert.equal(exported[0].raw.active, true)

    assert.equal(parseExportedCredentials({ data: [exported[0].raw] }).length, 1)
    assert.equal(parseExportedCredentials("invalid{").length, 0)
  })

  it("supports probeAuth legacy text fallback, exportGoogleCredentials, and isolated importCredentials", { timeout: 30_000 }, async () => {
    process.env.MOCK_ACP_LEGACY_TEXT_AUTH = "1"
    const fallbackAuth = await probeAuth(MOCK_CLI)
    assert.equal(fallbackAuth.signedIn, true)
    assert.equal(fallbackAuth.email, "test-user@example.com")
    delete process.env.MOCK_ACP_LEGACY_TEXT_AUTH

    const profile = newProfile()
    await inAccount({ profileId: profile.id, dir: profile.dir }, async () => {
      const before = await probeAuth(MOCK_CLI)
      assert.equal(before.signedIn, false)

      const imp = await importCredentials(MOCK_CLI, [
        {
          id: "cred_iso_1",
          integrationID: "google-ai-plan",
          label: "iso@example.com",
          active: true,
          value: { type: "oauth", metadata: { email: "iso@example.com", sub: "sub-iso-1" } },
        },
      ])
      assert.equal(imp.ok, true)

      const after = await probeAuth(MOCK_CLI)
      assert.equal(after.signedIn, true)
      assert.equal(after.email, "iso@example.com")
      assert.equal(after.credentialId, "cred_iso_1")

      const exp = await exportGoogleCredentials(MOCK_CLI)
      assert.equal(exp.ok, true)
      assert.equal(exp.credentials.length, 1)
      assert.equal(exp.credentials[0].sub, "sub-iso-1")
    })

    process.env.MOCK_ACP_EXPORT_FAIL = "1"
    const badExp = await exportGoogleCredentials(MOCK_CLI)
    assert.equal(badExp.ok, false)
    delete process.env.MOCK_ACP_EXPORT_FAIL

    process.env.MOCK_ACP_IMPORT_FAIL = "1"
    const badImp = await importCredentials(MOCK_CLI, [{ id: "x", value: {} }])
    assert.equal(badImp.ok, false)
    delete process.env.MOCK_ACP_IMPORT_FAIL
  })

  it("orchestrates startOAuthLogin across auto, code, failed, expired, abort, and pending replacement", { timeout: 30_000 }, async () => {
    const logPath = path.join(tmpRoot, "oauth.log")
    process.env.MOCK_ACP_LOG = logPath

    // 1. Auto mode with delayed integration boot
    process.env.MOCK_OAUTH_BOOT_POLLS = "2"
    process.env.MOCK_OAUTH_PENDING_POLLS = "1"
    process.env.MOCK_OAUTH_EMAIL = "auto-user@example.com"
    process.env.MOCK_OAUTH_SUB = "sub-auto-1"
    const p1 = newProfile()
    const login1 = await startOAuthLogin(MOCK_CLI, p1.dir, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 30,
    })
    assert.equal(login1.error, undefined)
    assert.equal(login1.mode, "auto")
    assert.match(login1.url, /^https:\/\/accounts\.google\.com\//)
    const done1 = await login1.finish()
    assert.equal(done1.ok, true)
    const auth1 = await inAccount({ profileId: p1.id, dir: p1.dir }, () => probeAuth(MOCK_CLI))
    assert.equal(auth1.email, "auto-user@example.com")

    // 2. Code mode: rejects bad code, succeeds with good code
    delete process.env.MOCK_OAUTH_BOOT_POLLS
    process.env.MOCK_OAUTH_MODE = "code"
    process.env.MOCK_OAUTH_EMAIL = "code-user@example.com"
    process.env.MOCK_OAUTH_SUB = "sub-code-2"
    const p2 = newProfile()
    const login2 = await startOAuthLogin(MOCK_CLI, p2.dir, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 30,
    })
    assert.equal(login2.mode, "code")
    const emptyCode = await login2.finish("   ")
    assert.equal(emptyCode.ok, false)
    const badCode = await login2.finish("bad-code")
    assert.equal(badCode.ok, false)

    const login2b = await startOAuthLogin(MOCK_CLI, p2.dir, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 30,
    })
    const okCode = await login2b.finish("valid-oauth-code")
    assert.equal(okCode.ok, true)
    const auth2 = await inAccount({ profileId: p2.id, dir: p2.dir }, () => probeAuth(MOCK_CLI))
    assert.equal(auth2.email, "code-user@example.com")
    delete process.env.MOCK_OAUTH_MODE

    // 3. Failed and expired states
    process.env.MOCK_OAUTH_OUTCOME = "failed"
    const p3 = newProfile()
    const login3 = await startOAuthLogin(MOCK_CLI, p3.dir, { spawnOpencode, killProcessTree, pollIntervalMs: 25 })
    const done3 = await login3.finish()
    assert.equal(done3.ok, false)
    assert.match(done3.error, /Google denied consent/)

    process.env.MOCK_OAUTH_OUTCOME = "expired"
    const login3b = await startOAuthLogin(MOCK_CLI, p3.dir, { spawnOpencode, killProcessTree, pollIntervalMs: 25 })
    const done3b = await login3b.finish()
    assert.equal(done3b.ok, false)
    assert.match(done3b.error, /expired/i)

    // 4. AbortSignal cancellation sends DELETE cancel
    process.env.MOCK_OAUTH_OUTCOME = "hang"
    const ac = new AbortController()
    const login4 = await startOAuthLogin(MOCK_CLI, p3.dir, { spawnOpencode, killProcessTree, pollIntervalMs: 40 })
    setTimeout(() => ac.abort(), 70)
    const done4 = await login4.finish("", { signal: ac.signal })
    assert.equal(done4.ok, false)
    assert.match(done4.error, /cancelled/i)
    const logText = fs.readFileSync(logPath, "utf8")
    assert.match(logText, /oauth_cancelled/)

    // 5. Starting a new login abandons previous pending login and calls onAbandon
    let abandoned = false
    const p4 = newProfile()
    await startOAuthLogin(MOCK_CLI, p4.dir, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 40,
      onAbandon: () => {
        abandoned = true
        dropProfile(p4.dir)
      },
    })
    const p5 = newProfile()
    const login5 = await startOAuthLogin(MOCK_CLI, p5.dir, { spawnOpencode, killProcessTree, pollIntervalMs: 40 })
    assert.equal(abandoned, true)
    assert.equal(fs.existsSync(p4.dir), false)
    await login5.cancel()
  })

  it("waits for an aborted OAuth child to release its working directory before dropping the profile", async () => {
    const child = new EventEmitter()
    child.pid = 1
    const profile = newProfile()
    const controller = new AbortController()
    const events = []
    const result = await startOAuthLogin(MOCK_CLI, profile.dir, {
      signal: controller.signal,
      spawnOpencode: () => {
        queueMicrotask(() => controller.abort())
        return child
      },
      killProcessTree: async () => {
        events.push("kill requested")
        setImmediate(() => {
          events.push("closed")
          child.emit("close", 1)
        })
      },
      onAbandon: () => {
        events.push("abandoned")
        dropProfile(profile.dir)
      },
    })
    assert.match(result.error, /cancelled/i)
    assert.deepEqual(events, ["kill requested", "closed", "abandoned"])
    assert.equal(fs.existsSync(profile.dir), false)
  })

  it("injects prompt=select_account, manages kept/profile metadata, excludes kept catalogs, and aborts OAuth startup cleanly", { timeout: 30_000 }, async () => {
    // 1. withSelectAccountPrompt URL handling
    const googleUrl = "https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb"
    const injected = new URL(withSelectAccountPrompt(googleUrl))
    assert.equal(injected.searchParams.get("prompt"), "select_account")
    assert.equal(injected.searchParams.get("client_id"), "abc")

    const alreadyPrompted = "https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&prompt=consent"
    assert.equal(withSelectAccountPrompt(alreadyPrompted), alreadyPrompted)
    assert.equal(withSelectAccountPrompt("https://example.com/oauth?client_id=abc"), "https://example.com/oauth?client_id=abc")
    assert.equal(withSelectAccountPrompt("http://accounts.google.com/o/oauth2/v2/auth"), "http://accounts.google.com/o/oauth2/v2/auth")
    assert.equal(withSelectAccountPrompt("not-a-url"), "not-a-url")
    assert.equal(withSelectAccountPrompt(""), "")

    // 2. kept profile IDs, metadata index, catalog.json fallback, and listCachedAccountCatalogs filtering
    const keptId = keptProfileIdFor("  Alice@Example.com ")
    assert.equal(isKeptProfileId(keptId), true)
    assert.equal(isValidProfileId(keptId), true)
    assert.equal(keptId, keptProfileIdFor("alice@example.com"))
    assert.equal(keptProfileIdFor("   "), "")
    assert.equal(isKeptProfileId("a1b2c3d4e5f60708"), false)

    const kept = ensureProfileDir(keptId)
    writeProfileMeta(kept.dir, { email: "alice@example.com", sub: "sub-alice", credentialId: "cred-a" })
    assert.equal(fs.existsSync(profileMetaPath(kept.dir)), true)
    writeCachedCatalog([{ id: "gemini-4-neon", acpId: "google-ai-plan/gemini-4-neon", name: "Neon", efforts: [] }], "alice@example.com", kept.dir)

    const iso1 = newProfile()
    writeProfileMeta(iso1.dir, { email: "alice@example.com", sub: "sub-alice" })
    const iso2 = newProfile()
    // Legacy profile without profile.json — falls back to catalog.json email
    writeCachedCatalog([{ id: "gemini-4-carbon", acpId: "google-ai-plan/gemini-4-carbon", name: "Carbon", efforts: [] }], "alice@example.com", iso2.dir)
    assert.equal(readProfileMeta(iso2.dir)?.email, "alice@example.com")

    const withoutKept = findMatchingProfiles({ email: "alice@example.com", sub: "sub-alice" })
    assert.deepEqual(withoutKept.map(p => p.id).sort(), [iso1.id, iso2.id].sort())

    const excluded = findMatchingProfiles({ email: "alice@example.com" }, { excludeProfileId: iso1.id })
    assert.deepEqual(excluded.map(p => p.id), [iso2.id])

    const withKept = findMatchingProfiles({ email: "alice@example.com" }, { includeKept: true })
    assert.equal(withKept.some(p => p.id === keptId), true)

    const cachedCatalogs = listCachedAccountCatalogs()
    assert.equal(cachedCatalogs.has("profile:" + keptId), false, "kept backup dir must be excluded from cached account catalogs")
    assert.equal(cachedCatalogs.has("profile:" + iso2.id), true)

    // 3. startOAuthLogin selectAccount option & default-profile (profileDir=null) OAuth
    const defaultAuthFile = path.join(tmpRoot, "default-oauth-auth.json")
    fs.writeFileSync(defaultAuthFile, "[]")
    process.env.MOCK_ACP_AUTH_FILE = defaultAuthFile
    process.env.MOCK_OAUTH_EMAIL = "default-oauth@example.com"
    process.env.MOCK_OAUTH_SUB = "sub-default-oauth"
    process.env.MOCK_OAUTH_PENDING_POLLS = "0"

    const loginSignal = new AbortController().signal
    const loginWithPrompt = await startOAuthLogin(MOCK_CLI, null, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 25,
      selectAccount: true,
      signal: loginSignal,
    })
    assert.equal(loginWithPrompt.error, undefined)
    assert.equal(new URL(loginWithPrompt.url).searchParams.get("prompt"), "select_account")
    const doneDefault = await loginWithPrompt.finish("", { signal: loginSignal })
    assert.equal(doneDefault.ok, true)
    const defaultAuth = await probeAuth(MOCK_CLI, { standalone: false })
    assert.equal(defaultAuth.signedIn, true)
    assert.equal(defaultAuth.email, "default-oauth@example.com")

    const pNoPrompt = newProfile()
    const loginNoPrompt = await startOAuthLogin(MOCK_CLI, pNoPrompt.dir, {
      spawnOpencode,
      killProcessTree,
      pollIntervalMs: 25,
      selectAccount: false,
    })
    assert.equal(loginNoPrompt.error, undefined)
    assert.equal(new URL(loginNoPrompt.url).searchParams.has("prompt"), false)
    await loginNoPrompt.cancel()

    // 4. Startup AbortSignal cancellation (pre-aborted and mid-boot)
    const preAborted = new AbortController()
    preAborted.abort()
    const preRes = await startOAuthLogin(MOCK_CLI, pNoPrompt.dir, {
      spawnOpencode,
      killProcessTree,
      signal: preAborted.signal,
    })
    assert.match(preRes.error || "", /cancelled/i)

    process.env.MOCK_OAUTH_NO_INTEGRATION = "1"
    const midAc = new AbortController()
    let midAbandoned = false
    const pMid = newProfile()
    setTimeout(() => midAc.abort(), 150)
    const midRes = await startOAuthLogin(MOCK_CLI, pMid.dir, {
      spawnOpencode,
      killProcessTree,
      signal: midAc.signal,
      onAbandon: () => {
        midAbandoned = true
        dropProfile(pMid.dir)
      },
    })
    assert.match(midRes.error || "", /cancelled/i)
    assert.equal(midAbandoned, true)
    assert.equal(fs.existsSync(pMid.dir), false)
  })
})
