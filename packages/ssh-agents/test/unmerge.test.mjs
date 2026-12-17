import { describe, expect, test } from "bun:test"
import { unmergeContent, unmergeJson, unmergeText } from "../lib/unmerge.mjs"
import { getTopLevelValue, tableEntries } from "../lib/toml.mjs"

describe("unmerge JSON files", () => {
  const original = JSON.stringify(
    {
      permissions: { allow: ["Bash(git:*)"] },
      env: { FOO: "1", ANTHROPIC_BASE_URL: "http://other" },
    },
    null,
    2
  )
  const written = JSON.stringify(
    {
      permissions: { allow: ["Bash(git:*)"] },
      env: { FOO: "1", ANTHROPIC_BASE_URL: "http://gw:3425", ANTHROPIC_AUTH_TOKEN: "sk-key" },
      model: "prov/m1",
      modelPicker: { options: [{ model: "prov/m1", label: "M1" }] },
    },
    null,
    2
  )

  test("unchanged content restores the original", () => {
    expect(unmergeContent({ current: written, written, original })).toEqual({ content: original, deleted: false })
    expect(unmergeContent({ current: written, written, original: null })).toEqual({ content: null, deleted: true })
  })

  test("removes only plugin values while keeping user edits and additions", () => {
    const current = JSON.stringify(
      {
        permissions: { allow: ["Bash(git:*)"], deny: ["Read(.env)"] },
        env: { FOO: "1", ANTHROPIC_BASE_URL: "http://gw:3425", ANTHROPIC_AUTH_TOKEN: "sk-key", CUSTOM: "kept" },
        model: "user-changed-model",
        modelPicker: { options: [{ model: "prov/m1", label: "M1" }] },
        mcpServers: { mine: { command: "x" } },
      },
      null,
      2
    )
    const out = JSON.parse(unmergeJson(current, written, original))
    expect(out.permissions).toEqual({ allow: ["Bash(git:*)"], deny: ["Read(.env)"] })
    expect(out.env).toEqual({ FOO: "1", ANTHROPIC_BASE_URL: "http://other", CUSTOM: "kept" })
    expect(out.model).toBe("user-changed-model")
    expect(out.modelPicker).toBeUndefined()
    expect(out.mcpServers).toEqual({ mine: { command: "x" } })
  })

  test("a JSON file created by the plugin keeps user additions and removes plugin keys", () => {
    const created = JSON.stringify({ model: "m", env: { TOKEN: "k" } }, null, 2)
    const current = JSON.stringify({ model: "m", env: { TOKEN: "k" }, permissions: { allow: ["x"] } }, null, 2)
    const out = JSON.parse(unmergeJson(current, created, null))
    expect(out).toEqual({ permissions: { allow: ["x"] } })
    expect(unmergeJson("{bad", created, null)).toBeNull()
  })
})

describe("unmerge text/TOML files", () => {
  test("reverses the plugin hunks and keeps later user additions", () => {
    const original = `model = "old/codex-model"
model_provider = "openai"

[projects."/home/alice/code"]
trust_level = "trusted"
`
    const written = `model = "prov/m1"
model_provider = "magpie"
model_catalog_json = "magpie-models.json"

[projects."/home/alice/code"]
trust_level = "trusted"

[model_providers.magpie]
name = "magpie"
base_url = "http://gw:3425/v1"
wire_api = "responses"
experimental_bearer_token = "sk-key"
`
    const current = `${written}
[projects."/home/alice/new"]
trust_level = "trusted"
`
    const out = unmergeText(current, written, original)
    expect(getTopLevelValue(out, "model")).toBe("old/codex-model")
    expect(getTopLevelValue(out, "model_provider")).toBe("openai")
    expect(getTopLevelValue(out, "model_catalog_json")).toBe("")
    expect(tableEntries(out, "model_providers.magpie")).toEqual({})
    expect(out).toContain('[projects."/home/alice/new"]')
    expect(out).toContain('[projects."/home/alice/code"]')
  })

  test("leaves a line the user changed alone while removing unchanged plugin blocks", () => {
    const original = 'model = "old"\nmodel_provider = "openai"\n'
    const written = 'model = "prov/m1"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://gw/v1"\n'
    const current = 'model = "user-picked"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://gw/v1"\n'
    const out = unmergeText(current, written, original)
    expect(out).toBe('model = "user-picked"\nmodel_provider = "openai"\n')
  })

  test("removes only plugin lines from a file the user extended", () => {
    const out = unmergeText("OTHER=1\nMAGPIE_GATEWAY_KEY=sk\nUSER=2\n", "MAGPIE_GATEWAY_KEY=sk\n", "")
    expect(out).toBe("OTHER=1\nUSER=2\n")
  })
})
