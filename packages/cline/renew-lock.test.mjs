// client.auth.lock: a renewal inside a request is made holding magpie's
// renewal lock of the account, and a sign-in another host renewed and saved
// meanwhile is taken, not spent again. Cline spends a refresh token once,
// and one coming again revokes the sign-in (plugins#332, plugins#2156,
// yetone/magpie#8763). Every request is answered by a mock fetch; nothing
// reaches the network.
import { test, expect, beforeAll, afterEach } from "bun:test"

// two hosts of one magpie: the plugin loaded twice, sharing nothing but the
// vendor, the stored sign-in and the lock
let hostA, hostB
beforeAll(async () => {
	hostA = await import("./index.mjs?host=a")
	hostB = await import("./index.mjs?host=b")
	hostA._internal.settleMs.splice(0, Infinity, 1, 1, 1)
	hostB._internal.settleMs.splice(0, Infinity, 1, 1, 1)
})
const realFetch = globalThis.fetch
afterEach(() => (globalThis.fetch = realFetch))

const API = "https://api.cline.bot/api/v1"
const chatInit = () => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "anthropic/claude-sonnet-5" }) })

// vendor rotates the refresh token on each use; a spent one coming again
// revokes the sign-in, every token it gave included
function vendor(gate) {
	const v = { live: "r1", access: "jwt1", n: 1, revoked: false, spent: [], chats: [] }
	globalThis.fetch = async (input, init = {}) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
		if (url.includes("/auth/refresh")) {
			const r = JSON.parse(init.body).refreshToken
			v.spent.push(r)
			if (gate) await gate
			if (v.revoked || r !== v.live) {
				v.revoked = true
				return Response.json({ error: "invalid_grant: refresh token revoked" }, { status: 400 })
			}
			v.n++
			v.live = `r${v.n}`
			v.access = `jwt${v.n}`
			return Response.json({ success: true, data: { accessToken: v.access, refreshToken: v.live, expiresAt: new Date(Date.now() + 3600_000).toISOString(), userInfo: { clineUserId: "cu1" } } })
		}
		const bearer = new Headers(init.headers).get("authorization")
		v.chats.push(bearer)
		if (v.revoked || !bearer?.endsWith(v.access)) return Response.json({ error: "unauthorized" }, { status: 401 })
		return Response.json({ choices: [] })
	}
	return v
}

const due = () => ({ type: "oauth", access: "jwt1", refresh: "r1", expires: Date.now() + 60_000, uid: "cu1", email: "a@b.c", accountId: "a@b.c" })

// magpie's side: plugin-auth.json and the account's renewal lock, shared by
// every host
function magpie() {
	const m = { stored: due(), sets: 0, locks: 0 }
	let tail = Promise.resolve()
	m.client = () => ({
		app: { log: async () => {} },
		auth: {
			set: async ({ body }) => {
				m.sets++
				m.stored = { ...m.stored, ...body }
			},
			lock: async (opts, fn) => {
				expect(opts.path.id).toBe("cline")
				m.locks++
				const prev = tail
				let release
				tail = new Promise((ok) => (release = ok))
				await prev
				try {
					return await fn({ ...m.stored })
				} finally {
					release()
				}
			},
		},
	})
	return m
}

async function send(host, client, stored) {
	const hooks = await host.ClinePlugin({ client })
	const opts = await hooks.auth.loader(async () => stored)
	return opts.fetch(`${API}/chat/completions`, chatInit())
}

test("two hosts renewing one sign-in in requests spend its refresh token once", async () => {
	let open
	const v = vendor(new Promise((ok) => (open = ok)))
	const m = magpie()
	// each host read the sign-in before either renewed it
	const seen = { ...m.stored }
	const a = send(hostA, m.client(), { ...seen })
	const b = send(hostB, m.client(), { ...seen })
	await new Promise((ok) => setTimeout(ok, 20))
	open()
	const [ra, rb] = await Promise.all([a, b])
	expect(v.spent).toEqual(["r1"])
	expect(v.revoked).toBe(false)
	expect(ra.status).toBe(200)
	expect(rb.status).toBe(200)
	expect(new Set(v.chats)).toEqual(new Set(["Bearer workos:jwt2"]))
	expect(m.stored.refresh).toBe("r2")
	expect(m.sets).toBe(1)
})

test("a magpie without the lock answers with a stub that never runs fn: the renewal is made as before", async () => {
	const v = vendor()
	const sets = []
	// a client proxy answers every method it lacks this way
	const client = { app: { log: async () => {} }, auth: { set: async (x) => sets.push(x), lock: async () => ({ data: undefined }) } }
	const res = await send(hostA, client, due())
	expect(res.status).toBe(200)
	expect(v.spent).toEqual(["r1"])
	expect(sets.length).toBe(1)
	expect(sets[0].body.refresh).toBe("r2")
})

test("a lock that fails before fn runs renews nothing", async () => {
	const v = vendor()
	const sets = []
	const client = { app: { log: async () => {} }, auth: { set: async (x) => sets.push(x), lock: async () => { throw new Error("no such route") } } }
	const res = await send(hostB, client, due())
	// a failed renewal, as a network error is: not a sign-in gone
	expect(res.status).toBe(502)
	expect(res.headers.get("x-magpie-sign-in")).not.toBe("expired")
	expect(v.spent).toEqual([])
	expect(sets.length).toBe(0)
})

test("a token still good takes no lock", async () => {
	const v = vendor()
	const m = magpie()
	const res = await send(hostA, m.client(), { ...due(), expires: Date.now() + 3600_000 })
	expect(res.status).toBe(200)
	expect(v.spent).toEqual([])
	expect(m.locks).toBe(0)
})

test("a request waiting on the lock holds nothing magpie's auth.refresh, run under it, waits on", async () => {
	let open
	const v = vendor(new Promise((ok) => (open = ok)))
	const m = magpie()
	const hooks = await hostB.ClinePlugin({ client: m.client() })
	// magpie holds the account's lock while its auth.refresh runs, and saves
	// what it gives before letting go
	// what, called while a request of this host waits on the lock, would
	// wait on each other were the request holding anything auth.refresh takes
	const opts = await hooks.auth.loader(async () => due())
	let req
	const held = m.client().auth.lock({ path: { id: "cline" } }, async (stored) => {
		req = opts.fetch(`${API}/chat/completions`, chatInit())
		await new Promise((ok) => setTimeout(ok, 20))
		const got = hooks.auth.refresh(stored)
		await new Promise((ok) => setTimeout(ok, 20))
		open()
		m.stored = { ...m.stored, ...(await got) }
	})
	await held
	const res = await req
	expect(res.status).toBe(200)
	expect(v.spent).toEqual(["r1"])
	expect(m.stored.refresh).toBe("r2")
})
