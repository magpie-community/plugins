import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agent, connect } from "./freefall.agent.js"

test("the brain gets the full model id and a keyless Chat Completions route", () => {
  const gateway = { url: "http://127.0.0.1:4567/", key: "unused" }
  expect(agent.config).toBe("~/.config/freefall/config.toml")
  expect(agent.ua).toContain("freefall/")
  for (const id of ["group/vision", "router/vendor/model:latest"]) {
    const config = { [agent.model]: agent.prefix + id, ...connect({ gateway, model: { id }, agent: { config: "/nowhere/freefall/config.toml" } }) }
    expect(config).toEqual({
      provider: `openai-compatible:${id}`,
      "base_urls.openai-compatible": "http://127.0.0.1:4567/agent/freefall/v1",
      reasoning_effort: "none",
    })
  }
})

// a planning call may use 800 output tokens: a model that thinks by default
// spent them all on that (mymissbook on X)
test("thinking is off unless the user set a level of their own", () => {
  const dir = mkdtempSync(join(tmpdir(), "freefall-"))
  const config = join(dir, "config.toml")
  const effort = (text) => {
    writeFileSync(config, text)
    return connect({ gateway: { url: "http://127.0.0.1:4567" }, agent: { id: "freefall", config } }).reasoning_effort
  }
  try {
    expect(effort("")).toBe("none")
    expect(effort('provider = "gemini"\n# reasoning_effort = "high"\n')).toBe("none")
    expect(effort('reasoning_effort = ""\n')).toBe("none")
    expect(effort('reasoning_effort = "none"\n')).toBe("none")
    expect(effort('provider = "gemini"\nreasoning_effort = "low" # mine\n[keys]\n')).toBe("low")
    expect(effort("reasoning_effort = 'High'\n")).toBe("High")
    // another table's key of the same name isn't the planner's
    expect(effort('[ollama]\nreasoning_effort = "low"\n')).toBe("none")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
