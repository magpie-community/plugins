// A token Grok turns away before its time (plugins#324): Grok can reject a
// token hours ahead of its expires_at, so a 401 has Grok Build renew it in
// the account's home and the request, model list or usage read asks once
// more. `grok models` renews a token only in its last 5 minutes, so that
// run is told the token is due (plugins#1778). Where the CLI's run leaves
// the token as it was, the failure says
// Grok Build couldn't renew it, and what helps: opening Grok Build for its
// own home, signing in through magpie for a home of the plugin's. Never
// "run `grok login`", which renews neither.
//
// auth.json caught while the CLI rewrites it is unknown, not "not signed
// in": it is read again, else the last sign-in read whole there stands.
//
// The CLI is a fake as in refresh.test.mjs: bun under grok's name,
// `grok models` being `bun models` running the script below. FAKE_GROK says
// what the run does: renew writes a new token when the real CLI would
// (due, fakecli.mjs), same exits 0 leaving the
// token as it was (the CLI saying "Renewed" with pre_key == post_key), fail
// exits 1 as a failed silent refresh. PATH is emptied so no real grok is
// ever found, and fetch is a stand-in: nothing reaches the network.
import { noRealGrok } from "./nocli.mjs"
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokAuthPlugin, _internal } from "./index.mjs"
import { fakeGrok } from "./fakecli.mjs"

noRealGrok()

const real = globalThis.fetch
const env = { ...process.env }
const root = mkdtempSync(join(tmpdir(), "grok-renew-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const bin = join(root, "bin")
const later = new Date(Date.now() + 24 * 3600_000).toISOString()
mkdirSync(bin)
fakeGrok(
  bin,
  root,
  later,
  `const n = count()
fs.appendFileSync(path.join(home, "early"), (process.env.GROK_AUTH_EARLY_INVALIDATION_SECS ?? "-") + "\\n")
if (fake === "renew") { if (due()) renew(n) }
else if (fake === "slow") {
  sleep(2000)
  fs.writeFileSync(path.join(home, "slow"), "done\\n")
} else if (fake !== "same") fail("silent refresh outcome=Failed(SelfHealing)")
`,
)

let home
beforeEach(() => {
  home = mkdtempSync(join(root, "home-"))
  process.env.GROK_BIN_DIR = bin
  process.env.PATH = ""
  // the CLI's own home is elsewhere unless a test says it is this one
  process.env.GROK_HOME = join(root, "cli-home")
  process.env.FAKE_GROK = "renew"
})
afterEach(() => {
  globalThis.fetch = real
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
})

// signedIn writes the CLI's sign-in in home, good for a day by its own say
function signedIn(key) {
  writeFileSync(join(home, "auth.json"), JSON.stringify({ a: { key, email: "g@x.ai", expires_at: later } }))
  return { type: "oauth", refresh: home, access: key, expires: Date.parse(later), accountId: "g@x.ai" }
}
// earlies is the GROK_AUTH_EARLY_INVALIDATION_SECS each run was given, "-"
// for none
const earlies = () => {
  try {
    return readFileSync(join(home, "early"), "utf8").trim().split("\n").filter(Boolean)
  } catch {
    return []
  }
}
const runs = () => {
  try {
    return Number(readFileSync(join(home, "runs"), "utf8").trim() || 0)
  } catch {
    return 0
  }
}

// grok answers 401 to tok-0 and serves any other token; refused is the
// 401's body, by default what cli-chat-proxy says of a token it doesn't
// take (curl'd 11-07 with a made-up token)
const TURNED_AWAY = { error: "Invalid or expired credentials (auth_kind=none, x_xai_token_auth=none, upstream=Unauthenticated, reason=no auth context)" }
// and the 401 zane668 got on a token that worked again minutes later
const PASSING = { error: "Authentication required" }
function grok(ok, refused = TURNED_AWAY, delay = 0) {
  const sent = []
  globalThis.fetch = async (url, init) => {
    const auth = new Headers(init?.headers).get("Authorization")
    sent.push(auth)
    if (delay) await new Promise((r) => setTimeout(r, delay))
    if (auth === "Bearer tok-0") return Response.json(refused, { status: 401 })
    return ok(String(url))
  }
  return sent
}

async function plugin() {
  const saved = []
  const hooks = await GrokAuthPlugin({ client: { auth: { set: async (x) => saved.push(x) } } })
  return { hooks, saved }
}

async function chat(auth, stream = false) {
  const { hooks, saved } = await plugin()
  const opts = await hooks.auth.loader(async () => auth)
  const body = JSON.stringify({ model: "grok-4.7", input: "hi", ...(stream ? { stream } : {}) })
  const res = await opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body })
  return { res, saved }
}

const MODELS = { data: [{ id: "grok-4.7", name: "Grok 4.7", api_backend: "responses", context_window: 256000 }] }

test("a request Grok turns away is sent once more with the token Grok Build renewed", async () => {
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json({ ok: true }))
  const { res, saved } = await chat(auth)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-1"])
  expect(runs()).toBe(1)
  expect(saved.at(-1).body.access).toBe("tok-1")
})

function cutBeforeByte() {
  return new Response(new ReadableStream({
    pull(controller) { controller.error(new Error("ECONNRESET")) },
  }), { headers: { "content-type": "text/event-stream" } })
}

test("a 401 after a cut before any byte renews the token and replays the stream (#855)", async () => {
  const auth = signedIn("tok-0")
  const sent = []
  const completed = 'data: {"type":"response.completed"}\n\n'
  globalThis.fetch = async (_url, init) => {
    const bearer = new Headers(init.headers).get("Authorization")
    sent.push(bearer)
    if (sent.length === 1) return cutBeforeByte()
    if (bearer === "Bearer tok-0") return Response.json(TURNED_AWAY, { status: 401 })
    return new Response(completed, { headers: { "content-type": "text/event-stream" } })
  }
  const { res, saved } = await chat(auth, true)
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(completed)
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-0", "Bearer tok-1"])
  expect(runs()).toBe(1)
  expect(saved.at(-1).body.access).toBe("tok-1")
})

test("a cut after renewal does not allow a second 401 renewal (#855)", async () => {
  const auth = signedIn("tok-0")
  const sent = []
  globalThis.fetch = async (_url, init) => {
    sent.push(new Headers(init.headers).get("Authorization"))
    if (sent.length === 2) return cutBeforeByte()
    return Response.json(TURNED_AWAY, { status: 401 })
  }
  const { res } = await chat(auth, true)
  expect(res.status).toBe(401)
  expect(await res.json()).toEqual(TURNED_AWAY)
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-1", "Bearer tok-1"])
  expect(runs()).toBe(1)
})

// plugins#1778 (xiaojiang596 on X): every grok build from 1.0.50 to
// 1.0.97 renews a token in `grok models` only within
// GROK_AUTH_EARLY_INVALIDATION_SECS (300 s) of its expires_at. One Grok
// turned away hours before it was left as it was, the run exiting 0 with the
// model list, and the card said "Grok Build couldn't renew the sign-in
// (grok-1.0.92-… models ran and left the same token in 2s: - grok-4.5)".
// The renewal for a token Grok turned away is told to renew it now.
test("a token Grok turns away hours before its end is renewed now: the CLI is told it is due", async () => {
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(200)
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-1"])
  const [e] = earlies()
  const left = (Date.parse(later) - Date.now()) / 1000
  expect(earlies()).toHaveLength(1)
  expect(Number(e)).toBeGreaterThan(left + 30)
  expect(Number(e)).toBeLessThan(left + 90)
  // the token it renewed to isn't told to renew again
  expect(JSON.parse(readFileSync(join(home, "auth.json"), "utf8")).a.key).toBe("tok-1")
})

test("a token near its end, or one refused with words that aren't Grok's judgement, is left to the CLI to judge", async () => {
  // near its end: the CLI renews it as it is
  const soon = new Date(Date.now() + 60_000).toISOString()
  writeFileSync(join(home, "auth.json"), JSON.stringify({ a: { key: "tok-0", email: "g@x.ai", expires_at: soon } }))
  const { hooks } = await plugin()
  expect(await hooks.auth.refresh({ type: "oauth", refresh: home, access: "tok-0", expires: Date.parse(soon) })).toMatchObject({ access: "tok-1", expires: Date.parse(later) })
  expect(earlies()).toEqual(["-"])

  // "Authentication required" (plugins#818) has passed by itself
  home = mkdtempSync(join(root, "home-"))
  grok(() => Response.json({ ok: true }), PASSING)
  const { res } = await chat(signedIn("tok-0"))
  expect(res.status).toBe(503)
  expect(earlies()).toEqual(["-"])
})

test("the CLI is told to renew a token now only while it stays under the token's whole life", () => {
  const now = Date.parse("2026-12-01T00:00:00Z")
  const jwt = (iat, exp) => `h.${Buffer.from(JSON.stringify({ iat: iat / 1000, exp: exp / 1000 })).toString("base64url")}.s`
  const six = 6 * 3600_000
  // three hours into six: a minute more than it has left
  expect(_internal.early({ key: jwt(now - 3 * 3600_000, now + 3 * 3600_000), expires: now + 3 * 3600_000 }, now)).toBe(String(3 * 3600 + 60))
  // made seconds ago: the token renewed to would be renewed on every call
  // of the run (seen with grok 1.0.92: seven refreshes), so none
  expect(_internal.early({ key: jwt(now - 10_000, now - 10_000 + six), expires: now - 10_000 + six }, now)).toBe("")
  // past its end, or of no known end: the CLI renews it as it is
  expect(_internal.early({ key: "tok-0", expires: now - 1000 }, now)).toBe("")
  expect(_internal.early({ key: "tok-0", expires: 0 }, now)).toBe("")
  // no JWT: a minute more than it has left
  expect(_internal.early({ key: "tok-0", expires: now + 3600_000 }, now)).toBe("3660")
})

test("a request whose token Grok Build couldn't renew says so, and to add the account again for a home of the plugin's", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(401)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const msg = (await res.json()).error.message
  expect(msg).toContain("Grok Build couldn't renew the sign-in (grok models ran and left the same token)")
  expect(msg).toContain("add the account in magpie again")
  expect(msg).toContain("Invalid or expired credentials")
  expect(msg).not.toContain("grok login")
  expect(msg).not.toMatch(/sign-in has expired/)
  expect(sent).toEqual(["Bearer tok-0"])
  expect(runs()).toBe(1)
})

test("for Grok Build's own home, a token it couldn't renew says to open Grok Build, with what the CLI said", async () => {
  process.env.FAKE_GROK = "fail"
  const auth = signedIn("tok-0")
  process.env.GROK_HOME = home
  grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(401)
  const msg = (await res.json()).error.message
  expect(msg).toContain("Grok Build couldn't renew the sign-in (grok models exited 1: silent refresh outcome=Failed(SelfHealing))")
  expect(msg).toContain("open Grok Build and send it a message")
  expect(msg).not.toContain("grok login")
})

test("a model list Grok turns away is asked again with the renewed token", async () => {
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json(MODELS))
  const { hooks } = await plugin()
  const got = await hooks.provider.models({ id: "grok", models: {} }, { auth })
  expect(Object.keys(got)).toEqual(["grok-4.7"])
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-1"])
  expect(runs()).toBe(1)
})

test("a model list whose token Grok Build couldn't renew says so, not that the sign-in expired", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  grok(() => Response.json(MODELS))
  const { hooks } = await plugin()
  const e = await hooks.provider.models({ id: "grok", models: {} }, { auth }).catch((e) => e)
  expect(e).toBeInstanceOf(Error)
  expect(e.message).toContain("Grok Build couldn't renew the sign-in")
  expect(e.message).not.toMatch(/sign-in has expired|grok login/)
  expect(e.signIn).toBeUndefined()
})

test("a usage read Grok turns away is read again with the renewed token", async () => {
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json({ config: { creditUsagePercent: 10 } }))
  const { hooks } = await plugin()
  const u = await hooks.auth.usage(async () => auth)
  expect(u).toEqual({ signIn: "renewed", windows: [{ name: "Allowance", used: 10 }] })
  expect(sent).toEqual(["Bearer tok-0", "Bearer tok-1"])
})

test("auth.json caught mid-write is read again, not taken as signed out", async () => {
  const auth = signedIn("tok-5")
  writeFileSync(join(home, "auth.json"), '{"a":{"key":"tok-5","em')
  setTimeout(() => signedIn("tok-5"), 150)
  const sent = grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(200)
  expect(sent).toEqual(["Bearer tok-5"])
})

test("auth.json that stays torn is the last sign-in read whole there", async () => {
  const auth = signedIn("tok-6")
  const sent = grok(() => Response.json({ ok: true }))
  expect((await chat(auth)).res.status).toBe(200)
  writeFileSync(join(home, "auth.json"), "")
  expect((await chat(auth)).res.status).toBe(200)
  expect(sent).toEqual(["Bearer tok-6", "Bearer tok-6"])
})

test("auth.json torn with nothing read before is unknown: no account is marked signed out", async () => {
  writeFileSync(join(home, "auth.json"), '{"a":{"key":"tok-7"')
  const auth = { type: "oauth", refresh: home, access: "tok-7", expires: Date.now() + 60_000, accountId: "g@x.ai" }
  const { hooks } = await plugin()
  const e = await hooks.auth.refresh(structuredClone(auth)).catch((e) => e)
  expect(e).toBeInstanceOf(Error)
  expect(e.signIn).toBeUndefined()
  expect(e.message).toContain("couldn't be read")
  expect(e.message).not.toContain("not signed in")
})

// plugins#818: a 401 that isn't Grok's judgement of the token, on one
// Grok Build left as it was and still good, passed by itself minutes later.
// It is a 503 with Retry-After that keeps the sign-in, never "add the
// account in magpie again".
test("a 401 that isn't Grok judging the token, on a token Grok Build left good, is a 503 that passes, not a new sign-in", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  const sent = grok(() => Response.json({ ok: true }), PASSING, 1100)
  const { res } = await chat(auth)
  expect(res.status).toBe(503)
  expect(res.headers.get("Retry-After")).toBe("60")
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const err = (await res.json()).error
  expect(err.code).toBe("auth_refused_transient")
  expect(err.message).toContain("Authentication required")
  expect(err.message).toContain("grok models ran and left the same token")
  expect(err.message).toContain(`good till ${later}`)
  expect(err.message).toContain("Grok answered 401 after 1s")
  expect(err.message).not.toMatch(/add the account|grok login|open Grok Build|couldn't renew/)
  expect(sent).toEqual(["Bearer tok-0"])
  expect(runs()).toBe(1)
})

test("Grok judging the token on a 401 still says to sign in again, though the CLI left it good", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(401)
  const err = (await res.json()).error
  expect(err.code).toBe("sign_in_unrenewed")
  expect(err.message).toContain("add the account in magpie again")
})

test("a passing-looking 401 the CLI failed to renew is still a sign-in it couldn't renew", async () => {
  process.env.FAKE_GROK = "fail"
  const auth = signedIn("tok-0")
  grok(() => Response.json({ ok: true }), PASSING)
  const { res } = await chat(auth)
  expect(res.status).toBe(401)
  const err = (await res.json()).error
  expect(err.code).toBe("sign_in_unrenewed")
  expect(err.message).toContain("grok models exited 1")
})

test("a refused request waits on Grok Build's renewal a bounded time, and the run's end is still waited for", async () => {
  process.env.FAKE_GROK = "slow"
  const { waits } = (await import("./index.mjs"))._internal
  const was = waits.renew
  waits.renew = 300
  try {
    const auth = signedIn("tok-0")
    grok(() => Response.json({ ok: true }), PASSING)
    const at = Date.now()
    const { res } = await chat(auth)
    const took = Date.now() - at
    expect(res.status).toBe(503)
    expect((await res.json()).error.message).toContain("grok models was still running after 0.3s")
    expect(took).toBeLessThan(1900)
  } finally {
    waits.renew = was
    // the fake CLI ends before the test does
    for (let i = 0; i < 100 && !existsSync(join(home, "slow")); i++) await new Promise((r) => setTimeout(r, 50))
  }
  expect(existsSync(join(home, "slow"))).toBe(true)
})

test("a model list refused that way says it passes, and leaves the sign-in be", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  grok(() => Response.json(MODELS), PASSING)
  const { hooks } = await plugin()
  const e = await hooks.provider.models({ id: "grok", models: {} }, { auth }).catch((e) => e)
  expect(e).toBeInstanceOf(Error)
  expect(e.message).toContain("Authentication required")
  expect(e.message).not.toMatch(/add the account|couldn't renew/)
  expect(e.signIn).toBeUndefined()
})

test("a usage read refused that way says it passes", async () => {
  process.env.FAKE_GROK = "same"
  const auth = signedIn("tok-0")
  grok(() => Response.json({ config: { creditUsagePercent: 10 } }), PASSING)
  const { hooks } = await plugin()
  const u = await hooks.auth.usage(async () => auth)
  expect(u.signIn).toBe("kept")
  expect(u.error).toContain("Authentication required")
  expect(u.error).not.toMatch(/add the account|couldn't renew/)
  expect(u.said).toBeUndefined()
})

// plugins#1773: a grok the system won't start (a grok.exe that isn't a
// program: EUNKNOWN on Windows; on macOS ENOEXEC) made execFile throw, and
// the request got that raw spawn error instead of what helps.
test("a grok that can't be started is a renewal that failed, said as one", async () => {
  const broken = mkdtempSync(join(root, "broken-"))
  const exe = join(broken, process.platform === "win32" ? "grok.exe" : "grok")
  writeFileSync(exe, "\x7fELF\x02\x01\x01\x00not a program, never runs\n")
  chmodSync(exe, 0o755)
  process.env.GROK_BIN_DIR = broken
  const auth = signedIn("tok-0")
  process.env.GROK_HOME = home
  const sent = grok(() => Response.json({ ok: true }))
  const { res } = await chat(auth)
  expect(res.status).toBe(401)
  const msg = (await res.json()).error.message
  expect(msg).toMatch(/^Grok Build couldn't renew the sign-in \(grok models exited \w+/)
  expect(msg).toContain("open Grok Build and send it a message")
  expect(sent).toEqual(["Bearer tok-0"])
})
