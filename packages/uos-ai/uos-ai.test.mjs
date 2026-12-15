// The tests a community agent package carries: what its agent says, what
// connect returns, and the picture it gives. Run with `bun test`.
//
// Nothing here writes UOS AI's database: that needs UOS AI installed and its
// sqlite3, which a CI machine has no reason to have. What the writer does is
// tested in the package's own repository.

import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { agent, connect } from "./uos-ai.agent.js"
import { ICON_MEDIA, iconBytes } from "./icon.mjs"
import { bridgePath, readBridge } from "./bridge.mjs"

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

test("keeps the bridge beside UOS AI's data, whatever the data home is", () => {
  expect(bridgePath({ XDG_DATA_HOME: "/data" }, "/home/u")).toBe(
    "/data/deepin/uos-ai-assistant/external-models/magpie-bridge.json",
  )
  expect(bridgePath({}, "/home/u")).toBe(
    "/home/u/.local/share/deepin/uos-ai-assistant/external-models/magpie-bridge.json",
  )
})
