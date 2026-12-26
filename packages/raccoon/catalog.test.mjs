import { afterEach, beforeEach, expect, test } from "bun:test"
import { RaccoonAuthPlugin, _internal } from "./index.mjs"

// Two accounts of different kinds, as one magpie holds them. Raccoon lists a
// paid account's models with a "-p" on every id, and a model a free account is
// not given; a free account's ids are bare.
const paid = () => ({ type: "oauth", access: "paid-token", accountId: "Raccoon-pu-paid", refresh: "r1", expires: Date.now() + 3_600_000 })
const free = () => ({ type: "oauth", access: "free-token", accountId: "Raccoon-pu-free", refresh: "r2", expires: Date.now() + 3_600_000 })

const PAID_CATALOG = [
  { name: "sn-kimi-k3-1-pro-p", description: "Kimi", params: { max_tokens: 262144 } },
  { name: "sn-qwen4-max-p", description: "Qwen", params: { max_tokens: 100000 } },
]
const FREE_CATALOG = [{ name: "sn-kimi-k3-1-pro", description: "Kimi", params: { max_tokens: 262144 } }]

let server = null
let seen = { catalog: [], chat: [] }

// The fake vendor answers each account's catalog by its token, and keeps every
// chat it is sent.
function startVendor({ catalog } = {}) {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url)
      const auth = req.headers.get("authorization") ?? ""
      if (u.pathname.endsWith("/model_catalog")) {
        seen.catalog.push(auth)
        if (catalog) return catalog(req)
        return Response.json({
          code: 0,
          data: { categories: [{ type: "chat", models: auth.includes("paid-token") ? PAID_CATALOG : FREE_CATALOG }] },
        })
      }
      if (u.pathname.endsWith("/chat/completions")) {
        const body = await req.json()
        seen.chat.push(body)
        return Response.json({ model: body.model, choices: [{ message: { role: "assistant", content: "ok" } }] })
      }
      return new Response("{}", { status: 404 })
    },
  })
  process.env.RACCOON_MAIN_SITE_URL = `http://127.0.0.1:${server.port}`
}

const plugin = () => RaccoonAuthPlugin({ client: { auth: { set: async () => {} } } })
const listOf = (hooks, auth, extra = {}) => hooks.provider.models({ id: "raccoon", models: {} }, { auth, ...extra })

async function chatWith(auth, body) {
  const loaded = await (await plugin()).auth.loader(async () => auth)
  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify(body) })
  return { res, sent: seen.chat.at(-1) }
}

beforeEach(() => {
  // no test may reach the real network
  process.env.RACCOON_MAIN_SITE_URL = "http://127.0.0.1:9"
  seen = { catalog: [], chat: [] }
  _internal.catalogs.clear()
  _internal.catalogPending.clear()
  _internal.catalogWarm.clear()
  _internal.kinds.clear()
  _internal.kindsWait.ms = 60
})

afterEach(() => {
  server?.stop(true)
  server = null
  delete process.env.RACCOON_MAIN_SITE_URL
  _internal.catalogs.clear()
  _internal.catalogPending.clear()
  _internal.catalogWarm.clear()
  _internal.kinds.clear()
  _internal.kindsWait.ms = 150
})

// ---- each account's own list ------------------------------------------------

test("each account is listed the catalog its own token is given", async () => {
  startVendor()
  const hooks = await plugin()
  const [a, b] = await Promise.all([listOf(hooks, paid()), listOf(hooks, free())])
  expect(Object.keys(a)).toContain("sn-qwen4-max")
  expect(Object.keys(b)).not.toContain("sn-qwen4-max")
  // the same model is the same id for both accounts, and neither is listed
  // the -p spelling
  expect(Object.keys(a)).toContain("sn-kimi-k3-1-pro")
  expect(Object.keys(b)).toContain("sn-kimi-k3-1-pro")
  expect(Object.keys(a).filter((k) => k.endsWith("-p"))).toEqual([])
  expect(Object.keys(b).filter((k) => k.endsWith("-p"))).toEqual([])
  expect(a[Symbol.for("magpie.fellBack")]).toBeUndefined()
  expect(b[Symbol.for("magpie.fellBack")]).toBeUndefined()
})

test("the account listed first does not decide what the next one is given", async () => {
  startVendor()
  const hooks = await plugin()
  // the free account first this time: the paid one was answered with the free
  // account's bare ids for as long as the shared entry was fresh
  const b = await listOf(hooks, free())
  const a = await listOf(hooks, paid())
  expect(Object.keys(b)).toEqual(["sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  expect(Object.keys(a)).toEqual(["sn-kimi-k3-1-pro", "sn-qwen4-max", "raccoon-chat-ml-5-5"])
})

test("an account's list is kept for its next ask, and another's is read afresh", async () => {
  startVendor()
  const hooks = await plugin()
  await listOf(hooks, paid())
  await listOf(hooks, paid())
  expect(seen.catalog).toEqual(["Bearer paid-token"])
  await listOf(hooks, free())
  expect(seen.catalog).toEqual(["Bearer paid-token", "Bearer free-token"])
})

test("the user's own refresh asks the vendor again", async () => {
  startVendor()
  const hooks = await plugin()
  await listOf(hooks, paid())
  await listOf(hooks, paid(), { refresh: true })
  expect(seen.catalog).toEqual(["Bearer paid-token", "Bearer paid-token"])
})

test("a renewed token of the same account is still its own list", async () => {
  startVendor()
  const hooks = await plugin()
  await listOf(hooks, paid())
  const renewed = { ...paid(), access: "paid-token-2" }
  const a = await listOf(hooks, renewed)
  expect(Object.keys(a)).toContain("sn-qwen4-max-p")
  expect(seen.catalog).toEqual(["Bearer paid-token"])
})

// ---- one kind of account alone, and both kinds together -----------------------

test("a paid account alone is listed the vendor's -p ids", async () => {
  startVendor()
  const hooks = await plugin()
  const a = await listOf(hooks, paid())
  expect(Object.keys(a)).toEqual(["sn-kimi-k3-1-pro-p", "sn-qwen4-max-p", "raccoon-chat-ml-5-5"])
  expect(a["sn-kimi-k3-1-pro-p"].api.id).toBe("sn-kimi-k3-1-pro-p")
  // the id a host that comes to hold both kinds lists it under stays its model's
  expect(a["sn-kimi-k3-1-pro-p"].former).toEqual(["sn-kimi-k3-1-pro"])
})

test("a free account alone is listed its bare ids, and says no other id", async () => {
  startVendor()
  const hooks = await plugin()
  const b = await listOf(hooks, free())
  expect(Object.keys(b)).toEqual(["sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  expect(b["sn-kimi-k3-1-pro"].former).toBeUndefined()
})

test("a listing waits for the account asked beside it", async () => {
  startVendor()
  const hooks = await plugin()
  // side by side, as the host asks them: neither answers before the other's
  // catalog has been read, so neither is listed the vendor's -p ids alone
  const [a, b] = await Promise.all([listOf(hooks, paid()), listOf(hooks, free())])
  expect(Object.keys(a)).not.toContain("sn-kimi-k3-1-pro-p")
  expect(Object.keys(b)).not.toContain("sn-kimi-k3-1-pro-p")
  expect(Object.keys(a)).toContain("sn-kimi-k3-1-pro")
})

test("once both kinds have been read every model is listed once, without its -p", async () => {
  startVendor()
  const hooks = await plugin()
  // listed one at a time with no wait: the first listing has read one kind alone
  _internal.kindsWait.ms = 0
  const first = await listOf(hooks, paid())
  expect(Object.keys(first)).toContain("sn-kimi-k3-1-pro-p")
  _internal.kindsWait.ms = 60
  await listOf(hooks, free())
  const [a, b] = await Promise.all([listOf(hooks, paid()), listOf(hooks, free())])
  expect(Object.keys(a)).toEqual(["sn-kimi-k3-1-pro", "sn-qwen4-max", "raccoon-chat-ml-5-5"])
  expect(Object.keys(b)).toEqual(["sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  // every model says the -p id it was listed by before, on every account: the
  // host takes a model's entry from the first account that lists it
  expect(a["sn-kimi-k3-1-pro"].former).toEqual(["sn-kimi-k3-1-pro-p"])
  expect(b["sn-kimi-k3-1-pro"].former).toEqual(["sn-kimi-k3-1-pro-p"])
  expect(b["sn-qwen4-max"]).toBeUndefined()
})

test("an account whose catalog carries both spellings keeps the first", async () => {
  startVendor({
    catalog: (req) =>
      Response.json({
        code: 0,
        data: {
          categories: [
            {
              type: "chat",
              models: (req.headers.get("authorization") ?? "").includes("paid-token")
                ? [{ name: "sn-kimi-k3-1-pro-p", params: { max_tokens: 262144 } }, { name: "sn-kimi-k3-1-pro", params: { max_tokens: 1000 } }]
                : [{ name: "sn-other", params: { max_tokens: 10 } }],
            },
          ],
        },
      }),
  })
  const hooks = await plugin()
  const [a] = await Promise.all([listOf(hooks, paid()), listOf(hooks, free())])
  expect(Object.keys(a)).toEqual(["sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  expect(a["sn-kimi-k3-1-pro"].limit.output).toBe(262144)
})
// ---- the model a chat is sent ------------------------------------------------

test("a chat on a paid account goes out as the -p id that account lists", async () => {
  startVendor()
  const { res, sent } = await chatWith(paid(), { model: "sn-kimi-k3-1-pro", messages: [] })
  expect(res.status).toBe(200)
  expect(sent.model).toBe("sn-kimi-k3-1-pro-p")
  // the answer names the model that was asked for, as it always did
  expect((await res.json()).model).toBe("sn-kimi-k3-1-pro")
})

test("a chat on a free account goes out as the bare id that account lists", async () => {
  startVendor()
  const { res, sent } = await chatWith(free(), { model: "sn-kimi-k3-1-pro-p", messages: [] })
  expect(res.status).toBe(200)
  expect(sent.model).toBe("sn-kimi-k3-1-pro")
  expect((await res.json()).model).toBe("sn-kimi-k3-1-pro-p")
})

test("a chat for the id the account lists itself is sent as it came", async () => {
  startVendor()
  const { sent } = await chatWith(paid(), { model: "sn-qwen4-max-p", messages: [{ role: "user", content: "hi" }] })
  expect(sent).toEqual({ model: "sn-qwen4-max-p", messages: [{ role: "user", content: "hi" }] })
})

test("a model the account lists neither way is not sent to the vendor", async () => {
  startVendor()
  const { res } = await chatWith(free(), { model: "sn-qwen4-max-p", messages: [] })
  expect(res.status).toBe(404)
  expect(res.headers.get("X-Magpie-Sign-In")).toBe("kept")
  const body = await res.json()
  expect(body.error.code).toBe("model_not_found")
  // the words magpie reads as the model's own refusal: the model, and nothing of
  // a quota, a balance or a rate limit
  expect(body.error.message).toContain("model_not_found")
  expect(body.error.message).not.toMatch(/quota|credit|balance|rate limit|积分|余额/i)
  expect(seen.chat).toEqual([])
})

test("an id no catalog lists is not sent either", async () => {
  startVendor()
  const { res } = await chatWith(paid(), { model: "sn-does-not-exist", messages: [] })
  expect(res.status).toBe(404)
  expect(seen.chat).toEqual([])
})

test("a chat is sent as it came when the account's catalog cannot be read", async () => {
  startVendor({ catalog: () => new Response("{}", { status: 500 }) })
  const { res, sent } = await chatWith(paid(), { model: "sn-does-not-exist", messages: [] })
  expect(res.status).toBe(200)
  expect(sent.model).toBe("sn-does-not-exist")
})

test("a model named with the gateway's provider prefix is found by its id", async () => {
  startVendor()
  const { sent } = await chatWith(paid(), { model: "raccoon/sn-kimi-k3-1-pro", messages: [] })
  expect(sent.model).toBe("sn-kimi-k3-1-pro-p")
})

// ---- the output a request asks for --------------------------------------------

test("a request asking for more output than the model takes is capped at its limit", async () => {
  startVendor()
  const { res, sent } = await chatWith(paid(), {
    model: "sn-kimi-k3-1-pro-p",
    messages: [],
    max_completion_tokens: 4194304,
    max_tokens: 1000000,
  })
  expect(res.status).toBe(200)
  expect(sent.max_completion_tokens).toBe(262144)
  expect(sent.max_tokens).toBe(262144)
})

test("a request within the model's limit is left alone", async () => {
  startVendor()
  const { sent } = await chatWith(paid(), { model: "sn-kimi-k3-1-pro-p", messages: [], max_completion_tokens: 1000 })
  expect(sent).toEqual({ model: "sn-kimi-k3-1-pro-p", messages: [], max_completion_tokens: 1000 })
})

test("the cap follows the model the request is sent as", async () => {
  startVendor()
  const { sent } = await chatWith(paid(), { model: "sn-qwen4-max", messages: [], max_completion_tokens: 4194304 })
  expect(sent.model).toBe("sn-qwen4-max-p")
  expect(sent.max_completion_tokens).toBe(100000)
})

// ---- with a thinking level ------------------------------------------------------

const LEVELS = {
  supported: true,
  can_disable: true,
  default_level: "level_3",
  display_levels: [
    { value: "level_1", label: "Minimal" },
    { value: "level_3", label: "Medium" },
  ],
}
const withLevels = (name) => () =>
  Response.json({ code: 0, data: { categories: [{ type: "chat", models: [{ name, params: { max_tokens: 1000, raccoon_thinking: LEVELS } }] }] } })

test("a request sent as the account's own spelling keeps its thinking level", async () => {
  startVendor({ catalog: withLevels("sn-kimi-k3-1-pro-p") })
  const { sent } = await chatWith(paid(), { model: "sn-kimi-k3-1-pro", messages: [], reasoning_effort: "minimal" })
  expect(sent).toEqual({ model: "sn-kimi-k3-1-pro-p", messages: [], raccoon_thinking_level: "level_1" })
})

test("a request whose output is capped keeps its thinking level", async () => {
  startVendor({ catalog: withLevels("sn-kimi-k3-1-pro-p") })
  const { sent } = await chatWith(paid(), { model: "sn-kimi-k3-1-pro-p", messages: [], reasoning_effort: "minimal", max_tokens: 5000 })
  expect(sent).toEqual({ model: "sn-kimi-k3-1-pro-p", messages: [], raccoon_thinking_level: "level_1", max_tokens: 1000 })
})

test("a request with the gateway's provider prefix is capped too", async () => {
  startVendor()
  const { sent } = await chatWith(paid(), { model: "raccoon/sn-qwen4-max-p", messages: [], max_tokens: 4194304 })
  expect(sent.max_tokens).toBe(100000)
})

// ---- a list read before the account was given the model -------------------------

const ageLists = () => {
  for (const kept of _internal.catalogs.values()) kept.at -= 11 * 60 * 1000
}

test("a list past its time is read again before a model is refused", async () => {
  let models = [{ name: "sn-kimi-k3-1-pro-p" }]
  startVendor({ catalog: () => Response.json({ code: 0, data: { categories: [{ type: "chat", models }] } }) })
  expect((await chatWith(paid(), { model: "sn-new-model", messages: [] })).res.status).toBe(404)
  models = [...models, { name: "sn-new-model-p" }]
  ageLists()
  const { res, sent } = await chatWith(paid(), { model: "sn-new-model", messages: [] })
  expect(res.status).toBe(200)
  expect(sent.model).toBe("sn-new-model-p")
})

test("a model is not refused on an old list that cannot be read again", async () => {
  let broken = false
  startVendor({
    catalog: () =>
      broken
        ? new Response("{}", { status: 500 })
        : Response.json({ code: 0, data: { categories: [{ type: "chat", models: PAID_CATALOG }] } }),
  })
  expect((await chatWith(paid(), { model: "sn-kimi-k3-1-pro", messages: [] })).res.status).toBe(200)
  broken = true
  ageLists()
  const { res, sent } = await chatWith(paid(), { model: "sn-new-model", messages: [] })
  expect(res.status).toBe(200)
  expect(sent.model).toBe("sn-new-model")
})

// ---- the pieces ---------------------------------------------------------------

test("modelFor names what the account's own catalog gives a request", () => {
  const { modelFor } = _internal
  const models = [{ id: "sn-kimi-k3-1-pro-p" }, { id: "sn-qwen4-max-p" }]
  expect(modelFor("sn-kimi-k3-1-pro-p", models)).toBe("sn-kimi-k3-1-pro-p")
  expect(modelFor("sn-kimi-k3-1-pro", models)).toBe("sn-kimi-k3-1-pro-p")
  expect(modelFor("raccoon/sn-kimi-k3-1-pro", models)).toBe("sn-kimi-k3-1-pro-p")
  expect(modelFor("sn-qwen4-max", models)).toBe("sn-qwen4-max-p")
  // the other way: a free account's bare id for a -p one
  expect(modelFor("sn-kimi-k3-1-pro-p", [{ id: "sn-kimi-k3-1-pro" }])).toBe("sn-kimi-k3-1-pro")
  // a doubled suffix is read as the one the account lists
  expect(modelFor("sn-kimi-k3-1-pro-p-p", models)).toBe("sn-kimi-k3-1-pro-p")
  // neither way, another case, nothing
  expect(modelFor("sn-deepseek-v4-1-flash-1214", models)).toBeNull()
  expect(modelFor("SN-KIMI-K3-1-PRO", models)).toBeNull()
  expect(modelFor("", models)).toBeNull()
  expect(modelFor("sn-kimi-k3-1-pro", [])).toBeNull()
})

test("listedModels lists a model once when both kinds are on the host", () => {
  const { listedModels } = _internal
  const models = [
    { id: "sn-kimi-k3-1-pro-p", name: "Kimi", context: 1000, output: 100 },
    { id: "sn-kimi-k3-1-pro", name: "Kimi", context: 1000, output: 50 },
    { id: "raccoon-chat-ml-5-5", name: "Raccoon Chat", context: 10, output: 5 },
  ]
  const mixed = listedModels({ id: "raccoon" }, models, true)
  expect(Object.keys(mixed)).toEqual(["sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  expect(mixed["sn-kimi-k3-1-pro"].id).toBe("sn-kimi-k3-1-pro")
  expect(mixed["sn-kimi-k3-1-pro"].api.id).toBe("sn-kimi-k3-1-pro")
  expect(mixed["sn-kimi-k3-1-pro"].limit.output).toBe(100)
  expect(mixed["sn-kimi-k3-1-pro"].former).toEqual(["sn-kimi-k3-1-pro-p"])
  expect(mixed["raccoon-chat-ml-5-5"].former).toEqual(["raccoon-chat-ml-5-5-p"])
  // one kind alone: the vendor's ids, each saying the other spelling was its
  // model's
  const alone = listedModels({ id: "raccoon" }, models, false)
  expect(Object.keys(alone)).toEqual(["sn-kimi-k3-1-pro-p", "sn-kimi-k3-1-pro", "raccoon-chat-ml-5-5"])
  expect(alone["sn-kimi-k3-1-pro-p"].former).toEqual(["sn-kimi-k3-1-pro"])
  expect(alone["sn-kimi-k3-1-pro"].former).toBeUndefined()
  expect(alone["sn-kimi-k3-1-pro-p"].limit.output).toBe(100)
  expect(listedModels({ id: "raccoon" }, [], true)).toEqual({})
})
test("capOutput caps only what the catalog names as the model's limit", () => {
  const { capOutput, parseCatalog } = _internal
  const [named, guessed] = parseCatalog({
    data: { categories: [{ models: [{ name: "named", params: { max_tokens: 262144 } }, { name: "guessed" }] }] },
  })
  expect(named.output).toBe(262144)
  expect(guessed.output).toBe(64000)
  const body = { max_completion_tokens: 4194304, max_tokens: 4194304 }
  expect(capOutput(body, named)).toBe(true)
  expect(body).toEqual({ max_completion_tokens: 262144, max_tokens: 262144 })
  // a catalog that names no limit is given 64,000 to advertise, and that guess
  // never shortens a request
  const untouched = { max_completion_tokens: 4194304 }
  expect(capOutput(untouched, guessed)).toBe(false)
  expect(untouched).toEqual({ max_completion_tokens: 4194304 })
  expect(capOutput({ max_completion_tokens: 100 }, named)).toBe(false)
  expect(capOutput({ max_completion_tokens: "lots" }, named)).toBe(false)
  expect(capOutput(null, named)).toBe(false)
})

test("a model's context is its verified window, or the catalog's where it has none", () => {
  const { parseCatalog, verifiedContext } = _internal
  const models = parseCatalog({
    data: {
      categories: [
        {
          models: [
            // a paid account's "-p" spelling is the same model
            { name: "sn-kimi-k3-1-pro-p", params: { context_window: 512_000, max_tokens: 100_000 } },
            { name: "sn-qwen4-max", params: { context_window: 512_000 } },
            { name: "sn-deepseek-v4-1-flash-1017", params: { context_window: 512_000 } },
            { name: "sn-sensenova-6-9-flash", params: { context_window: 512_000 } },
            { name: "sn-sensenova-6-8-flash-lite", params: { context_window: 262_144 } },
            { name: "sn-nothing-known", params: {} },
          ],
        },
      ],
    },
  })
  const byId = Object.fromEntries(models.map((m) => [m.id, m]))
  expect(byId["sn-kimi-k3-1-pro-p"].context).toBe(1_048_576)
  expect(byId["sn-qwen4-max"].context).toBe(991_808)
  expect(byId["sn-deepseek-v4-1-flash-1017"].context).toBe(1_048_568)
  // no measured window: the catalog's number stands, and so does the guess
  // for a catalog that names none
  expect(byId["sn-sensenova-6-9-flash"].context).toBe(512_000)
  expect(byId["sn-sensenova-6-8-flash-lite"].context).toBe(262_144)
  expect(byId["sn-nothing-known"].context).toBe(200_000)
  expect(verifiedContext("sn-glm-5-4-p")).toBe(1_000_000)
  expect(verifiedContext("sn-glm-5-4")).toBe(1_000_000)
  expect(verifiedContext("sn-nothing-known")).toBeUndefined()
  expect(verifiedContext(undefined)).toBeUndefined()
})

test("the fallback models are given the verified window too", async () => {
  const hooks = await plugin()
  const config = {}
  await hooks.config(config)
  expect(config.provider.raccoon.models["raccoon-405a1c"].limit.context).toBe(922_000)
  // one with no verified window keeps its own number
  expect(config.provider.raccoon.models["raccoon-chat-ml-5-5"].limit.context).toBe(180_000)
})

test("accountKeyOf names an account without keeping its token", () => {
  const { accountKeyOf } = _internal
  expect(accountKeyOf({ accountId: "Raccoon-pu-1", access: "secret" })).toBe("Raccoon-pu-1")
  expect(accountKeyOf({ uid: "pu-2", access: "secret" })).toBe("pu-2")
  const digest = accountKeyOf({ access: "secret" })
  expect(digest).toMatch(/^[0-9a-f]{16}$/)
  expect(digest).not.toContain("secret")
  expect(accountKeyOf({})).toBe("")
})
