import { expect, test } from "bun:test"
import { agent, connect } from "./openfish.agent.js"

const gateway = {
  url: "http://127.0.0.1:3425",
  v1: "http://127.0.0.1:3425/v1",
  key: "magpie-openfish",
}
const visionModel = {
  id: "deepseek/deepseek-flash",
  name: "DeepSeek Flash",
  context: 1000000,
  output: 65536,
  images: true,
  efforts: ["low", "high"],
}

test("declares OpenFish's data folder, JSON config, model path and merge boundary", () => {
  expect(agent).toMatchObject({
    id: "openfish",
    name: "OpenFish",
    dir: "~/.openfish",
    config: "~/.openfish/config.json",
    format: "json",
    model: "provider.model",
    prefix: "",
    merge: ["provider.keys"],
  })
  // OpenFish is a desktop app / checkout with no global CLI command.
  expect(agent.bin).toBeUndefined()
  expect(agent.notice).toContain("restart OpenFish")
  expect(agent.notice).toContain("重启 OpenFish")
})

test("shows OpenFish's own icon from the package", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(agent.icon).toBe("https://raw.githubusercontent.com/Eas00000n/OpenFish/main/design/logo/whale/tile.svg")
  expect(pkg.magpie.icon).toBe(agent.icon)
  expect(pkg.magpie.agent).toBe("./openfish.agent.js")
  expect(pkg.files).toContain("openfish.agent.js")
  expect(pkg.files).toContain("README.md")
  expect(pkg).not.toHaveProperty("main")
  expect(pkg).not.toHaveProperty("dependencies")
})

test("points OpenFish's custom provider at magpie with its own key", () => {
  expect(connect({ gateway, model: visionModel, models: [visionModel] })).toEqual({
    "provider.id": "custom",
    "provider.baseUrl": "http://127.0.0.1:3425/v1",
    "provider.apiKey": "magpie-openfish",
    "provider.utilityModel": "deepseek/deepseek-flash",
    "provider.vision": true,
    "provider.activeProfile": null,
    "provider.utilityProfile": null,
    "provider.headers": null,
    "provider.keys": { "custom@127.0.0.1:3425": "magpie-openfish" },
  })
})

test("writes the model itself, not connect's keys, so magpie owns provider.model", () => {
  expect(connect({ gateway, model: visionModel })).not.toHaveProperty("provider.model")
})

test("updates utilityModel and vision when the model changes", () => {
  const a = connect({ gateway, model: visionModel })
  expect(a["provider.utilityModel"]).toBe("deepseek/deepseek-flash")
  expect(a["provider.vision"]).toBe(true)

  const b = connect({ gateway, model: { id: "anthropic/claude-sonnet-5-5", images: false } })
  expect(b["provider.utilityModel"]).toBe("anthropic/claude-sonnet-5-5")
  expect(b["provider.vision"]).toBe(false)

  const unknown = connect({ gateway, model: { id: "group/router", images: undefined } })
  expect(unknown["provider.utilityModel"]).toBe("group/router")
  expect(unknown).not.toHaveProperty("provider.vision")
})

test("derives vision from model modalities when that is all a model carries", () => {
  expect(connect({ gateway, model: { id: "a" } })).not.toHaveProperty("provider.vision")
  for (const model of [
    { id: "m1", modalities: ["text", "image"] },
    { id: "m2", modalities: { input: ["text", "image"] } },
    { id: "m3", input_modalities: ["text", "image"] },
    { id: "m4", input: ["text", "image"] },
  ]) {
    expect(connect({ gateway, model })["provider.vision"]).toBe(true)
  }
  expect(connect({ gateway, model: { id: "m5", modalities: ["text"] } })["provider.vision"]).toBe(false)
})

test("tolerates a catalog refresh without a selected model or gateway", () => {
  const out = connect({ gateway })
  expect(out).toEqual({
    "provider.id": "custom",
    "provider.baseUrl": "http://127.0.0.1:3425/v1",
    "provider.apiKey": "magpie-openfish",
    "provider.activeProfile": null,
    "provider.utilityProfile": null,
    "provider.headers": null,
    "provider.keys": { "custom@127.0.0.1:3425": "magpie-openfish" },
  })
  expect(out).not.toHaveProperty("provider.utilityModel")
  expect(out).not.toHaveProperty("provider.vision")
  expect(() => connect()).not.toThrow()
  expect(() => connect({})).not.toThrow()
})

test("matches OpenFish's keySlot for custom base URLs", () => {
  const openfishSlot = (baseUrl) => `custom@${new URL(baseUrl).origin.toLowerCase().replace(/^https?:\/\//, "")}`
  const cases = [
    "http://127.0.0.1:3425/v1",
    "http://127.0.0.1:3425/",
    "http://127.0.0.1:3425",
    "https://Gateway.Example.test:443/proxy/v1",
    "http://example.test:80/v1",
    "http://192.168.1.9:4567/v1",
    "https://example.test:8443/api/v1",
    "http://[::1]:3425/v1",
  ]
  for (const v1 of cases) {
    const out = connect({ gateway: { url: v1.replace(/\/v1$/, ""), v1, key: "magpie-openfish" }, model: visionModel })
    expect(out["provider.keys"]).toEqual({ [openfishSlot(v1)]: "magpie-openfish" })
  }
  expect(connect({ gateway: { v1: "http://127.0.0.1:3425/v1", key: "k" } })["provider.keys"]).toEqual({
    "custom@127.0.0.1:3425": "k",
  })
  expect(connect({ gateway: { v1: "https://Gateway.Example.test:443/proxy/v1", key: "k" } })["provider.keys"]).toEqual({
    "custom@gateway.example.test": "k",
  })
})

// magpie's side, as internal/agent/plugged.go does it: each path written,
// a merge key's members one by one (dots in a member escaped), what each
// held before kept and put back (absent ones taken out), a merge object made
// by magpie taken out when empty.
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
const escapeKey = (k) => k.replace(/([.\\*?])/g, "\\$1")
function splitPath(path) {
  const parts = []
  let start = 0
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "\\") i++
    else if (path[i] === ".") {
      parts.push(path.slice(start, i))
      start = i + 1
    }
  }
  parts.push(path.slice(start))
  return parts.map((p) => p.replace(/\\(.)/g, "$1"))
}
function pathInfo(obj, path) {
  let cur = obj
  for (const k of splitPath(path)) {
    if (cur == null || typeof cur !== "object" || !(k in cur)) return { exists: false }
    cur = cur[k]
  }
  return { exists: true, value: cur }
}
function setPath(obj, path, value) {
  const ks = splitPath(path)
  let cur = obj
  for (const k of ks.slice(0, -1)) {
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {}
    cur = cur[k]
  }
  cur[ks.at(-1)] = clone(value)
}
function delPath(obj, path) {
  const ks = splitPath(path)
  const info = ks.length === 1 ? { exists: true, value: obj } : pathInfo(obj, ks.slice(0, -1).join("."))
  if (info.exists && info.value != null && typeof info.value === "object") delete info.value[ks.at(-1)]
}
function wire(file, modelId, out, st = { had: {}, made: [] }) {
  const kvs = [["provider.model", modelId]]
  for (const [k, v] of Object.entries(out)) {
    if (agent.merge?.includes(k)) {
      for (const [m, mv] of Object.entries(v)) kvs.push([`${k}.${escapeKey(m)}`, mv])
    } else kvs.push([k, v])
  }
  for (const m of agent.merge || []) {
    const parts = splitPath(m)
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join(".")
      if (!pathInfo(file, path).exists && !st.made.includes(path)) st.made.push(path)
    }
  }
  const wrote = new Set(kvs.map(([k]) => k))
  for (const [k, h] of Object.entries(st.had)) {
    if (wrote.has(k)) continue
    if (h.exists) setPath(file, k, h.value)
    else delPath(file, k)
    delete st.had[k]
  }
  for (const [k, v] of kvs) {
    if (!(k in st.had)) {
      const info = pathInfo(file, k)
      st.had[k] = info.exists ? { exists: true, value: clone(info.value) } : { exists: false }
    }
    setPath(file, k, v)
  }
  return st
}
function unwire(file, st) {
  for (const [k, h] of Object.entries(st.had)) {
    if (h.exists) setPath(file, k, h.value)
    else delPath(file, k)
  }
  for (const path of [...st.made].reverse()) {
    const info = pathInfo(file, path)
    if (info.exists && info.value && typeof info.value === "object" && !Object.keys(info.value).length) delPath(file, path)
  }
}

function userConfig() {
  return {
    provider: {
      id: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-user",
      model: "deepseek-flash",
      utilityModel: "deepseek-flash",
      vision: true,
      keys: { "custom@old.example": "old-key" },
      headers: { "x-old": "1", Authorization: "Bearer old" },
      profiles: [{ id: "work", name: "Work", providerId: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-work" }],
      activeProfile: "work",
      utilityProfile: "work",
    },
    context: { maxTokens: 256000, reserveTokens: 24000, keepRecentTokens: 32000 },
    human: { thinking: "low", typingSpeed: 9 },
    tools: { workspace: "/home/user/OpenFish-files", approval: "ask", disabled: [] },
    ui: { theme: "dark", language: "zh-CN" },
    server: { port: 5210, lan: false },
    onboarded: true,
  }
}

test("connects into OpenFish's existing config, keeps everything else, and restores on disconnect", () => {
  const before = userConfig()
  const file = clone(before)
  const st = wire(file, visionModel.id, connect({ gateway, model: visionModel }))

  expect(file.provider).toEqual({
    id: "custom",
    baseUrl: "http://127.0.0.1:3425/v1",
    apiKey: "magpie-openfish",
    model: "deepseek/deepseek-flash",
    utilityModel: "deepseek/deepseek-flash",
    vision: true,
    keys: { "custom@old.example": "old-key", "custom@127.0.0.1:3425": "magpie-openfish" },
    headers: null,
    profiles: before.provider.profiles,
    activeProfile: null,
    utilityProfile: null,
  })
  // everything outside provider's wired fields stays untouched
  expect(file.context).toEqual(before.context)
  expect(file.human).toEqual(before.human)
  expect(file.tools).toEqual(before.tools)
  expect(file.ui).toEqual(before.ui)
  expect(file.server).toEqual(before.server)
  expect(file.onboarded).toBe(true)

  // picking another model updates model, utilityModel and vision in place
  const next = { id: "anthropic/claude-sonnet-5-5", images: false }
  const sameSt = wire(file, next.id, connect({ gateway, model: next }), st)
  expect(file.provider.model).toBe("anthropic/claude-sonnet-5-5")
  expect(file.provider.utilityModel).toBe("anthropic/claude-sonnet-5-5")
  expect(file.provider.vision).toBe(false)
  expect(file.provider.keys).toEqual({ "custom@old.example": "old-key", "custom@127.0.0.1:3425": "magpie-openfish" })
  expect(sameSt.had["provider.model"]).toEqual({ exists: true, value: "deepseek-flash" })

  unwire(file, st)
  expect(file).toEqual(before)
})

test("a moved gateway port moves the provider.keys slot and leaves other slots alone", () => {
  const before = userConfig()
  const file = clone(before)
  const st = wire(file, visionModel.id, connect({ gateway, model: visionModel }))
  const moved = { url: "http://127.0.0.1:4567", v1: "http://127.0.0.1:4567/v1", key: "magpie-openfish" }
  wire(file, visionModel.id, connect({ gateway: moved, model: visionModel }), st)
  expect(file.provider.baseUrl).toBe("http://127.0.0.1:4567/v1")
  expect(file.provider.keys).toEqual({ "custom@old.example": "old-key", "custom@127.0.0.1:4567": "magpie-openfish" })
  unwire(file, st)
  expect(file).toEqual(before)
})

test("creates provider.keys when absent and removes it again on disconnect", () => {
  const before = {
    provider: {
      id: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKey: "",
      model: "deepseek-flash",
      utilityModel: "deepseek-flash",
      vision: true,
    },
    ui: { language: "en" },
  }
  const file = clone(before)
  const st = wire(file, visionModel.id, connect({ gateway, model: visionModel }))
  expect(file.provider.keys).toEqual({ "custom@127.0.0.1:3425": "magpie-openfish" })
  unwire(file, st)
  expect(file).toEqual(before)
  expect(file.provider).not.toHaveProperty("keys")
})
