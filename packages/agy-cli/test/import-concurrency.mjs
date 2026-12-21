import { test } from "node:test"
import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import fs from "node:fs"
import { tokenFile } from "../account.mjs"
import { createBridgeKit, sleep, tick } from "./testkit.mjs"

const record = (id, token = id) => JSON.stringify({ type: "oauth", accountId: id + "@example.com", refresh: "1//" + token })

// Magpie selects the proxy from the request's async context at child spawn.
// Hold each probe separately so a second request must make progress on its own.
async function fixture(t, env) {
  const proxy = new AsyncLocalStorage()
  const probes = []
  const kit = await createBridgeKit({
    env,
    onSignIn(child, opts) {
      if (child.args.includes("--login")) {
        setImmediate(() => child.stdout.emit("data", "https://accounts.google.com/test"))
        return
      }
      const { id_token_email } = JSON.parse(fs.readFileSync(tokenFile(opts.env.HOME)))
      probes.push({ email: id_token_email, proxy: proxy.getStore(), child })
      opts.signal?.addEventListener("abort", () => child.kill(), { once: true })
    },
  })
  const pending = []
  const send = (route, files) => {
    const controller = new AbortController()
    const result = proxy.run(route, () => kit.plugin.auth.import(files, { signal: controller.signal }))
    pending.push({ controller, result })
    return { result, controller }
  }
  const wait = async n => {
    // agy may warm its catalog asynchronously before a worker is free.
    const deadline = Date.now() + 10_000
    while (probes.length < n && Date.now() < deadline) await sleep(5)
    assert.equal(probes.length, n)
  }
  function complete(i) {
    const { child } = probes[i]
    child.stdout.emit("data", "gemini-test-medium  Gemini Test (Medium)\n")
    child.finish(0)
  }
  t.after(async () => {
    for (const p of pending) p.controller.abort()
    await Promise.allSettled(pending.map(p => p.result))
    await kit.dispose()
  })
  return { probes, send, wait, complete, login: kit.plugin.auth.methods[1].authorize }
}

test("concurrent file requests share four probes while keeping each proxy and input order", async t => {
  const { send, wait, probes, complete } = await fixture(t)
  const a = send("@east", [record("a"), record("b")])
  await wait(2)
  const b = send("@west", [record("c"), record("d")])
  await wait(4)
  const queued = send("@canceled", [record("canceled")])
  const c = send("direct", [record("e")])
  await tick()
  queued.controller.abort()
  await assert.rejects(queued.result, error => error === queued.controller.signal.reason)
  assert.deepEqual(probes.map(p => [p.email, p.proxy]).sort(), [
    ["a@example.com", "@east"], ["b@example.com", "@east"],
    ["c@example.com", "@west"], ["d@example.com", "@west"],
  ])
  complete(3)
  complete(2)
  assert.deepEqual((await b.result).map(r => r.metadata.email), ["c@example.com", "d@example.com"])
  await wait(5)
  assert.equal(probes[4].proxy, "direct")
  assert.equal(probes[4].email, "e@example.com")
  a.controller.abort()
  await assert.rejects(a.result, error => error === a.controller.signal.reason)
  complete(4)
  assert.equal((await c.result)[0].metadata.email, "e@example.com")
})

test("a duplicate email or refresh waits for verification while an unrelated login can start", async t => {
  const { send, wait, probes, complete } = await fixture(t)
  const first = send("@first", [record("a")])
  await wait(1)
  const same = send("@same", [record("A", "other")])
  const shared = send("@shared", [record("b", "a")])
  const other = send("@other", [record("c")])
  await wait(2)
  assert.equal(probes[1].proxy, "@other")
  complete(1)
  await other.result
  assert.equal(probes.length, 2)
  first.controller.abort()
  await assert.rejects(first.result, error => error === first.controller.signal.reason)
  await wait(4)
  assert.deepEqual(probes.slice(2).map(p => p.proxy).sort(), ["@same", "@shared"])
  complete(2)
  complete(3)
  for (const request of [same, shared]) assert.equal((await request.result)[0].type, "success")
})

test("canceling a blocked duplicate leaves the original and its next waiter intact", async t => {
  const { send, wait, probes, complete } = await fixture(t)
  const owner = send("@first", [record("a")])
  await wait(1)
  const canceled = send("@second", [record("A", "new")])
  const waiting = send("@third", [record("a", "other")])
  canceled.controller.abort()
  await assert.rejects(canceled.result, error => error === canceled.controller.signal.reason)
  complete(0)
  const [saved] = await owner.result
  const [reused] = await waiting.result
  assert.equal(saved.type, "success")
  assert.equal(reused.key, saved.key)
  assert.equal(probes.length, 1)
})

test("separate environment limits bound file verification and Google links", async t => {
  const { send, wait, probes, complete, login } = await fixture(t, {
    AGY_CLI_IMPORT_CONCURRENCY: "2", AGY_CLI_OAUTH_CONCURRENCY: "1",
  })
  const batch = send("@one", [record("a"), record("b"), record("c")])
  await wait(2)
  const first = await login()
  assert.equal(first.method, "code")
  const second = await login()
  first.cancel()
  second.cancel?.()
  assert.equal(second.type, "failed")
  assert.equal(probes.length, 2)
  complete(0)
  await wait(3)
  complete(1)
  complete(2)
  assert.equal((await batch.result).length, 3)
})
