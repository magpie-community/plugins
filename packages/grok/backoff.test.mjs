// plugins#1711: a renewal that fails isn't run again on every ask. A run of
// the CLI that couldn't renew holds the next one back, base, then twice
// that, up to cap; asks in between get the failure already met, and only
// the first of a state reaches magpie's log (auth.refresh throws, the model
// list throws), the rest are quiet. A sign-in Grok ended for good (the CLI
// cleared it, or said only a new sign-in helps) is marked signIn "expired"
// once and never run again until the home holds another token.
//
// The clock the backoff reads is _internal.backoff.now, held here: nothing
// waits for time to pass. The CLI is a fake as in refresh.test.mjs:
// /bin/sh under grok's name, `grok models` being `sh models` reading the
// script below, which counts its runs and does what FAKE_GROK says. PATH
// stays noRealGrok's /usr/bin:/bin, which the script's cat and rm need.
import { noRealGrok } from "./nocli.mjs"
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GrokAuthPlugin, _internal } from "./index.mjs"

noRealGrok()

const { backoff } = _internal
const realNow = backoff.now
const real = globalThis.fetch
const env = { ...process.env }
const root = mkdtempSync(join(tmpdir(), "grok-backoff-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const bin = join(root, "bin")
const later = new Date(Date.now() + 24 * 3600_000).toISOString()
mkdirSync(bin)
symlinkSync("/bin/sh", join(bin, "grok"))
// selfheal is the CLI's own words for a refresh that may pass by itself,
// net one that couldn't reach xAI, dead its words for one only a new
// sign-in helps, and logout the CLI clearing the sign-in after xAI refused
// it for good
writeFileSync(
  join(root, "models"),
  `n=$(( $(cat "$GROK_HOME/runs" 2>/dev/null || echo 0) + 1 ))
echo $n > "$GROK_HOME/runs"
case "$FAKE_GROK" in
  renew) printf '{"a":{"key":"tok-%s","email":"g@x.ai","expires_at":"${later}"}}' $n > "$GROK_HOME/auth.json" ;;
  selfheal) echo "silent refresh outcome=Failed(SelfHealing)" >&2; exit 1 ;;
  net) echo "Error: error sending request for url (https://auth.x.ai/oauth2/token): connection reset by peer" >&2; exit 1 ;;
  dead) echo "silent refresh outcome=Failed(ManualLogin)" >&2; exit 1 ;;
  logout) rm -f "$GROK_HOME/auth.json"; exit 1 ;;
esac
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

async function hooks() {
  return await GrokAuthPlugin({ client: { auth: { set: async () => {} } } })
}

// refresh is what magpie's auth.refresh gets: what it gives, or the error
const refresh = (h, auth) => h.auth.refresh(structuredClone(auth)).then((v) => ({ v }), (e) => ({ e }))

test("a renewal that keeps failing backs off, doubling up to the cap, and is told once", async () => {
  process.env.FAKE_GROK = "selfheal"
  const auth = signedIn("tok-0")
  const h = await hooks()

  const first = await refresh(h, auth)
  expect(first.e).toBeInstanceOf(Error)
  expect(first.e.message).toContain("Failed(SelfHealing)")
  expect(first.e.signIn).toBeUndefined()
  expect(runs()).toBe(1)

  // asked again at once: the CLI isn't run, and nothing more is told
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
  // the model list has nothing new to tell either: it falls back quietly
  const list = await h.provider.models({ id: "grok", models: { "grok-4.7": { name: "Grok 4.7" } } }, { auth })
  expect(Object.keys(list)).toEqual(["grok-4.7"])
  expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(runs()).toBe(1)

  // each wait is twice the one before, up to the cap
  let wait = backoff.base
  for (let n = 2; n <= 10; n++) {
    t += wait - 1
    expect(await refresh(h, auth)).toEqual({ v: undefined })
    expect(runs()).toBe(n - 1)
    t += 1
    expect(await refresh(h, auth)).toEqual({ v: undefined }) // run, failed again, said already
    expect(runs()).toBe(n)
    wait = Math.min(wait * 2, backoff.cap)
  }
  expect(wait).toBe(backoff.cap)

  // renewed at last: the failure is forgotten, and a new one is told again
  process.env.FAKE_GROK = "renew"
  t += wait
  const ok = await refresh(h, auth)
  expect(ok.v).toEqual({ access: "tok-11", expires: Date.parse(later) })
  const renewed = signedIn("tok-11")
  process.env.FAKE_GROK = "selfheal"
  const again = await refresh(h, renewed)
  expect(again.e).toBeInstanceOf(Error)
  expect(runs()).toBe(12)
  expect(await refresh(h, renewed)).toEqual({ v: undefined })
  expect(runs()).toBe(12)
})

test("a renewal that couldn't reach xAI isn't the end of the sign-in", async () => {
  process.env.FAKE_GROK = "net"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const { e } = await refresh(h, auth)
  expect(e.message).toContain("connection reset by peer")
  expect(e.signIn).toBeUndefined()
  t += backoff.base
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(2)
})

test("a sign-in Grok ended is marked for a new sign-in once, and not tried again until there is one", async () => {
  process.env.FAKE_GROK = "dead"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const { e } = await refresh(h, auth)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("Grok ended this sign-in (grok models exited 1: silent refresh outcome=Failed(ManualLogin))")
  expect(e.message).toContain("add the account in magpie again")
  expect(runs()).toBe(1)

  // long after: still not run, nothing more told
  t += 100 * backoff.cap
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  const list = await h.provider.models({ id: "grok", models: {} }, { auth })
  expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  globalThis.fetch = async () => Response.json({ ok: true })
  const opts = await h.auth.loader(async () => auth)
  const res = await opts.fetch("https://cli-chat-proxy.grok.com/v1/responses", { method: "POST", body: '{"model":"grok-4.7","input":"hi"}' }).catch((e) => e)
  expect(res).toBeInstanceOf(Error)
  expect(res.signIn).toBe("expired")
  expect(runs()).toBe(1)

  // signed in again: the new token is taken, no CLI run needed
  const fresh = signedIn("tok-9", Date.parse(later))
  expect((await refresh(h, { ...auth, expires: Date.now() - 1000 })).v).toEqual({ access: "tok-9", expires: Date.parse(later) })
  globalThis.fetch = async () => Response.json({ data: [{ id: "grok-4.7", name: "Grok 4.7", api_backend: "responses", context_window: 256000 }] })
  expect(Object.keys(await h.provider.models({ id: "grok", models: {} }, { auth: fresh }))).toEqual(["grok-4.7"])
  expect(runs()).toBe(1)
})

test("a sign-in the CLI cleared is marked once, and the model list stays quiet after", async () => {
  process.env.FAKE_GROK = "logout"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const { e } = await refresh(h, auth)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("not signed in")
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  const list = await h.provider.models({ id: "grok", models: {} }, { auth })
  expect(list[Symbol.for("magpie.fellBack")]).toBe(true)
  expect(runs()).toBe(1)
})

test("the first a model list meets is told, with the account marked when the sign-in ended", async () => {
  process.env.FAKE_GROK = "dead"
  const auth = signedIn("tok-0")
  const h = await hooks()
  const e = await h.provider.models({ id: "grok", models: {} }, { auth }).catch((e) => e)
  expect(e).toBeInstanceOf(Error)
  expect(e.signIn).toBe("expired")
  expect(e.quiet).toBeUndefined()
  // auth.refresh has nothing new to tell
  expect(await refresh(h, auth)).toEqual({ v: undefined })
  expect(runs()).toBe(1)
})
