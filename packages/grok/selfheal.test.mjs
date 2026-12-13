// plugins#1711, on grok 0.2.12 and magpie 0.1.5223: `auth.refresh` logged
// "Grok Build couldn't renew the sign-in (grok models ran and left the same
// token in 5s: - grok-4.5); … add the account in magpie again" ten times
// in a day (00:47:34, 01:44:06, 02:01:02, 02:01:44, 14:07:43, 14:59:37,
// 14:59:43, 14:59:49, 18:02:12, 19:02:29), three of them in 12 s after
// the plugin was updated at 14:59:30.
//
// That line is the real Grok Build failing to renew a token past its end
// in a way it says passes by itself. Run against a stand-in auth.x.ai in a
// sandbox (grok 1.0.50, 1.0.67), a token exchange that fails (HTTP 503, a
// reset connection) or doesn't answer within ~5 s leaves `grok models`
// exiting 0 after 3-6 s, stderr empty, auth.json as it was, and stdout
// the model list it shows signed out, whose last line is "  - grok-4.5".
// Only its own log, <home>/logs/unified.jsonl, says why:
// `auth: silent refresh {"outcome":"Failed(SelfHealing)"}`. An exchange
// xAI refuses for good (invalid_grant) has the CLI delete auth.json and log
// Failed(ManualLogin).
//
// The fake below is that CLI: bun under grok's name (fakecli.mjs), its
// stdout the signed-out list, its exit 0, and its verdict in its own log
// under its own pid, in the lines the real one writes. The clock the
// backoff reads is _internal.backoff.now, held here.
import { noRealGrok } from "./nocli.mjs"
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokAuthPlugin, _internal } from "./index.mjs"
import { fakeGrok } from "./fakecli.mjs"

noRealGrok()

const { backoff } = _internal
const realNow = backoff.now
const real = globalThis.fetch
const env = { ...process.env }
const root = mkdtempSync(join(tmpdir(), "grok-selfheal-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const bin = join(root, "bin")
const later = new Date(Date.now() + 24 * 3600_000).toISOString()
mkdirSync(bin)
// the reporter's stdout: what `grok models` prints when its renewal failed
const SIGNED_OUT = "You are not authenticated.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n"
const SIGNED_IN = "Default model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n"
const CLIENT = "b1a00492-073a-47ea-816f-4c329264a828"
fakeGrok(
  bin,
  root,
  later,
  `const n = count()
fs.mkdirSync(path.join(home, "logs"), { recursive: true })
const log = (msg, ctx = {}, lvl = "info", pid = process.pid) =>
  fs.appendFileSync(path.join(home, "logs", "unified.jsonl"), JSON.stringify({ ts: new Date().toISOString(), pid, lvl, msg, ctx }) + "\\n")
const out = (s) => process.stdout.write(s)
const outcome = (o) => log("auth: silent refresh", { outcome: o })
const enter = () => {
  log("oidc refresh enter", { reason: "PreRequest", has_current: false, is_expired: true }, "debug")
  log("oidc try_refresh_pure enter", { issuer: "https://auth.x.ai", client_id: ${JSON.stringify(CLIENT)} })
}
if (fake === "renew") {
  if (due()) {
    enter()
    renew(n)
  }
  outcome("Renewed")
  out(${JSON.stringify(SIGNED_IN)})
} else if (fake === "slow") {
  // the exchange begun and never answered in the ~5 s the run gives it
  enter()
  outcome("Failed(SelfHealing)")
  outcome("Failed(SelfHealing)")
  out(${JSON.stringify(SIGNED_OUT)})
} else if (fake === "503") {
  enter()
  for (let i = 0; i < 4; i++) {
    log("oidc try_refresh_pure token exchange failed", { error: 'OIDC token refresh failed: HTTP 503 — {"error":"temporarily_unavailable"}', client_id: ${JSON.stringify(CLIENT)}, http_status: 503, network_unreachable: false, mono_ms: 895, wall_ms: 895, suspended_ms: 0, suspected_suspend: false }, "error")
    log("auth.refresh.transient_failure", { message: "OIDC token refresh failed" }, "warn")
  }
  outcome("Failed(SelfHealing)")
  out(${JSON.stringify(SIGNED_OUT)})
} else if (fake === "revoked") {
  enter()
  log("oidc try_refresh_pure terminal error", { error_code: "invalid_grant", client_id: ${JSON.stringify(CLIENT)}, tried_rt_prefix: "rt-0", error_description: "refresh token revoked" }, "error")
  log("auth.refresh.permanent_failure", { reason: "RefreshTokenRejected" }, "warn")
  log("auth: cleared credentials after permanent refresh failure", { reason: "RefreshTokenRejected", disk_mutation: "file deleted (no scopes left)", cleared_mem: true, cleared_disk: true }, "warn")
  fs.rmSync(path.join(home, "auth.json"), { force: true })
  outcome("Failed(ManualLogin)")
  out(${JSON.stringify(SIGNED_OUT)})
} else if (fake === "manual") {
  // the CLI's own verdict that only a new sign-in helps, auth.json left
  outcome("Failed(ManualLogin)")
  out(${JSON.stringify(SIGNED_OUT)})
} else if (fake === "neighbour") {
  // another Grok Build in the same home (the user's own, in ~/.grok)
  // logging a sign-in that ended after this run's own self-healing one,
  // its pid spelled with this one's at its start
  enter()
  outcome("Failed(SelfHealing)")
  log("auth: silent refresh", { outcome: "Failed(ManualLogin)" }, "info", process.pid * 10 + 1)
  out(${JSON.stringify(SIGNED_OUT)})
}
`,
)

let home, t
beforeEach(() => {
  home = mkdtempSync(join(root, "home-"))
  process.env.GROK_BIN_DIR = bin
  process.env.GROK_HOME = join(root, "cli-home")
  t = 1_000_000
  backoff.now = () => t
})
afterEach(() => {
  backoff.now = realNow
  globalThis.fetch = real
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
})

// signedIn writes the CLI's sign-in in home, a token already past its end
function signedIn(key, expires = Date.now() - 1000) {
  writeFileSync(join(home, "auth.json"), JSON.stringify({ a: { key, email: "g@x.ai", expires_at: new Date(expires).toISOString() } }))
  return { type: "oauth", refresh: home, access: key, expires, accountId: "g@x.ai" }
}
const runs = () => {
  try {
    return Number(readFileSync(join(home, "runs"), "utf8").trim() || 0)
  } catch {
    return 0
  }
}

async function hooks(Plugin = GrokAuthPlugin) {
  return await Plugin({ client: { auth: { set: async () => {} } } })
}
const refresh = (h, auth) => h.auth.refresh(structuredClone(auth)).then((v) => ({ v }), (e) => ({ e }))
const request = async (h, auth) => {
  globalThis.fetch = async () => Response.json({ ok: true })
  const opts = await h.auth.loader(async () => auth)
  return opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body: '{"model":"grok-4.7","input":"hi"}' }).catch((e) => e)
}

test("the reporter's line: a renewal Grok Build says passes by itself isn't an error line, nor a sign-in to make again", async () => {
  process.env.FAKE_GROK = "slow"
  const auth = signedIn("tok-0")
  const h = await hooks()
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
  // nor does the model list tell it
  const list = await h.provider.models({ id: "grok", models: { "grok-4.7": { name: "Grok 4.7" } } }, { auth })
  expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  // a request on the token past its end still fails, saying why
  const e = await request(h, auth)
  expect(e).toBeInstanceOf(Error)
  expect(e.message).toContain("grok models ran and left the same token")
  expect(e.message).toContain("silent refresh Failed(SelfHealing): the token exchange with xAI didn't finish in time")
  expect(e.message).toContain("passes by itself")
  expect(e.message).not.toContain("add the account in magpie again")
  expect(e.message).not.toContain("- grok-4.5")
  expect(e.signIn).toBeUndefined()
  expect(runs()).toBe(1)
})

test("one that lasts past backoff.grace is told once, as one that passes by itself", async () => {
  process.env.FAKE_GROK = "503"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const told = []
  const grace = backoff.grace ?? 30 * 60_000
  let wait = backoff.base
  for (let i = 0; i < 12 && t - 1_000_000 <= grace + backoff.cap; i++) {
    const { e } = await refresh(h, auth)
    if (e) told.push({ at: t - 1_000_000, e })
    t += wait
    wait = Math.min(wait * 2, backoff.cap)
  }
  expect(told.length).toBe(1)
  expect(told[0].at).toBeGreaterThanOrEqual(grace)
  const { e } = told[0]
  expect(e.message).toContain('silent refresh Failed(SelfHealing): OIDC token refresh failed: HTTP 503 — {"error":"temporarily_unavailable"}')
  expect(e.message).toMatch(/failing for \d+ min/)
  expect(e.message).toContain("passes by itself")
  expect(e.message).not.toContain("add the account in magpie again")
  expect(e.signIn).toBeUndefined()
})

test("a restarted plugin, or another magpie's, keeps the failure: not run again early, not told again", async () => {
  process.env.FAKE_GROK = "503"
  const auth = signedIn("tok-0")
  const h = await hooks()
  // failing past the grace and told, as above
  t += backoff.grace
  const first = await refresh(h, auth)
  expect(first.v).toBeUndefined() // the first failure: quiet
  t += backoff.grace
  const { e } = await refresh(h, auth)
  expect(e).toBeInstanceOf(Error)
  expect(runs()).toBe(2)
  expect(existsSync(join(home, _internal.STATE))).toBe(true)
  expect(readFileSync(join(home, _internal.STATE), "utf8")).not.toContain("tok-0")

  // the plugin updated (14:59:30): a new copy, no memory of its own
  const again = await import(`./index.mjs?restart=${Date.now()}`)
  again._internal.backoff.now = () => t
  const h2 = await hooks(again.GrokAuthPlugin)
  expect(await refresh(h2, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(2) // held: its next try isn't due
  t += backoff.cap
  expect(await refresh(h2, auth)).toEqual({ v: undefined }) // run, failed again, told already
  expect(runs()).toBe(3)

  // renewed at last: the state is gone with the failure
  process.env.FAKE_GROK = "renew"
  t += backoff.cap
  expect((await refresh(h2, auth)).v).toEqual({ access: "tok-4", expires: Date.parse(later) })
  expect(existsSync(join(home, _internal.STATE))).toBe(false)
})

test("a token Grok Build left as it was, still good and with nothing failed, is no failure", async () => {
  process.env.FAKE_GROK = "renew"
  const auth = signedIn("tok-0", Date.now() + 3600_000)
  const h = await hooks()
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
  // asked again: nothing held back, nothing kept
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(2)
  expect(existsSync(join(home, _internal.STATE))).toBe(false)
})

test("a refresh token xAI refused for good is still the end of the sign-in, told at once", async () => {
  process.env.FAKE_GROK = "revoked"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const { e } = await refresh(h, auth)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("add the account in magpie again")
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
})

test("Grok Build's own verdict that only a new sign-in helps ends it, though the run exits 0", async () => {
  process.env.FAKE_GROK = "manual"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const { e } = await refresh(h, auth)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("Grok ended this sign-in (grok models ran and left the same token: silent refresh Failed(ManualLogin))")
  t += 100 * backoff.cap
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
})

test("another Grok Build's lines in the same log aren't this run's verdict", async () => {
  process.env.FAKE_GROK = "neighbour"
  const auth = signedIn("tok-0")
  const h = await hooks()
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  const e = await request(h, auth)
  expect(e.signIn).toBeUndefined()
  expect(e.message).toContain("Failed(SelfHealing)")
  expect(e.message).not.toContain("ManualLogin")
})
