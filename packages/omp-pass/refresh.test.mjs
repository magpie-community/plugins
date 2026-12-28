// Renewing a sign-in: omp's refresh grant (auth/stencil.kdl) through
// magpie's auth.refresh hook and before a request, once at a time, under
// magpie's lock. Every token here is synthetic.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { realpathSync } from "node:fs"

let mod
beforeAll(async () => {
  if (![tmpdir(), realpathSync(tmpdir())].some((t) => realpathSync(homedir()).startsWith(t))) throw new Error("run with HOME (USERPROFILE too on Windows) set to a new temp folder: HOME=$(mktemp -d) bun test")
  mod = await import("./index.mjs")
})
const real = globalThis.fetch
const offline = async () => { throw new Error("no network in tests") }
globalThis.fetch = offline
afterAll(() => (globalThis.fetch = real))
afterEach(() => (globalThis.fetch = offline))

const NOW = 1800000000000
const LEAD = 5 * 60 * 1000
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const due = (extra = {}) => ({ type: "oauth", access: "acc-1", refresh: "ref-1", expires: NOW + LEAD - 1, email: "me@example.com", ...extra })

function token(replies) {
  const seen = []
  const request = async (input, init = {}) => {
    if (String(input) !== "https://auth.stencil.so/oauth/token") throw new Error("unexpected " + input)
    seen.push(Object.fromEntries(new URLSearchParams(init.body)))
    const r = replies.shift()
    return typeof r === "function" ? r() : r
  }
  return { seen, request }
}

function store(initial, lock) {
  let value = structuredClone(initial)
  const writes = []
  const auth = { set: async ({ path, body }) => { expect(path.id).toBe("omp-pass"); writes.push(structuredClone(body)); value = structuredClone(body); return {} } }
  if (lock) auth.lock = lock
  return { client: { auth }, writes, get: async () => structuredClone(value), put: (v) => { value = structuredClone(v) } }
}

test("the hook renews with omp's refresh grant and takes the rotated token", async () => {
  const t = token([json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 7200 })])
  const p = await mod.createPlugin({ client: {} }, { now: () => NOW, request: t.request })
  expect(p.auth.refreshLead).toBe(LEAD)
  expect(await p.auth.refresh(due())).toEqual({ access: "acc-2", refresh: "ref-2", expires: NOW + 7200e3 })
  expect(t.seen).toEqual([{ grant_type: "refresh_token", refresh_token: "ref-1", client_id: "omp" }])
})

test("no rotated refresh token keeps the old one", async () => {
  const t = token([json({ access_token: "acc-2", expires_in: 3600 })])
  const p = await mod.createPlugin({ client: {} }, { now: () => NOW, request: t.request })
  expect(await p.auth.refresh(due())).toEqual({ access: "acc-2", refresh: "ref-1", expires: NOW + 3600e3 })
})

test("a token still good is not renewed; an API key has nothing to renew", async () => {
  const t = token([])
  const p = await mod.createPlugin({ client: {} }, { now: () => NOW, request: t.request })
  const good = due({ expires: NOW + 3600e3 })
  expect(await p.auth.refresh(good)).toEqual({ access: "acc-1", refresh: "ref-1", expires: NOW + 3600e3 })
  expect(await p.auth.refresh({ type: "api", key: "sk-omp-x" })).toBeUndefined()
  expect(t.seen).toHaveLength(0)
})

test("invalid_grant marks the sign-in expired; a 5xx or a proxy's 401 keeps it", async () => {
  for (const [reply, signIn] of [
    [json({ error: "invalid_grant" }, 400), "expired"],
    [json({ error: "invalid_token" }, 401), "expired"],
    [json({ error: "server_error" }, 503), "kept"],
    [new Response("<html>denied</html>", { status: 401 }), "kept"],
    [json({ error: "temporarily_unavailable" }, 429), "kept"],
    // a 5xx or a 429 is never the grant's end, whatever its body says
    [json({ error: "invalid_grant" }, 503), "kept"],
    [json({ error: "invalid_grant" }, 429), "kept"],
  ]) {
    const t = token([reply])
    const p = await mod.createPlugin({ client: {} }, { now: () => NOW, request: t.request })
    const e = await p.auth.refresh(due()).catch((x) => x)
    expect(e).toBeInstanceOf(mod.AuthError)
    expect(e.signIn).toBe(signIn)
    expect(e.message).not.toContain("denied")
  }
})

test("callers at once share one renewal, and a stale caller never spends the old token", async () => {
  let release
  const gate = new Promise((r) => (release = r))
  const t = token([async () => { await gate; return json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }) }])
  const p = await mod.createPlugin({ client: {} }, { now: () => NOW, request: t.request })
  const all = Promise.all([p.auth.refresh(due()), p.auth.refresh(due()), p.auth.refresh(due())])
  release()
  const got = await all
  expect(got.every((g) => g.access === "acc-2" && g.refresh === "ref-2")).toBe(true)
  // the old sign-in again, after the rotation: the rotated pair, no request
  expect(await p.auth.refresh(due())).toEqual({ access: "acc-2", refresh: "ref-2", expires: NOW + 3600e3 })
  expect(t.seen).toHaveLength(1)
})

test("a failed renewal is not tried again for 30s; one turned away, never", async () => {
  let time = NOW
  const t = token([json({}, 503), json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 })])
  const p = await mod.createPlugin({ client: {} }, { now: () => time, request: t.request })
  await expect(p.auth.refresh(due())).rejects.toThrow()
  await expect(p.auth.refresh(due())).rejects.toThrow()
  expect(t.seen).toHaveLength(1)
  time += 30001
  expect((await p.auth.refresh(due({ expires: time + LEAD - 1 }))).access).toBe("acc-2")
})

test("before a request a due sign-in is renewed and saved, the user's fields kept", async () => {
  const t = token([json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 })])
  const s = store(due())
  const auth = mod.createAuth(s.client, { now: () => NOW, request: t.request })
  const a = await auth.fresh(s.get)
  expect(a).toMatchObject({ access: "acc-2", refresh: "ref-2", signIn: "renewed" })
  expect(s.writes).toEqual([{ type: "oauth", access: "acc-2", refresh: "ref-2", expires: NOW + 3600e3, email: "me@example.com" }])
})

test("under magpie's lock, a sign-in another host already renewed is taken, not renewed again", async () => {
  const t = token([])
  // another host rotated it and saved it under the lock
  const newer = { type: "oauth", access: "acc-9", refresh: "ref-9", expires: NOW + 3600e3, email: "me@example.com" }
  let locked = 0
  const s = store(due(), async (_, fn) => { locked++; await fn(newer) })
  const auth = mod.createAuth(s.client, { now: () => NOW, request: t.request })
  s.put(due()) // this host still sees the old one
  const got = await auth.fresh(async () => {
    // the save the other host made is what is stored by now
    return locked ? newer : due()
  }).catch((e) => e)
  expect(locked).toBe(1)
  expect(t.seen).toHaveLength(0)
  // the old sign-in changed under us: fresh read it again and took it
  expect(got.access).toBe("acc-9")
})

test("a lock that fails before fn runs renews nothing", async () => {
  // magpie couldn't take the lock or read the sign-in as saved now: run
  // without it, the refresh token another host spent a moment before
  // would be spent again (plugins#2156)
  const t = token([json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 })])
  const s = store(due(), async () => { throw new Error("plugin-auth.json can't be read now") })
  const auth = mod.createAuth(s.client, { now: () => NOW, request: t.request })
  await expect(auth.fresh(s.get)).rejects.toThrow("can't be read now")
  expect(t.seen).toHaveLength(0)
  expect(s.writes).toEqual([])
})

test("a sign-in replaced while renewing is not written over", async () => {
  let release
  const gate = new Promise((r) => (release = r))
  const t = token([async () => { await gate; return json({ access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }) }, json({ access_token: "acc-4", refresh_token: "ref-4", expires_in: 3600 })])
  const s = store(due())
  const auth = mod.createAuth(s.client, { now: () => NOW, request: t.request })
  const p = auth.fresh(s.get)
  // the user signed in again meanwhile
  s.put({ type: "oauth", access: "acc-3", refresh: "ref-3", expires: NOW + 3600e3 })
  release()
  const got = await p
  expect(got.access).toBe("acc-3")
  expect(s.writes.some((w) => w.access === "acc-2")).toBe(false)
})
