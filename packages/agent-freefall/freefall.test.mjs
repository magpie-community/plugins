import { expect, test } from "bun:test"
import { agent, connect } from "./freefall.agent.js"

test("the brain gets the full model id and a keyless Chat Completions route", () => {
  const gateway = { url: "http://127.0.0.1:4567/", key: "unused" }
  expect(agent.config).toBe("~/.config/freefall/config.toml")
  expect(agent.ua).toContain("freefall/")
  for (const id of ["group/vision", "router/vendor/model:latest"]) {
    const config = { [agent.model]: agent.prefix + id, ...connect({ gateway, model: { id } }) }
    expect(config).toEqual({
      provider: `openai-compatible:${id}`,
      "base_urls.openai-compatible": "http://127.0.0.1:4567/agent/freefall/v1",
    })
  }
})
