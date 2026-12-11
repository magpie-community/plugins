// Refreshing the token: one refresh at a time for an account, the new
// token saved; only MiniMax's invalid_grant (HTTP 400) signs the account
// out, any other failure keeps it. magpie renews it ahead of time through
// auth.refresh.
import "./nonet.mjs"
import { afterEach, expect, test } from "bun:test"
import { MiniMaxCodeAuthPlugin, MiniMaxCodeGlobalAuthPlugin, _internal } from "./index.mjs"
import { fakeMiniMax, json } from "./fake.mjs"

let f
afterEach(() => f?.close())

// store is a sign-in as magpie keeps it: read afresh by getAuth, saved by
// client.auth.set
function store(a) {
  const s = { auth: { type: "oauth", accountId: "a@example.com", ...a }, saves: [] }
  s.getAuth = async () => s.auth
  s.client = { auth: { set: async ({ path, body }) => { s.saves.push({ id: path.id, body }); s.auth = body } } }
  return s
}

const chat = (opts) => opts.fetch(opts.baseURL + "/messages", { method: "POST", headers: { "content-type": "application/json" }, body: '{"model":"MiniMax-M3","messages":[]}' })
const ok = () => json({ type: "message", content: [] })

test("a token about to end is refreshed first and saved", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 }))
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const s = store({ access: "old", refresh: "r1", expires: Date.now() + 10_000 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const res = await chat(await hooks.auth.loader(s.getAuth))
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  const ref = f.seen.find((r) => r.path === "/oauth2/token")
  expect(ref.form).toMatchObject({ grant_type: "refresh_token", refresh_token: "r1", client_id: "mcode-public", scope: "agent.default", audience: "agent-backend" })
  expect(f.seen.find((r) => r.path.endsWith("/messages")).headers.get("authorization")).toBe("Bearer new")
  expect(s.saves.length).toBe(1)
  expect(s.saves[0]).toMatchObject({ id: "minimax-code", body: { type: "oauth", access: "new", refresh: "r2", accountId: "a@example.com" } })
})

test("two requests racing refresh once; one reading the old token late joins it", async () => {
  f = fakeMiniMax()
  let refreshes = 0
  f.route("POST /oauth2/token", async () => {
    refreshes++
    await Bun.sleep(50)
    return json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 })
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const opts = await hooks.auth.loader(s.getAuth)
  const rs = await Promise.all([chat(opts), chat(opts), chat(opts)])
  for (const r of rs) expect(r.status).toBe(200)
  expect(refreshes).toBe(1)
  // a request that read the sign-in from before the save (another account
  // slot's loader, a stale read) doesn't spend the rotated token again
  const late = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  const opts2 = await (await MiniMaxCodeAuthPlugin({ client: late.client })).auth.loader(late.getAuth)
  expect((await chat(opts2)).status).toBe(200)
  expect(refreshes).toBe(1)
  const sent = f.seen.filter((r) => r.path.endsWith("/messages")).map((r) => r.headers.get("authorization"))
  expect(sent).toEqual(Array(4).fill("Bearer new"))
})

test("each account refreshes on its own", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", async (r) => json({ access_token: "new-" + r.form.refresh_token, refresh_token: r.form.refresh_token + "'", token_type: "Bearer", expires_in: 3600 }))
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const a = store({ access: "a", refresh: "ra", expires: Date.now() - 1 })
  const b = store({ access: "b", refresh: "rb", expires: Date.now() - 1 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  await Promise.all([chat(await hooks.auth.loader(a.getAuth)), chat(await hooks.auth.loader(b.getAuth))])
  const sent = f.seen.filter((r) => r.path.endsWith("/messages")).map((r) => r.headers.get("authorization")).sort()
  expect(sent).toEqual(["Bearer new-ra", "Bearer new-rb"])
})

test("invalid_grant with HTTP 400 signs the account out", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ error: "invalid_grant", error_description: "refresh token revoked" }, 400))
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const opts = await hooks.auth.loader(s.getAuth)
  const e = await chat(opts).catch((e) => e)
  expect(e).toBeInstanceOf(Error)
  expect(e.signIn).toBe("expired")
  expect(e.message).toContain("sign in again")
  expect(s.saves.length).toBe(0)
  // the usage card says so too
  const u = await hooks.auth.usage(s.getAuth)
  expect(u.signIn).toBe("expired")
})

test("any other refresh failure keeps the account", async () => {
  for (const [status, body] of [[500, { error: "server_error" }], [401, { error: "invalid_grant" }], [400, { error: "invalid_request" }], [503, {}]]) {
    f = fakeMiniMax()
    f.route("POST /oauth2/token", () => json(body, status))
    f.route("POST /mavis/api/v1/llm/v1/messages", ok)
    // a token past its end: the request fails, the account kept
    const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
    const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
    const e = await chat(await hooks.auth.loader(s.getAuth)).catch((e) => e)
    expect(e.signIn).toBe("kept")
    // a token about to end but not ended yet: it is used as it is
    const t = store({ access: "still", refresh: "r1", expires: Date.now() + 30_000 })
    const res = await chat(await hooks.auth.loader(t.getAuth))
    expect(res.status).toBe(200)
    expect(f.seen.at(-1).headers.get("authorization")).toBe("Bearer still")
    f.close()
    f = null
  }
})

test("a token MiniMax turns away is refreshed once and the request sent again", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 }))
  f.route("POST /mavis/api/v1/llm/v1/messages", (r) => (r.headers.get("authorization") === "Bearer new" ? ok() : json({ type: "error", error: { type: "authentication_error", message: "token expired" } }, 401)))
  const s = store({ access: "old", refresh: "r1", expires: Date.now() + 3600_000 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const res = await chat(await hooks.auth.loader(s.getAuth))
  expect(res.status).toBe(200)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("renewed")
  expect(f.seen.filter((r) => r.path.endsWith("/messages")).length).toBe(2)
  expect(s.auth.access).toBe("new")
})

// MiniMax spends a refresh token once: the tests below each check the one
// it was given isn't sent again.

test("magpie renews the sign-in ahead of its end through auth.refresh, once with a request's own refresh", async () => {
  f = fakeMiniMax()
  let refreshes = 0
  f.route("POST /oauth2/token", async () => {
    refreshes++
    await Bun.sleep(50)
    return json({ access_token: "new", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 })
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  expect(hooks.auth.refreshLead).toBe(10 * 60 * 1000)
  expect(hooks.auth.rotating).toBe(true)
  // magpie's renewal and a request's own check, at once
  const [got, res] = await Promise.all([hooks.auth.refresh({ ...s.auth }, "minimax-code"), chat(await hooks.auth.loader(s.getAuth))])
  expect(got).toMatchObject({ access: "new", refresh: "r2" })
  expect(got.expires).toBeGreaterThan(Date.now() + 3000_000)
  expect(res.status).toBe(200)
  expect(refreshes).toBe(1)
  expect(f.seen.find((r) => r.path === "/oauth2/token").form).toMatchObject({ grant_type: "refresh_token", refresh_token: "r1" })
  // asked again with the sign-in magpie had before it saved: nothing is spent
  expect(await hooks.auth.refresh({ type: "oauth", access: "old", refresh: "r1", expires: Date.now() - 1 })).toMatchObject({ access: "new", refresh: "r2" })
  expect(refreshes).toBe(1)
  // nothing to renew without a refresh token
  expect(await hooks.auth.refresh({ type: "oauth", access: "x", expires: Date.now() - 1 })).toBeUndefined()
})

test("auth.refresh: invalid_grant says the sign-in expired, anything else is passing", async () => {
  f = fakeMiniMax()
  let answer = () => json({ error: "invalid_grant" }, 400)
  f.route("POST /oauth2/token", () => answer())
  const hooks = await MiniMaxCodeAuthPlugin({ client: {} })
  const e = await hooks.auth.refresh({ type: "oauth", access: "a", refresh: "r1", expires: Date.now() + 60_000 }).catch((e) => e)
  expect(e.signIn).toBe("expired")
  answer = () => json({ error: "server_error" }, 500)
  const e2 = await hooks.auth.refresh({ type: "oauth", access: "a", refresh: "r9", expires: Date.now() + 60_000 }).catch((e) => e)
  expect(e2).toBeInstanceOf(Error)
  expect(e2.signIn).toBeUndefined()
})

test("a refresh token spent elsewhere, whose new one was saved, doesn't sign the account out", async () => {
  f = fakeMiniMax()
  // another process of magpie's renewed r1 to r2 and saved it while this
  // one read r1: r1 is invalid_grant now
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  f.route("POST /oauth2/token", (r) => {
    if (r.form.refresh_token !== "r1") return json({ error: "unexpected" }, 500)
    s.auth = { ...s.auth, access: "theirs", refresh: "r2", expires: Date.now() + 3600_000 }
    return json({ error: "invalid_grant", error_description: "refresh token already used" }, 400)
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const res = await chat(await hooks.auth.loader(s.getAuth))
  expect(res.status).toBe(200)
  expect(f.seen.find((r) => r.path.endsWith("/messages")).headers.get("authorization")).toBe("Bearer theirs")
  expect(f.seen.filter((r) => r.path === "/oauth2/token").length).toBe(1)
  expect(s.auth.refresh).toBe("r2")
})

test("a refresh whose save failed keeps its tokens: the spent refresh token isn't sent again", async () => {
  f = fakeMiniMax()
  let n = 0
  f.route("POST /oauth2/token", (r) => {
    n++
    return json({ access_token: "new" + n, refresh_token: "r" + (n + 1), token_type: "Bearer", expires_in: n === 1 ? 60 : 3600 })
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  s.client.auth.set = async () => {
    throw new Error("disk full")
  }
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const opts = await hooks.auth.loader(s.getAuth)
  expect((await chat(opts)).status).toBe(200)
  // long after, the store still has r1; the token got (a minute long) is
  // due: it is r2 that is spent
  for (const d of _internal.renewed.values()) d.at -= 3600_000
  expect((await chat(opts)).status).toBe(200)
  const forms = f.seen.filter((r) => r.path === "/oauth2/token").map((r) => r.form.refresh_token)
  expect(forms).toEqual(["r1", "r2"])
  const sent = f.seen.filter((r) => r.path.endsWith("/messages")).map((r) => r.headers.get("authorization"))
  expect(sent).toEqual(["Bearer new1", "Bearer new2"])
})

test("a token turned away when a newer one is saved goes again with that one, nothing refreshed", async () => {
  f = fakeMiniMax()
  f.route("POST /oauth2/token", () => json({ error: "unexpected" }, 500))
  const s = store({ access: "old", refresh: "r1", expires: Date.now() + 3600_000 })
  f.route("POST /mavis/api/v1/llm/v1/messages", (r) => {
    if (r.headers.get("authorization") === "Bearer newer") return ok()
    // magpie renewed the sign-in while this request was out
    s.auth = { ...s.auth, access: "newer", refresh: "r2" }
    return json({ type: "error", error: { type: "authentication_error", message: "token expired" } }, 401)
  })
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const res = await chat(await hooks.auth.loader(s.getAuth))
  expect(res.status).toBe(200)
  expect(f.seen.filter((r) => r.path === "/oauth2/token").length).toBe(0)
})

test("magpie's renewal whose save never reached the disk isn't followed by the spent token, however late (Tiemo404 on X)", async () => {
  for (const site of ["minimax-code", "minimax-code-global"]) {
    f = fakeMiniMax()
    // MiniMax spends a refresh token once: asked again it is invalid_grant
    const spent = new Set()
    let n = 0
    f.route("POST /oauth2/token", (r) => {
      if (spent.has(r.form.refresh_token)) return json({ error: "invalid_grant", error_description: "this refresh token can no longer be used, start a new authorization" }, 400)
      spent.add(r.form.refresh_token)
      n++
      return json({ access_token: "a" + n, refresh_token: "r" + (n + 1), token_type: "Bearer", expires_in: 3600 })
    })
    const plugin = site === "minimax-code" ? MiniMaxCodeAuthPlugin : MiniMaxCodeGlobalAuthPlugin
    const hooks = await plugin({ client: {} })
    const was = { type: "oauth", access: "a0", refresh: "r1", expires: Date.now() + 5 * 60_000 }
    expect(await hooks.auth.refresh({ ...was }, site)).toMatchObject({ access: "a1", refresh: "r2" })
    // magpie's write failed: the store still has r1, and the next renewal
    // comes a backoff later, past the minute the result used to be kept
    for (const d of _internal.renewed.values()) d.at -= 5 * 60_000
    const again = await hooks.auth.refresh({ ...was }, site).catch((e) => e)
    expect(again).toMatchObject({ access: "a1", refresh: "r2" })
    expect(f.seen.filter((r) => r.path === "/oauth2/token").map((r) => r.form.refresh_token)).toEqual(["r1"])
    // due again, it is r2 that is spent, never r1
    for (const d of _internal.renewed.values()) d.got.expires = Date.now() + 60_000
    expect(await hooks.auth.refresh({ ...was }, site)).toMatchObject({ access: "a2", refresh: "r3" })
    expect(f.seen.filter((r) => r.path === "/oauth2/token").map((r) => r.form.refresh_token)).toEqual(["r1", "r2"])
    f.close()
    f = undefined
    _internal.renewed.clear()
  }
})

// plugins#1909: two of magpie's processes spent one refresh token at once.
// MiniMax answered the other first, and it saved what it got a moment after
// this one was turned away: the account isn't signed out for it.
test("a refresh turned away as spent while another process is saving its renewal waits for that save (plugins#1909)", async () => {
  f = fakeMiniMax()
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  f.route("POST /oauth2/token", (r) => {
    if (r.form.refresh_token !== "r1") return json({ error: "unexpected" }, 500)
    setTimeout(() => (s.auth = { ...s.auth, access: "theirs", refresh: "r2", expires: Date.now() + 3600_000 }), 300)
    return json({ error: "invalid_grant", error_description: "refresh token already used" }, 400)
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const res = await chat(await hooks.auth.loader(s.getAuth))
  expect(res.status).toBe(200)
  expect(f.seen.find((r) => r.path.endsWith("/messages")).headers.get("authorization")).toBe("Bearer theirs")
  expect(f.seen.filter((r) => r.path === "/oauth2/token").length).toBe(1)
  expect(s.saves.length).toBe(0)
})

test("a renewal whose save failed is said in magpie's log and saved at the next use (plugins#1909)", async () => {
  f = fakeMiniMax()
  let n = 0
  f.route("POST /oauth2/token", () => {
    n++
    return json({ access_token: "new" + n, refresh_token: "r" + (n + 1), token_type: "Bearer", expires_in: 3600 })
  })
  f.route("POST /mavis/api/v1/llm/v1/messages", ok)
  const s = store({ access: "old", refresh: "r1", expires: Date.now() - 1 })
  const set = s.client.auth.set
  let down = true
  let tries = 0
  s.client.auth.set = async (o) => {
    tries++
    if (down) throw new Error("EBUSY: resource busy or locked, rename 'plugin-auth.json'")
    return set(o)
  }
  const logs = []
  s.client.app = { log: async (o) => logs.push(o.body) }
  const hooks = await MiniMaxCodeAuthPlugin({ client: s.client })
  const opts = await hooks.auth.loader(s.getAuth)
  expect((await chat(opts)).status).toBe(200)
  expect(tries).toBe(3)
  expect(logs.length).toBe(1)
  expect(logs[0]).toMatchObject({ service: "minimax-code", level: "error" })
  expect(logs[0].message).toContain("EBUSY")
  expect(s.auth.refresh).toBe("r1")
  // the disk takes writes again: the next request saves what the refresh
  // gave, so a restart doesn't send the spent r1
  down = false
  expect((await chat(opts)).status).toBe(200)
  expect(s.auth).toMatchObject({ access: "new1", refresh: "r2", accountId: "a@example.com" })
  expect(f.seen.filter((r) => r.path === "/oauth2/token").map((r) => r.form.refresh_token)).toEqual(["r1"])
  // saved once, not at every request after
  const saved = s.saves.length
  expect((await chat(opts)).status).toBe(200)
  expect(s.saves.length).toBe(saved)
})
