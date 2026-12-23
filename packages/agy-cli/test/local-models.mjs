import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import { createBridgeKit, tick } from "./testkit.mjs"

const neon = ["low", "high"].map(effort => ({ id: `gemini-4-neon-${effort}`, name: `Gemini Neon (${effort})`, effort }))
const claude = ["low", "high"].map(effort => ({ id: `claude-sonnet-5-5-${effort}`, name: `Claude Sonnet 5.5 (${effort})`, effort }))
const entry = (list = neon, offered = list) => ({ at: 1, list, offered: offered.map(({ id, name }) => ({ id, name })) })
const fellBack = Symbol.for("magpie.fellBack")

async function withKit(fn, options = {}) {
  const kit = await createBridgeKit(options)
  try { await fn(kit) } finally { await kit.dispose() }
}

function save(kit, byAgy) {
  const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, byAgy }))
  return file
}

function processes(kit) {
  return [kit.modelsSpawns, kit.acpSpawns, kit.otherSpawns, kit.helpSpawns, kit.topHelpSpawns, kit.spawnSyncs, kit.execFiles].map(a => a.length)
}

test("local models recompute metadata from the saved catalog without running agy", async () => {
  for (const missing of [false, true]) await withKit(async kit => {
    const file = save(kit, { [kit.agyPath]: entry([...neon, ...claude]) })
    const before = fs.readFileSync(file, "utf8")
    if (missing) fs.unlinkSync(kit.agyPath)
    const spawned = processes(kit)
    const models = await kit.models({ local: true, refresh: true })
    assert.equal(models["gemini-4-neon"]?.limit.context, 1048576)
    assert.ok(models["claude-sonnet-5-5"], "the account's saved ACP offer is preserved")
    assert.equal(models[fellBack], undefined)
    assert.deepEqual(processes(kit), spawned)
    assert.equal(kit.plugin.provider.warming(), null)
    assert.equal(fs.readFileSync(file, "utf8"), before)
    assert.equal(kit.plugin.provider.localModels, true)
  })
})

test("local models keep the host list when no valid catalog is saved", async () => {
  for (const invalid of [undefined, "{", "{}", JSON.stringify({ byAgy: {} }), "empty", "bad row"]) {
    await withKit(async kit => {
      const file = save(kit, { [kit.agyPath]: entry(invalid === "empty" ? [] : [{ id: "bad id", name: "bad" }]) })
      if (invalid === undefined) fs.unlinkSync(file)
      else if (!["empty", "bad row"].includes(invalid)) fs.writeFileSync(file, invalid)
      const spawned = processes(kit)
      const models = await kit.models({ local: true, refresh: true })
      await tick()
      assert.equal(models[fellBack], true, String(invalid))
      assert.deepEqual(Object.keys(models), [])
      assert.deepEqual(processes(kit), spawned)
      assert.equal(kit.plugin.provider.warming(), null)
    })
  }
})

test("local models read only the named account's saved offer", async () => {
  await withKit(async kit => {
    save(kit, {
      [kit.agyPath]: entry([...neon, ...claude]),
      [`${kit.agyPath}#accounta1`]: entry([...neon, ...claude], neon),
      [`${kit.agyPath}#accountb2`]: entry([...neon, ...claude]),
    })
    const spawned = processes(kit)
    for (const [id, hasClaude] of [["accounta1", false], ["accountb2", true], ["accounta1", false]]) {
      const models = await kit.models({ local: true, auth: async () => ({ type: "oauth", metadata: { agyHome: id } }) })
      assert.equal(models["gemini-4-neon"]?.limit.context, 1048576)
      assert.equal(Boolean(models["claude-sonnet-5-5"]), hasClaude)
    }
    const missing = await kit.models({ local: true, auth: { metadata: { agyHome: "missing1" } } })
    assert.equal(missing[fellBack], true)
    assert.deepEqual(Object.keys(missing), [])
    assert.deepEqual(processes(kit), spawned)
  })
})

test("local models do not read the keyring or copy a native account's sign-in", async () => {
  await withKit(async kit => {
    save(kit, { [kit.agyPath]: entry() })
    // The fixture's loader has finished; only the local hook is measured.
    await tick()
    const spawned = processes(kit)
    const models = await kit.models({ local: true, auth: { type: "oauth", metadata: { email: "one@example.com" } } })
    assert.equal(models["gemini-4-neon"]?.limit.context, 1048576)
    assert.deepEqual(processes(kit), spawned)
    assert.equal(fs.existsSync(path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts")), false)
    const other = await kit.models({ local: true, auth: { type: "oauth", metadata: { email: "two@example.com" } } })
    assert.equal(other[fellBack], true, "an ambiguous native account must keep its own host list")
  }, { platform: "darwin", storedSignIn: "missing" })
})

test("local models use a native account's kept catalog without changing its sign-in", async () => {
  await withKit(async kit => {
    const email = "kept@example.com"
    const id = "own" + createHash("sha256").update(email).digest("hex").slice(0, 24)
    const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "accounts", id, ".gemini", "antigravity-cli", "antigravity-oauth-token")
    const token = JSON.stringify({ id_token_email: email, token: { access_token: "test", refresh_token: "test" } })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, token)
    save(kit, { [kit.agyPath]: entry(claude), [`${kit.agyPath}#${id}`]: entry(neon) })
    const spawned = processes(kit)
    const models = await kit.models({ local: true, auth: { metadata: { email } } })
    assert.equal(models["gemini-4-neon"]?.limit.context, 1048576)
    assert.equal(models["claude-sonnet-5-5"], undefined)
    assert.equal(fs.readFileSync(file, "utf8"), token)
    assert.deepEqual(processes(kit), spawned)
  })
})

test("local models keep a failed auth read or an invalid account home isolated", async () => {
  await withKit(async kit => {
    save(kit, { [kit.agyPath]: entry() })
    for (const auth of [async () => { throw new Error("unreadable") }, { metadata: { agyHome: "../outside" } }]) {
      const models = await kit.models({ local: true, auth })
      assert.equal(models[fellBack], true)
      assert.deepEqual(Object.keys(models), [])
    }
  })
})

test("local models preserve an explicit auto-compact opt-out", async () => {
  await withKit(async kit => {
    save(kit, { [kit.agyPath]: entry() })
    const models = await kit.models({ local: true })
    assert.equal(models["gemini-4-neon"]?.limit.context, 524288)
  }, { env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "" } })
})

test("local models do not reuse the shared catalog for a known different native account", async () => {
  const stored = "go-keyring-base64:" + Buffer.from(JSON.stringify({ id_token_email: "held@example.com", token: { access_token: "test", refresh_token: "test" } })).toString("base64")
  await withKit(async kit => {
    save(kit, { [kit.agyPath]: entry() })
    await kit.models({ auth: { metadata: { email: "held@example.com" } } })
    await tick()
    const spawned = processes(kit)
    // Even an expired identity read must not trigger another keyring read.
    kit.clock.advance(60_000)
    const models = await kit.models({ local: true, auth: { metadata: { email: "other@example.com" } } })
    await tick()
    assert.equal(models[fellBack], true)
    assert.deepEqual(Object.keys(models), [])
    assert.deepEqual(processes(kit), spawned)
  }, { platform: "darwin", storedSignIn: stored })
})

test("local models keep the host list while agy hasn't said what the account is offered", async () => {
  await withKit(async kit => {
    const { offered: _, ...unasked } = entry([...neon, ...claude])
    save(kit, { [kit.agyPath]: unasked })
    const spawned = processes(kit)
    const models = await kit.models({ local: true })
    assert.equal(models[fellBack], true, `listed as the account's whole list: ${Object.keys(models)}`)
    assert.deepEqual(processes(kit), spawned)
  })
})
