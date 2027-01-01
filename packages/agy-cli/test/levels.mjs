// One model for each of agy's models, however agy lists its thinking levels
// (GoldenLoaf12h on X: "Gemini Helium" and "Gemini Helium (High)", (XHigh),
// (Medium), (Low) as five models). agy is testkit.mjs's fake.
//
// Run: bun test ./levels.mjs (or bun test in the package)

import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { baseBody, createBridgeKit, modelsOutput, readSse, sleep, tick } from "./testkit.mjs"

const HELIUM = ["gemini-helium", "Gemini Helium"]
const LEVELS = [
  ["gemini-helium-high", "Gemini Helium (High)"], ["gemini-helium-xhigh", "Gemini Helium (XHigh)"],
  ["gemini-helium-medium", "Gemini Helium (Medium)"], ["gemini-helium-low", "Gemini Helium (Low)"],
]
const NEON = [["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-neon-low", "Gemini 4 Neon (Low)"]]
const ALL = ["low", "medium", "high", "xhigh"]
const formerOf = (id, levels) => levels.map(level => `${id}-${level}`)
const plainly = value => JSON.parse(JSON.stringify(value))

async function withKit(options, fn) {
  const kit = await createBridgeKit(options)
  kit.defaultPrompt = async (agent) => {
    await agent.text("ok")
    return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 1 } }
  }
  try { return await fn(kit) } finally { await kit.dispose() }
}

async function settled(kit) {
  await kit.plugin.provider.warming?.()
  for (let i = 0; i < 1000 && kit.children.size; i++) await sleep(10)
  await tick()
  await tick()
}

// the models agy listed, and what the account's session offers, asked as a
// user's refresh asks
async function listed(kit, { refresh = true } = {}) {
  if (refresh) await kit.refresh()
  else await kit.models()
  await settled(kit)
  return kit.models()
}

const of = (models, prefix) => Object.keys(models).filter(id => id.startsWith(prefix)).sort()

// the model a request ran, as set on its session: "" when none was set
async function ran(kit, model, { effort, ...body } = {}) {
  const from = kit.setModels.length
  const answer = await readSse(await kit.request(baseBody({ model: `agy-cli/${model}`, tools: [], messages: [{ role: "user", content: `hi ${model} ${effort ?? ""} ${JSON.stringify(body)}` }], ...body }),
    effort ? { headers: { "X-Magpie-Effort": effort } } : {}))
  assert.equal(answer.error, null, JSON.stringify(answer.error))
  return kit.setModels.slice(from).at(-1) ?? ""
}

const CASES = [
  { name: "agy models lists the plain id and the levels, as the session does", rows: [HELIUM, ...LEVELS], offered: [HELIUM, ...LEVELS] },
  { name: "agy models lists the plain id and the levels, the session names the family", rows: [...LEVELS, HELIUM], offered: [HELIUM] },
  { name: "agy models lists the plain id and the levels, no session has said yet", rows: [HELIUM, ...LEVELS], offered: null },
  { name: "agy models lists the plain id, the session offers the levels too", rows: [HELIUM], offered: [HELIUM, ...LEVELS] },
  { name: "only the session has the model, by the plain id and the levels", rows: [], offered: [...LEVELS, HELIUM] },
  { name: "only the session has the model, by its levels", rows: [], offered: LEVELS, unnamed: "gemini-helium-high" },
  { name: "agy models lists one level, the session offers more", rows: LEVELS.slice(0, 1), offered: LEVELS, unnamed: "gemini-helium-high" },
  { name: "agy models lists some levels, the session offers more", rows: LEVELS.slice(2), offered: LEVELS, unnamed: "gemini-helium-medium" },
]

for (const { name, rows, offered, unnamed = "gemini-helium" } of CASES) {
  test(`listed once, its levels as variants, each level run: ${name}`, async () => {
    const others = [...NEON]
    await withKit({ modelsBehavior: { stdout: modelsOutput([...others, ...rows]) }, ...(offered ? { offeredModels: [...others, ...offered] } : {}) }, async (kit) => {
      const models = await listed(kit, { refresh: Boolean(offered) })
      assert.deepEqual(of(models, "gemini-helium"), ["gemini-helium"])
      assert.deepEqual(of(models, "gemini-4-neon"), ["gemini-4-neon"])
      const helium = plainly(models["gemini-helium"])
      const neon = plainly(models["gemini-4-neon"])
      assert.equal(helium.name, "Gemini Helium")
      assert.deepEqual(Object.keys(helium.variants), ALL)
      assert.deepEqual(helium.former, formerOf("gemini-helium", ALL))
      assert.deepEqual(neon.former, formerOf("gemini-4-neon", ["low", "high"]))
      // the window, and what it takes, as before and as Neon's
      assert.deepEqual(helium.limit, { context: 1048576, output: 65536 })
      assert.deepEqual(helium.capabilities, neon.capabilities)
      assert.equal(helium.reasoning, true)

      assert.equal(await ran(kit, "gemini-helium"), unnamed)
      assert.equal(await ran(kit, "gemini-helium", { effort: "low" }), "gemini-helium-low")
      assert.equal(await ran(kit, "gemini-helium", { reasoning_effort: "xhigh" }), "gemini-helium-xhigh")
      assert.equal(await ran(kit, "gemini-helium", { effort: "max" }), "gemini-helium-xhigh", "the closest level")
      // a pick from before, by a level's own id
      assert.equal(await ran(kit, "gemini-helium-medium"), "gemini-helium-medium")
      assert.equal(await ran(kit, "gemini-helium-high", { effort: "low" }), "gemini-helium-high")
    })
  })
}

test("a request that names no level stays on the plain id agy lists: no thinking budget, no thinking turned off moves it", async () => {
  await withKit({ modelsBehavior: { stdout: modelsOutput([HELIUM, ...LEVELS]) }, offeredModels: [HELIUM, ...LEVELS] }, async (kit) => {
    await listed(kit)
    assert.equal(await ran(kit, "gemini-helium", { max_tokens: 40000, thinking: { type: "enabled", budget_tokens: 30000 } }), "gemini-helium")
    assert.equal(await ran(kit, "gemini-helium", { thinking: { type: "disabled" } }), "gemini-helium")
    assert.equal(await ran(kit, "gemini-helium[1m]"), "gemini-helium")
    // a level agy doesn't have, in the id: the closest
    assert.equal(await ran(kit, "gemini-helium-minimal"), "gemini-helium-low")
  })
})

test("a session with a model option runs the level a request names, and the plain id when it names none", async () => {
  const offered = [...NEON, HELIUM, ...LEVELS]
  const ids = offered.map(([id]) => id)
  const sessionConfig = [{ id: "model", name: "Model", category: "model", type: "select", currentValue: ids[0], options: offered.map(([value, name]) => ({ value, name })) }]
  await withKit({ modelsBehavior: { stdout: modelsOutput(offered) }, offeredModels: offered, sessionConfig }, async (kit) => {
    await listed(kit)
    assert.equal(await ran(kit, "gemini-helium", { effort: "high" }), "gemini-helium-high")
    kit.setConfigs.length = 0
    assert.equal(await ran(kit, "gemini-helium"), "", "the option selects the plain id")
    assert.deepEqual(plainly(kit.setConfigs), [{ configId: "model", value: "gemini-helium" }])
  })
})

test("listed once from the saved catalog too, whose offered rows have no level of their own", async () => {
  const row = ([id, name]) => ({ id, name })
  await withKit({}, async (kit) => {
    const file = path.join(kit.env.XDG_STATE_HOME, "agy-bridge", "models.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ version: 1, byAgy: { [kit.agyPath]: { at: 1, list: [row(HELIUM)], offered: [HELIUM, ...LEVELS].map(row) } } }))
    const models = await kit.models({ local: true, refresh: true })
    assert.deepEqual(of(models, "gemini-helium"), ["gemini-helium"])
    assert.deepEqual(plainly(models["gemini-helium"].former), formerOf("gemini-helium", ALL))
  })
})

test("one level beside the plain id is its variant when its name says it is a level; a level listed alone stays as it is", async () => {
  const rows = [
    ...NEON,
    ["gemini-one", "Gemini One"], ["gemini-one-high", "Gemini One (High)"],
    ["gemini-two", "Gemini Two"], ["gemini-two-max", "Gemini Two Max"],
    ["gemini-lone-medium", "Gemini Lone (Medium)"],
  ]
  await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async (kit) => {
    const models = await listed(kit)
    assert.deepEqual(of(models, "gemini-one"), ["gemini-one"])
    assert.deepEqual(plainly(models["gemini-one"].former), ["gemini-one-high"])
    assert.deepEqual(of(models, "gemini-two"), ["gemini-two", "gemini-two-max"])
    assert.deepEqual(of(models, "gemini-lone"), ["gemini-lone-medium"])
    assert.equal(models["gemini-two"].former, undefined)
    assert.equal(await ran(kit, "gemini-one"), "gemini-one")
    assert.equal(await ran(kit, "gemini-one", { effort: "low" }), "gemini-one-high")
    assert.equal(await ran(kit, "gemini-two", { effort: "max" }), "gemini-two")
  })
})

test("GPT-OSS, which agy lists at medium, is one model by its bare name", async () => {
  const medium = ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"]
  for (const [offered, unnamed] of [[[medium], "gpt-oss-120b-medium"], [[medium, ["gpt-oss-120b", "GPT-OSS 120B"]], "gpt-oss-120b-medium"]]) {
    await withKit({ modelsBehavior: { stdout: modelsOutput([...NEON, medium]) }, offeredModels: [...NEON, ...offered] }, async (kit) => {
      const models = await listed(kit)
      assert.deepEqual(of(models, "gpt-oss"), ["gpt-oss-120b"])
      assert.equal(models["gpt-oss-120b"].name, "GPT-OSS 120B")
      assert.deepEqual(plainly(models["gpt-oss-120b"].former), ["gpt-oss-120b-medium"])
      assert.deepEqual(plainly(models["gpt-oss-120b"].limit), { context: 131072, output: 32768 })
      assert.equal(await ran(kit, "gpt-oss-120b"), unnamed)
      assert.equal(await ran(kit, "gpt-oss-120b-medium"), "gpt-oss-120b-medium")
    })
  }
})

test("a name that says another level than the id stays as agy lists it, and Orchestrator stays its own model", async () => {
  const odd = [["gemini-odd", "Gemini Odd"], ["gemini-odd-low", "Gemini Odd (Medium)"], ["gemini-odd-high", "Gemini Odd (High)"]]
  const said = [["gemini-said", "Gemini Said (High)"], ["gemini-said-low", "Gemini Said (Low)"], ["gemini-said-high", "Gemini Said (High)"]]
  const orchestrator = [["gemini-4-orchestrator-carbon", "Orchestrator Carbon"], ["gemini-4-orchestrator-argon", "Orchestrator Argon"]]
  const rows = [...NEON, HELIUM, ...LEVELS, ...odd, ...said, ...orchestrator]
  await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async (kit) => {
    const models = await listed(kit)
    for (const [id, name] of [...odd, ...said, ...orchestrator]) {
      assert.equal(models[id]?.name, name)
      assert.equal(models[id].former, undefined, id)
    }
    assert.equal(await ran(kit, "gemini-odd", { effort: "high" }), "gemini-odd")
  })
})

test("a level only the session offers, named as another level, doesn't take apart the ones agy lists", async () => {
  const extra = ["gemini-4-neon-medium", "Gemini 4 Neon (XHigh)"]
  await withKit({ modelsBehavior: { stdout: modelsOutput(NEON) }, offeredModels: [...NEON, extra] }, async (kit) => {
    const models = await listed(kit)
    assert.deepEqual(of(models, "gemini-4-neon"), ["gemini-4-neon", "gemini-4-neon-medium"])
    assert.deepEqual(plainly(models["gemini-4-neon"].former), formerOf("gemini-4-neon", ["low", "high"]))
  })
})

test("the model that stands in for one no account has is the one it was", async () => {
  const rows = [HELIUM, ...LEVELS, ...NEON]
  await withKit({ modelsBehavior: { stdout: modelsOutput(rows) }, offeredModels: rows }, async (kit) => {
    await listed(kit)
    assert.equal(await ran(kit, "gemini-2.5-pro"), "gemini-4-neon-high")
  })
})
