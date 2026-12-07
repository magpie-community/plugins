// The state file is the plugin's memory: ports, shares, tunnels, settings. It
// is written whole and atomically, and the Cloudflare tokens never land in it.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createStore, emptyState, normalizeState, STATE_VERSION } from "../lib/store.mjs"

async function fresh() {
  const dir = await mkdtemp(join(tmpdir(), "cft-store-"))
  const store = createStore(dir)
  await store.load()
  return { dir, store }
}

test("a fresh store writes state and secrets 0600 and keeps them apart", async () => {
  const { dir, store } = await fresh()
  const state = store.get()
  assert.equal(state.version, STATE_VERSION)
  assert.equal(state.settings.launchMode, "ask")
  assert.equal(state.settings.defaultShareMode, "quick")
  assert.equal(state.shares.length, 0)

  store.setApiToken("tok-abcdefghijklmnop")
  store.setTunnelToken("t1", "tunnel-token-abcdefghijklmnop")
  await store.save()

  const stateText = await readFile(join(dir, "state.json"), "utf8")
  assert.ok(!stateText.includes("tok-abcdefghijklmnop"), "the API token must not be in state.json")
  assert.ok(!stateText.includes("tunnel-token"), "a tunnel token must not be in state.json")

  const secretsText = await readFile(join(dir, "secrets.json"), "utf8")
  assert.ok(secretsText.includes("tok-abcdefghijklmnop"))
  assert.equal((await stat(join(dir, "secrets.json"))).mode & 0o777, 0o600)
  assert.equal((await stat(join(dir, "state.json"))).mode & 0o777, 0o600)
})

test("state survives a reload, including tunnel routes and origin settings", async () => {
  const { dir, store } = await fresh()
  store.update((s) => {
    s.shares.push({
      id: "s_1",
      label: "site",
      mode: "custom",
      target: { kind: "http", url: "http://127.0.0.1:8088" },
      custom: { hostname: "demo.example.com", tunnelId: "t_1", dns: "created" }
    })
    s.tunnels.push({
      id: "t_1",
      name: "demo",
      credentialsFile: "/tmp/demo.json",
      routes: [{ id: "r_1", hostname: "demo.example.com", service: "http://127.0.0.1:8088" }],
      originRequest: { connectTimeout: "45s" }
    })
    s.ports.push({ port: 8088, label: "site" })
  })
  await store.save()

  const again = createStore(dir)
  await again.load()
  const s = again.get()
  assert.equal(s.shares[0].custom.hostname, "demo.example.com")
  assert.equal(s.shares[0].custom.dns, "created")
  assert.equal(s.tunnels[0].routes[0].service, "http://127.0.0.1:8088")
  assert.equal(s.tunnels[0].originRequest.connectTimeout, "45s")
  assert.equal(s.ports[0].port, 8088)
})

test("a corrupt state file leaves the store usable with defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cft-broken-"))
  await writeFile(join(dir, "state.json"), "{ not json")
  const store = createStore(dir)
  await store.load()
  assert.equal(store.get().shares.length, 0)
  assert.ok(store.broken())
})

test("unknown or invalid values are replaced, never kept", () => {
  const s = normalizeState({
    settings: { launchMode: "sometimes", defaultShareMode: "weird", autoRestart: "yes", logRetention: 999999 },
    ports: [{ port: 0 }, { port: 70000 }, { port: 8088, label: "ok" }],
    shares: [{ id: "x", mode: "nope", target: { url: 5 } }],
    tunnels: [{ id: 1, name: null }]
  })
  assert.equal(s.settings.launchMode, "ask")
  assert.equal(s.settings.defaultShareMode, "quick")
  assert.equal(s.settings.autoRestart, true)
  assert.equal(s.settings.logRetention, 20000)
  assert.deepEqual(
    s.ports.map((p) => p.port),
    [8088]
  )
  assert.equal(s.shares[0].mode, "quick")
  assert.equal(s.tunnels[0].id, "1")
})

test("reset puts the store back to its empty shape", async () => {
  const { store } = await fresh()
  store.update((s) => s.ports.push({ port: 3000 }))
  store.setApiToken("tok")
  await store.reset()
  assert.deepEqual(store.get().ports, [])
  assert.equal(store.apiToken(), "")
  assert.deepEqual(store.get(), emptyState())
})

test("findShare and findTunnel take an id or a name", async () => {
  const { store } = await fresh()
  store.update((s) => {
    s.shares.push({ id: "s_1", label: "a", target: { url: "http://127.0.0.1:1" } })
    s.tunnels.push({ id: "t_1", name: "demo" })
  })
  assert.equal(store.findShare("s_1").id, "s_1")
  assert.equal(store.findShare("nope"), null)
  assert.equal(store.findTunnel("demo").id, "t_1")
  assert.equal(store.findTunnel("t_1").name, "demo")
})
