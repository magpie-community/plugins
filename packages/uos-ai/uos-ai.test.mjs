// Tests for the community agent package. Run with `bun test`.
//
// The bridge and the writer are covered against a throwaway SQLite database
// with UOS AI's schema and a stand-in magpie gateway: the real read/write
// path, without touching the user's own UOS AI data. CI machines have
// sqlite3 on the path; if it is missing the writer reports that itself.

import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { agent, connect } from "./uos-ai.agent.js"
import { ICON_MEDIA, iconBytes } from "./icon.mjs"
import { apiRoot, fetchCatalog, hello } from "./gateway.mjs"
import { bridgePath, bridgeSignature, readBridge, reconcile, startBridge } from "./bridge.mjs"
import { API_KEY, PROVIDER_ID, apply, inspect, modelRowId, planRows, revert } from "./uosai.mjs"
import * as plugin from "./index.mjs"

function defaultModels() {
  return [
    { id: "deepseek/deepseek-flash", display_name: "DeepSeek Flash", context_window: 131072, tool_call: true },
    { id: "zhipu/glm-5.2", display_name: "GLM-5.2", context_window: 204800, reasoning_levels: ["low", "high"], tool_call: true },
  ]
}

/** A throwaway folder with UOS AI's schema in it. */
function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "uos-ai-"))
  const dbFile = path.join(dir, "app")
  execFileSync("sqlite3", [dbFile], {
    input: [
      "CREATE TABLE provider (id TEXT PRIMARY KEY, name TEXT, auth TEXT, provider TEXT, additional TEXT);",
      "CREATE TABLE models (id TEXT PRIMARY KEY, provider TEXT, model TEXT, params TEXT, additional TEXT);",
    ].join("\n"),
  })
  return { dir, dbFile, bridge: path.join(dir, "external-models", "magpie-bridge.json") }
}

/** A stand-in for magpie's gateway: hello and a catalogue. */
async function fakeGateway(models = defaultModels(), opts = {}) {
  const seen = []
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization })
    res.setHeader("content-type", "application/json")
    if (req.url === "/api/hello") {
      return res.end(JSON.stringify(opts.helloBody ?? { name: "magpie", version: "test" }))
    }
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: models }))
    res.statusCode = 404
    res.end("{}")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${server.address().port}/v1`
  return {
    base,
    seen,
    close: () => {
      server.closeAllConnections?.()
      return new Promise((r) => server.close(r))
    },
  }
}

const writeBridge = (file, body) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body, null, 2))
}

const rowsOf = (dbFile) =>
  execFileSync("sqlite3", [dbFile, "-json", `SELECT id, provider, model FROM models WHERE provider = '${PROVIDER_ID}'`], {
    encoding: "utf8",
  }).trim()

test("says where UOS AI's models come from", () => {
  expect(agent).toMatchObject({
    id: "uosai",
    name: "UOS AI",
    format: "json",
    model: "model",
  })
  expect(agent.config.endsWith("/uos-ai-assistant/external-models/magpie-bridge.json")).toBe(true)
})

test("gives magpie the gateway and the key, and nothing else it would write", () => {
  const out = connect({
    gateway: { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-uosai" },
    model: { id: "deepseek/deepseek-flash", name: "DeepSeek Flash" },
    models: [],
    agent: { id: "uosai", config: "/home/u/.local/share/deepin/uos-ai-assistant/external-models/magpie-bridge.json" },
  })
  expect(out).toEqual({
    base_url: "http://127.0.0.1:3425/v1",
    api_key: "magpie-uosai",
    source: "magpie",
  })
})

test("gives the row UOS AI's own picture, as bytes the SVG says", () => {
  expect(agent.icon.startsWith(ICON_MEDIA)).toBe(true)
  const drawn = Buffer.from(agent.icon.slice(ICON_MEDIA.length), "base64")
  expect(drawn.equals(iconBytes())).toBe(true)
  // magpie sniffing the first 1KB for "<svg" is how it knows the extension
  expect(drawn.subarray(0, 1024).toString("utf8").toLowerCase()).toContain("<svg")
})

test("the market card and the agent row show the same picture", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pkg.magpie.icon).toBe(agent.icon)
})

test("the plugin module has the one default export magpie loads", () => {
  expect(Object.keys(plugin)).toEqual(["default"])
  expect(typeof plugin.default).toBe("function")
})

test("reads the bridge file magpie writes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "uos-ai-bridge-"))
  try {
    const file = path.join(dir, "magpie-bridge.json")
    expect(readBridge(file).connected).toBe(false)

    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ model: "", base_url: "", api_key: "" }))
    expect(readBridge(file).connected).toBe(false)

    writeFileSync(file, JSON.stringify({ model: "deepseek/deepseek-flash", base_url: "http://127.0.0.1:3425/v1/" }))
    const on = readBridge(file)
    expect(on.connected).toBe(true)
    // a trailing slash is taken off, so the catalogue isn't asked at //v1
    expect(on.baseURL).toBe("http://127.0.0.1:3425/v1")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("keeps the bridge where magpie expands ~, whatever XDG_DATA_HOME says", () => {
  // The agent contract names the file with ~ and cannot read the environment,
  // so the watcher must not look somewhere else when XDG_DATA_HOME is set.
  expect(bridgePath({ XDG_DATA_HOME: "/data" }, "/home/u")).toBe(
    "/home/u/.local/share/deepin/uos-ai-assistant/external-models/magpie-bridge.json",
  )
  expect(bridgePath({}, "/home/u")).toBe(
    "/home/u/.local/share/deepin/uos-ai-assistant/external-models/magpie-bridge.json",
  )
})

describe("gateway", () => {
  test("finds the root from either address a caller may hold", () => {
    expect(apiRoot("http://127.0.0.1:3425")).toBe("http://127.0.0.1:3425")
    expect(apiRoot("http://127.0.0.1:3425/")).toBe("http://127.0.0.1:3425")
    expect(apiRoot("http://127.0.0.1:3425/v1")).toBe("http://127.0.0.1:3425")
    expect(apiRoot("http://127.0.0.1:3425/v1/")).toBe("http://127.0.0.1:3425")
    expect(apiRoot(undefined)).toBe("")
  })

  test("only accepts something that says it is magpie", async () => {
    const gw = await fakeGateway(defaultModels())
    try {
      expect(await hello(gw.base)).toEqual({ version: "test" })
      expect(gw.seen[0].url).toBe("/api/hello")
    } finally {
      await gw.close()
    }

    const other = await fakeGateway(defaultModels(), { helloBody: { name: "something else" } })
    try {
      await expect(hello(other.base)).rejects.toThrow(/magpie/)
    } finally {
      await other.close()
    }
  })

  test("reads the catalogue with the bridge's key and drops auto twins", async () => {
    const models = [
      { id: "deepseek/deepseek-flash" },
      { id: "auto/deepseek-flash" },
      { id: "zhipu/glm-5.2" },
      { id: "auto/solo-model" },
    ]
    const gw = await fakeGateway(models)
    try {
      const got = await fetchCatalog(gw.base, { apiKey: "a-key-of-the-users" })
      expect(got.map((m) => m.id)).toEqual(["deepseek/deepseek-flash", "zhipu/glm-5.2", "auto/solo-model"])
      const call = gw.seen.find((c) => c.url === "/v1/models")
      expect(call.auth).toBe("Bearer a-key-of-the-users")
    } finally {
      await gw.close()
    }
  })
})

describe("the rows written", () => {
  test("one row per model, named by its model id and size", () => {
    const rows = planRows(defaultModels())
    expect(rows.length).toBe(2)
    const glm = rows.map((r) => r.row).find((r) => r.model_id === "zhipu/glm-5.2")
    expect(glm.name).toBe("zhipu/glm-5.2")
    expect(glm.config.context_window).toBe(204800)
    expect(glm.arch).toBe(1)
    // text and tool calls, plus reasoning because magpie lists levels
    expect(glm.ability).toBe(1 | 4 | 8)
  })

  test("models sharing a display name stay apart by id", () => {
    const rows = planRows([
      { id: "a/flash", display_name: "Flash" },
      { id: "b/flash", display_name: "Flash" },
    ])
    expect(rows.map((r) => r.row.name)).toEqual(["a/flash", "b/flash"])
  })

  test("ignores a model without an id and a repeated id", () => {
    expect(planRows([{}, { id: "x/y" }, { id: "x/y" }]).map((r) => r.row.model_id)).toEqual(["x/y"])
  })

  test("ids are stable, so a rewrite updates instead of adding", () => {
    expect(planRows(defaultModels()).map((r) => r.rowId)).toEqual(planRows(defaultModels()).map((r) => r.rowId))
  })

  test("distinct model ids keep distinct rows after slugging or truncation", () => {
    const ids = ["openai/gpt-5.4", "openai/gpt-5-4", "openai/GPT-5.4", `p/${"x".repeat(80)}1`, `p/${"x".repeat(80)}2`]
    const rowIds = ids.map(modelRowId)
    expect(new Set(rowIds).size).toBe(ids.length)
    // a provider id that normalizes to nothing still gets a unique row
    expect(new Set([modelRowId("///"), modelRowId("---")]).size).toBe(2)
    expect(modelRowId(ids[0])).toBe(modelRowId(ids[0]))
  })
})

describe("apply and revert", () => {
  test("apply leaves a backup of the database behind", async () => {
    const { dbFile, dir } = scratch()
    const { backup } = await apply(planRows(defaultModels()), { dbFile })
    expect(backup && existsSync(backup)).toBe(true)
    expect(existsSync(dir)).toBe(true)
  })

  test("inspect sees the provider and its models; revert takes them out", async () => {
    const { dbFile } = scratch()
    const out = await apply(planRows(defaultModels()), { dbFile, host: "http://127.0.0.1:3425/v1", apiKey: API_KEY })
    expect(out.count).toBe(2)
    const on = await inspect({ dbFile })
    expect(on.installed).toBe(true)
    expect(on.ourProvider.id).toBe(PROVIDER_ID)
    expect(on.ourModels.map((m) => m.modelId).sort()).toEqual(["deepseek/deepseek-flash", "zhipu/glm-5.2"])

    expect((await revert({ dbFile })).removed).toBe(true)
    const off = await inspect({ dbFile })
    expect(off.ourProvider).toBe(null)
    expect(off.ourModels.length).toBe(0)
  })
})

describe("bridge", () => {
  test("writes magpie's models when the file says connected, and removes them on disconnect", async () => {
    const { dbFile, bridge } = scratch()
    const gw = await fakeGateway()
    try {
      writeBridge(bridge, { base_url: gw.base, api_key: "a-key-of-the-users", model: "deepseek/deepseek-flash" })
      const out = await reconcile(readBridge(bridge), { dbFile })
      expect(out.action).toBe("wrote")
      expect(out.count).toBe(2)
      const rows = JSON.parse(rowsOf(dbFile))
      expect(rows.map((r) => JSON.parse(r.model).model_id).sort()).toEqual(["deepseek/deepseek-flash", "zhipu/glm-5.2"])
      // the catalogue was read with the bridge's key
      expect(gw.seen.find((c) => c.url === "/v1/models").auth).toBe("Bearer a-key-of-the-users")

      // magpie's Disconnect leaves the file without its keys.
      writeBridge(bridge, {})
      expect((await reconcile(readBridge(bridge), { dbFile })).action).toBe("removed")
      expect(rowsOf(dbFile)).toBe("")
    } finally {
      await gw.close()
    }
  })

  test("the signature changes when the API key rotates", () => {
    const base = { connected: true, baseURL: "http://127.0.0.1:3425/v1", model: "m", apiKey: "one" }
    expect(bridgeSignature({ ...base, apiKey: "two" })).not.toBe(bridgeSignature(base))
    expect(bridgeSignature({ ...base, model: "other" })).not.toBe(bridgeSignature(base))
    expect(bridgeSignature({ ...base })).toBe(bridgeSignature(base))
  })

  test("starts nothing when UOS AI's database isn't there", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "uos-ai-guard-"))
    try {
      const b = startBridge({
        dbFile: path.join(dir, "not-installed", "app"),
        file: path.join(dir, "external-models", "magpie-bridge.json"),
      })
      expect(b.installed).toBe(false)
      expect(typeof b.stop).toBe("function")
      b.stop()
      expect(existsSync(path.join(dir, "external-models"))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
