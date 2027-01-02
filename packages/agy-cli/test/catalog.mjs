// magpie-agy 模型目录回归（源自 configs 仓 test_agy_bridge_catalog.mjs）：目录刷新不得拖过 Magpie 的 2 秒 provider.models 超时，
// 失败不得冲掉已有动态目录，limit 元数据按家族给出，型号别名与 [1m] 剥除保持可用。
//
// 运行：bun test ./catalog.mjs（或在包目录 bun test）
// 全部经真实仓内 index.mjs 的 plugin.provider.models() / fetch 入口，边界替身见 testkit.mjs。

import { test } from "node:test"
import { tokenFile } from "../account.mjs"
import { DUE_FOR_RENEWAL } from "../usage.mjs"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  BASE_MODEL_ROWS, CATALOG_TTL_MS, MESSAGES_URL, baseBody, createBridgeKit, modelsOutput, readSse, sleep, tick,
} from "./testkit.mjs"

const FAST_BUDGET_MS = 750 // 计划给的调度容差；补丁内部等待预算是 500ms，远低于 Magpie 的 2s。
// 会话报出 agy 向本客户端开放的型号之前，只列 Gemini。
const FALLBACK_IDS = ["gemini-4-argon", "gemini-3.8-flash"]
const OFFERED_ALL = [
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"], ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
]
const NOT_YET_OFFERED = ["claude-opus-5-5", "claude-sonnet-5-5", "gpt-oss-120b", "gpt-oss-120b-medium", "mystery-model"]
const DYNAMIC_ROWS = [...BASE_MODEL_ROWS, ["gemini-9-test-high", "Gemini 9 Test (High)"], ["gemini-9-test-low", "Gemini 9 Test (Low)"], ["mystery-model", "Mystery Model"]]
const DYNAMIC_OK = { stdout: modelsOutput(DYNAMIC_ROWS) }

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  try {
    return await fn(kit)
  } finally {
    await kit.dispose()
  }
}

// agy -p /usage as the fake agy answers it: the quota of the account that
// run's agy reads, the kept home's token file under that home (accountEnv
// sets SSH_CONNECTION there), else agy's keyring (options.storedSignIn).
// asked gets each read's account; refuse(email) makes agy say its sign-in
// no longer works.
function usageThroughAgy(options, { asked, left = () => 0.9, refuse = () => false }) {
  const readBy = (opts) => {
    const home = opts?.env?.SSH_CONNECTION ? opts.env.HOME : null
    if (home) {
      try { return JSON.parse(fs.readFileSync(tokenFile(home), "utf8")).id_token_email } catch { return null }
    }
    return JSON.parse(Buffer.from(String(options.storedSignIn).trim().replace(/^go-keyring-base64:/, ""), "base64").toString()).id_token_email
  }
  return (_file, args, opts) => {
    if (args[0] === "--version") return { code: 0, stdout: "1.5.19\n" }
    if (args[0] !== "-p") return 1
    const email = readBy(opts)
    asked.push(email)
    if (refuse(email)) return { code: 1, stdout: "Error: oauth2: \"invalid_grant\" \"Token has been expired or revoked.\"\n" }
    return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{
      name: "Gemini Models", description: "Models within this group: Gemini 4 Argon",
      buckets: [{ id: "w", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: left(email) }],
    }] } } }) }
  }
}

// the plugin asks Google nothing itself for usage: only agy does
function noFetch() {
  const fetched = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => { fetched.push(String(url)); throw new Error("no network in tests") }
  return { fetched, restore: () => { globalThis.fetch = realFetch } }
}

async function timed(fn) {
  const started = performance.now()
  const value = await fn()
  return { value, ms: performance.now() - started }
}

function ids(models) {
  return Object.keys(models).sort()
}

function assertFallbackPresent(models) {
  for (const id of FALLBACK_IDS) assert.ok(models[id], `目录缺少 ${id}`)
  for (const id of NOT_YET_OFFERED) assert.equal(models[id], undefined, `没有会话开放就列出了 ${id}`)
}

// 后台刷新结束（假子进程已关）且模块自己的定时器都已清掉。
async function settle(kit) {
  for (let i = 0; i < 20 && kit.children.size; i++) await sleep(10)
  await tick()
  await tick()
}

test("没有 agy 时直接给静态目录，不起子进程", async () => {
  await withKit({ agyPath: null }, async (kit) => {
    const { value, ms } = await timed(() => kit.models())
    assertFallbackPresent(value)
    assert.equal(kit.modelsSpawns.length, 0)
    assert.ok(ms < FAST_BUDGET_MS, `耗时 ${ms}ms`)
  })
})

// JZGiVvkSOA75376 on X: a signed-out agy opens Google's sign-in in the browser
// whenever it runs (on Windows through ShellExecuteW, past any BROWSER shim).
test("agy 没存登录时不在后台跑 agy models、不起探测会话，请求答需要重新登录", async () => {
  await withKit({ platform: "darwin", storedSignIn: "missing", modelsBehavior: DYNAMIC_OK }, async (kit) => {
    assertFallbackPresent(await kit.models())
    const warming = kit.plugin.provider.warming?.()
    if (warming) await warming
    await settle(kit)
    assert.equal(kit.modelsSpawns.length, 0, "没登录也跑了 agy models")
    assert.equal(kit.acpSpawns.length, 0, "没登录也起了探测会话")
    assert.ok(kit.execFiles.some(c => c.file === "/usr/bin/security" && c.args.includes("antigravity")))
    const response = await kit.request(baseBody())
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("X-Magpie-Sign-In"), "expired")
    assert.match(await response.text(), /isn't signed in/)
    assert.equal(kit.acpSpawns.length, 0, "没登录也为请求起了 agy")
  })
  // 存着能续期的登录（access token 过期也一样）：照常列目录
  const value = "go-keyring-base64:" + Buffer.from(JSON.stringify({ token: { access_token: "a", refresh_token: "r", expiry: "2020-01-01T00:00:00Z" } })).toString("base64")
  await withKit({ platform: "darwin", storedSignIn: value + "\n", modelsBehavior: DYNAMIC_OK }, async (kit) => {
    await kit.models()
    const warming = kit.plugin.provider.warming?.()
    if (warming) await warming
    await settle(kit)
    assert.ok(kit.modelsSpawns.length >= 1, "有登录却没跑 agy models")
  })
})

// ownsh1p on X: two accounts in the local agy CLI, and the usage overview
// showed the first one's balance on both cards. Both were saved as agy's
// own (no home of their own: Switch to another Google account before
// 0.1.67, or a sign-in in a terminal), and agy's keyring holds one of
// them, so each read, and each request, was that one's.
test("an account of agy's own that agy no longer holds shows no other account's usage, nor sends as it", async () => {
  const keyring = email => "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29." + email, refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: email,
  })).toString("base64") + "\n"
  const asked = []
  const options = { platform: "darwin", storedSignIn: keyring("b@example.com"), modelsBehavior: DYNAMIC_OK }
  options.onSpawn = usageThroughAgy(options, { asked, left: email => email === "a@example.com" ? 0.9 : 0.25 })
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
      const b = { type: "oauth", key: "agy", metadata: { email: "B@example.com" } }
      const ua = await kit.plugin.auth.usage(async () => a, {})
      assert.deepEqual(ua.windows, [], JSON.stringify(ua))
      assert.equal(ua.signIn, "expired")
      assert.match(ua.error, /signed in to another Google account now, not to a@example\.com/)
      assert.match(ua.error, /Add another Google account/)
      assert.deepEqual(asked, [], "a's card was read with b's sign-in")
      const ub = await kit.plugin.auth.usage(async () => b, {})
      assert.equal(ub.error, undefined, JSON.stringify(ub))
      assert.equal(ub.windows.find(w => !w.model)?.used, 75)
      assert.ok(asked.length > 0 && asked.every(h => h === "b@example.com"), JSON.stringify(asked))

      // a's requests would go out as b
      const la = await kit.plugin.auth.loader(async () => a)
      const refused = await la.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.equal(refused.status, 401)
      assert.equal(refused.headers.get("X-Magpie-Sign-In"), "expired")
      assert.match(await refused.text(), /not to a@example\.com/)
      assert.equal(kit.acpSpawns.length, 0, "a's request ran agy")
      const lb = await kit.plugin.auth.loader(async () => b)
      const served = await lb.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.notEqual(served.status, 401)
      await served.text()

      // agy holds a again (signed in to it in a terminal): a's card reads
      // a's quota, and says its sign-in works again
      options.storedSignIn = keyring("a@example.com")
      kit.clock.advance(60_000)
      asked.length = 0
      const again = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(again.error, undefined, JSON.stringify(again))
      assert.equal(again.signIn, "renewed")
      assert.equal(again.windows.find(w => !w.model)?.used, 10)
      assert.ok(asked.length > 0 && asked.every(h => h === "a@example.com"), JSON.stringify(asked))
      // b was kept while agy held it: its card reads b's own quota now
      asked.length = 0
      const bNow = await kit.plugin.auth.usage(async () => b, {})
      assert.equal(bNow.error, undefined, JSON.stringify(bNow))
      assert.equal(bNow.windows.find(w => !w.model)?.used, 75)
      assert.ok(asked.length > 0 && asked.every(h => h === "b@example.com"), JSON.stringify(asked))
      assert.deepEqual(net.fetched, [], "usage asked Google itself")
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// plugins#1824: magpie reads agy's usage only when the user asks, and then
// through agy -p /usage alone (printOnly). An account agy -p calls
// ineligible keeps the refusal: neither agy acp nor agy's TUI is started
// for the quota, as they are for a read that doesn't ask so.
test("a printOnly usage read runs agy -p /usage alone, never agy acp or agy's TUI", async () => {
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.a", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "a@example.com",
  })).toString("base64") + "\n"
  const refusal = JSON.stringify({ status: "ERROR", response: "", error: "Eligibility check failed: Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location." })
  const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
  const net = noFetch()
  try {
    // agy's TUI is read in a terminal of Bun's (usage.mjs terminalSpawn):
    // under node --test, and on Windows, no read goes on to it (plugins#2868)
    const canFallBack = process.platform !== "win32" && typeof globalThis.Bun?.Terminal === "function"
    for (const printOnly of [true, false]) {
      const runs = []
      const options = { platform: "darwin", storedSignIn: keyring, modelsBehavior: DYNAMIC_OK }
      options.onSpawn = (_file, args) => {
        runs.push(args[0])
        if (args[0] === "--version") return { code: 0, stdout: "1.5.19\n" }
        if (args[0] === "-p") return { code: 1, stdout: refusal + "\n" }
        return 1
      }
      await withKit(options, async (kit) => {
        const u = await kit.plugin.auth.usage(async () => a, {}, printOnly ? { printOnly } : undefined)
        assert.match(u.error, /not eligible/, JSON.stringify(u))
        assert.deepEqual(runs.filter(r => r !== "--help"), ["--version", "-p"])
        const acp = kit.acpSpawns.filter(s => !s.args.includes("--help")).length
        if (printOnly) assert.equal(acp, 0, "a printOnly read started agy acp")
        else if (canFallBack) assert.ok(acp > 0, "the read that may fall back never started agy acp: this test proves nothing")
        else assert.equal(acp, 0, "agy acp started where agy's TUI can't be read")
        await settle(kit)
      })
    }
    assert.deepEqual(net.fetched, [], "usage asked Google itself")
  } finally {
    net.restore()
  }
})

// ownsh1p on X again (为什么不能两个都显示额度呢): an account of agy's own
// that agy held once keeps its own sign-in, so when agy holds another its
// card reads its own quota, and its requests run agy with its own sign-in,
// never the held one's. A kept sign-in Google no longer takes says to sign
// in again. agy's keyring is never written.
test("an account of agy's own that agy held once reads its own usage, and sends as itself, once agy holds another", async () => {
  const signIn = (email, expiry = "0001-01-01T00:00:00Z") => ({
    token: { access_token: "ya29." + email, refresh_token: "1//" + email, expiry },
    auth_method: "consumer", id_token_email: email,
  })
  const keyring = email => "go-keyring-base64:" + Buffer.from(JSON.stringify(signIn(email))).toString("base64") + "\n"
  const asked = []
  let refused = false
  const options = { platform: "darwin", storedSignIn: keyring("a@example.com"), modelsBehavior: DYNAMIC_OK }
  options.onSpawn = usageThroughAgy(options, {
    asked, left: email => email === "a@example.com" ? 0.9 : 0.25, refuse: email => refused && email === "a@example.com",
  })
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      const a = { type: "oauth", key: "agy", metadata: { email: "A@example.com" } }
      const b = { type: "oauth", key: "agy", metadata: { email: "b@example.com" } }
      // agy holds a: a's card reads the keyring, and a is kept
      const first = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(first.error, undefined, JSON.stringify(first))
      const ids = fs.readdirSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts"))
      assert.equal(ids.length, 1)
      assert.match(ids[0], /^own[0-9a-f]{24}$/)
      const keptFile = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", ids[0], ".gemini", "antigravity-cli", "antigravity-oauth-token")
      assert.deepEqual(JSON.parse(fs.readFileSync(keptFile, "utf8")), signIn("a@example.com"))
      assert.equal(fs.statSync(keptFile).mode & 0o777, 0o600)

      // a sign-in in a terminal: agy holds b now
      options.storedSignIn = keyring("b@example.com")
      kit.clock.advance(60_000)
      asked.length = 0
      const ua = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(ua.error, undefined, JSON.stringify(ua))
      assert.notEqual(ua.signIn, "expired")
      assert.equal(ua.windows.find(w => !w.model)?.used, 10)
      assert.ok(asked.length > 0 && asked.every(h => h === "a@example.com"), asked.join())
      asked.length = 0
      const ub = await kit.plugin.auth.usage(async () => b, {})
      assert.equal(ub.windows.find(w => !w.model)?.used, 75)
      assert.ok(asked.length > 0 && asked.every(h => h === "b@example.com"), asked.join())

      // a's request runs agy in a's kept home, b's in agy's own
      const la = await kit.plugin.auth.loader(async () => a)
      const served = await la.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.notEqual(served.status, 401, await served.clone().text())
      await served.text()
      assert.ok(kit.acpSpawns.length > 0)
      assert.ok(kit.acpSpawns.every(s => s.env.HOME === path.dirname(path.dirname(path.dirname(keptFile)))), "a's request ran outside its kept home")
      const before = kit.acpSpawns.length
      const lb = await kit.plugin.auth.loader(async () => b)
      const servedB = await lb.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      await servedB.text()
      assert.ok(kit.acpSpawns.slice(before).every(s => s.env.HOME !== kit.acpSpawns[0].env.HOME), "b's request ran in a's kept home")

      // a's kept access token has ended: agy isn't run for usage (it renews
      // the token on a's next chat), and nobody asks Google
      fs.writeFileSync(keptFile, JSON.stringify(signIn("a@example.com", "2020-01-01T00:00:00Z")))
      kit.clock.advance(60_000)
      asked.length = 0
      const due = await kit.plugin.auth.usage(async () => a, {})
      assert.deepEqual(due.windows, [])
      assert.equal(due.error, DUE_FOR_RENEWAL)
      assert.notEqual(due.signIn, "expired")
      assert.deepEqual(asked, [])
      // Switch automatically's read (printOnly, not asked) is magpie's own:
      // held the same way
      const dueSwitch = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true })
      assert.equal(dueSwitch.error, DUE_FOR_RENEWAL)
      assert.deepEqual(asked, [])
      // a refresh the user pressed (plugins#1923): agy -p /usage runs in a's
      // kept home, where agy renews the token itself, and a's quota is read
      const mine = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true, asked: true })
      assert.equal(mine.error, undefined, JSON.stringify(mine))
      assert.notEqual(mine.signIn, "expired")
      assert.equal(mine.windows.find(w => !w.model)?.used, 10)
      assert.deepEqual(asked, ["a@example.com"])

      // agy says Google no longer takes a's kept sign-in: a's card says to sign in again
      fs.writeFileSync(keptFile, JSON.stringify(signIn("a@example.com", "2099-01-01T00:00:00Z")))
      refused = true
      kit.clock.advance(60_000)
      asked.length = 0
      const gone = await kit.plugin.auth.usage(async () => a, {})
      assert.deepEqual(gone.windows, [])
      assert.equal(gone.signIn, "expired")
      assert.match(gone.error, /not to A@example\.com/)
      assert.deepEqual(asked, ["a@example.com"])
      // agy's keyring was only read
      assert.ok(kit.execFiles.every(c => c.file !== "/usr/bin/security" || c.args[0] === "find-generic-password"))
      assert.deepEqual(net.fetched, [], "usage asked Google itself")
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// plugins#1923 (shrekcg): an account only watched for its quota has
// nothing that runs agy, so once its access token ended every read magpie
// made by itself said DUE_FOR_RENEWAL, and the panel kept a stale reading
// until the user refreshed by hand. The plugin's switch (off by default:
// #1234) lets those reads run agy -p /usage, where agy renews the token
// itself. Read at each call: a change in magpie holds from the next read.
test("the background-renewal switch lets magpie's own read have agy renew an ended sign-in; off, the read is held", async () => {
  const signIn = (email, expiry) => ({
    token: { access_token: "ya29." + email, refresh_token: "1//" + email, expiry },
    auth_method: "consumer", id_token_email: email,
  })
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify(signIn("a@example.com", "2020-01-01T00:00:00Z"))).toString("base64") + "\n"
  const asked = []
  const said = []
  let on = undefined
  const options = {
    platform: "darwin", storedSignIn: keyring, modelsBehavior: DYNAMIC_OK,
    pluginInput: { magpie: { option: (provider, key) => { said.push(`${provider}/${key}`); return on } } },
  }
  options.onSpawn = usageThroughAgy(options, { asked })
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      const switches = kit.plugin.auth.options.find((o) => o.key === "renew_in_background")
      assert.ok(switches, "auth.options declares renew_in_background")
      assert.equal(switches.default, false)
      assert.ok(switches.confirm, "turning it on is confirmed")
      assert.ok(switches.label.length <= 60 && switches.description.length <= 300 && switches.confirm.length <= 300)
      for (const m of [switches.labels, switches.descriptions, switches.confirms]) {
        assert.deepEqual(Object.keys(m).sort(), ["de", "ja", "zh", "zh-TW"])
      }
      for (const v of Object.values(switches.labels)) assert.ok(v.length <= 60)
      for (const v of [...Object.values(switches.descriptions), ...Object.values(switches.confirms)]) assert.ok(v.length <= 300)
      const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
      // off (magpie's default, and a magpie that says nothing): held
      for (const value of [undefined, false]) {
        on = value
        for (const opts of [undefined, { printOnly: true }]) {
          const due = await kit.plugin.auth.usage(async () => a, {}, opts)
          assert.deepEqual(due.windows, [])
          assert.equal(due.error, DUE_FOR_RENEWAL)
          assert.notEqual(due.signIn, "expired")
        }
      }
      assert.deepEqual(asked, [])
      assert.ok(said.includes("agy-cli/renew_in_background"), JSON.stringify(said))
      // turned on: magpie's own read (Switch automatically's printOnly
      // one) runs agy's own /usage, which renews the token first
      on = true
      kit.clock.advance(60_000)
      const read = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true })
      assert.equal(read.error, undefined, JSON.stringify(read))
      assert.notEqual(read.signIn, "expired")
      assert.equal(read.windows.find(w => !w.model)?.used, 10)
      assert.deepEqual(asked, ["a@example.com"])
      assert.ok(kit.execFiles.every(c => c.file !== "/usr/bin/security" || c.args[0] === "find-generic-password"))
      assert.deepEqual(net.fetched, [], "usage asked Google itself")
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// mayne_wong on X: magpie's gateway run as a LaunchDaemon searches only
// System.keychain, so agy's sign-in in the login keychain reads as none
// there (44) while the window reads it. An account of agy's own the window
// kept runs in its kept home there; one it never kept is told why, not to
// sign in again (which the window answered with "already signed in").
test("out of the login keychain's reach (a LaunchDaemon), an account of agy's own runs with the sign-in the window kept", async () => {
  const signIn = (email) => ({
    token: { access_token: "ya29." + email, refresh_token: "1//" + email, expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: email,
  })
  const asked = []
  const options = {
    platform: "darwin", modelsBehavior: DYNAMIC_OK,
    storedSignIn: "go-keyring-base64:" + Buffer.from(JSON.stringify(signIn("a@example.com"))).toString("base64") + "\n",
  }
  options.onSpawn = usageThroughAgy(options, { asked })
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
      const b = { type: "oauth", key: "agy", metadata: { email: "b@example.com" } }
      // the window, in the login session: a is read from the keyring, and kept
      const first = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(first.error, undefined, JSON.stringify(first))
      const accounts = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts")
      const keptHome = path.join(accounts, fs.readdirSync(accounts)[0])

      // the gateway, as a LaunchDaemon: the login keychain is there, but not searched
      fs.mkdirSync(path.join(kit.env.HOME, "Library", "Keychains"), { recursive: true })
      fs.writeFileSync(path.join(kit.env.HOME, "Library", "Keychains", "login.keychain-db"), "")
      options.storedSignIn = "missing"
      options.keychains = '    "/Library/Keychains/System.keychain"\n'
      kit.clock.advance(60_000)
      asked.length = 0
      const ua = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(ua.error, undefined, JSON.stringify(ua))
      assert.equal(ua.windows.find(w => !w.model)?.used, 10)
      assert.ok(asked.length > 0 && asked.every(h => h === "a@example.com"), asked.join())
      const la = await kit.plugin.auth.loader(async () => a)
      const served = await la.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.notEqual(served.status, 401, await served.clone().text())
      await served.text()
      assert.ok(kit.acpSpawns.length > 0)
      assert.ok(kit.acpSpawns.every(s => s.env.HOME === keptHome), "a's request ran outside its kept home")

      // b was never kept: told why, not to sign in again
      const before = kit.acpSpawns.length
      const lb = await kit.plugin.auth.loader(async () => b)
      const refused = await lb.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.equal(refused.status, 401)
      const why = await refused.text()
      assert.match(why, /LaunchDaemon/)
      assert.match(why, /magpie daemon install/)
      assert.doesNotMatch(why, /sign in again in magpie/)
      assert.equal(kit.acpSpawns.length, before, "agy was run where it can't read its sign-in")
      const ub = await kit.plugin.auth.usage(async () => b, {})
      assert.equal(ub.signIn, "expired")
      assert.match(ub.error, /LaunchDaemon/)
      assert.doesNotMatch(ub.error, /Sign in again/)
      // the keychain was only read
      assert.ok(kit.execFiles.every(c => c.file !== "/usr/bin/security" || ["find-generic-password", "list-keychains"].includes(c.args[0])))
      assert.deepEqual(net.fetched, [], "usage asked Google itself")
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// The first request after a start, before anything read agy's keyring,
// isn't sent as the account agy holds either.
test("an account of agy's own: the first request after a start waits for the keyring read", async () => {
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.b", refresh_token: "1//b", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "b@example.com",
  })).toString("base64") + "\n"
  await withKit({ platform: "darwin", storedSignIn: keyring, modelsBehavior: DYNAMIC_OK }, async (kit) => {
    const la = await kit.plugin.auth.loader(async () => ({ type: "oauth", key: "agy", metadata: { email: "a@example.com" } }))
    const refused = await la.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
    assert.equal(refused.status, 401)
    assert.match(await refused.text(), /not to a@example\.com/)
    assert.equal(kit.acpSpawns.length, 0, "a's first request ran agy as b")
    await settle(kit)
  })
})

// plugins#1599 (RainintoWine, Windows, agy 1.5.18): two accounts of agy's
// own, each kept (own<hash> holds its own sign-in), and agy's keyring held
// a banned account's token with no id_token_email in it. Whose it was
// couldn't be told, so it was taken for each account's own: both cards
// showed one quota to the minute, and every request went out as the banned
// account (403 ToS) whichever account magpie switched to.
const KEPT = (env, email) => path.join(env.XDG_STATE_HOME, "agy-bridge", "accounts",
  "own" + createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 24))
const signInOf = (email, extra = {}) => ({
  token: { access_token: "ya29." + email, refresh_token: "1//" + email, expiry: "2099-01-01T00:00:00Z", token_type: "Bearer" },
  auth_method: "consumer", id_token_email: email, ...extra,
})
function writeSignIn(home, value) {
  fs.mkdirSync(path.dirname(tokenFile(home)), { recursive: true })
  fs.writeFileSync(tokenFile(home), JSON.stringify(value), { mode: 0o600 })
}
// agy 1.5.18's /usage, as the account the run's agy reads: a home's token
// file (accountEnv), else the keyring, which is banned@'s
function usageByAccount(asked) {
  return (_file, args, opts) => {
    if (args[0] === "--version") return { code: 0, stdout: "1.5.19\n" }
    if (args[0] !== "-p") return 1
    const home = opts?.env?.SSH_CONNECTION ? opts.env.HOME : null
    const email = home ? JSON.parse(fs.readFileSync(tokenFile(home), "utf8")).id_token_email : "banned@example.com"
    asked.push(email)
    const left = { "a@example.com": 0.9, "b@example.com": 0.25 }[email] ?? 0.5
    return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{
      name: "Gemini Models", description: "Models within this group: Gemini 4 Argon",
      buckets: [{ id: "w", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: left }],
    }] } } }) }
  }
}
// Windows Credential Manager's gemini:antigravity as the plugin's
// PowerShell reads it
const windowsKeyring = value => "OK " + Buffer.from(JSON.stringify(value)).toString("base64") + "\r\n"
const UNNAMED = [["id_token_email empty", { id_token_email: "" }], ["id_token_email missing", { id_token_email: undefined }]]

for (const [shape, unnamed] of UNNAMED) {
  test(`#1599 agy's sign-in names no account (${shape}): each account of agy's own runs with its own kept sign-in`, async () => {
    const asked = []
    const options = {
      platform: "win32", modelsBehavior: DYNAMIC_OK, onSpawn: usageByAccount(asked),
      storedSignIn: windowsKeyring(signInOf("banned@example.com", unnamed)),
    }
    const net = noFetch()
    try {
      await withKit(options, async (kit) => {
        writeSignIn(KEPT(kit.env, "a@example.com"), signInOf("a@example.com"))
        writeSignIn(KEPT(kit.env, "b@example.com"), signInOf("b@example.com"))
        const bannedHome = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "915399657c1c4d17")
        writeSignIn(bannedHome, signInOf("banned@example.com"))
        const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
        const b = { type: "oauth", key: "agy", metadata: { email: "b@example.com" } }

        const ua = await kit.plugin.auth.usage(async () => a, {})
        assert.equal(ua.error, undefined, JSON.stringify(ua))
        assert.equal(ua.windows.find(w => !w.model)?.used, 10)
        assert.ok(asked.length > 0 && asked.every(e => e === "a@example.com"), `a's card was read as ${asked.join()}`)
        asked.length = 0
        const ub = await kit.plugin.auth.usage(async () => b, {})
        assert.equal(ub.error, undefined, JSON.stringify(ub))
        assert.equal(ub.windows.find(w => !w.model)?.used, 75)
        assert.ok(asked.length > 0 && asked.every(e => e === "b@example.com"), `b's card was read as ${asked.join()}`)

        for (const [account, email] of [[a, "a@example.com"], [b, "b@example.com"]]) {
          const before = kit.acpSpawns.length
          const loaded = await kit.plugin.auth.loader(async () => account)
          const served = await loaded.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
          assert.notEqual(served.status, 401, await served.clone().text())
          await served.text()
          const ran = kit.acpSpawns.slice(before)
          assert.ok(ran.length > 0)
          assert.ok(ran.every(s => s.env.HOME === KEPT(kit.env, email) && s.env.SSH_CONNECTION), `${email}'s request ran outside its kept home`)
        }
        // agy's keyring was only read
        assert.ok(kit.execFiles.every(c => c.file === "powershell.exe"), kit.execFiles.map(c => c.file).join())
        assert.deepEqual(net.fetched, [], "the plugin asked Google itself")
        await settle(kit)
      })
    } finally {
      net.restore()
    }
  })
}

// The same keyring, and one account of agy's own was never kept: its
// usage, requests, models and search are refused with why, never run as
// the keyring's. One saved without its email is refused too. A lone
// account of agy's own runs as agy's sign-in, as it always did: it is the
// only account that sign-in can be.
test("#1599 agy's sign-in names no account: an account of agy's own with nothing kept is refused beside another", async () => {
  const asked = []
  const options = {
    platform: "darwin", modelsBehavior: DYNAMIC_OK, onSpawn: usageByAccount(asked),
    storedSignIn: "go-keyring-base64:" + Buffer.from(JSON.stringify(signInOf("banned@example.com", { id_token_email: undefined }))).toString("base64") + "\n",
  }
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      writeSignIn(KEPT(kit.env, "b@example.com"), signInOf("b@example.com"))
      const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
      const unnamed = { type: "oauth", key: "agy" }
      for (const account of [a, unnamed]) {
        const who = account.metadata?.email ?? "this account"
        const u = await kit.plugin.auth.usage(async () => account, {})
        assert.deepEqual(u.windows, [], JSON.stringify(u))
        assert.equal(u.signIn, "expired")
        assert.match(u.error, /doesn't say which Google account it is/)
        assert.ok(u.error.includes(`Sign ${who} in again with "Add another Google account"`), u.error)
        const loaded = await kit.plugin.auth.loader(async () => account)
        const refused = await loaded.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
        assert.equal(refused.status, 401)
        assert.equal(refused.headers.get("X-Magpie-Sign-In"), "expired")
        assert.match(await refused.text(), /doesn't say which Google account it is/)
        const listed = await kit.plugin.provider.models(undefined, { auth: account }).then(() => null, e => e)
        assert.match(listed?.message ?? "", /doesn't say which Google account it is/)
        const searched = await kit.plugin.search.agy.execute({ query: "magpie" }, { getAuth: async () => account }).then(() => null, e => e)
        assert.equal(searched?.statusCode ?? searched?.status, 401, String(searched))
      }
      assert.deepEqual(asked, [], "a refused account was read as the keyring's")
      assert.equal(kit.acpSpawns.length, 0, "a refused account ran agy")
      assert.equal(kit.modelsSpawns.length, 0, "a refused account listed the keyring's models")
      // no account named at all (OpenCode's catalog): agy's own list, as before
      assert.ok(Object.keys(await kit.models()).length > 0)
      assert.deepEqual(net.fetched, [])
      await settle(kit)
    })
    // a lone account of agy's own: agy's sign-in, as before
    asked.length = 0
    await withKit(options, async (kit) => {
      const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
      const u = await kit.plugin.auth.usage(async () => a, {})
      assert.equal(u.error, undefined, JSON.stringify(u))
      assert.ok(asked.length > 0 && asked.every(e => e === "banned@example.com"), asked.join())
      const loaded = await kit.plugin.auth.loader(async () => a)
      const served = await loaded.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.notEqual(served.status, 401, await served.clone().text())
      await served.text()
      assert.ok(kit.acpSpawns.length > 0 && kit.acpSpawns.every(s => !s.env.SSH_CONNECTION))
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// How two accounts came to share agy's keyring: "Sign in with Google" saved
// whichever account agy held as agy's own, a second time too. Beside
// another account of agy's own, the account signed in gets a home of its
// own, with a copy of agy's sign-in, and runs there.
test("#1599 signed in beside another account of agy's own, an account gets a home of its own", async () => {
  const held = signInOf("b@example.com")
  const options = {
    platform: "darwin", modelsBehavior: DYNAMIC_OK,
    storedSignIn: "go-keyring-base64:" + Buffer.from(JSON.stringify(held)).toString("base64") + "\n",
  }
  const net = noFetch()
  try {
    await withKit(options, async (kit) => {
      // a is an account of agy's own magpie has
      await kit.plugin.auth.loader(async () => ({ type: "oauth", key: "agy", metadata: { email: "a@example.com" } }))
      const started = await kit.plugin.auth.methods[0].authorize()
      assert.equal(started.method, "auto")
      const done = await started.callback()
      assert.equal(done.type, "success", JSON.stringify(done))
      assert.match(done.key, /^agy:[0-9a-f]{16}$/)
      const id = done.key.slice(4)
      assert.deepEqual(done.metadata, { email: "b@example.com", agyHome: id })
      const home = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", id)
      assert.deepEqual(JSON.parse(fs.readFileSync(tokenFile(home), "utf8")), held)
      if (process.platform !== "win32") assert.equal(fs.statSync(tokenFile(home)).mode & 0o777, 0o600)
      // b's requests run there
      const before = kit.acpSpawns.length
      const loaded = await kit.plugin.auth.loader(async () => done)
      const served = await loaded.fetch(MESSAGES_URL, { method: "POST", body: JSON.stringify(baseBody()) })
      assert.notEqual(served.status, 401, await served.clone().text())
      await served.text()
      assert.ok(kit.acpSpawns.slice(before).every(s => s.env.HOME === home && s.env.SSH_CONNECTION))
      assert.ok(kit.execFiles.every(c => c.file !== "/usr/bin/security" || c.args[0] === "find-generic-password"))
      await warmed(kit)
    })
  } finally {
    net.restore()
  }
})

test("首次 agy models 卡死时 750ms 内返回非空静态目录", async () => {
  await withKit({ modelsBehavior: { hang: true } }, async (kit) => {
    const { value, ms } = await timed(() => kit.models())
    assert.ok(ms < FAST_BUDGET_MS, `首次目录耗时 ${Math.round(ms)}ms，超过 ${FAST_BUDGET_MS}ms`)
    assertFallbackPresent(value)
    assert.equal(kit.modelsSpawns.length, 1)
    assert.equal(kit.timers.refed().length, 0, "agy models 卡死期间不应有挂住 Node 退出的模块定时器")
    await kit.finishChildren()
    assert.equal(kit.timers.refed().length, 0, "子进程结束后不应残留挂住退出的定时器")
    // 探测一起就在 warming() 里：等它跑完再数，不靠固定时长。
    const warming = kit.plugin.provider.warming?.()
    if (warming) await warming
    await settle(kit)
    assert.equal(kit.acpSpawns.length, 0, "agy models 没答出来时不应起探测会话")
  })
})

test("首次快速成功时直接拿到动态目录", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK }, async (kit) => {
    const models = await kit.models()
    assert.ok(models["gemini-9-test"], "动态独有家族未出现在目录")
    assert.deepEqual(models["gemini-9-test"].variants && Object.keys(models["gemini-9-test"].variants).sort(), ["high", "low"])
    assert.equal(models["mystery-model"], undefined, "没有会话开放的非 Gemini 型号不应列出")
  })
})

const ACP_FLAGS_HELP = "Usage of acp:\n  --include-default-customizations\n    \tload the default customizations (default true)\n  --disable-telemetry\n    \tdisable telemetry (default false)\n"

// An idle account sends Google nothing of its own (Discord, 12-03: an
// Antigravity account was banned with no agent using it): a listing never
// starts agy acp, and the list is never listed again for its age. The user
// refreshing the list asks agy acp once, run as a turn runs it.
test("会话开放的型号：列目录从不起 agy acp，也不按时间重列；用户刷新时问一次，参数和请求的一样", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, acpHelp: ACP_FLAGS_HELP, offeredModels: [
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
    ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
    ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"], ["offered-only", "Offered Only"],
  ] }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const listed = await kit.models()
    assert.equal(kit.acpSpawns.length, 0, "列目录起了 agy acp")
    assert.equal(kit.modelsSpawns.length, 1)
    assert.equal(listed["claude-opus-5-5"], undefined, "没有会话说过就列出了 Claude")
    // 一个月过去，没人用：一个子进程都不起。
    kit.clock.advance(30 * 24 * 60 * 60 * 1000)
    await kit.models()
    await warmed(kit)
    assert.equal(kit.modelsSpawns.length, 1, "列表按时间重列了")
    assert.equal(kit.acpSpawns.length, 0, "开放型号按时间重问了")
    // 用户刷新：agy models 和 agy acp 各问一次。
    const refreshed = await kit.refresh()
    await warmed(kit)
    assert.equal(kit.modelsSpawns.length, 2)
    assert.equal(kit.acpSpawns.length, 1)
    assert.ok(refreshed["claude-opus-5-5"], "刷新等到了 agy acp 的回答")
    const after = await kit.models()
    assert.deepEqual(Object.keys(after["claude-opus-5-5"]?.variants ?? {}).sort(), ["high", "low"])
    assert.deepEqual(JSON.parse(JSON.stringify(after["claude-opus-5-5"].limit)), { context: 1000000, output: 64000 })
    assert.deepEqual(JSON.parse(JSON.stringify(after["gpt-oss-120b"]?.limit ?? null)), { context: 131072, output: 32768 })
    assert.ok(after["offered-only"], "会话开放而 agy models 没列的型号应列出")
    assert.equal(after["claude-sonnet-5-5"], undefined, "agy models 列出但会话没开放的型号不应列出")
    assert.equal(after["gemini-3.8-flash"], undefined, "会话没开放的 Gemini 也不应列出")
    assert.equal(after["mystery-model"], undefined)
    assert.ok(after["gemini-4-argon"])
    // 只开会话、不发 prompt，用插件自己的名字，和请求一样关掉遥测和默认定制，跑完就关。
    assert.equal(kit.acpLog.filter(entry => entry.method === "session/prompt").length, 0, "不应发 prompt")
    assert.equal(kit.acpLog.filter(entry => entry.method === "session/new").length, 1)
    assert.equal(kit.acpLog.find(entry => entry.method === "initialize")?.params?.clientInfo?.name, "opencode-agy-cli-auth")
    const args = kit.acpSpawns[0].args
    assert.equal(args[0], "acp")
    assert.ok(args.includes("--disable-telemetry"), args.join(" "))
    assert.ok(args.includes("--include-default-customizations=false"), args.join(" "))
    assert.equal(kit.children.size, 0, "agy acp 应已退出")
    // 之后的列目录不再起任何子进程。
    kit.clock.advance(2 * 60 * 60 * 1000)
    await kit.models()
    await warmed(kit)
    assert.equal(kit.modelsSpawns.length, 2)
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("一个请求的 agy acp 和用户刷新时问的一样：同样的参数和客户端名", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, acpHelp: ACP_FLAGS_HELP, offeredModels: OFFERED_ALL }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
    }
    const parsed = await readSse(await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    const started = performance.now()
    await kit.refresh()
    assert.ok(performance.now() - started < 5_000, `刷新等了 ${Math.round(performance.now() - started)}ms`)
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 2)
    // 请求自己的 --ide-mcp-port、--log-file 只属于那一轮；遥测和默认定制必须一样。
    const flags = (args) => args.filter(arg => /^--(?:disable-telemetry|include-default-customizations)/.test(arg)).sort()
    assert.deepEqual(flags(kit.acpSpawns[0].args), ["--disable-telemetry", "--include-default-customizations=false"])
    assert.deepEqual(flags(kit.acpSpawns[1].args), flags(kit.acpSpawns[0].args))
    const names = kit.acpLog.filter(entry => entry.method === "initialize").map(entry => entry.params?.clientInfo?.name)
    assert.deepEqual(names, ["opencode-agy-cli-auth", "opencode-agy-cli-auth"])
  })
})

test("刷新时 agy acp 失败（agy 要求登录）只列 Gemini；不自己再试，下次刷新成功即列出", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, sessionNewError: { code: -32000, message: "Authentication required" }, offeredModels: [
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
  ] }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    const failed = await kit.models()
    assert.equal(failed["claude-opus-5-5"], undefined)
    assert.ok(failed["gemini-4-argon"])
    assert.equal(kit.children.size, 0, "失败的 agy acp 也应关掉")
    assert.equal(kit.acpSpawns.length, 1)
    kit.sessionNewError = null
    kit.clock.advance(60 * 60 * 1000)
    await kit.models()
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 1, "没人刷新就又问了 agy acp")
    await kit.refresh()
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 2)
    const listed = await kit.models()
    assert.deepEqual(Object.keys(listed["claude-opus-5-5"]?.variants ?? {}).sort(), ["high", "low"])
  })
})

test("会话后来开放的型号变了，目录随之更新", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, offeredModels: [["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"]] }, async (kit) => {
    await kit.models()
    await settle(kit)
    assert.equal((await kit.models())["claude-opus-5-5"], undefined)
    kit.offeredModels = [["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"]]
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
    }
    const parsed = await readSse(await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    assert.ok((await kit.models())["claude-opus-5-5"])
  })
})

test("图片模型不进聊天目录：buildModelCatalog 排除 gemini-3.1-flash-image", async () => {
  await withKit({}, async (kit) => {
    const build = kit.module.__agyTestBuildModelCatalog
    const catalog = build([
      { id: "gemini-3.1-flash-image", name: "Gemini 3.1 Flash Image" },
      { id: "gemini-3.1-flash-image-high", name: "Gemini 3.1 Flash Image (High)", effort: "high" },
      { id: "gemini-3.1-flash-image-low", name: "Gemini 3.1 Flash Image (Low)", effort: "low" },
      { id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)", effort: "high" },
      { id: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)", effort: "low" },
    ])
    assert.equal(catalog.models.find(model => model.id === "gemini-3.1-flash-image"), undefined, "图片模型进了聊天目录")
    assert.equal(catalog.rawIds.has("gemini-3.1-flash-image"), false, "图片模型进了路由目录")
    assert.equal(catalog.routes.has("gemini-3.1-flash-image"), false, "图片模型进了路由")
    assert.ok(catalog.models.find(model => model.id === "gemini-4-argon"), "正常型号被误删")
  })
})

// 2026-11-27：Google 在服务端换了 agy acp 开放的型号（新来的 claude-4-6 /
// gemini-3.1-flash-image，旧的 gemini-4-neon/carbon/argon 与 claude-5-5 不再
// 开放），网关却一直列着旧的开放型号。目录跟上的是下一个请求自己的会话
// （或用户刷新），不是后台按时探测：空闲的账号什么都不发（12-03）。
// 图片模型不进聊天目录（只走图片路径）。
const INCIDENT_ROWS = [
  ...BASE_MODEL_ROWS,
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["gemini-3.1-flash-image", "Gemini 3.1 Flash Image"],
]
const INCIDENT_OFFERED_NEW = [
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"], ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6"], ["claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"], ["gpt-oss-120b", "GPT-OSS 120B"],
]
const INCIDENT_OFFERED_OLD = [
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"], ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
  ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"], ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
]

test("服务端换了开放的型号，下一个请求的会话一说目录就跟上；图片模型不进聊天目录", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(INCIDENT_ROWS) }, offeredModels: INCIDENT_OFFERED_NEW }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    const listed = await kit.models()
    assert.ok(listed["claude-sonnet-4-6"], "新开放的型号应列出")
    assert.ok(listed["claude-opus-4-6-thinking"], "新开放的型号应列出")
    assert.ok(listed["gpt-oss-120b"], "新开放的型号应列出")
    assert.equal(listed["gemini-4-neon"], undefined, "会话没开放的型号不应列出")
    assert.equal(listed["gemini-4-carbon"], undefined, "会话没开放的型号不应列出")
    assert.equal(listed["claude-opus-5-5"], undefined, "会话没开放的型号不应列出")
    assert.equal(listed["claude-sonnet-5-5"], undefined, "会话没开放的型号不应列出")
    // 图片模型只走图片路径：models() 里是纯图像条目，不是聊天型号。
    const image = listed["gemini-3.1-flash-image"]
    assert.ok(image, "图片模型应作为图像条目出现")
    assert.equal(image.capabilities?.output?.text, false, "图片模型不应有文本输出")
    assert.equal(image.capabilities?.output?.image, true, "图片模型应有图像输出")
    assert.deepEqual(image.variants ?? {}, {}, "图片模型不应有聊天档位")
    // 服务端换回旧的开放型号：列目录不去问，请求自己的会话说了就跟上。
    const probes = kit.acpSpawns.length
    kit.offeredModels = INCIDENT_OFFERED_OLD
    kit.clock.advance(24 * 60 * 60 * 1000)
    await kit.models()
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, probes, "没人用时不该问 agy acp")
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
    }
    const parsed = await readSse(await kit.request(baseBody({ model: "agy-cli/gemini-4-hydrogen", tools: [], messages: [{ role: "user", content: "hi" }] })))
    assert.equal(parsed.error, null, JSON.stringify(parsed.error))
    const after = await kit.models()
    for (const id of ["gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "claude-opus-5-5", "claude-sonnet-5-5"]) assert.ok(after[id], `会话说了以后应列出 ${id}`)
    assert.deepEqual(JSON.parse(JSON.stringify(after["gemini-4-neon"]?.limit ?? null)), { context: 1048576, output: 65536 })
    assert.equal(after["claude-sonnet-4-6"], undefined, "不应再列出已不开放的型号")
    assert.equal(after["claude-opus-4-6-thinking"], undefined, "不应再列出已不开放的型号")
    assert.equal(after["gemini-3.1-flash-image"]?.capabilities?.output?.text, false, "图片模型仍不应是聊天型号")
  })
})

// #1064（hiee3）：真实登录的 agy 上 `agy models` 约 4.4s、agy acp 开会话约 3s，都远过 500ms 的快速等待。
// 这里各模拟 1.5s。agy acp 只在登录和用户刷新时问（12-03）：登录后的第一次
// models() 就有 Claude 和 GPT-OSS，刷新等得到两个回答。
const SLOW_MS = 1_500
const OFFERED_CLAUDE = [
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"], ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)"],
  ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"], ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
]
const SLOW_AGY = { modelsBehavior: { stdout: modelsOutput(BASE_MODEL_ROWS), delayMs: SLOW_MS }, sessionNewDelayMs: SLOW_MS, offeredModels: OFFERED_CLAUDE }

// 等后台的列表与探测都结束：等状态（没有在跑的假子进程，且插件说没有在热身），不等固定时长。
async function warmed(kit) {
  const warming = kit.plugin.provider.warming?.()
  if (warming) await warming
  for (let i = 0; i < 1000 && kit.children.size; i++) await sleep(10)
  await settle(kit)
}

function assertClaudeListed(models, label) {
  for (const id of ["claude-opus-5-5", "claude-sonnet-5-5", "gpt-oss-120b"]) assert.ok(models[id], `${label}：没有 ${id}，只有 ${ids(models).join(", ")}`)
}

test("#1064 慢 agy：第一次 models() 给静态目录，后台列完只列 Gemini、不起 agy acp；刷新等到 Claude 和 GPT-OSS", async () => {
  await withKit(SLOW_AGY, async (kit) => {
    const { value: first, ms } = await timed(() => kit.models())
    assert.ok(ms < FAST_BUDGET_MS, `首次目录耗时 ${Math.round(ms)}ms`)
    assertFallbackPresent(first)
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 0, "列目录起了 agy acp")
    const { value: after, ms: warmMs } = await timed(() => kit.models())
    assert.ok(warmMs < 100, `热身后的目录耗时 ${Math.round(warmMs)}ms`)
    assert.ok(after["gemini-4-argon"])
    assert.equal(after["claude-opus-5-5"], undefined)
    assert.equal(kit.modelsSpawns.length, 1)
    assert.equal(kit.plugin.provider.warming(), null, "热身完了不该还说在热身")
    const { value: refreshed } = await timed(() => kit.refresh())
    assertClaudeListed(refreshed, "刷新")
    assert.equal(kit.modelsSpawns.length, 2)
    assert.equal(kit.acpSpawns.length, 1)
  })
})

// mayne_wong on X: an account moved from the Antigravity plugin kept
// showing Google AI Pro after it became Ultra. agy acp named g1-ultra-tier,
// but the usage reading named no plan, and magpie keeps the last plan it
// was told. The reading now names the plan of the tier agy acp last named,
// after a restart too (the saved catalog). plugins#2210 (TODD257): Ultra 5x
// is g1-ultra-lite-tier, named "Google AI Ultra" (the reporter's literal
// _meta), which had no plan. A tier TIER_PLANS doesn't list has the name
// agy acp gives it; a listed one keeps the table's, unless agy's name is that
// plan followed by a suffix ("Google AI Pro · Trial", Jio's free Pro, same
// g1-pro-tier as a paid one), which it keeps; a tier with no name has none.
test("the usage reading names the plan of the tier agy acp named for the account, after a restart too", { timeout: 60_000 }, async () => {
  const keyring = email => "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29." + email, refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: email,
  })).toString("base64") + "\n"
  const net = noFetch()
  try {
    for (const [tier, name, plan] of [
      ["g1-ultra-tier", "Google AI Ultra", "Google AI Ultra"],
      ["g1-ultra-lite-tier", "Google AI Ultra", "Google AI Ultra"],
      ["g1-pro-tier", "Gemini Code Assist in Google One AI Pro", "Google AI Pro"],
      ["g1-pro-tier", "Google AI Pro", "Google AI Pro"],
      ["g1-pro-tier", "Google AI Pro · Trial", "Google AI Pro · Trial"],
      ["g1-pro-tier", "Google AI Professional", "Google AI Pro"],
      ["g1-ultra-tier", "Google AI Ultra · Trial", "Google AI Ultra · Trial"],
      ["g1-someday-tier", "  Google AI\nSomeday ", "Google AI Someday"],
      ["g1-nameless-tier", "", undefined],
    ]) {
      const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-plan-"))
      try {
        const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
        fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
        const env = { XDG_STATE_HOME: path.join(shared, "state") }
        const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
        const options = { ...SLOW_AGY, platform: "darwin", agyPath: agy, env, storedSignIn: keyring("a@example.com"), sessionTier: { name, id: tier, upgradeUri: "https://antigravity.google/g1-upgrade" } }
        options.onSpawn = usageThroughAgy(options, { asked: [] })
        await withKit(options, async (kit) => {
          const before = await kit.plugin.auth.usage(async () => a, {})
          assert.equal(before.error, undefined, JSON.stringify(before))
          assert.equal(before.plan, undefined, `${tier}: a plan before agy acp named a tier`)
          assertFallbackPresent(await kit.models())
          await warmed(kit)
          kit.clock.advance(60_000)
          await kit.refresh()
          await warmed(kit)
          assert.ok(kit.acpSpawns.length >= 1, "agy acp never opened a session")
          const after = await kit.plugin.auth.usage(async () => a, {})
          assert.equal(after.error, undefined, JSON.stringify(after))
          assert.equal(after.plan, plan, `${tier}: ${JSON.stringify(after)}`)
          await warmed(kit)
        })
        const restarted = { ...SLOW_AGY, platform: "darwin", agyPath: agy, env, storedSignIn: keyring("a@example.com") }
        restarted.onSpawn = usageThroughAgy(restarted, { asked: [] })
        await withKit(restarted, async (kit) => {
          const u = await kit.plugin.auth.usage(async () => a, {})
          assert.equal(u.error, undefined, JSON.stringify(u))
          assert.equal(u.plan, plan, `${tier} after a restart: ${JSON.stringify(u)}`)
          assert.equal(kit.acpSpawns.length, 0, "agy acp started for the plan")
          await warmed(kit)
        })
      } finally {
        fs.rmSync(shared, { recursive: true, force: true })
      }
    }
  } finally {
    net.restore()
  }
})

// plugins#2664 (andrew05060414): Refresh on the Usage card rewrites the
// quota (Claude & GPT windows appear after an upgrade to Pro) but the plan
// badge stays on the tier models.json kept ("Antigravity Starter Quota").
// agy usage names no plan, and a quota refresh does not start agy acp
// (plugins#1824). A refresh the user asked for asks once when that tier is
// still free or starter and the reading has a paid pool. magpie's
// ten-minute poll does not, a tier already paid is not asked, and a free
// quota is not a disagreement.
test("a manual refresh reads the plan again when a free tier and a paid quota disagree (#2664)", { timeout: 60_000 }, async () => {
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.a", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "a@example.com",
  })).toString("base64") + "\n"
  const auth = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
  const list = [
    { id: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)", effort: "low" },
    { id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", effort: "high" },
  ]
  const gemini = {
    name: "Gemini Models",
    description: "Models within this group: Gemini 3.8 Flash",
    buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: 0.8 }],
  }
  const claude = {
    name: "Claude and GPT models",
    description: "Models within this group: Claude Sonnet 5.5",
    buckets: [{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: 0.4 }],
  }
  const usageOf = (groups) => (_file, args) => {
    if (args[0] === "--version") return { code: 0, stdout: "1.5.27\n" }
    if (args[0] === "usage" || (args[0] === "-p" && args.includes("/usage"))) {
      return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }) }
    }
    return 1
  }
  const seed = (shared, agy, tier, tierName) => {
    const file = path.join(shared, "state", "agy-bridge", "models.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      byAgy: {
        [agy]: { at: Date.UTC(2026, 10, 4, 12, 0, 0), fetchedAt: Date.UTC(2026, 10, 4, 12, 0, 0), list, tier, tierName },
      },
    }) + "\n")
    return file
  }
  const kitOptions = (shared, agy, groups) => {
    const options = {
      platform: "darwin",
      agyPath: agy,
      env: { XDG_STATE_HOME: path.join(shared, "state") },
      storedSignIn: keyring,
      sessionTier: { id: "g1-pro-tier", name: "Google AI Pro" },
      offeredModels: [["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"], ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"]],
      modelsBehavior: { code: 1, stderr: "not called" },
    }
    options.onSpawn = usageOf(groups)
    return options
  }
  const probes = (kit) => kit.acpSpawns.length
  const net = noFetch()
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-plan-refresh-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const file = seed(shared, agy, "free-tier", "Antigravity Starter Quota")
    await withKit(kitOptions(shared, agy, [gemini, claude]), async (kit) => {
      const poll = await kit.plugin.auth.usage(async () => auth, {}, { printOnly: true, usageCmdOnly: true })
      assert.equal(poll.error, undefined, JSON.stringify(poll))
      assert.equal(poll.notRead, undefined, JSON.stringify(poll))
      assert.ok(poll.windows.some(w => w.pool === "Claude & GPT"), "the poll didn't see the paid pool")
      assert.equal(poll.plan, "Antigravity Starter Quota", "a background poll rewrote the badge")
      assert.equal(probes(kit), 0, "a background poll asked agy acp")
      const manual = await kit.plugin.auth.usage(async () => auth, {}, { printOnly: true, asked: true })
      assert.equal(manual.error, undefined, JSON.stringify(manual))
      assert.ok(manual.windows.some(w => w.pool === "Claude & GPT"))
      assert.equal(manual.plan, "Google AI Pro", "the stale badge survived a manual refresh: " + JSON.stringify({ plan: manual.plan }))
      assert.equal(probes(kit), 1, "a manual refresh didn't ask agy acp once")
      const again = await kit.plugin.auth.usage(async () => auth, {}, { printOnly: true, asked: true })
      assert.equal(again.plan, "Google AI Pro")
      assert.equal(probes(kit), 1, "a tier that now matches a paid plan was asked again")
      await warmed(kit)
    })
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).byAgy[agy].tier, "g1-pro-tier")

    seed(shared, agy, "g1-pro-tier", "Google AI Pro")
    await withKit(kitOptions(shared, agy, [gemini, claude]), async (kit) => {
      const manual = await kit.plugin.auth.usage(async () => auth, {}, { printOnly: true, asked: true })
      assert.equal(manual.error, undefined, JSON.stringify(manual))
      assert.equal(manual.plan, "Google AI Pro")
      assert.equal(probes(kit), 0, "an already-paid tier was asked")
      await warmed(kit)
    })

    seed(shared, agy, "free-tier", "Antigravity Starter Quota")
    await withKit(kitOptions(shared, agy, [gemini]), async (kit) => {
      const manual = await kit.plugin.auth.usage(async () => auth, {}, { printOnly: true, asked: true })
      assert.equal(manual.error, undefined, JSON.stringify(manual))
      assert.equal(manual.plan, "Antigravity Starter Quota")
      assert.equal(probes(kit), 0, "a free quota asked agy acp")
      await warmed(kit)
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
    net.restore()
  }
})

// kkunkunya, plugins#2258: agy's usage command refuses a g1-ultra-lite-tier
// account as ineligible while its chats work. magpie's reads stay on that
// command alone (plugins#1824: no agy acp or TUI for the quota), so the
// refusal stands, but once agy acp has named a tier for the account the
// reading says that agy serves it and where its quota shows, after a
// restart too (the saved catalog), rather than only that it isn't eligible.
test("an eligibility refusal for an account agy acp named a tier for says the quota is read through agy's usage command alone", { timeout: 60_000 }, async () => {
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.a", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "a@example.com",
  })).toString("base64") + "\n"
  const refusal = JSON.stringify({ status: "ERROR", response: "", error: "Account ineligible: Your current account is not eligible for Antigravity, because it is not currently available in your location." })
  const a = { type: "oauth", key: "agy", metadata: { email: "a@example.com" } }
  const refusing = (runs) => (_file, args) => {
    runs.push(args[0])
    if (args[0] === "--version") return { code: 0, stdout: "1.5.27\n" }
    // agy usage on an agy that has it, agy -p /usage before
    if (args[0] === "-p" || args[0] === "usage") return { code: 1, stdout: refusal + "\n" }
    return 1
  }
  const net = noFetch()
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-served-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const env = { XDG_STATE_HOME: path.join(shared, "state") }
    const runs = []
    const options = { ...SLOW_AGY, platform: "darwin", agyPath: agy, env, storedSignIn: keyring, sessionTier: { name: "Google AI Ultra", id: "g1-ultra-lite-tier" } }
    options.onSpawn = refusing(runs)
    await withKit(options, async (kit) => {
      const before = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true })
      assert.match(before.error, /^agy reports that this account is not eligible for Antigravity\./, JSON.stringify(before))
      assertFallbackPresent(await kit.models())
      await warmed(kit)
      kit.clock.advance(60_000)
      await kit.refresh()
      await warmed(kit)
      assert.ok(kit.acpSpawns.length >= 1, "agy acp never opened a session")
      const acpBefore = kit.acpSpawns.length
      kit.clock.advance(60 * 60_000)
      const after = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true })
      assert.match(after.error, /^agy's usage command reports that this account is not eligible for Antigravity, while agy acp names a tier for it \(Google AI Ultra\)\./, JSON.stringify(after))
      assert.match(after.error, /plugins#1824/)
      assert.match(after.error, /\/usage in agy's own TUI/)
      assert.equal(after.plan, "Google AI Ultra")
      assert.deepEqual(after.windows, [])
      assert.equal(kit.acpSpawns.length, acpBefore, "a printOnly read started agy acp")
      await warmed(kit)
    })
    const restarted = { ...SLOW_AGY, platform: "darwin", agyPath: agy, env, storedSignIn: keyring }
    const again = []
    restarted.onSpawn = refusing(again)
    await withKit(restarted, async (kit) => {
      const u = await kit.plugin.auth.usage(async () => a, {}, { printOnly: true })
      assert.match(u.error, /^agy's usage command reports .* \(Google AI Ultra\)\./, JSON.stringify(u))
      assert.equal(kit.acpSpawns.length, 0, "agy acp started for the quota")
      assert.ok(!again.some(r => !["--version", "-p", "usage", "--help"].includes(r)), JSON.stringify(again))
      await warmed(kit)
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
    net.restore()
  }
})

// #1086（yinbing-666）：重启后就列出上次的完整目录，而不是只有 Gemini；
// 12-03 起重启也不再问 agy：保存的列表、开放型号和档位照旧用。慢会话 1.5s，给 15s。
test("#1086 重启后第一次 models() 就给上次 agy 列出并开放的目录，一个子进程都不起；坏文件和别的 agy 仍给静态目录", { timeout: 15_000 }, async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-catalog-saved-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const env = { XDG_STATE_HOME: path.join(shared, "state") }
    let listedAt
    await withKit({ ...SLOW_AGY, agyPath: agy, env, sessionTier: { id: "g1-pro-tier", name: "Google AI Pro" } }, async (kit) => {
      assertFallbackPresent(await kit.models())
      await warmed(kit)
      listedAt = kit.clock.now()
      kit.clock.advance(60_000)
      assertClaudeListed(await kit.refresh(), "第一次运行的刷新")
      await warmed(kit)
    })
    const file = path.join(shared, "state", "agy-bridge", "models.json")
    const saved = fs.readFileSync(file, "utf8")
    assert.match(saved, /claude-sonnet-5-5-high/)
    const entry = Object.values(JSON.parse(saved).byAgy)[0]
    assert.ok(entry.fetchedAt > listedAt, "fetchedAt 是刷新时列出的时间")
    assert.equal(entry.tier, "g1-pro-tier")
    assert.ok(entry.offered.some(row => row.id === "claude-sonnet-5-5-high"))

    // 重启：第一次 models() 就有 Claude；不问 agy models，也不起 agy acp。
    await withKit({ ...SLOW_AGY, agyPath: agy, env }, async (kit) => {
      const { value: first, ms } = await timed(() => kit.models())
      assert.ok(ms < FAST_BUDGET_MS, `重启后首次目录耗时 ${Math.round(ms)}ms`)
      assertClaudeListed(first, "重启后第一次")
      await warmed(kit)
      kit.clock.advance(7 * 24 * 60 * 60 * 1000)
      assertClaudeListed(await kit.models(), "重启一周后")
      await warmed(kit)
      assert.equal(kit.modelsSpawns.length, 0, "重启后又问了 agy models")
      assert.equal(kit.acpSpawns.length, 0, "重启后起了 agy acp")
      assert.equal(kit.plugin.provider.warming(), null)
    })

    // 另一个 agy 可执行文件不用这份目录。
    await withKit({ ...SLOW_AGY, env }, async (kit) => {
      assertFallbackPresent(await kit.models())
      await warmed(kit)
    })

    // 半截文件：当作不知道，给静态目录。
    fs.writeFileSync(file, saved.slice(0, Math.floor(saved.length / 2)))
    await withKit({ ...SLOW_AGY, agyPath: agy, env }, async (kit) => {
      assertFallbackPresent(await kit.models())
      await warmed(kit)
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
  }
})

test("models.json 之后被写坏：内存里的目录照旧，下次保存不丢别的账号的条目", async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-catalog-torn-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const env = { XDG_STATE_HOME: path.join(shared, "state") }
    const file = path.join(shared, "state", "agy-bridge", "models.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const other = { at: Date.UTC(2026, 10, 4, 11, 0, 0), list: [{ id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)", effort: "high" }] }
    fs.writeFileSync(file, JSON.stringify({ version: 1, byAgy: { [`${agy}#someone-else`]: other } }))
    await withKit({ modelsBehavior: DYNAMIC_OK, agyPath: agy, env, offeredModels: OFFERED_CLAUDE }, async (kit) => {
      await kit.models()
      await warmed(kit)
      assert.ok((await kit.models())["gemini-9-test"])
      // 另一个进程写了一半
      const whole = fs.readFileSync(file, "utf8")
      fs.writeFileSync(file, whole.slice(0, 20))
      assert.ok((await kit.models())["gemini-9-test"], "坏文件冲掉了内存里的目录")
      // 一个请求的会话说了开放的型号：保存时用上次读好的内容
      kit.defaultPrompt = async (agent) => {
        await agent.text("ok")
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
      }
      const parsed = await readSse(await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] })))
      assert.equal(parsed.error, null, JSON.stringify(parsed.error))
      const byAgy = JSON.parse(fs.readFileSync(file, "utf8")).byAgy
      assert.deepEqual(byAgy[`${agy}#someone-else`], other, "别的账号的条目丢了")
      assert.ok(byAgy[agy]?.offered?.some(row => row.id === "claude-opus-5-5-high"), "会话说的开放型号没存下")
      assert.equal(kit.acpSpawns.length, 1, "只有请求自己的 agy acp")
      assert.equal(kit.modelsSpawns.length, 1)
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
  }
})

test("#1064 慢 agy：已登录时 authorize 读到的列表和探测就是目录，紧接着的 models() 不再是静态目录", async () => {
  await withKit(SLOW_AGY, async (kit) => {
    const { value: started, ms } = await timed(() => kit.plugin.auth.methods[0].authorize())
    assert.equal(started.method, "auto")
    assert.ok(ms < SLOW_MS * 2 + 3_000, `登录检查耗时 ${Math.round(ms)}ms`)
    assert.equal((await started.callback()).type, "success")
    const { value: listed, ms: listMs } = await timed(() => kit.models())
    assert.ok(listMs < 100, `登录后的目录耗时 ${Math.round(listMs)}ms`)
    assertClaudeListed(listed, "登录后的第一次 models()")
    assert.equal(kit.modelsSpawns.length, 1, "登录检查读过的列表不该再读一遍")
    assert.equal(kit.acpSpawns.length, 1)
  })
})

test("#1064 登录检查不为探测等太久：会话一直不答时最多多等几秒", async () => {
  // 会话 60s 才答：authorize 只等探测约 3s，不该等到会话答（#1089：上界不留 1s 那么窄的余量）。
  // 下界是计时器，只会晚到不会早到，负载下也不会误报。
  const SESSION_MS = 60_000
  await withKit({ ...SLOW_AGY, sessionNewDelayMs: SESSION_MS }, async (kit) => {
    const { value: started, ms } = await timed(() => kit.plugin.auth.methods[0].authorize())
    assert.equal(started.method, "auto")
    assert.equal(kit.acpSpawns.length, 1, "登录检查该起探测会话")
    assert.ok(ms < SESSION_MS / 2, `登录检查等了会话（${Math.round(ms)}ms）`)
    assert.ok(ms >= SLOW_MS + 2_500, `登录检查没等探测（${Math.round(ms)}ms）`)
    const models = await kit.models()
    assert.ok(models["gemini-4-argon"])
    assert.equal(models["claude-opus-5-5"], undefined, "探测没答前不该列出 Claude")
  })
})

test("#1064 agyPath 变了，旧 agy 开放的型号不再列出，刷新时问的是新 agy", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, offeredModels: OFFERED_CLAUDE }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    assertClaudeListed(await kit.models(), "agy-a")
    kit.env.AGY_PATH = kit.makeFakeAgy("agy-b")
    kit.offeredModels = [["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"]]
    const switched = await kit.models()
    assert.deepEqual(ids(switched).filter(id => /^(?:claude|gpt)-/.test(id)), [], "换了 agy 还在列旧 agy 开放的型号")
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 1, "没人刷新就问了新 agy 的 agy acp")
    await kit.refresh()
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 2)
    assert.equal(kit.acpSpawns.at(-1).file, kit.env.AGY_PATH)
    const after = await kit.models()
    assert.equal(after["claude-opus-5-5"], undefined)
    assert.ok(after["gemini-4-argon"])
  })
})

test("握手报出的 agy 版本低于 1.5.19 时拒绝会话并说明原因", async () => {
  await withKit({ agentVersion: "1.5.18" }, async (kit) => {
    kit.defaultPrompt = async (agent) => {
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }
    const response = await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] }))
    const text = response.status === 200 ? JSON.stringify((await readSse(response)).error) : await response.text()
    assert.match(text, /agy 1\.5\.18 is older than 1\.5\.19/)
    assert.equal(kit.acpLog.filter(entry => entry.method === "session/new").length, 0, "旧版本不应开会话")
  })
})

test("新鲜缓存不再等待也不再 spawn", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK }, async (kit) => {
    await kit.models()
    await settle(kit)
    kit.modelsBehavior = { hang: true }
    const { value, ms } = await timed(() => kit.models())
    assert.ok(ms < 100, `热缓存耗时 ${Math.round(ms)}ms`)
    assert.ok(value["gemini-9-test"])
    assert.equal(kit.modelsSpawns.length, 1)
  })
})

test("列过的目录不按时间重列：一年后也不起 agy models；用户刷新时后台重列，卡住期间 750ms 内仍给旧动态目录", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK }, async (kit) => {
    await kit.models()
    await settle(kit)
    assert.equal(kit.modelsSpawns.length, 1)
    kit.modelsBehavior = { hang: true }
    kit.clock.advance(365 * 24 * 60 * 60 * 1000)
    await kit.models()
    assert.equal(kit.modelsSpawns.length, 1, "按时间重列了")
    // 刷新等 agy 最多十几秒（host 的 listWait 约 15s），等不到就给上次的
    const value = await kit.refresh()
    assert.equal(kit.modelsSpawns.length, 2, "刷新没有重列")
    assert.ok(value["gemini-9-test"], "刷新卡住时丢了上次的动态目录")
    const { value: during, ms: duringMs } = await timed(() => kit.models())
    assert.ok(duringMs < FAST_BUDGET_MS, `刷新期间目录耗时 ${Math.round(duringMs)}ms`)
    assert.ok(during["gemini-9-test"])
    await kit.finishChildren()
  })
})

test("50 个并发 models() 只 spawn 一次且结果一致", async () => {
  await withKit({ modelsBehavior: { ...DYNAMIC_OK, delayMs: 120 } }, async (kit) => {
    const { value: results, ms } = await timed(() => Promise.all(Array.from({ length: 50 }, () => kit.models())))
    assert.equal(kit.modelsSpawns.length, 1)
    assert.ok(ms < FAST_BUDGET_MS, `并发耗时 ${Math.round(ms)}ms`)
    const first = JSON.stringify(results[0])
    for (const item of results) assert.equal(JSON.stringify(item), first)
    assert.ok(results[0]["gemini-9-test"])
  })
})

test("刷新失败、超时、空输出、不可解析输出都保留动态独有型号，成功后恢复更新", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK }, async (kit) => {
    assert.ok((await kit.models())["gemini-9-test"])
    await settle(kit)
    const failures = [
      ["退出码非零", { code: 1, stdout: "" }],
      ["被超时杀掉", { killed: true }],
      ["spawn error 事件", { error: true }],
      ["spawn 同步抛错", { throwSync: true }],
      ["空输出", { code: 0, stdout: "" }],
      ["不可解析输出", { code: 0, stdout: "garbage\n\n   \n" }],
    ]
    for (const [label, behavior] of failures) {
      kit.modelsBehavior = behavior
      const before = kit.modelsSpawns.length
      const value = await kit.refresh()
      assert.equal(kit.modelsSpawns.length, before + 1, `${label}：没有发起刷新`)
      assert.ok(value["gemini-9-test"], `${label}：动态独有型号被静态表冲掉`)
      await kit.finishChildren()
      await settle(kit)
    }
    kit.modelsBehavior = { stdout: modelsOutput([...BASE_MODEL_ROWS, ["gemini-10-new-high", "G10 (High)"], ["gemini-10-new-low", "G10 (Low)"]]) }
    const recovered = await kit.refresh()
    assert.ok(recovered["gemini-10-new"], "恢复成功后没有换成新目录")
    assert.equal(recovered["gemini-9-test"], undefined, "成功刷新应整体替换为新目录")
  })
})

test("失败后的立即重试被限流，不形成请求风暴；隔一段时间后仍会再试", async () => {
  await withKit({ modelsBehavior: { code: 1, stdout: "" } }, async (kit) => {
    await kit.models()
    await settle(kit)
    for (let i = 0; i < 20; i++) await kit.models()
    await settle(kit)
    assert.ok(kit.modelsSpawns.length <= 2, `20 次立即重试起了 ${kit.modelsSpawns.length} 个 agy models`)
    const before = kit.modelsSpawns.length
    kit.clock.advance(CATALOG_TTL_MS)
    kit.modelsBehavior = DYNAMIC_OK
    const models = await kit.models()
    assert.equal(kit.modelsSpawns.length, before + 1, "间隔足够后没有再次尝试")
    assert.ok(models["gemini-9-test"])
  })
})

test("agyPath 变化后不复用旧可执行文件的动态目录", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput([...BASE_MODEL_ROWS, ["gemini-only-on-a", "Gemini Only On A"]]) } }, async (kit) => {
    assert.ok((await kit.models())["gemini-only-on-a"])
    await settle(kit)
    kit.env.AGY_PATH = kit.makeFakeAgy("agy-b")
    kit.modelsBehavior = { hang: true }
    const { value, ms } = await timed(() => kit.models())
    assert.ok(ms < FAST_BUDGET_MS)
    assert.equal(value["gemini-only-on-a"], undefined, "换了 agy 仍在用旧 agy 的动态型号")
    assertFallbackPresent(value)
    assert.equal(kit.modelsSpawns.at(-1).file, kit.env.AGY_PATH)
  })
})

test("Gemini 4 Carbon（Ultra）：会话开放就列出，limit 是 Antigravity 型号表给的 1M/262144", async () => {
  const rows = [...BASE_MODEL_ROWS, ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"]]
  await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: [
    ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ] }, async (kit) => {
    await kit.models()
    await settle(kit)
    const after = await kit.models()
    assert.ok(after["gemini-4-carbon"], "Carbon 应列出")
    assert.deepEqual(JSON.parse(JSON.stringify(after["gemini-4-carbon"].limit)), { context: 1048576, output: 262144 })
  })
})

// Native agy 1.6.1 reports a 1M Neon window; the bridge's catalog and
// spawned ACP child must agree on the default 100% compaction override.
test("Neon and Helium list their native 1M window and pass the compaction policy to agy", async () => {
  const rows = [
    ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
    ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
    ["gemini-helium-high", "Gemini Helium (High)"],
    ["gemini-helium-medium", "Gemini Helium (Medium)"],
    ["gemini-helium-low", "Gemini Helium (Low)"],
    ["gemini-helium-xhigh", "Gemini Helium (Extra)"],
    ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"],
    ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
  ]
  for (const [env, expected, context] of [
    [{}, "100%", 1048576],
    [{ AGY_CLI_AUTO_COMPACT_OVERRIDE: "100%" }, "100%", 1048576],
    [{ AGY_CLI_AUTO_COMPACT_OVERRIDE: "80%" }, "80%", 1048576],
    [{ AGY_CLI_AUTO_COMPACT_OVERRIDE: "" }, "", 524288],
    [{ AGY_CLI_AUTO_COMPACT_OVERRIDE: "  " }, "  ", 524288],
  ]) {
    await withKit({ env, agentVersion: "1.6.1", modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async kit => {
      await kit.refresh()
      await settle(kit)
      const models = await kit.models()
      assert.deepEqual(JSON.parse(JSON.stringify(models["gemini-4-neon"].limit)), { context, output: 65536 })
      assert.deepEqual(Object.keys(models["gemini-4-neon"].variants).sort(), ["high", "low"])
      assert.deepEqual(JSON.parse(JSON.stringify(models["gemini-helium"].limit)), { context, output: 65536 })
      assert.deepEqual(Object.keys(models["gemini-helium"].variants).sort(), ["high", "low", "medium", "xhigh"])
      assert.deepEqual(JSON.parse(JSON.stringify(models["gemini-4-carbon"].limit)), { context: 1048576, output: 262144 })
      kit.defaultPrompt = async agent => {
        await agent.text("ok")
        return { stopReason: "end_turn" }
      }
      const response = await kit.request(baseBody({ model: "agy-cli/gemini-4-neon", tools: [], messages: [{ role: "user", content: "hello" }] }))
      assert.equal(response.status, 200)
      await readSse(response)
      assert.ok(kit.acpSpawns.length > 0)
      for (const child of kit.acpSpawns) assert.equal(child.env.AGY_CLI_AUTO_COMPACT_OVERRIDE, expected)
      assert.equal(kit.env.AGY_CLI_AUTO_COMPACT_OVERRIDE, env.AGY_CLI_AUTO_COMPACT_OVERRIDE)
    })
  }
})

// Orchestrator (Neon, Carbon, Argon) hands off between its planner and
// Gemini 4 Hydrogen inside agy via exit_plan_mode / enter_plan_mode without
// touching disk, while file edits and commands run through mcp_ide-tools_*.
const ORCH_ROWS = [
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
  ["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen (XHigh)"],
  ["gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)"], ["gemini-pro-orchestrator-g1-pro", "Orchestrator (Argon)"],
  // agy 1.5.26's three (plugins#2199)
  ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"], ["gemini-pro-orchestrator-argon", "Orchestrator (Argon)"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"], ["claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"],
]

function gateCommandOf(spawn) {
  const hooks = JSON.parse(fs.readFileSync(path.join(spawn.cwd, ".agents", "hooks.json"), "utf8"))
  const command = hooks["tool-gate"].PreToolUse[0].hooks[0].command
  if (process.platform === "win32") {
    const wrapper = path.join(spawn.cwd, ".agents", "tool-gate.cmd")
    if (fs.existsSync(wrapper)) return fs.readFileSync(wrapper, "utf8")
  }
  return command
}

test("Orchestrator 开放时列出并带 limit，会话放行 exit_plan_mode / enter_plan_mode 且不影响普通型号", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(ORCH_ROWS) }, offeredModels: ORCH_ROWS }, async (kit) => {
    await kit.refresh()
    await settle(kit)
    const models = await kit.models()
    const plain = (value) => JSON.parse(JSON.stringify(value))
    for (const id of ["gemini-pro-orchestrator", "gemini-pro-orchestrator-g1-pro", "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-argon"]) {
      assert.ok(models[id], `未列出 ${id}`)
      assert.deepEqual(plain(models[id].limit), { context: 1048576, output: 65536 }, `${id} limit`)
    }
    assert.deepEqual(plain(models["gemini-4-hydrogen"].limit), { context: 1048576, output: 65536 })
    assert.deepEqual(Object.keys(models["gemini-4-hydrogen"].variants ?? {}).sort(), ["high", "low", "medium", "xhigh"])
    assert.deepEqual(plain(models["gemini-4-carbon"].limit), { context: 1048576, output: 262144 })
    assert.deepEqual(plain(models["claude-sonnet-4-6"].limit), { context: 250000, output: 64000 })
    assert.deepEqual(plain(models["claude-opus-4-6-thinking"].limit), { context: 250000, output: 64000 })

    const seen = []
    kit.defaultPrompt = async (agent) => {
      const spawn = kit.acpSpawns.at(-1)
      const exitPerm = await agent.requestPermission({ name: "exit_plan_mode", title: "Run exit_plan_mode" })
      const enterPerm = await agent.requestPermission({ name: "enter_plan_mode", title: "Run enter_plan_mode" })
      const shellPerm = await agent.requestPermission({ name: "run_command", title: "Run command" })
      seen.push({
        cwd: spawn.cwd,
        agents: fs.readFileSync(path.join(spawn.cwd, "AGENTS.md"), "utf8"),
        gate: gateCommandOf(spawn),
        exitPerm: exitPerm?.result?.outcome?.optionId,
        enterPerm: enterPerm?.result?.outcome?.optionId,
        shellPerm: shellPerm?.result?.outcome?.optionId,
      })
      agent.update({ sessionUpdate: "tool_call", toolCallId: "plan1", name: "exit_plan_mode", status: "in_progress" })
      agent.update({ sessionUpdate: "tool_call_update", toolCallId: "plan1", name: "exit_plan_mode", status: "completed" })
      await agent.text("planned and executed")
      return { stopReason: "end_turn" }
    }

    const orchRes = await kit.request(baseBody({ model: "agy-cli/gemini-pro-orchestrator-neon", tools: [], messages: [{ role: "user", content: "plan and edit" }] }))
    assert.equal(orchRes.status, 200)
    const orchParsed = await readSse(orchRes)
    assert.match(orchParsed.content.filter((b) => b.type === "text").map((b) => b.text).join(""), /planned and executed/)
    assert.equal(seen.length, 1)
    assert.match(seen[0].gate, /exit_plan_mode/)
    assert.match(seen[0].gate, /enter_plan_mode/)
    assert.match(seen[0].agents, /exit_plan_mode and enter_plan_mode/)
    assert.match(seen[0].agents, /due to a server restart is about Antigravity's own process only/)
    assert.equal(seen[0].exitPerm, "allow")
    assert.equal(seen[0].enterPerm, "allow")
    assert.equal(seen[0].shellPerm, "deny")

    // Non-Orchestrator sessions keep exit_plan_mode / enter_plan_mode closed,
    // and switching mid-conversation from regular model to Orchestrator opens a compatible workspace.
    const plainRes = await kit.request(baseBody({ model: "gemini-4-neon", tools: [], messages: [{ role: "user", content: "hi regular" }] }))
    assert.equal(plainRes.status, 200)
    await readSse(plainRes)
    assert.equal(seen.length, 2)
    assert.doesNotMatch(seen[1].gate, /exit_plan_mode|enter_plan_mode/)
    assert.doesNotMatch(seen[1].agents, /exit_plan_mode|enter_plan_mode/)
    assert.equal(seen[1].exitPerm, "deny")
    assert.equal(seen[1].enterPerm, "deny")
    assert.equal(seen[1].shellPerm, "deny")

    const switchRes = await kit.request(baseBody({
      model: "gemini-pro-orchestrator-neon",
      tools: [],
      messages: [
        { role: "user", content: "hi regular" },
        { role: "assistant", content: "planned and executed" },
        { role: "user", content: "now switch to orchestrator" },
      ],
    }))
    assert.equal(switchRes.status, 200)
    await readSse(switchRes)
    assert.equal(seen.length, 3)
    assert.notEqual(seen[2].cwd, seen[1].cwd, "switching to Orchestrator should not reuse a non-Orchestrator tool gate")
    assert.match(seen[2].gate, /exit_plan_mode/)
    assert.equal(seen[2].exitPerm, "allow")
  })
})

test("generic gemini-pro alias does not route onto an Orchestrator model", async () => {
  const cases = [
    {
      label: "single-effort models (catalog.models fallback)",
      rows: [
        ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"],
        ["gemini-4-neon", "Gemini 4 Neon"],
      ],
      expected: "gemini-4-neon",
    },
    {
      label: "multi-effort families (routeKeys fallback)",
      rows: [
        ["gemini-pro-orchestrator-neon-high", "Orchestrator (Neon) (High)"],
        ["gemini-pro-orchestrator-neon-low", "Orchestrator (Neon) (Low)"],
        ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
        ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
      ],
      expected: "gemini-4-neon-high",
    },
  ]
  for (const { label, rows, expected } of cases) {
    await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async (kit) => {
      await kit.refresh()
      await settle(kit)
      let gate = ""
      kit.defaultPrompt = async (agent) => {
        gate = gateCommandOf(kit.acpSpawns.at(-1))
        await agent.text("ok")
        return { stopReason: "end_turn" }
      }
      const res = await kit.request(baseBody({ model: "gemini-2.5-pro", tools: [], messages: [{ role: "user", content: "hi" }] }))
      assert.equal(res.status, 200, label)
      await readSse(res)
      assert.equal(kit.setModels.at(-1), expected, label)
      assert.ok(gate, `should inspect spawned tool gate (${label})`)
      assert.doesNotMatch(gate, /exit_plan_mode|enter_plan_mode/, label)
    })
  }
})

test("generic gemini-flash alias fallback does not route onto an Orchestrator model", async () => {
  const cases = [
    {
      label: "single-effort models (catalog.models fallback)",
      rows: [
        ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"],
        ["gemini-4-neon", "Gemini 4 Neon"],
      ],
      expected: "gemini-4-neon",
    },
    {
      label: "multi-effort families (routeKeys fallback)",
      rows: [
        ["gemini-pro-orchestrator-neon-high", "Orchestrator (Neon) (High)"],
        ["gemini-pro-orchestrator-neon-low", "Orchestrator (Neon) (Low)"],
        ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
        ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
      ],
      expected: "gemini-4-neon-low",
    },
  ]
  for (const { label, rows, expected } of cases) {
    await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async (kit) => {
      await kit.refresh()
      await settle(kit)
      let gate = ""
      kit.defaultPrompt = async (agent) => {
        gate = gateCommandOf(kit.acpSpawns.at(-1))
        await agent.text("ok")
        return { stopReason: "end_turn" }
      }
      const res = await kit.request(baseBody({ model: "gemini-3.1-flash-lite-preview", tools: [], messages: [{ role: "user", content: "hi" }] }))
      assert.equal(res.status, 200, label)
      await readSse(res)
      assert.equal(kit.setModels.at(-1), expected, label)
      assert.ok(gate, `should inspect spawned tool gate (${label})`)
      assert.doesNotMatch(gate, /exit_plan_mode|enter_plan_mode/, label)
    })
  }
})

// plugins#1542: on an account without Claude 5.5, the sonnet family alias
// served claude-sonnet-5-5 as claude-sonnet-4-6 with a 200, while another
// signed-in account lists 5.5. That account is asked, not a stand-in.
test("a family alias doesn't stand in for a model another signed-in account lists", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(ORCH_ROWS) }, offeredModels: ORCH_ROWS }, async (kit) => {
    await kit.models()
    await settle(kit)
    await kit.models()
    const ask = async (label) => {
      const response = await kit.request(baseBody({ model: "agy-cli/claude-sonnet-5-5", messages: [{ role: "user", content: label }] }))
      return { status: response.status, text: await response.text() }
    }
    const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
    const data = JSON.parse(fs.readFileSync(file, "utf8"))
    const [own] = Object.keys(data.byAgy)
    const other = {
      at: Date.now(),
      list: [{ id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)", effort: "high" }, { id: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)", effort: "low" }],
    }
    // an account removed since: its entry stays, its home is gone
    data.byAgy[`${own}#abcdef0123456789`] = other
    fs.writeFileSync(file, JSON.stringify(data))
    const gone = await ask("removed account")
    assert.equal(gone.status, 200, gone.text)

    fs.mkdirSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "abcdef0123456789"), { recursive: true })
    const spawned = kit.children.size
    const listed = await ask("another account")
    assert.equal(listed.status, 400, listed.text)
    assert.match(JSON.parse(listed.text).error.message, /claude-sonnet-5-5 is unavailable to this agy account; another signed-in agy account lists it/)
    assert.equal(kit.children.size, spawned, "no agy was started for it")

    const plain = await kit.request(baseBody({ model: "agy-cli/claude-sonnet-4-6", messages: [{ role: "user", content: "own model" }] }))
    assert.equal(plain.status, 200)
  })
})

test("unaliased models missing from this account fail fast without spawning agy when another signed-in account lists them", async () => {
  const proRows = [
    ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
    ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"],
    ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
    ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
  ]
  const proOffered = proRows.filter(([id]) => id !== "gemini-4-argon-high")
  await withKit({ modelsBehavior: { stdout: modelsOutput(proRows) }, offeredModels: proOffered }, async (kit) => {
    await kit.models()
    await warmed(kit)
    await kit.models()
    const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
    const data = JSON.parse(fs.readFileSync(file, "utf8"))
    const [own] = Object.keys(data.byAgy)
    fs.mkdirSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "abcdef0123456789"), { recursive: true })
    // Peer offered list mirrors real agy (bare + suffixed without effort fields)
    // and also covers suffixed-only offered rows (gemini-4-carbon-high).
    data.byAgy[`${own}#abcdef0123456789`] = {
      at: Date.now(),
      list: [
        { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", effort: "high" },
        { id: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)", effort: "xhigh" },
        { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)", effort: "high" },
        { id: "gemini-4-argon-high", name: "Gemini 4 Argon (High)", effort: "high" },
        { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
      ],
      offered: [
        { id: "gemini-4-neon", name: "Gemini 4 Neon" },
        { id: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
        { id: "gemini-4-argon", name: "Gemini 4 Argon" },
        { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
      ],
    }
    fs.writeFileSync(file, JSON.stringify(data))

    const spawned = kit.acpSpawns.length
    for (const model of ["gemini-4-neon", "gemini-4-neon-xhigh", "gemini-4-carbon", "gemini-4-argon", "claude-fable-5-2"]) {
      const response = await kit.request(baseBody({ model: `agy-cli/${model}`, messages: [{ role: "user", content: model }] }))
      const text = await response.text()
      assert.equal(response.status, 400, `${model}: ${text}`)
      assert.match(JSON.parse(text).error.message, /unavailable to this agy account; another signed-in agy account lists it/)
    }
    assert.equal(kit.acpSpawns.length, spawned, "no agy acp was started for models only another account lists")

    // A model no signed-in account lists still reaches agy acp.
    const unknown = await kit.request(baseBody({ model: "agy-cli/gemini-9-unknown", messages: [{ role: "user", content: "unknown" }] }))
    assert.equal(unknown.status, 200)
    await unknown.text()
    assert.ok(kit.acpSpawns.length > spawned, "unlisted model should still reach agy acp")

    // Own models still work.
    const ownReq = await kit.request(baseBody({ model: "agy-cli/gemini-4-hydrogen-high", messages: [{ role: "user", content: "own" }] }))
    assert.equal(ownReq.status, 200)
    await ownReq.text()
  })
})

// plugins#1804 (holEeast979): four Pro accounts all offered Gemini 4 Neon
// and Carbon. One account's saved offer lost them while agy's calls to its
// service failed, and requests for gemini-4-carbon were turned away with
// "another signed-in agy account lists it" for the offer's hour, though
// `agy models` and a fresh agy acp session on it listed both.
const PRO_1804 = [
  ["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
  ["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
]
const PRO_1804_SHORT = PRO_1804.filter(([id]) => !/^gemini-4-(?:neon|carbon)/.test(id))

function seedProPeer(kit) {
  const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
  const data = JSON.parse(fs.readFileSync(file, "utf8"))
  const own = Object.keys(data.byAgy).find(key => !key.includes("#"))
  fs.mkdirSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "abcdef0123456789"), { recursive: true })
  data.byAgy[`${own}#abcdef0123456789`] = {
    at: kit.clock.now(),
    list: PRO_1804.map(([id, name]) => ({ id, name, ...(/-(high|low)$/.exec(id) ? { effort: /-(high|low)$/.exec(id)[1] } : {}) })),
    offered: PRO_1804.map(([id, name]) => ({ id, name })),
  }
  fs.writeFileSync(file, JSON.stringify(data))
  return { file, own }
}

function modelSelect(ids) {
  return [{ id: "model", name: "Model", category: "model", type: "select", currentValue: ids[0], options: ids.map(value => ({ value, name: value })) }]
}

async function ask(kit, model) {
  const response = await kit.request(baseBody({ model: `agy-cli/${model}`, messages: [{ role: "user", content: model }] }))
  return { status: response.status, text: await response.text() }
}

test("a session's update that loses models doesn't overwrite the account's offer (plugins#1804)", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(PRO_1804) }, offeredModels: PRO_1804 }, async (kit) => {
    await kit.models()
    await warmed(kit)
    await kit.models()
    const { file, own } = seedProPeer(kit)
    let update = null
    kit.defaultPrompt = async (agent) => {
      if (update) agent.update({ sessionUpdate: "config_option_update", configOptions: modelSelect(update) })
      await agent.text("ok")
      return { stopReason: "end_turn" }
    }
    // the same families by their bare names: believed, as before
    update = ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "claude-sonnet-4-6"]
    { const own = await ask(kit, "gemini-4-hydrogen"); assert.equal(own.status, 200, own.text) }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).byAgy[own].offered.map(m => m.id).sort(), [...update].sort())
    // Neon and Carbon gone mid-session: not saved, and not turned away
    update = ["gemini-4-hydrogen", "claude-sonnet-4-6"]
    { const own = await ask(kit, "gemini-4-hydrogen"); assert.equal(own.status, 200, own.text) }
    const saved = JSON.parse(fs.readFileSync(file, "utf8")).byAgy[own].offered.map(m => m.id)
    assert.ok(saved.some(id => id.startsWith("gemini-4-carbon")) && saved.some(id => id.startsWith("gemini-4-neon")), saved.join(","))
    // in doubt, and not asked apart from a turn (12-03): the listing starts
    // no agy acp, keeps Carbon, and Carbon's own session says
    update = null
    const probes = kit.acpSpawns.filter(spawn => spawn.args.length === 1).length
    kit.clock.advance(60 * 60_000)
    assert.ok((await kit.models())["gemini-4-carbon"])
    await kit.plugin.provider.warming?.()
    assert.equal(kit.acpSpawns.filter(spawn => spawn.args.length === 1).length, probes, "a listing asked agy acp")
    const carbon = await ask(kit, "gemini-4-carbon")
    assert.equal(carbon.status, 200, carbon.text)
    assert.ok((await kit.models())["gemini-4-carbon"])
  })
})

test("a model the offer lacks but agy models lists goes on to its own session before it is turned away (plugins#1804)", async () => {
  let offer = PRO_1804_SHORT
  await withKit({ modelsBehavior: { stdout: modelsOutput(PRO_1804) }, offeredModels: () => offer }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    await kit.models()
    seedProPeer(kit)
    const probes = () => kit.acpSpawns.filter(spawn => spawn.args.length === 1).length
    // the offer was short; agy acp offers Carbon again now: the request
    // goes on and its own session says so, with no agy acp of its own
    offer = PRO_1804
    let before = probes()
    let turns = kit.acpSpawns.length
    const carbon = await ask(kit, "gemini-4-carbon")
    assert.equal(carbon.status, 200, carbon.text)
    assert.equal(probes(), before, "asked agy acp apart from the turn")
    assert.equal(kit.acpSpawns.length, turns + 1)
    assert.ok((await kit.models())["gemini-4-carbon"])

    // short again (a session opened on the account says so): within five
    // minutes it isn't asked again, and the request is turned away
    offer = PRO_1804_SHORT
    { const own = await ask(kit, "gemini-4-hydrogen"); assert.equal(own.status, 200, own.text) }
    before = probes()
    const soon = await ask(kit, "gemini-4-carbon")
    assert.equal(soon.status, 400, soon.text)
    assert.match(JSON.parse(soon.text).error.message, /unavailable to this agy account; another signed-in agy account lists it/)
    assert.equal(probes(), before, "asked again within five minutes")

    // after five minutes it goes on again, and its session, still short,
    // turns it away
    kit.clock.advance(5 * 60_000)
    before = probes()
    turns = kit.acpSpawns.length
    const later = await ask(kit, "gemini-4-neon")
    assert.equal(later.status, 400, later.text)
    assert.match(JSON.parse(later.text).error.message, /gemini-4-neon is unavailable to this agy account; another signed-in agy account lists it/)
    assert.equal(probes(), before)
    assert.equal(kit.acpSpawns.length, turns + 1)
  })
})

test("an offer in doubt is marked fell back while a refresh asks agy acp again (plugins#1804)", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(PRO_1804) }, offeredModels: PRO_1804 }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    assert.equal((await kit.models())[FELL_BACK], undefined)
    // agy models lists something else now: the offer is in doubt while the
    // refresh's agy acp takes its time
    kit.modelsBehavior = { stdout: modelsOutput(PRO_1804_SHORT) }
    kit.sessionNewDelayMs = 1_500
    const spawns = kit.acpSpawns.length
    const refreshing = kit.refresh()
    for (let i = 0; i < 200 && kit.acpSpawns.length === spawns; i++) await sleep(10)
    assert.equal(kit.acpSpawns.length, spawns + 1, "the refresh didn't ask agy acp")
    const stale = await kit.models()
    assert.equal(stale[FELL_BACK], true, "an offer in doubt, served while agy acp is asked, wasn't marked fell back")
    await refreshing
    await warmed(kit)
    assert.equal((await kit.models())[FELL_BACK], undefined)
  })
})

test("unaliased fail-fast uses fresh agy models before ACP probe and does not reject on stale or fallback catalogs", async () => {
  const proRows = [
    ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
    ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
  ]
  const peerEntry = {
    at: Date.now(),
    list: [
      { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", effort: "high" },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    ],
  }
  const seedPeer = (kit, agyKey) => {
    const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
    const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 1, byAgy: {} }
    fs.mkdirSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "abcdef0123456789"), { recursive: true })
    data.byAgy[`${agyKey}#abcdef0123456789`] = { ...peerEntry, at: kit.clock.now() }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data))
  }

  // 1. Fresh `agy models` without an ACP probe yet: missing unaliased model
  // fails fast, while this account's own Claude model is NOT falsely rejected.
  await withKit({ modelsBehavior: { stdout: modelsOutput(proRows) }, offeredModels: proRows }, async (kit) => {
    seedPeer(kit, kit.agyPath)
    const missing = await kit.request(baseBody({ model: "agy-cli/gemini-4-neon", messages: [{ role: "user", content: "neon" }] }))
    assert.equal(missing.status, 400)
    assert.equal(kit.acpSpawns.length, 0, "fresh agy models should fail fast without starting agy acp")

    const ownClaude = await kit.request(baseBody({ model: "agy-cli/claude-sonnet-4-6", messages: [{ role: "user", content: "claude" }] }))
    assert.equal(ownClaude.status, 200)
    await ownClaude.text()
    assert.equal(kit.acpSpawns.length, 1, "own non-Gemini model in fresh agy models must not be rejected before ACP probe")
  })

  // 2. Fallback catalog (`agy models` hangs): do not reject before learning
  // what this account actually serves.
  await withKit({ modelsBehavior: { hang: true }, offeredModels: [["gemini-4-neon-high", "Gemini 4 Neon (High)"]] }, async (kit) => {
    seedPeer(kit, kit.agyPath)
    const res = await kit.request(baseBody({ model: "agy-cli/gemini-4-neon", messages: [{ role: "user", content: "cold" }] }))
    assert.equal(res.status, 200)
    await res.text()
    assert.equal(kit.acpSpawns.length, 1)
  })

  // 3. Stale saved catalog on restart (`agy models` fails): do not lock out
  // an account that may have been upgraded since the last run.
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-stale-failfast-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const env = { XDG_STATE_HOME: path.join(shared, "state") }
    await withKit({ agyPath: agy, env, modelsBehavior: { stdout: modelsOutput(proRows) }, offeredModels: proRows }, async (kit) => {
      await kit.models()
      await warmed(kit)
      seedPeer(kit, agy)
    })
    await withKit({
      agyPath: agy, env,
      modelsBehavior: { code: 1, stderr: "timeout" },
      offeredModels: [["gemini-4-neon-high", "Gemini 4 Neon (High)"]],
    }, async (kit) => {
      const res = await kit.request(baseBody({ model: "agy-cli/gemini-4-neon", messages: [{ role: "user", content: "upgraded" }] }))
      assert.equal(res.status, 200)
      await res.text()
      assert.equal(kit.acpSpawns.length, 1)
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
  }
})

test("各家族 limit 正确，未知动态型号不猜成 1M", async () => {
  const expected = {
    "gemini-4-argon": { context: 1048576, output: 65536 },
    "gemini-3.8-flash": { context: 1048576, output: 65536 },
  }
  for (const [label, options] of [["静态目录", { agyPath: null }], ["动态目录", { modelsBehavior: DYNAMIC_OK }]]) {
    await withKit(options, async (kit) => {
      const models = await kit.models()
      for (const [id, limit] of Object.entries(expected)) {
        assert.deepEqual(JSON.parse(JSON.stringify(models[id]?.limit ?? null)), limit, `${label} ${id} 的 limit 不对`)
      }
      if (models["mystery-model"]) {
        const context = models["mystery-model"].limit?.context
        assert.ok(!(context >= 1_000_000), `未知型号被猜成 ${context}`)
      }
      if (models["gemini-9-test"]) {
        const context = models["gemini-9-test"].limit?.context
        assert.ok(!(context >= 1_000_000), `未证实家族被猜成 ${context}`)
      }
    })
  }
})

test("gpt-oss-120b 裸名映射到 medium，请求型号尾部 [1m] 被剥除", async () => {
  const cases = [
    ["agy-cli/gpt-oss-120b", "gpt-oss-120b-medium", "gpt-oss-120b"],
    ["agy-cli/gpt-oss-120b[1m]", "gpt-oss-120b-medium", "gpt-oss-120b"],
    ["agy-cli/gpt-oss-120b-medium", "gpt-oss-120b-medium", "gpt-oss-120b-medium"],
    ["agy-cli/gemini-4-argon[1m]", "gemini-4-argon-high", "gemini-4-argon"],
    ["agy-cli/claude-sonnet-5-5[1M]", "claude-sonnet-5-5-high", "claude-sonnet-5-5"],
  ]
  for (const [requested, agyModel, echoed] of cases) {
    await withKit({ agyPath: undefined, offeredModels: OFFERED_ALL }, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.text("ok")
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
      }
      const parsed = await readSse(await kit.request(baseBody({ model: requested, tools: [], messages: [{ role: "user", content: `hi ${requested}` }] })))
      assert.equal(parsed.error, null, JSON.stringify(parsed.error))
      assert.deepEqual([...kit.setModels], [agyModel], `${requested} 实际选到 ${kit.setModels}`)
      assert.equal(parsed.model, echoed)
      assert.ok(!kit.setModels.some((item) => /\[1m\]/i.test(item)))
    })
  }
})

test("后台刷新抛异常不产生 unhandledRejection，模块定时器随结果一起清掉", async () => {
  const rejections = []
  const onRejection = (reason) => rejections.push(reason)
  process.on("unhandledRejection", onRejection)
  try {
    for (const behavior of [{ brokenChild: true }, { throwSync: true }, { error: true }, { code: 2 }]) {
      await withKit({ modelsBehavior: behavior }, async (kit) => {
        const models = await kit.models()
        assertFallbackPresent(models)
        await settle(kit)
        await sleep(20)
        assert.equal(kit.timers.refed().length, 0, `${JSON.stringify(behavior)} 残留定时器`)
      })
    }
    await sleep(50)
    assert.deepEqual(rejections.map(String), [])
  } finally {
    process.off("unhandledRejection", onRejection)
  }
})

test("慢刷新与失败刷新都不会挂住 Node 退出（独立子进程实测）", () => {
  // 探针不调用 dispose：只靠事件循环自然排空退出；临时目录在 exit 钩子里同步清掉。
  const probe = `
    import fs from "node:fs"
    const tk = await import(${JSON.stringify(new URL("./testkit.mjs", import.meta.url).href)})
    process.on("unhandledRejection", (reason) => { console.error("UNHANDLED", reason); process.exitCode = 3 })
    const slow = await tk.createBridgeKit({ modelsBehavior: { stdout: tk.modelsOutput(tk.BASE_MODEL_ROWS), delayMs: 900 } })
    const failing = await tk.createBridgeKit({ modelsBehavior: { error: true } })
    process.on("exit", () => { for (const kit of [slow, failing]) fs.rmSync(kit.tmp, { recursive: true, force: true }) })
    const started = performance.now()
    const a = await slow.models()
    const b = await failing.models()
    const elapsed = performance.now() - started
    console.log(JSON.stringify({ elapsed, a: Object.keys(a).length, b: Object.keys(b).length }))
  `
  const started = Date.now()
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", probe], {
    encoding: "utf8",
    timeout: 20_000,
  })
  const wall = Date.now() - started
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, `探针退出码 ${result.status}\nstdout:${result.stdout}\nstderr:${result.stderr}`)
  const report = JSON.parse(result.stdout.trim().split("\n").at(-1))
  assert.ok(report.elapsed < 2 * FAST_BUDGET_MS, `两次 models() 共耗时 ${Math.round(report.elapsed)}ms`)
  assert.ok(report.a > 0 && report.b > 0)
  assert.ok(wall < 8_000, `子进程 ${wall}ms 才退出，疑似被定时器挂住`)
})

// Archivemylife on X: picks saved in magpie were gone on the next open. A
// cold host served the static list (or Gemini alone, before agy acp said
// what it offers) as if it were the account's, and magpie set aside every
// pick it didn't name. Such a list says it fell back, so magpie keeps the
// one it had; the account's own list doesn't.
const FELL_BACK = Symbol.for("magpie.fellBack")

test("静态目录与探测前只有 Gemini 的目录都标为 fell back，账号自己的目录不标", async () => {
  await withKit({ agyPath: null }, async (kit) => {
    assert.equal((await kit.models())[FELL_BACK], true, "没有 agy 的静态目录没标 fell back")
  })
  await withKit({ platform: "darwin", storedSignIn: "missing", modelsBehavior: DYNAMIC_OK }, async (kit) => {
    assert.equal((await kit.models())[FELL_BACK], true, "没登录的静态目录没标 fell back")
    await warmed(kit)
  })
  await withKit(SLOW_AGY, async (kit) => {
    const first = await kit.models()
    assertFallbackPresent(first)
    assert.equal(first[FELL_BACK], true, "冷启动的静态目录没标 fell back")
    await warmed(kit)
    // agy models 列出的（还没有会话说开放哪些）就是账号的目录：没有在问的，不标
    assert.equal((await kit.models())[FELL_BACK], undefined, "账号自己的目录标成了 fell back")
    const listed = await kit.refresh()
    assertClaudeListed(listed, "刷新后的 models()")
    assert.equal(listed[FELL_BACK], undefined, "账号自己的目录标成了 fell back")
  })
})

test("刷新时 agy models 答了、agy acp 还没答，只有 Gemini 的目录标 fell back", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK, sessionNewDelayMs: SLOW_MS, offeredModels: OFFERED_CLAUDE }, async (kit) => {
    const refreshing = kit.refresh()
    for (let i = 0; i < 300 && kit.acpSpawns.length === 0; i++) await sleep(10)
    assert.equal(kit.acpSpawns.length, 1, "刷新没问 agy acp")
    const first = await kit.models()
    assert.ok(!Object.keys(first).some(id => id.startsWith("claude-")), Object.keys(first).join(","))
    assert.equal(first[FELL_BACK], true, "问 agy acp 时只有 Gemini 的目录没标 fell back")
    await refreshing
    await warmed(kit)
    const listed = await kit.models()
    assertClaudeListed(listed, "问过以后的 models()")
    assert.equal(listed[FELL_BACK], undefined)
  })
})

test("the default home's sign-in reports only the tier observed by that authorization", async () => {
  const value = "go-keyring-base64:" + Buffer.from(JSON.stringify(signInOf("me@example.com"))).toString("base64")
  await withKit({ platform: "darwin", storedSignIn: value, modelsBehavior: DYNAMIC_OK,
    sessionTier: { id: "g1-pro-tier", name: "Google AI Pro · Trial" } }, async (kit) => {
    const method = kit.plugin.auth.methods[0]
    const first = await method.authorize()
    // agy models still verifies the login when the next ACP probe fails.
    kit.sessionNewError = { code: -32000, message: "No session" }
    const second = await method.authorize()
    assert.equal((await second.callback()).metadata.plan, undefined)
    assert.equal((await first.callback()).metadata.plan, "Google AI Pro · Trial")
    await warmed(kit)
  })
})

test("已登录时登录结果用 agy 存的 Google 账号命名，而不是一个 API key", async () => {
  const value = "go-keyring-base64:" + Buffer.from(JSON.stringify({ token: { access_token: "a", refresh_token: "r", expiry: "2020-01-01T00:00:00Z" }, id_token_email: "second@example.com" })).toString("base64")
  await withKit({ platform: "darwin", storedSignIn: value + "\n", modelsBehavior: DYNAMIC_OK }, async (kit) => {
    const started = await kit.plugin.auth.methods[0].authorize()
    assert.equal(started.method, "auto")
    const done = await started.callback()
    assert.equal(done.type, "success")
    assert.equal(done.key, "agy")
    assert.deepEqual(done.metadata, { email: "second@example.com" })
    await warmed(kit)
  })
})

// DistantGuy on Discord: magpie said "couldn't list its models: the
// plugin couldn't get its vendor's list", its own guess, whatever kept the
// list from being agy's: no agy, no sign-in, `agy models` failing, or agy
// still answering. models() says which beside the fell-back mark.
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")

test("fell back 的目录说出为什么：没有 agy、没登录、agy models 失败、还在列、agy acp 还在答", async () => {
  await withKit({ agyPath: null }, async (kit) => {
    const got = await kit.models()
    assert.equal(got[FELL_BACK], true)
    assert.match(got[FELL_BACK_WHY], /^agy CLI not found \(looked in AGY_PATH, PATH, /)
    assert.match(got[FELL_BACK_WHY], /Sign in again to have magpie install it/)
  })
  await withKit({ platform: "darwin", storedSignIn: "missing", modelsBehavior: DYNAMIC_OK }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const got = await kit.models()
    assert.equal(got[FELL_BACK], true)
    assert.equal(got[FELL_BACK_WHY], "agy isn't signed in, so it can't list this account's models. Sign in again.")
    assert.equal(kit.modelsSpawns.length, 0, "没登录也跑了 agy models")
    await warmed(kit)
  })
  await withKit({ modelsBehavior: { code: 1, stderr: "I1206 10:00:00.000000 1 log.go:1] noise\nError: failed to reach cloudcode-pa.googleapis.com: connection reset by peer\n" } }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const got = await kit.models()
    assert.equal(got[FELL_BACK], true)
    assert.equal(got[FELL_BACK_WHY], "`agy models` failed: Error: failed to reach cloudcode-pa.googleapis.com: connection reset by peer")
    await warmed(kit)
  })
  await withKit({ modelsBehavior: { error: true } }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const got = await kit.models()
    assert.equal(got[FELL_BACK], true)
    assert.match(got[FELL_BACK_WHY], /^couldn't run agy at .+: spawn agy ENOENT \(test\)$/)
    await warmed(kit)
  })
  await withKit({ modelsBehavior: { stdout: "" } }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const got = await kit.models()
    assert.equal(got[FELL_BACK_WHY], "`agy models` listed no model for this account")
    await warmed(kit)
  })
  await withKit(SLOW_AGY, async (kit) => {
    const first = await kit.models()
    assert.equal(first[FELL_BACK], true)
    assert.equal(first[FELL_BACK_WHY], "agy is still listing this account's models (`agy models` takes a few seconds). Refresh the list in a moment.")
    await warmed(kit)
    const listed = await kit.models()
    assert.equal(listed[FELL_BACK], undefined)
    assert.equal(listed[FELL_BACK_WHY], undefined, "账号自己的目录还说了 fell back 的原因")
  })
  await withKit({ modelsBehavior: DYNAMIC_OK, sessionNewDelayMs: SLOW_MS, offeredModels: OFFERED_CLAUDE }, async (kit) => {
    const refreshing = kit.refresh()
    for (let i = 0; i < 300 && kit.acpSpawns.length === 0; i++) await sleep(10)
    const first = await kit.models()
    assert.equal(first[FELL_BACK], true)
    assert.equal(first[FELL_BACK_WHY], "agy acp is still saying which models it offers this account. Refresh the list in a moment.")
    await refreshing
    await warmed(kit)
  })
})

// a listing that failed is still said while the next one runs: one that
// fails every time read as "still listing" on every ask
test("agy models 一直失败：下一次在列时仍说上次失败的原因，列出来后不再说", async () => {
  await withKit({ modelsBehavior: { code: 1, stderr: "Error: boom\n" } }, async (kit) => {
    await kit.models()
    await warmed(kit)
    kit.modelsBehavior = { stdout: modelsOutput(BASE_MODEL_ROWS), delayMs: SLOW_MS }
    kit.clock.advance(60_000)
    const spawned = kit.modelsSpawns.length
    const got = await kit.models()
    assert.equal(kit.modelsSpawns.length, spawned + 1, "过了重试间隔没再问 agy models")
    assert.equal(got[FELL_BACK_WHY], "`agy models` failed: Error: boom")
    await warmed(kit)
    const listed = await kit.models()
    assert.equal(listed[FELL_BACK], undefined)
    assert.equal(listed[FELL_BACK_WHY], undefined)
  })
})

// agy 1.5.9 when Google answers 403 #3501 at its eligibility check (run
// against a fake Code Assist, 11-16): every command, `agy models` included,
// ends with this and exit 1. Three people on X got a fallback list, "model …
// is unavailable to this agy account" and "not eligible" from the plugin.
const REFUSED_3501 = "Error: Eligibility check failed: PERMISSION_DENIED (code 403): You do not have a valid license of this product. Please contact your administrator to request a license. If you are not an enterprise user and believe you are receiving this message as an error, please try using the latest version and logging in again. (#3501). Please log out (/logout) and log back in (/login).\n"
const REFUSED_LISTING = { code: 1, stderr: "I1116 10:34:03.760516     315 http_helpers.go:876] Failed to make code assist backend request\n" + REFUSED_3501 }

test("#3501 Google 拒了账号：models() 说出原因，不给静态目录冒充账号的型号", async () => {
  await withKit({ modelsBehavior: REFUSED_LISTING }, async (kit) => {
    await kit.models().catch(() => {})
    await warmed(kit)
    const error = await kit.models().then(() => null, e => e)
    assert.ok(error, "Google 拒了账号，models() 仍给了一份列表")
    assert.match(error.message, /#3501/)
    assert.match(error.message, /valid license/)
    assert.match(error.message, /\/logout.*\/login/)
    assert.match(error.message, /AGY_ADC_AUTH/)
    // 被拒的账号不自己再问（12-03）：一天后列目录也不起 agy
    const spawned = kit.modelsSpawns.length
    kit.clock.advance(24 * 60 * 60 * 1000)
    await kit.models().catch(() => {})
    await warmed(kit)
    assert.equal(kit.modelsSpawns.length, spawned, "被拒的账号又问了 agy models")
    assert.equal(kit.acpSpawns.length, 0)
    // agy 又能列出了（重新登录、换了地区），用户刷新：恢复正常目录
    kit.modelsBehavior = DYNAMIC_OK
    await kit.refresh().catch(() => {})
    await warmed(kit)
    assert.ok((await kit.models())["gemini-9-test"], "agy 能列出后仍报拒绝")
  })
})

// A refusal is the refused Google account's (nowayjose2022 on X, 12-05):
// once agy holds another account, its list is asked for, not answered with
// the one agy held before's refusal. A renewed token is the same account.
test("#3501 a refusal is the Google account's: once agy holds another, its list is asked for", async () => {
  const keyring = (email, access = "ya29." + email) => "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: access, refresh_token: "1//" + email, expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: email,
  })).toString("base64") + "\n"
  const options = { platform: "darwin", storedSignIn: keyring("a@example.com"), modelsBehavior: REFUSED_LISTING }
  await withKit(options, async (kit) => {
    await kit.models().catch(() => {})
    await warmed(kit)
    assert.match((await kit.models().then(() => null, e => e))?.message ?? "", /#3501/)
    const spawned = kit.modelsSpawns.length
    options.storedSignIn = keyring("a@example.com", "ya29.renewed")
    kit.clock.advance(60_000)
    await kit.models().catch(() => {})
    await warmed(kit)
    assert.match((await kit.models().then(() => null, e => e))?.message ?? "", /#3501/, "a renewed token dropped the refusal")
    assert.equal(kit.modelsSpawns.length, spawned, "a renewed token of the refused account asked agy again")
    options.storedSignIn = keyring("b@example.com")
    kit.modelsBehavior = DYNAMIC_OK
    kit.clock.advance(60_000)
    await kit.models().catch(() => {})
    await warmed(kit)
    const list = await kit.models().then(l => l, e => e)
    assert.ok(!(list instanceof Error), `b's list answered with a's refusal: ${list?.message}`)
    assert.ok(list["gemini-9-test"], "b's list was never asked for")
  })
})

test("#3501 别的失败（网络、超时、未知输出）仍给静态目录，不说成拒绝", async () => {
  await withKit({ modelsBehavior: { code: 1, stderr: "Error: Eligibility check failed: EOF\n" } }, async (kit) => {
    await kit.models()
    await warmed(kit)
    assert.ok((await kit.models())["gemini-4-argon"])
  })
})

test("#3501 请求：会话一个型号都不开放时答 403 和 Google 的原因，不说型号不可用", async () => {
  for (const stream of [true, false]) {
    await withKit({ modelsBehavior: REFUSED_LISTING, setModelError: { code: -32603, message: "Unknown model ID: gemini-4-argon-high" } }, async (kit) => {
      const response = await kit.request(baseBody({ stream, model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] }))
      assert.equal(response.status, 403, `stream=${stream}`)
      const body = await response.json()
      assert.equal(body.error.type, "permission_error")
      assert.match(body.error.message, /#3501/)
      assert.doesNotMatch(body.error.message, /unavailable to this agy account/)
      await settle(kit)
    })
  }
  // 账号没被拒，型号真的不可用：仍是 400
  await withKit({ modelsBehavior: DYNAMIC_OK, setModelError: { code: -32603, message: "Unknown model ID: gemini-4-argon-high" } }, async (kit) => {
    const response = await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] }))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error.message, /unavailable to this agy account/)
    await settle(kit)
  })
})

// plugins#1602 (cyclonevox: agy 1.5.18, Google AI Pro, region SG):
// loadCodeAssist names standard-tier current, g1-pro-tier paid, and
// free-tier ineligible (UNSUPPORTED_LOCATION). `agy models` refuses on
// that entry while agy acp serves the account and names its tier; magpie
// said "Google refuses this account" and listed nothing.
const REFUSED_REGION = { code: 1, stderr: "error: Eligibility check failed: Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.\n" }
const PRO_TIER = { name: "Gemini Code Assist in Google One AI Pro", id: "g1-pro-tier", upgradeUri: "" }
const OFFERED_PRO = [["gemini-4-argon-high", "Gemini 4 Argon (High)"], ["gemini-4-argon-low", "Gemini 4 Argon (Low)"], ["claude-opus-5-5-high", "Claude Opus 5.5 (High)"]]

test("#1602 agy models 在资格检查拒绝、agy acp 却给出档位时，用 agy acp 开放的型号，不说账号被拒", async () => {
  await withKit({ modelsBehavior: REFUSED_REGION, offeredModels: OFFERED_PRO, sessionTier: PRO_TIER }, async (kit) => {
    await kit.models().catch(() => {})
    await warmed(kit)
    const listed = await kit.models()
    assert.ok(listed["gemini-4-argon"], `got ${ids(listed).join(", ")}`)
    assert.ok(listed["claude-opus-5-5-high"], `got ${ids(listed).join(", ")}`)
  })
  // the sign-in check takes the account too
  await withKit({ modelsBehavior: REFUSED_REGION, offeredModels: OFFERED_PRO, sessionTier: PRO_TIER }, async (kit) => {
    const started = await kit.plugin.auth.methods[0].authorize()
    assert.equal(started.method, "auto")
    assert.equal((await started.callback()).type, "success")
    assert.ok((await kit.models())["gemini-4-argon"])
    await warmed(kit)
  })
  // a turn whose model agy won't set is the model's, not a refusal: 400
  // when the session doesn't list it, and a session to open again when it
  // does (plugins#3137)
  const setModelError = { code: -32603, message: "Unknown model ID: gemini-4-argon-high" }
  for (const [offeredModels, status, says] of [
    [OFFERED_PRO.filter(([id]) => id !== "gemini-4-argon-high"), 400, /unavailable to this agy account/],
    [OFFERED_PRO, 502, /agy lists gemini-4-argon in this session but did not take gemini-4-argon-high/],
  ]) {
    await withKit({ modelsBehavior: REFUSED_REGION, offeredModels, sessionTier: PRO_TIER, setModelError }, async (kit) => {
      const response = await kit.request(baseBody({ model: "agy-cli/gemini-4-argon", tools: [], messages: [{ role: "user", content: "hi" }] }))
      const { message } = (await response.json()).error
      assert.equal(response.status, status, message)
      assert.match(message, says)
      assert.doesNotMatch(message, /refuses this account/)
      await settle(kit)
    })
  }
})

test("#1602 agy acp 不给档位（真不合格）或一个型号都不开放时，仍说账号被拒", async () => {
  for (const options of [{ offeredModels: OFFERED_PRO }, { offeredModels: null, sessionTier: PRO_TIER }]) {
    await withKit({ modelsBehavior: REFUSED_REGION, ...options }, async (kit) => {
      await kit.models().catch(() => {})
      await warmed(kit)
      const error = await kit.models().then(() => null, e => e)
      assert.ok(error, "真不合格的账号给了一份列表")
      assert.match(error.message, /Google refuses this account for Antigravity/)
    })
  }
  // the sign-in check doesn't take it for signed in either: authorize goes
  // on to Google's sign-in
  await withKit({ modelsBehavior: REFUSED_REGION, offeredModels: OFFERED_PRO }, async (kit) => {
    const started = await kit.plugin.auth.methods[0].authorize()
    assert.notEqual(started.method, "auto")
  })
})

// plugins#1218 (shenggxhz on X): settings.json's "modelProvider": "gemini"
// (an AI Studio key) made a bare `agy models` fail without GEMINI_API_KEY in
// magpie's environment, and the old catalog stayed. agy 1.5.9's own help
// lines; the fake answers like that agy: bare, the API-key error; with
// --settings '{"modelProvider":""}', the Google sign-in's list.
const AGY_159_TOP_HELP = [
  "Usage of agy:",
  "  --add-dir                       Add a directory to the workspace (repeatable) (default [])",
  "  --sandbox                       Run in a sandbox with terminal restrictions enabled",
  "  --settings                      Settings for this session only, never saved: a JSON object of settings.json keys, inline or as a file path",
  "",
  "Available subcommands:",
  "  models          List available models",
  "",
].join("\n")
const GEMINI_PROVIDER_ERROR = 'modelProvider is set to "gemini" in settings.json, but the GEMINI_API_KEY environment variable is not set'
function geminiSettingsAgy() {
  return ({ args }) => {
    const i = args.indexOf("--settings")
    const provider = i >= 0 ? JSON.parse(args[i + 1]).modelProvider : "gemini"
    return provider === "gemini" ? { stderr: GEMINI_PROVIDER_ERROR + "\n", code: 1 } : DYNAMIC_OK
  }
}

test("#1218 agy models runs with modelProvider cleared when agy takes --settings, so a gemini settings.json doesn't keep a stale list", async () => {
  await withKit({ topHelp: AGY_159_TOP_HELP, modelsBehavior: geminiSettingsAgy() }, async (kit) => {
    await kit.models()
    await warmed(kit)
    const listed = await kit.models()
    assert.ok(listed["gemini-9-test"], `agy's own list should be read, got ${ids(listed).join(", ")}`)
    assert.ok(kit.modelsSpawns.length >= 1)
    for (const spawn of kit.modelsSpawns) assert.deepEqual(spawn.args, ["--settings", '{"modelProvider":""}', "models"])
    assert.equal(kit.topHelpSpawns.length, 1, "agy --help is asked once per binary")
  })
})

test("#1218 an agy whose help doesn't list --settings still runs a bare agy models", async () => {
  await withKit({ modelsBehavior: DYNAMIC_OK }, async (kit) => {
    await kit.models()
    await warmed(kit)
    assert.ok((await kit.models())["gemini-9-test"])
    for (const spawn of kit.modelsSpawns) assert.deepEqual(spawn.args, ["models"])
  })
})

// #1229: two accounts on different plans. agy offers one Claude and the
// other Gemini only; each account's models() lists its own, and neither
// account's session changes what the other lists.
test("#1229 每个账号列自己开放的型号，互不覆盖", async () => {
  const otherAuth = { type: "oauth", metadata: { agyHome: "otheracct1" } }
  await withKit({
    modelsBehavior: DYNAMIC_OK,
    offeredModels: (home) => /otheracct1$/.test(home) ? OFFERED_ALL.filter(([id]) => id.startsWith("gemini-")) : OFFERED_CLAUDE,
  }, async (kit) => {
    // the other account is signed in in its own home, as agy writes it
    const token = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", "otheracct1", ".gemini", "antigravity-cli", "antigravity-oauth-token")
    fs.mkdirSync(path.dirname(token), { recursive: true })
    fs.writeFileSync(token, JSON.stringify({ token: { access_token: "test-access", refresh_token: "test-refresh", expiry: "0001-01-01T00:00:00Z" } }))
    const own = (ctx) => kit.plugin.provider.models(undefined, ctx)
    const other = (ctx) => kit.plugin.provider.models(undefined, { ...ctx, auth: otherAuth })
    await own({ refresh: true })
    await warmed(kit)
    assertClaudeListed(await own(), "默认账号")
    await other({ refresh: true })
    await warmed(kit)
    const otherList = await other()
    assert.ok(otherList["gemini-4-argon"])
    assert.deepEqual(ids(otherList).filter(id => /^(?:claude|gpt)-/.test(id)), [], "另一个账号列出了它没开放的型号")
    // the other account's probe didn't change the first account's list
    assertClaudeListed(await own(), "另一个账号探测之后的默认账号")
    assert.ok(kit.acpSpawns.some(spawn => /otheracct1$/.test(spawn.env?.HOME ?? "")), "另一个账号该在自己的 HOME 里探测")
  })
})

// shenggxhz (X, 11-17): moved from a Pro account to Ultra, and the agy
// provider still listed no Gemini 4. What agy acp offered the Pro account
// was saved in models.json and believed until a request opened a session,
// so Ultra's fresh `agy models` (Carbon in it) was filtered down to the Pro
// account's offer. A saved offer is asked again once agy answers, and a
// listing that changes asks again too.
const PRO_ROWS = [
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"], ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6"], ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
]
const PRO_OFFERED = [["gemini-3.8-flash", "Gemini 3.8 Flash"], ["claude-sonnet-4-6", "Claude Sonnet 4.6"], ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"]]
const ULTRA_ROWS = [["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"], ...PRO_ROWS]
const ULTRA_OFFERED = [["gemini-4-carbon-high", "Gemini 4 Carbon (High)"], ["gemini-4-carbon-low", "Gemini 4 Carbon (Low)"], ...PRO_OFFERED]

test("shenggxhz 换到 Ultra 账号后重启：保存的旧目录照旧用、不问 agy；刷新或一个请求的会话就列出 Gemini 4", async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-catalog-ultra-"))
  try {
    const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
    fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
    const env = { XDG_STATE_HOME: path.join(shared, "state") }
    await withKit({ agyPath: agy, env, modelsBehavior: { stdout: modelsOutput(PRO_ROWS) }, offeredModels: PRO_OFFERED }, async (kit) => {
      await kit.refresh()
      await warmed(kit)
      const pro = await kit.models()
      assert.ok(pro["claude-sonnet-4-6"])
      assert.equal(pro["gemini-4-carbon"], undefined)
    })
    const saved = fs.readFileSync(path.join(shared, "state", "agy-bridge", "models.json"), "utf8")
    const ultraKit = { agyPath: agy, env, modelsBehavior: { stdout: modelsOutput(ULTRA_ROWS) }, offeredModels: ULTRA_OFFERED }
    await withKit(ultraKit, async (kit) => {
      assert.ok((await kit.models())["claude-sonnet-4-6"])
      await warmed(kit)
      assert.equal(kit.acpSpawns.length + kit.modelsSpawns.length, 0, "重启后问了 agy")
      const ultra = await kit.refresh()
      assert.ok(ultra["gemini-4-carbon"], `刷新后 Ultra 的 Gemini 4 Carbon 没列出：${ids(ultra).join(", ")}`)
      assert.equal(kit.acpSpawns.length, 1)
    })
    // 不刷新：保存的 Pro 开放型号不挡住 Carbon 的请求，它的会话说了就列出
    fs.writeFileSync(path.join(shared, "state", "agy-bridge", "models.json"), saved)
    await withKit(ultraKit, async (kit) => {
      kit.defaultPrompt = async (agent) => {
        await agent.text("ok")
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
      }
      const parsed = await readSse(await kit.request(baseBody({ model: "agy-cli/gemini-4-carbon", tools: [], messages: [{ role: "user", content: "hi" }] })))
      assert.equal(parsed.error, null, JSON.stringify(parsed.error))
      // agy models 还没列过它，所以按会话给的档位名列出，刷新后归成一个型号
      const after = await kit.models()
      assert.ok(after["gemini-4-carbon"] || after["gemini-4-carbon-high"], `会话说了以后 Carbon 没列出：${ids(after).join(", ")}`)
      assert.equal(kit.modelsSpawns.length, 0)
      assert.equal(kit.acpSpawns.length, 1, "只有请求自己的 agy acp")
    })
  } finally {
    fs.rmSync(shared, { recursive: true, force: true })
  }
})

test("shenggxhz 运行中换了账号：刷新时 agy models 列表变了，开放型号也重新问；之后不按时间重问", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput(PRO_ROWS) }, offeredModels: PRO_OFFERED }, async (kit) => {
    await kit.refresh()
    await warmed(kit)
    assert.equal((await kit.models())["gemini-4-carbon"], undefined)
    assert.equal(kit.acpSpawns.length, 1)
    kit.modelsBehavior = { stdout: modelsOutput(ULTRA_ROWS) }
    kit.offeredModels = ULTRA_OFFERED
    await kit.refresh()
    await warmed(kit)
    const after = await kit.models()
    assert.ok(after["gemini-4-carbon"], `换账号后 Gemini 4 Carbon 没列出：${ids(after).join(", ")}`)
    assert.equal(kit.acpSpawns.length, 2, "刷新该再问一次")
    kit.clock.advance(7 * 24 * 60 * 60 * 1000)
    await kit.models()
    await warmed(kit)
    assert.equal(kit.acpSpawns.length, 2, "按时间又问了 agy acp")
    assert.equal(kit.modelsSpawns.length, 2, "按时间又问了 agy models")
    assert.ok((await kit.models())["gemini-4-carbon"])
  })
})

// canlee886 on X: magpie wired Antigravity's app to itself
// (~/.gemini/config/config.json's gateway), and agy reads that file too: an
// agy on ~/.gemini lists and offers magpie's own models, and a turn on one
// would go back into magpie. The provider lists the Google account's.
const APP_GATEWAY_ACP_HELP = "Usage of acp:\n  --gemini-dir\n    \tPath where Gemini files are stored (default .gemini)\n"
const MAGPIE_ROWS = [["rg/gpt-6-astra", "GPT-6 Astra · routing group"], ["rg/gpt-6-astra:low", "GPT-6 Astra · routing group (Low)"], ["gemini-4-argon-high", "Gemini 4 Argon (High)"]]
const ACCOUNT_OFFERED = [
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"], ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"],
]
function appGatewayKit(extra = {}) {
  const onOwnFolder = (args) => args.includes("--gemini-dir")
  return {
    acpHelp: APP_GATEWAY_ACP_HELP,
    topHelp: AGY_159_TOP_HELP,
    // `agy models` has no --gemini-dir: it always reads the app's gateway
    modelsBehavior: { stdout: modelsOutput(MAGPIE_ROWS) },
    offeredModels: (_home, args) => onOwnFolder(args) ? ACCOUNT_OFFERED : MAGPIE_ROWS,
    ...extra,
  }
}
function wireAppGateway(home, body = { gateway: { enabled: true, url: "http://127.0.0.1:3425", apiKey: "mk", wireProtocol: "openai" } }) {
  fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true })
  fs.writeFileSync(path.join(home, ".gemini", "config", "config.json"), typeof body === "string" ? body : JSON.stringify(body))
}
function assertAccountListed(listed) {
  const all = ids(listed)
  assert.ok(!all.some(id => id.startsWith("rg/")), `magpie's own models were listed: ${all.join(", ")}`)
  assert.ok(listed["gemini-3.8-flash"], `the account's models should be listed, got ${all.join(", ")}`)
  assert.deepEqual(Object.keys(listed["gemini-3.8-flash"].variants ?? {}).sort(), ["high", "low"])
  assert.ok(listed["claude-opus-4-6-thinking"], `got ${all.join(", ")}`)
}

test("canlee886 Antigravity 的 app 接到 magpie 时，目录列 Google 账号的型号，不列 magpie 自己的", async () => {
  await withKit(appGatewayKit(), async (kit) => {
    wireAppGateway(kit.home)
    await kit.models()
    await warmed(kit)
    assertAccountListed(await kit.models())
    assert.ok(kit.acpSpawns.length >= 1)
    for (const spawn of kit.acpSpawns) assert.ok(spawn.args.includes("--gemini-dir"), `agy acp ran on ~/.gemini: ${spawn.args.join(" ")}`)
  })
})

test("canlee886 app 接到 magpie 时，登录检查和它读到的目录都来自账号的会话", async () => {
  await withKit(appGatewayKit(), async (kit) => {
    wireAppGateway(kit.home)
    const started = await kit.plugin.auth.methods[0].authorize()
    assert.equal((await started.callback()).type, "success")
    assertAccountListed(await kit.models())
    assert.equal(kit.modelsSpawns.length, 0, "agy models lists the app's gateway, not the account")
  })
})

test("canlee886 app 接到 magpie、agy 没登录 Google 时，登录检查不因 gateway 的列表说已登录", async () => {
  await withKit(appGatewayKit({ sessionNewError: { code: -32000, message: "Authentication required" } }), async (kit) => {
    wireAppGateway(kit.home)
    const started = await kit.plugin.auth.methods[0].authorize()
    // signed in, authorize ends at once ("auto"); here it starts Google's sign-in
    assert.notEqual(started.method, "auto", "the gateway's listing was taken for a Google sign-in")
  })
})

test("canlee886 app 的 gateway 关着、读不成 JSON 时各按关、开处理", async () => {
  await withKit(appGatewayKit({ offeredModels: ACCOUNT_OFFERED, modelsBehavior: { stdout: modelsOutput(ACCOUNT_OFFERED.slice(1)) } }), async (kit) => {
    wireAppGateway(kit.home, { gateway: { enabled: false, url: "http://127.0.0.1:3425" } })
    assert.equal(kit.module.appGatewayOn(kit.home), false)
    await kit.models()
    await warmed(kit)
    assert.ok(kit.modelsSpawns.length >= 1, "a gateway turned off leaves agy models as it was")
    wireAppGateway(kit.home, "{not json")
    assert.equal(kit.module.appGatewayOn(kit.home), true)
    fs.rmSync(path.join(kit.home, ".gemini", "config", "config.json"))
    assert.equal(kit.module.appGatewayOn(kit.home), false)
  })
})

// plugins#1591 (I-am-c, Windows, agy 1.5.18): with the app wired to magpie,
// agy -p /usage on ~/.gemini reads the app's gateway, which asks Google
// nothing and lists no quota ({"groups": []}), so the card said "agy
// returned no enabled, measured quota buckets". The read goes to the folder
// a turn's agy acp gets, which has no gateway.
test("#1591 app 接到 magpie 时，额度读的是 Google 账号的，不是 gateway 的空列表", async () => {
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.a", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "a@example.com",
  })).toString("base64") + "\n"
  const reads = []
  const onSpawn = (_file, args) => {
    if (args[0] === "--version") return { code: 0, stdout: "1.5.19\n" }
    if (!args.includes("/usage")) return 1
    reads.push(args)
    // agy on a gateway answers SUCCESS with no groups (agy 1.5.18)
    const groups = args.includes("--gemini_dir") ? [{
      name: "Gemini Models", description: "Models within this group: Gemini 4 Argon",
      buckets: [{ id: "w", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: 0.75 }],
    }] : []
    return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }) }
  }
  const net = noFetch()
  try {
    await withKit(appGatewayKit({ platform: "darwin", storedSignIn: keyring, onSpawn }), async (kit) => {
      wireAppGateway(kit.home)
      const usage = await kit.plugin.auth.usage(async () => ({ type: "oauth", key: "agy", metadata: { email: "a@example.com" } }), {})
      assert.equal(usage.error, undefined, JSON.stringify(usage))
      assert.equal(usage.windows.find(w => !w.model)?.used, 25)
      const own = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "agy-home")
      assert.deepEqual(reads.at(-1).slice(0, 4), ["--gemini_dir", own, "-p", "/usage"])
      assert.deepEqual(net.fetched, [], "usage asked Google itself")
      await settle(kit)
    })
  } finally {
    net.restore()
  }
})

// The provider is named as the plugin's row is, not by its id (agy-cli), on
// magpie's Providers row; a name the user gave it stays.
test("config names the provider, keeping the user's own name", async () => {
  await withKit({ agyPath: null }, async (kit) => {
    const cfg = {}
    await kit.plugin.config(cfg)
    assert.equal(cfg.provider["agy-cli"].name, "Antigravity (local agy CLI)")
    const registry = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../../registry.json"), "utf8"))
    const row = registry.plugins.find((p) => p.providers?.includes("agy-cli"))
    assert.equal(cfg.provider["agy-cli"].name, row.name)
    assert.equal(cfg.provider["agy-cli"].npm, kit.plugin.provider.npm)
    assert.equal(cfg.provider["agy-cli"].searches, undefined)
    const own = { provider: { "agy-cli": { name: "My agy", npm: "x", options: { x: 1 } } } }
    await kit.plugin.config(own)
    assert.deepEqual(own.provider["agy-cli"], { name: "My agy", npm: "x", options: { x: 1 } })
    for (const key of ["native_web_fetch"]) {
      const toggle = kit.plugin.auth.options?.find((o) => o.key === key)
      assert.ok(toggle, `auth.options declares ${key} switch`)
      assert.equal(toggle.default, false)
      assert.ok(toggle.label.length <= 60)
      assert.ok(toggle.description.length <= 300)
      for (const v of Object.values(toggle.labels || {})) assert.ok(v.length <= 60)
      for (const v of Object.values(toggle.descriptions || {})) assert.ok(v.length <= 300)
    }
  })
})

// #1620：agy models 列出 gemini-3.1-flash-image 的 -high/-low 档位时，图片型号不能当聊天家族。
// 否则 agy 自己的标题模型 gemini-3.1-flash-lite-preview（以及别的 flash 别名）
// 会按 /flash/ 先匹配到图片家族，聊天请求被开到图片模型上。
test("列表里有 flash-image 档位时，flash 别名仍落到聊天用的 flash 型号", async () => {
  const rows = [
    ["gemini-3.1-flash-image-high", "Gemini 3.1 Flash Image (High)"],
    ["gemini-3.1-flash-image-low", "Gemini 3.1 Flash Image (Low)"],
    ...BASE_MODEL_ROWS,
  ]
  await withKit({ modelsBehavior: { stdout: modelsOutput(rows) } }, async (kit) => {
    kit.defaultPrompt = async (agent) => { await agent.text("ok"); return { stopReason: "end_turn" } }
    for (const model of ["gemini-3.1-flash-lite-preview", "gemini-3.1-flash", "claude-haiku-4-5"]) {
      const res = await kit.request(baseBody({ stream: false, model: "agy-cli/" + model }))
      assert.equal(res.status, 200, await res.clone().text())
      assert.match(kit.setModels.at(-1) ?? "", /^gemini-3\.8-flash-(?:low|high)$/, model + " → " + JSON.stringify(kit.setModels))
    }
  })
})

test("each account keeps its own catalogRows for usage windows, including cold-start saved catalogs", async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-catalog-rows-"))
  const ultraRows = [
    ["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"],
    ["claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"], ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"],
  ]
  const proRows = [
    ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"], ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
    ["claude-sonnet-4-6", "Claude Sonnet 4.6"],
  ]
  const keyring = "go-keyring-base64:" + Buffer.from(JSON.stringify({
    token: { access_token: "ya29.ultra", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "ultra@example.com",
  })).toString("base64") + "\n"
  const otherAuth = { type: "oauth", key: "agy", metadata: { agyHome: "otheracct1" } }
  const ownAuth = { type: "oauth", key: "agy", metadata: { email: "ultra@example.com" } }
  const agy = path.join(shared, process.platform === "win32" ? "agy.exe" : "agy")
  fs.writeFileSync(agy, "#!/bin/sh\nexit 99\n", { mode: 0o755 })
  const stateHome = path.join(shared, "state")
  const otherToken = path.join(stateHome, "agy-bridge", "accounts", "otheracct1", ".gemini", "antigravity-cli", "antigravity-oauth-token")
  fs.mkdirSync(path.dirname(otherToken), { recursive: true })
  fs.writeFileSync(otherToken, JSON.stringify({
    token: { access_token: "ya29.pro", refresh_token: "1//r", expiry: "0001-01-01T00:00:00Z" },
    auth_method: "consumer", id_token_email: "pro@example.com",
  }))
  const usageSpawn = (_file, args, opts) => {
    if (args[0] === "--version") return { code: 0, stdout: "1.5.19\n" }
    if (args[0] !== "-p") return 1
    const isOther = Boolean(opts?.env?.SSH_CONNECTION && /otheracct1$/.test(opts.env.HOME ?? ""))
    const groups = isOther
      ? [{
          name: "Claude and GPT models",
          description: "Models within this group: Claude Sonnet 4.6",
          buckets: [{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: 0.7 }],
        }]
      : [{
          name: "Claude and GPT models",
          description: "Models within this group: Claude Sonnet 5.5",
          buckets: [{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", reset_time: "2026-11-22T00:00:00Z", remaining_fraction: 0.4 }],
        }]
    return { code: 0, stdout: JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }) }
  }
  const env = { XDG_STATE_HOME: stateHome }
  const net = noFetch()
  try {
    // 1. Live models() on both accounts: refreshing the Pro account must not
    // overwrite the Ultra account's catalogRows when reading usage.
    await withKit({
      agyPath: agy, env, platform: "darwin", storedSignIn: keyring,
      modelsBehavior: { stdout: modelsOutput(ultraRows) },
      offeredModels: (home) => /otheracct1$/.test(home) ? proRows : ultraRows,
      onSpawn: usageSpawn,
    }, async (kit) => {
      await kit.plugin.provider.models()
      await warmed(kit)
      kit.modelsBehavior = { stdout: modelsOutput(proRows) }
      await kit.plugin.provider.models(undefined, { auth: otherAuth })
      await warmed(kit)

      const uUltra = await kit.plugin.auth.usage(async () => ownAuth, {})
      const uPro = await kit.plugin.auth.usage(async () => otherAuth, {})
      assert.equal(uUltra.error, undefined, JSON.stringify(uUltra))
      assert.equal(uPro.error, undefined, JSON.stringify(uPro))
      assert.deepEqual(uUltra.windows.find(w => w.aside)?.models, ["claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low"])
      assert.deepEqual(uPro.windows.find(w => w.aside)?.models, ["claude-sonnet-4-6"])
      await settle(kit)
    })

    // 2. Restart with saved models.json: auth.usage called BEFORE models()
    // loads each account's saved catalog rows via useAgyPath.
    await withKit({
      agyPath: agy, env, platform: "darwin", storedSignIn: keyring,
      modelsBehavior: { code: 1, stderr: "not called" },
      onSpawn: usageSpawn,
    }, async (kit) => {
      const uUltra = await kit.plugin.auth.usage(async () => ownAuth, {})
      const uPro = await kit.plugin.auth.usage(async () => otherAuth, {})
      assert.equal(uUltra.error, undefined, JSON.stringify(uUltra))
      assert.equal(uPro.error, undefined, JSON.stringify(uPro))
      assert.deepEqual(uUltra.windows.find(w => w.aside)?.models, ["claude-sonnet-5-5", "claude-sonnet-5-5-high", "claude-sonnet-5-5-low"])
      assert.deepEqual(uPro.windows.find(w => w.aside)?.models, ["claude-sonnet-4-6"])
      assert.equal(kit.modelsSpawns.length, 0)
      await settle(kit)
    })
  } finally {
    net.restore()
    fs.rmSync(shared, { recursive: true, force: true })
  }
})
