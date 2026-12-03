import { expect, test } from "bun:test"
import { agent, connect } from "./freehand.agent.js"

test("says where freehand keeps its model and how it is started", () => {
  expect(agent).toMatchObject({
    id: "freehand",
    name: "FreeHand",
    icon: "https://raw.githubusercontent.com/microsoft/FreeHand/c0cdb42939a53883e2465c77bebde9987c021b23/desktop/build/icon.png",
    bin: "freehand",
    dir: "~/.freehand",
    config: "~/.freehand/config.json",
    model: "model",
    prefix: "",
    launch: {
      env: { MAGPIE_GATEWAY_KEY: "{key}" },
    },
    library: {
      instructions: "~/.freehand/AGENTS.md",
      mcp: "~/.freehand/config.json",
      mcpFormat: "freehand",
      skills: "~/.freehand/skills",
    },
  })
  // FreeHand's own requests carry Python-urllib/Anthropic/Python, not its
  // name; the launch key identifies the agent instead.
  expect(agent.ua).toBeUndefined()
})

test("points freehand at magpie's gateway in place", () => {
  for (const v1 of ["http://127.0.0.1:3425/v1", "https://gateway.example.test/proxy/v1"]) {
    const gateway = { url: v1.slice(0, -3), v1, key: "magpie-freehand" }
    expect(connect({ gateway, model: { id: "provider/model" }, models: [] })).toEqual({
      "gateway.api_base": v1,
      "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
    })
  }
})

test("tolerates a catalog refresh without a selected model", () => {
  expect(connect({ gateway: { v1: "http://localhost:9000/v1", key: "rotated" }, models: [] })).toEqual({
    "gateway.api_base": "http://localhost:9000/v1",
    "gateway.api_key_env": "MAGPIE_GATEWAY_KEY",
  })
})

test("a claude- model's route has a key", () => {
  const gateway = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "magpie-freehand" }
  const out = connect({ gateway, model: { id: "anthropic/claude-sonnet-4-5" }, models: [] })
  expect(out["gateway.api_base"]).toBe(gateway.v1)
  expect(out["gateway.api_key_env"]).toBe("MAGPIE_GATEWAY_KEY")
  expect(agent.launch.env.MAGPIE_GATEWAY_KEY).toBe("{key}")
})
