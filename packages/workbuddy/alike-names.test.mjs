// Models the config names alike are told apart by their ids, whatever the
// config's order (plugins#1881, magpie#8645). www.workbuddy.ai names both
// deepseek-v4.1-flash and deepseek-v4.1-flash-sg "Deepseek-V4.1-Flash"
// (testdata/config-561.json); with the -sg model listed first, 0.2.50 gave
// it the bare name and the plain model "Deepseek-V4.1-Flash
// (deepseek-v4.1-flash)".
import { afterEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { _internal } from "./index.mjs"

const real = globalThis.fetch
afterEach(() => (globalThis.fetch = real))

const configs = JSON.parse(readFileSync(new URL("./testdata/config-561.json", import.meta.url), "utf8"))

async function names(cfg) {
  globalThis.fetch = async () => new Response(JSON.stringify(cfg))
  const out = await _internal.liveModels(_internal.SITES["workbuddy-ai"], { access: "a", uid: "u" })
  return Object.fromEntries(out.map((m) => [m.id, m.name]))
}

// cfg is www.workbuddy.ai's config with its models and the cli agent's
// list in the order ids gives
function ordered(ids, rename = {}) {
  const cfg = structuredClone(configs["workbuddy-ai"])
  const byId = new Map(cfg.data.models.map((d) => [d.id, d]))
  for (const [id, name] of Object.entries(rename)) {
    if (!byId.has(id)) byId.set(id, { ...structuredClone(byId.get("glm-5.3-flash")), id })
    byId.get(id).name = name
  }
  cfg.data.models = ids.map((id) => byId.get(id))
  for (const a of cfg.data.agents) if (a.name === "cli") a.models = [...ids]
  return cfg
}

test("the config's own order: the plain model keeps the name, the -sg one is (SG)", async () => {
  const n = await names(configs["workbuddy-ai"])
  expect(n["deepseek-v4.1-flash"]).toBe("Deepseek-V4.1-Flash")
  expect(n["deepseek-v4.1-flash-sg"]).toBe("Deepseek-V4.1-Flash (SG)")
})

test("the -sg model listed first: the plain model still keeps the name, the -sg one is (SG)", async () => {
  const n = await names(ordered(["deepseek-v4.1-flash-sg", "deepseek-v4.1-flash", "glm-5.3-flash"]))
  expect(n["deepseek-v4.1-flash"]).toBe("Deepseek-V4.1-Flash")
  expect(n["deepseek-v4.1-flash-sg"]).toBe("Deepseek-V4.1-Flash (SG)")
  expect(n["glm-5.3-flash"]).toBe("GLM-5.3-Flash")
})

test("three alike, the plain one last: each variant is named by the rest of its id", async () => {
  const n = await names(
    ordered(["deepseek-v4.1-flash-sg", "deepseek-v4.1-flash-us", "deepseek-v4.1-flash"], { "deepseek-v4.1-flash-us": "Deepseek-V4.1-Flash" }),
  )
  expect(n["deepseek-v4.1-flash"]).toBe("Deepseek-V4.1-Flash")
  expect(n["deepseek-v4.1-flash-sg"]).toBe("Deepseek-V4.1-Flash (SG)")
  expect(n["deepseek-v4.1-flash-us"]).toBe("Deepseek-V4.1-Flash (US)")
})

test("no id a prefix of the others: the first keeps the name, the rest show their whole id", async () => {
  const n = await names(ordered(["deepseek-v4.1-flash-sg", "glm-5.3-flash"], { "glm-5.3-flash": "Deepseek-V4.1-Flash" }))
  expect(n["deepseek-v4.1-flash-sg"]).toBe("Deepseek-V4.1-Flash")
  expect(n["glm-5.3-flash"]).toBe("Deepseek-V4.1-Flash (glm-5.3-flash)")
})
