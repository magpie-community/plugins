import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { makePlugin } from "../provider.mjs"

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

function account(accountID, orgID = "same-team", key = accountID) {
  return {
    type: "oauth", access: "access-" + key, refresh: "refresh-" + key, expires: Date.now() + 3600000,
    metadata: { accountID, orgID, email: "test@example.invalid", orgName: "Team" },
  }
}

function row(id, price = 0) {
  return {
    id, type: "chat", limit: { context: 8192, output: 1024 },
    cost: { text: { input: { price }, output: { price } } },
    api: { "chat-completions": { base_url: "https://opencode.ai/inference/go/openai/v1" } },
  }
}

function fixture() {
  const plugin = makePlugin("go", { magpie: {} })
  const catalogs = []
  const configs = []
  globalThis.fetch = async (url) => {
    if (url.endsWith("/models")) return catalogs.shift()
    if (url.endsWith("/config")) return Response.json(configs.shift())
    if (url.endsWith("/usage")) return Response.json({ usage: { weekly: { percent: 100, status: "rate-limited" } } })
    return Response.json([])
  }
  return {
    discover(auth, rows, config = {}) {
      catalogs.push(rows)
      configs.push(config)
      return plugin.provider.models({ models: {} }, { auth })
    },
    async exclusions(auth, provider) {
      const usage = await plugin.auth.usage(async () => auth, provider)
      assert.equal(usage.windows[0].used, 100)
      return usage.windows[0].notModels ?? []
    },
  }
}
const list = (...rows) => Response.json({ data: rows })

test("Go uses the account's current host list, including an empty list, unless discovery fell back", async () => {
  const { discover, exclusions } = fixture()
  const a = account("a")
  await discover(a, list(row("previous")))
  const models = { promo: { free: true }, regular: {}, paid: { free: false } }
  assert.deepEqual(await exclusions(a, { models }), ["promo"])
  assert.deepEqual(await exclusions(a, { models: {} }), [])
  assert.deepEqual(await exclusions(a, { models, fellBack: true }), ["previous"])
})

test("Go keeps separate free models for each workspace and member across token rotation", async () => {
  const { discover, exclusions } = fixture()
  const a = account("a"), b = account("b"), other = account("a", "other")
  await discover(a, list(row("promo")))
  await discover(b, list(row("promo", 1)))
  await discover(other, list(row("other-promo")))
  assert.deepEqual(await exclusions(account("a", "same-team", "renewed")), ["promo"])
  assert.deepEqual(await exclusions(b), [])
  assert.deepEqual(await exclusions(other), ["other-promo"])
})

test("Go never pools unidentified accounts in a workspace and bounds the fallback cache", async () => {
  const { discover, exclusions } = fixture()
  const a = account(undefined, "team", "a"), b = account(undefined, "team", "b")
  const initial = await exclusions(a)
  await discover(a, list(row("private-promo")))
  assert.deepEqual(await exclusions(b), initial)
  assert.deepEqual(await exclusions(a), ["private-promo"])
  await discover({ ...a, uid: "member-a" }, list(row("uid-promo")))
  assert.deepEqual(await exclusions({ ...b, uid: "member-b" }), initial)
  assert.deepEqual(await exclusions({ ...b, uid: "member-a" }), ["uid-promo"])
  for (let i = 0; i < 32; i++) await discover(account(String(i)), list(row("other")))
  assert.deepEqual(await exclusions(a), initial)
})

test("a late Go listing cannot restore an exemption after a model starts charging", async () => {
  const { discover, exclusions } = fixture()
  const a = account("a")
  let release
  const pending = new Promise((resolve) => { release = resolve })
  const older = discover(a, pending)
  const newest = await discover(a, list(row("promo", 1)))
  release(list(row("promo")))
  const last = await older
  assert.deepEqual(last, newest)
  assert.deepEqual(await exclusions(a, { models: last }), [])
  await assert.rejects(discover(a, new Response(null, { status: 503 })), /503/)
  assert.deepEqual(await exclusions(a), [])
})

test("a late host refresh returns the latest successful list even when the workspace disabled every model", async () => {
  const { discover } = fixture()
  const a = account("a")
  let release
  const older = discover(a, new Promise((resolve) => { release = resolve }))
  const empty = await discover(a, list(row("promo")), { providers: { "opencode-go": { disabled: true } } })
  assert.deepEqual(Object.keys(empty), [])
  await assert.rejects(discover(a, new Response(null, { status: 503 })), /503/)
  release(list(row("promo")))
  assert.deepEqual(await older, empty)
  assert.deepEqual(Object.keys(await discover(a, list(row("next")))), ["next"])
})

test("overlapping host reads never substitute models across members, workspaces or rotated credentials", async () => {
  const { discover } = fixture()
  for (const other of [account("b", "same-team", "a"), account("a", "other"), account("a", "same-team", "new")]) {
    let release
    const older = discover(account("a"), new Promise((resolve) => { release = resolve }))
    assert.deepEqual(Object.keys(await discover(other, list(row("private")))), ["private"])
    release(list(row("original")))
    assert.deepEqual(Object.keys(await older), ["original"])
  }
})

test("a failed newer discovery does not discard a successful pricing update", async () => {
  const { discover, exclusions } = fixture()
  const a = account("a")
  await discover(a, list(row("promo")))
  let release
  const older = discover(a, new Promise((resolve) => { release = resolve }))
  await assert.rejects(discover(a, new Response(null, { status: 503 })), /503/)
  release(list(row("promo", 1)))
  await older
  assert.deepEqual(await exclusions(a, { fellBack: true }), [])
})
