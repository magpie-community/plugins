import { describe, expect, test } from "bun:test"
import { getTopLevelRaw, getTopLevelValue, getTableRaw, setKeyInTable, setTable, setTopLevelKey, tableEntries } from "../lib/toml.mjs"
import { parseJsonc } from "../lib/jsonc.mjs"
import { parseSshConfig } from "../lib/sshconfig.mjs"
import { mergeClaude, mergeCodex, mergeGrok, mergeOpencode, summarizeAgent, parseManifest, AGENTS, agentDefinition, grokModelBlock, readPathsForAgent } from "../lib/agents.mjs"
import { normalizeServer } from "../lib/store.mjs"
import { originOf, sameOrigin } from "../lib/gateway.mjs"
import { b64Lines, buildProbeScript, buildReadScript, expandHome, parseReport, probeRemote, readRemote, shellQuote } from "../lib/remote.mjs"
import { connectAgent, disconnectAgent, summarizeProbe, keepReferencedModelCatalog } from "../lib/actions.mjs"
import { filterGeneratedFiles } from "../lib/agent-models.mjs"
import {
  EXPOSE_KINDS,
  assignAgentId,
  exposeKind,
  exposedStatePath,
  normalizeDesired,
  readExposedState,
  readJsonFile,
  writeExposedState,
} from "../lib/expose.mjs"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { codexSettingsFromMirror } from "../lib/codex-settings.mjs"
import { agentSettingsSchema, sanitizeAgentSettings } from "../lib/agent-settings.mjs"

describe("toml editor", () => {
  const sample = `# my config
model = "old-model"
personality = "pragmatic"

[projects."/home/alice/code"]
trust_level = "trusted"

[model_providers.magpie]
name = "old"
base_url = "http://old/v1"

[mcp_servers.magpie]
url = "http://old/mcp"
`

  test("setTopLevelKey replaces in place and keeps tables", () => {
    let text = setTopLevelKey(sample, "model", '"new-model"')
    expect(getTopLevelValue(text, "model")).toBe("new-model")
    expect(text).toContain("# my config")
    expect(text).toContain('personality = "pragmatic"')
    expect(text).toContain('[projects."/home/alice/code"]')
    expect(text).toContain('url = "http://old/mcp"')
  })

  test("setTopLevelKey inserts a missing key before sections", () => {
    const text = setTopLevelKey(sample, "model_reasoning_effort", '"high"')
    expect(getTopLevelValue(text, "model_reasoning_effort")).toBe("high")
    expect(text.indexOf("model_reasoning_effort")).toBeLessThan(text.indexOf("[projects"))
    expect(text).toContain('model = "old-model"')
  })

  test("setTable replaces only the target table", () => {
    const text = setTable(sample, "[model_providers.magpie]", ["name = \"magpie\"", 'base_url = "http://new/v1"'])
    expect(tableEntries(text, "model_providers.magpie").base_url).toBe("http://new/v1")
    expect(text).toContain('[mcp_servers.magpie]\nurl = "http://old/mcp"')
    expect(text).not.toContain('name = "old"')
  })

  test("setTable appends a new table", () => {
    const text = setTable(sample, '[model."magpie/foo"]', ['model = "foo"', 'base_url = "http://new/v1"'])
    expect(tableEntries(text, 'model."magpie/foo"').model).toBe("foo")
    expect(getTopLevelValue(text, "model")).toBe("old-model")
  })

  test("setKeyInTable updates a multi-line array value in place", () => {
    const src = `[desktop]
enabled-reasoning-efforts = [
  "low",
  "high",
]
other = true

[other]
x = 1
`
    const text = setKeyInTable(src, "[desktop]", "desktop", "enabled-reasoning-efforts", '["a", "b"]')
    expect(text).toContain('enabled-reasoning-efforts = ["a", "b"]')
    expect(text).toContain("other = true")
    expect(text).toContain("[other]\nx = 1")
    expect(text).not.toContain('"low"')
  })

  test("setKeyInTable creates the table when missing", () => {
    const text = setKeyInTable(sample, "[desktop]", "desktop", "enabled-reasoning-efforts", '["low", "high"]')
    expect(getTableRaw(text, "desktop")).toEqual(["enabled-reasoning-efforts = [\"low\", \"high\"]"])
    expect(text).toContain('[model_providers.magpie]')
  })

  test("quoted table names normalize", () => {
    const src = `[model."magpie/prov/remote-model"]
model = "prov/remote-model"
base_url = "http://x/v1"
`
    expect(tableEntries(src, 'model."magpie/prov/remote-model"').base_url).toBe("http://x/v1")
    expect(tableEntries(src, "model.magpie/prov/remote-model").model).toBe("prov/remote-model")
  })

  test("top-level raw values and comments", () => {
    const src = `model = "x" # comment
enabled = true
`
    expect(getTopLevelRaw(src, "model")).toBe('"x" # comment')
    expect(getTopLevelValue(src, "enabled")).toBe("true")
  })
})

describe("jsonc", () => {
  test("parses comments and trailing commas without touching strings", () => {
    const src = `{
      // line comment
      "$schema": "https://opencode.ai/config.json",
      "url": "http://example.com/*not-a-comment*/",
      /* block
         comment */
      "model": "magpie/a/b",
      "list": [1, 2,],
    }`
    const doc = parseJsonc(src)
    expect(doc.model).toBe("magpie/a/b")
    expect(doc.url).toBe("http://example.com/*not-a-comment*/")
    expect(doc.list).toEqual([1, 2])
  })
})

describe("ssh config parser", () => {
  test("reads concrete hosts and skips wildcards", () => {
    const hosts = parseSshConfig(`
Host *
  ServerAliveInterval 30

Host gpu
  HostName 10.0.0.5
  User alice
  Port 2222
  IdentityFile ~/.ssh/id_gpu

Host a b
  HostName a.example.com
  User bob
  ProxyJump gpu
`)
    expect(hosts).toHaveLength(3)
    expect(hosts[0]).toMatchObject({ alias: "gpu", hostname: "10.0.0.5", user: "alice", port: "2222", identityFile: "~/.ssh/id_gpu" })
    expect(hosts[1]).toMatchObject({ alias: "a", hostname: "a.example.com", user: "bob" })
    expect(hosts[2]).toMatchObject({ alias: "b", hostname: "a.example.com", user: "bob" })
  })
})

describe("agent merges", () => {
  const genClaude = [
    { path: ".claude.json", content: '{"hasCompletedOnboarding":true}\n', mode: "0666" },
    {
      path: ".claude/settings.json",
      content: JSON.stringify({
        modelPicker: { options: [{ model: "prov/m1[1m]", label: "M1" }] },
        model: "prov/m1[1m]",
        env: { ANTHROPIC_AUTH_TOKEN: "sk-key", ANTHROPIC_BASE_URL: "http://gw:3425", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1000000" },
      }),
      mode: "0666",
    },
  ]

  test("claude merge keeps other settings and env keys", () => {
    const existing = {
      ".claude/settings.json": {
        exists: true,
        content: JSON.stringify({ permissions: { allow: ["Bash(git:*)"] }, env: { FOO: "1", ANTHROPIC_BASE_URL: "http://other" } }),
      },
    }
    const files = mergeClaude(existing, genClaude)
    const settings = JSON.parse(files.find((f) => f.path === ".claude/settings.json").content)
    expect(settings.permissions).toEqual({ allow: ["Bash(git:*)"] })
    expect(settings.env.FOO).toBe("1")
    expect(settings.env.ANTHROPIC_BASE_URL).toBe("http://gw:3425")
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe("sk-key")
    expect(settings.model).toBe("prov/m1[1m]")
    expect(settings.modelPicker).toEqual({ options: [{ model: "prov/m1[1m]", label: "M1" }] })
    expect(files.map((f) => f.path)).toEqual([".claude/settings.json"])
    expect(files[0].mode).toBe("0600")
  })

  test("claude merge leaves ~/.claude.json alone and hardens settings permissions", () => {
    const existing = { ".claude.json": { exists: true, content: '{"theme":"dark"}' } }
    const files = mergeClaude(existing, genClaude)
    expect(files.find((f) => f.path === ".claude.json")).toBeUndefined()
    expect(files[0].mode).toBe("0600")
  })

  test("claude merge refuses invalid JSON", () => {
    const existing = { ".claude/settings.json": { exists: true, content: "{not json" } }
    expect(() => mergeClaude(existing, genClaude)).toThrow()
  })

  test("codex merge preserves projects and mcp, updates magpie keys", () => {
    const gen = [
      {
        path: ".codex/config.toml",
        content: `# gen comment
model_provider = "magpie"
model_catalog_json = "magpie-models.json"
model = "prov/m1"
openai_base_url = "http://gw:3425/backend-api/codex"
[model_providers.magpie]
name = "magpie"
base_url = "http://gw:3425/v1"
wire_api = "responses"
experimental_bearer_token = "sk-key"
http_headers = { "x-openai-actor-authorization" = "magpie" }

[desktop]
enabled-reasoning-efforts = ["low", "high", "max"]
`,
      },
      { path: ".codex/magpie-models.json", content: '{"models":[{"slug":"prov/m1"}]}' },
    ]
    const existing = {
      ".codex/config.toml": {
        exists: true,
        content: `model = "old"
model_provider = "openai"
model_reasoning_effort = "medium"

[projects."/home/alice"]
trust_level = "trusted"

[mcp_servers.magpie]
url = "http://old/mcp"

[model_providers.magpie]
name = "old"
base_url = "http://old/v1"

[desktop]
enabled-reasoning-efforts = [
  "low",
]
`,
      },
    }
    const files = mergeCodex(existing, gen, { effort: "high" })
    const text = files.find((f) => f.path === ".codex/config.toml").content
    expect(getTopLevelValue(text, "model")).toBe("prov/m1")
    expect(getTopLevelValue(text, "model_provider")).toBe("magpie")
    expect(getTopLevelValue(text, "model_catalog_json")).toBe("magpie-models.json")
    expect(getTopLevelValue(text, "openai_base_url")).toBe("http://gw:3425/backend-api/codex")
    expect(getTopLevelValue(text, "model_reasoning_effort")).toBe("high")
    expect(tableEntries(text, "model_providers.magpie").experimental_bearer_token).toBe("sk-key")
    expect(tableEntries(text, "model_providers.magpie").base_url).toBe("http://gw:3425/v1")
    expect(text).not.toContain('name = "old"')
    expect(text).toContain('[projects."/home/alice"]\ntrust_level = "trusted"')
    expect(text).toContain('[mcp_servers.magpie]\nurl = "http://old/mcp"')
    expect(text).toContain('enabled-reasoning-efforts = ["low", "high", "max"]')
    expect(files.find((f) => f.path === ".codex/magpie-models.json").content).toContain("prov/m1")
  })

  test("codex merge without effort keeps the existing effort", () => {
    const gen = [{ path: ".codex/config.toml", content: 'model = "m"\n[model_providers.magpie]\nbase_url = "http://gw/v1"\n' }, { path: ".codex/magpie-models.json", content: "{}" }]
    const existing = { ".codex/config.toml": { exists: true, content: 'model = "old"\nmodel_reasoning_effort = "max"\n' } }
    const text = mergeCodex(existing, gen, {}).find((f) => f.path === ".codex/config.toml").content
    expect(getTopLevelValue(text, "model_reasoning_effort")).toBe("max")
  })

  test("opencode merge keeps other providers and updates both config files", () => {
    const gen = [
      {
        path: ".config/opencode/opencode.json",
        content: JSON.stringify({
          model: "magpie/prov/m1",
          provider: { magpie: { name: "magpie", options: { apiKey: "sk-key", baseURL: "http://gw:3425/v1" }, models: { "prov/m1": {} } } },
        }),
      },
    ]
    const existing = {
      ".config/opencode/opencode.jsonc": { exists: true, content: '{\n  // keep me\n  "$schema": "https://opencode.ai/config.json"\n}\n' },
      ".config/opencode/opencode.json": {
        exists: true,
        content: JSON.stringify({ $schema: "https://opencode.ai/config.json", provider: { acme: { options: { apiKey: "x" } } }, theme: "dark" }),
      },
    }
    const files = mergeOpencode(existing, gen)
    expect(files).toHaveLength(2)
    for (const f of files) {
      const doc = JSON.parse(f.content)
      expect(doc.model).toBe("magpie/prov/m1")
      expect(doc.provider.magpie.options.baseURL).toBe("http://gw:3425/v1")
    }
    const jsonDoc = JSON.parse(files.find((f) => f.path === ".config/opencode/opencode.json").content)
    expect(jsonDoc.provider.acme.options.apiKey).toBe("x")
    expect(jsonDoc.theme).toBe("dark")
  })

  test("opencode creates opencode.json when nothing exists", () => {
    const gen = [{ path: ".config/opencode/opencode.json", content: JSON.stringify({ model: "magpie/prov/m1", provider: { magpie: { options: {} } } }) }]
    const files = mergeOpencode({}, gen)
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe(".config/opencode/opencode.json")
    // The fresh file holds the Magpie provider API key, so it must be 0600.
    expect(files[0].mode).toBe("0600")
  })

  test("grok merge writes [models] and the model block, keeping other content", () => {
    const existing = {
      ".grok/config.toml": {
        exists: true,
        content: `[models]
default = "grok-4"
default_reasoning_effort = "low"
other = true

[model."grok-4"]
model = "grok-4"
base_url = "https://api.x.ai/v1"
`,
      },
    }
    const files = mergeGrok(existing, {
      modelId: "prov/m1",
      modelInfo: { label: "Model One · Prov", context: 1000000, reasoningLevels: ["low", "high"] },
      gatewayUrl: "http://gw:3425/",
      gatewayKey: "sk-key",
      effort: "high",
    })
    const text = files[0].content
    expect(tableEntries(text, "models").default).toBe("magpie/prov/m1")
    expect(tableEntries(text, "models").default_reasoning_effort).toBe("high")
    expect(tableEntries(text, "models").other).toBe("true")
    const entry = tableEntries(text, 'model."magpie/prov/m1"')
    expect(entry.model).toBe("prov/m1")
    expect(entry.base_url).toBe("http://gw:3425/v1")
    expect(entry.api_key).toBe("sk-key")
    expect(entry.api_backend).toBe("chat_completions")
    expect(entry.context_window).toBe("1000000")
    expect(entry.reasoning_efforts).toBe('["low", "high"]')
    expect(text).toContain('[model."grok-4"]')
  })

  test("codex merge applies user settings written into the mirror", () => {
    const gen = [
      {
        path: ".codex/config.toml",
        content: 'model_provider = "magpie"\nmodel_catalog_json = "magpie-models.json"\nmodel = "prov/m1"\n[model_providers.magpie]\nname = "magpie"\nbase_url = "http://gw:3425/v1"\n',
        mode: "0600",
      },
      { path: ".codex/magpie-models.json", content: "{}", mode: "0644" },
    ]
    const files = mergeCodex({}, gen, {
      settings: {
        approval_policy: "never",
        sandbox_mode: "read-only",
        model_reasoning_effort: "high",
        hide_agent_reasoning: true,
        allow_login_shell: false,
        service_tier: "priority",
        default_subagent_model: "prov/sub",
        default_subagent_reasoning_effort: "low",
      },
    })
    const text = files[0].content
    expect(getTopLevelValue(text, "approval_policy")).toBe("never")
    expect(getTopLevelValue(text, "sandbox_mode")).toBe("read-only")
    expect(getTopLevelValue(text, "model_reasoning_effort")).toBe("high")
    expect(getTopLevelValue(text, "hide_agent_reasoning")).toBe("true")
    expect(getTopLevelValue(text, "allow_login_shell")).toBe("false")
    expect(getTopLevelValue(text, "service_tier")).toBe("priority")
    expect(tableEntries(text, "agents")).toEqual({
      default_subagent_model: "prov/sub",
      default_subagent_reasoning_effort: "low",
    })
    expect(files[0].mode).toBe("0600")
    expect(codexSettingsFromMirror({ settings: { approval_policy: "never", hide_agent_reasoning: false, service_tier: "", bad: 1 } })).toEqual({
      approval_policy: "never",
      hide_agent_reasoning: false,
    })
  })

  test("grok picks responses backend for Responses-only models", () => {
    const files = mergeGrok({}, {
      modelId: "prov/gpt",
      modelInfo: { label: "GPT", context: 0, reasoningLevels: [], nativeEndpoints: ["/v1/responses"] },
      gatewayUrl: "http://gw:3425",
      gatewayKey: "k",
      effort: "",
    })
    expect(tableEntries(files[0].content, 'model."magpie/prov/gpt"').api_backend).toBe("responses")
  })

  test("grok model ids cannot inject TOML tables", () => {
    const files = mergeGrok({}, {
      modelId: 'x"\n[evil]\nfoo = "bar',
      modelInfo: { label: "M", context: 0, reasoningLevels: [] },
      gatewayUrl: "http://gw:3425",
      gatewayKey: "k",
      effort: "",
    })
    const text = files[0].content
    expect(text).not.toContain("\n[evil]")
    expect(text).toContain('model = "x\\"\\n[evil]\\nfoo = \\"bar"')
    expect(tableEntries(text, "evil")).toEqual({})
  })

  test("grok merge creates a config from scratch", () => {
    const files = mergeGrok({}, {
      modelId: "prov/m1",
      modelInfo: { label: "M1", context: 0, reasoningLevels: [] },
      gatewayUrl: "http://gw:3425",
      gatewayKey: "k",
      effort: "",
    })
    const text = files[0].content
    expect(tableEntries(text, "models").default).toBe("magpie/prov/m1")
    expect(tableEntries(text, 'model."magpie/prov/m1"').base_url).toBe("http://gw:3425/v1")
    expect(text).not.toContain("default_reasoning_effort")
  })
})

describe("agent summaries", () => {
  test("claude settings", () => {
    const s = summarizeAgent("claude", {
      ".claude/settings.json": JSON.stringify({ model: "prov/m1[1m]", env: { ANTHROPIC_BASE_URL: "http://gw:3425" } }),
    })
    expect(s.model).toBe("prov/m1")
    expect(s.baseUrl).toBe("http://gw:3425")
    expect(s.connected).toBe(true)
  })

  test("codex config", () => {
    const s = summarizeAgent("codex", {
      ".codex/config.toml": 'model = "prov/m1"\nmodel_provider = "magpie"\nmodel_reasoning_effort = "max"\n[model_providers.magpie]\nbase_url = "http://gw:3425/v1"\n',
    })
    expect(s).toMatchObject({ model: "prov/m1", effort: "max", baseUrl: "http://gw:3425/v1", provider: "magpie" })
  })

  test("opencode prefers the file that carries magpie", () => {
    const s = summarizeAgent("opencode", {
      ".config/opencode/opencode.jsonc": '{ "$schema": "x" }',
      ".config/opencode/opencode.json": JSON.stringify({ model: "magpie/prov/m1", provider: { magpie: { options: { baseURL: "http://gw:3425/v1" } } } }),
    })
    expect(s.model).toBe("prov/m1")
    expect(s.baseUrl).toBe("http://gw:3425/v1")
  })

  test("grok config", () => {
    const s = summarizeAgent("grok", {
      ".grok/config.toml": '[models]\ndefault = "magpie/prov/m1"\ndefault_reasoning_effort = "high"\n\n[model."magpie/prov/m1"]\nbase_url = "http://gw:3425/v1"\n',
    })
    expect(s).toMatchObject({ model: "prov/m1", effort: "high", baseUrl: "http://gw:3425/v1" })
  })

  test("manifest parse tolerates junk", () => {
    expect(parseManifest("not json").agents).toEqual({})
    expect(parseManifest(null).agents).toEqual({})
    expect(parseManifest('{"agents":{"codex":{"model":"m"}}}').agents.codex.model).toBe("m")
  })
})

describe("server validation", () => {
  test("accepts aliases and IPs", () => {
    const s = normalizeServer({ host: "gpu-box", port: "2222", user: "alice", identityFile: "~/.ssh/id_ed25519", gatewayUrl: "http://192.168.1.10:3425/" })
    expect(s.id).toMatch(/^[a-f0-9]{8}$/)
    expect(s.port).toBe(2222)
    expect(s.gatewayUrl).toBe("http://192.168.1.10:3425")
    expect(s.name).toBe("gpu-box")
  })

  test("rejects option injection and bad ports", () => {
    expect(() => normalizeServer({ host: "-oProxyCommand=evil" })).toThrow()
    expect(() => normalizeServer({ host: "a b" })).toThrow()
    expect(() => normalizeServer({ host: "ok", port: 70000 })).toThrow()
    expect(() => normalizeServer({ host: "ok", gatewayUrl: "ftp://x" })).toThrow()
  })
})

describe("gateway helpers", () => {
  test("origins compare regardless of path or trailing slash", () => {
    expect(sameOrigin("http://192.168.1.10:3425/v1", "http://192.168.1.10:3425")).toBe(true)
    expect(sameOrigin("http://192.168.1.10:3425/", "HTTP://192.168.1.10:3425/x")).toBe(true)
    expect(originOf("http://example.com/v1")).toBe("http://example.com:80")
    expect(sameOrigin("http://192.168.1.10:3425", "http://192.168.1.10:3426")).toBe(false)
  })
})

describe("remote report parser", () => {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64")
  test("parses kv, exists, files, gateway", () => {
    const out = [
      "PROTO 1",
      `KV home ${b64("/home/alice")}`,
      `BIN codex ${b64("/home/alice/.local/bin/codex")}`,
      "EXISTS .codex 1",
      'FILE .codex/config.toml 1',
      ...b64('model = "m1"\n').match(/.{1,76}/g),
      "ENDFILE",
      "FILE .claude/settings.json 0",
      "ENDFILE",
      "GW_BEGIN",
      `GW ${b64("http://192.168.1.10:3425")} ${b64("200")}`,
      "GW_END",
      "END",
    ].join("\n")
    const r = parseReport(out)
    expect(r.complete).toBe(true)
    expect(r.kv.home).toBe("/home/alice")
    expect(r.bins.codex).toBe("/home/alice/.local/bin/codex")
    expect(r.exists[".codex"]).toBe(true)
    expect(r.files[".codex/config.toml"]).toBe('model = "m1"\n')
    expect(r.fileState[".claude/settings.json"]).toBe(0)
    expect(r.gateway).toEqual([{ url: "http://192.168.1.10:3425", code: "200" }])
  })

  test("reports incomplete output", () => {
    expect(parseReport("PROTO 1\nFILE a 1\nAAAA\n").complete).toBe(false)
  })

  test("shellQuote escapes single quotes", () => {
    expect(shellQuote("a'b")).toBe("'a'\\''b'")
  })

})


describe("expose helpers", () => {
  test("expose kinds cover the five classic agents with stable ids", () => {
    expect(EXPOSE_KINDS.map((k) => k.kind)).toEqual(["claude", "codex", "opencode", "grok", "dsh"])
    expect(EXPOSE_KINDS.map((k) => k.idBase)).toEqual(["claude-ssh", "codex-ssh", "opencode-ssh", "grok-ssh", "dsh-ssh"])
    expect(exposeKind("grok").name).toBe("Grok Build")
    expect(exposeKind("nope")).toBeNull()
  })

  test("agent id: first server gets <kind>-ssh, later servers get a suffix", () => {
    const meta = exposeKind("codex")
    const a = assignAgentId(meta, { id: "aaaaaaaa" }, {})
    expect(a).toBe("codex-ssh")
    const b = assignAgentId(meta, { id: "bbbbbbbb" }, { "codex-ssh": { id: "codex-ssh" } })
    expect(b).toBe("codex-ssh-bbbbbbbb")
    const c = assignAgentId(meta, { id: "bbbbbbbb" }, { "codex-ssh": {}, "codex-ssh-bbbbbbbb": {} })
    expect(c).toBe("codex-ssh-bbbbbbbb-2")
  })

  test("normalizeDesired keeps the page-managed contract", () => {
    expect(normalizeDesired(null)).toEqual({ connected: false, model: "", allowedModels: null, settings: {} })
    expect(normalizeDesired({ connected: true, model: "prov/m1", allowedModels: ["prov/m1", "prov/m1", { id: "prov/m2" }], settings: { effort: "high" } })).toEqual({
      connected: true,
      model: "prov/m1",
      allowedModels: ["prov/m1", "prov/m2"],
      settings: { effort: "high" },
    })
    expect(normalizeDesired({ allowedModels: [] }, "remote/model")).toMatchObject({ model: "remote/model", allowedModels: null })
  })

  test("exposed state files round-trip and sanitize corrupt content", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expose-unit-"))
    try {
      expect(exposedStatePath(dir)).toBe(path.join(dir, "exposed.json"))
      expect(readExposedState(dir)).toEqual({ version: 1, agents: {} })
      writeExposedState(dir, { agents: { "codex-ssh": { id: "codex-ssh", kind: "codex", serverId: "s1" } } })
      expect(readExposedState(dir)).toEqual({ version: 1, agents: { "codex-ssh": { id: "codex-ssh", kind: "codex", serverId: "s1" } } })
      if (process.platform !== "win32") {
        expect(fs.statSync(exposedStatePath(dir)).mode & 0o777).toBe(0o600)
      }
      fs.writeFileSync(exposedStatePath(dir), JSON.stringify({ version: 1, agents: [] }))
      expect(readExposedState(dir)).toEqual({ version: 1, agents: {} })
      fs.writeFileSync(path.join(dir, "array.json"), "[1,2]")
      expect(readJsonFile(path.join(dir, "array.json"), { fallback: true })).toEqual({ fallback: true })
      expect(readJsonFile(path.join(dir, "missing.json"), null)).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("agent-specific settings schemas and merges", () => {
  test("schemas cover Claude, OpenCode, Grok, Codex and validate unsafe input", () => {
    for (const kind of ["claude", "codex", "opencode", "grok"]) {
      expect(agentSettingsSchema(kind).length).toBeGreaterThan(0)
    }
    expect(agentSettingsSchema("claude").map((d) => d.key)).toEqual(expect.arrayContaining(["effort", "ultracode", "permission_mode", "opus", "sonnet", "haiku", "fable", "subagent", "auto_mode", "advisor"]))
    expect(agentSettingsSchema("opencode").map((d) => d.key)).toEqual(expect.arrayContaining(["small_model", "protocol"]))
    expect(agentSettingsSchema("grok").map((d) => d.key)).toContain("effort")
    expect(sanitizeAgentSettings("claude", { effort: "high", ultracode: true, permission_mode: "plan", opus: "prov/m1", unknown: "x" })).toEqual({
      effort: "high",
      ultracode: true,
      permission_mode: "plan",
      opus: "prov/m1",
    })
    expect(sanitizeAgentSettings("claude", { effort: "bogus", opus: "a\nb" })).toEqual({})
    expect(sanitizeAgentSettings("opencode", { small_model: "prov/m1", protocol: "openai-responses" })).toEqual({
      small_model: "prov/m1",
      protocol: "openai-responses",
    })
    expect(sanitizeAgentSettings("grok", { effort: "high" })).toEqual({ effort: "high" })
    expect(sanitizeAgentSettings("codex", { approval_policy: "never", bad: 1 })).toEqual({ approval_policy: "never" })
  })

  test("claude merge applies pending agent settings and clears ones removed later", () => {
    const gen = [
      {
        path: ".claude/settings.json",
        content: JSON.stringify({ model: "claude-opus-4-6", env: { ANTHROPIC_BASE_URL: "http://gw:3425", ANTHROPIC_DEFAULT_OPUS_MODEL: "gen-opus" } }),
      },
    ]
    const settings = {
      effort: "high",
      ultracode: true,
      permission_mode: "plan",
      opus: "prov/opus",
      sonnet: "prov/sonnet",
      subagent: "prov/sub",
      auto_mode: "prov/auto",
      advisor: "prov/advisor",
    }
    const files = mergeClaude({}, gen, { settings, prevSettings: {} })
    const doc = JSON.parse(files[0].content)
    expect(doc.effortLevel).toBe("high")
    expect(doc.modelSettings["claude-opus-4-6"].effortLevel).toBe("high")
    expect(doc.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("prov/opus")
    expect(doc.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("prov/sonnet")
    expect(doc.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe("prov/sub")
    expect(doc.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBe("prov/auto")
    expect(doc.advisorModel).toBe("prov/advisor")
    expect(doc.env.CLAUDE_CODE_ENABLE_EXPERIMENTAL_ADVISOR_TOOL).toBe("1")
    expect(doc.ultracode).toBe(true)
    expect(doc.permissions).toEqual({ defaultMode: "plan" })

    const cleared = mergeClaude({ ".claude/settings.json": { exists: true, content: files[0].content } }, gen, {
      settings: {},
      prevSettings: settings,
    })
    const after = JSON.parse(cleared[0].content)
    expect(after.effortLevel).toBeUndefined()
    expect(after.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("gen-opus")
    expect(after.env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined()
    expect(after.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBeUndefined()
    expect(after.advisorModel).toBeUndefined()
    expect(after.ultracode).toBeUndefined()
    expect(after.permissions).toBeUndefined()
  })

  test("claude merge supports max effort env and bypass permission consent", () => {
    const gen = [{ path: ".claude/settings.json", content: JSON.stringify({ model: "claude-opus-4-6", env: {} }) }]
    const doc = JSON.parse(
      mergeClaude({}, gen, { settings: { effort: "max", permission_mode: "bypassPermissions" }, prevSettings: {} })[0].content
    )
    expect(doc.env.CLAUDE_CODE_EFFORT_LEVEL).toBe("max")
    expect(doc.permissions.defaultMode).toBe("bypassPermissions")
    expect(doc.skipDangerousModePermissionPrompt).toBe(true)
    expect(doc.effortLevel).toBeUndefined()
  })

  test("opencode merge applies small_model and protocol, and removes small_model when cleared", () => {
    const gen = [
      {
        path: ".config/opencode/opencode.json",
        content: JSON.stringify({
          model: "magpie/prov/m1",
          provider: { magpie: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://gw/v1" } } },
        }),
      },
    ]
    const files = mergeOpencode({}, gen, { settings: { small_model: "prov/small", protocol: "openai-responses" } })
    const doc = JSON.parse(files[0].content)
    expect(doc.small_model).toBe("magpie/prov/small")
    expect(doc.provider.magpie.npm).toBe("@ai-sdk/openai")
    const files2 = mergeOpencode({ ".config/opencode/opencode.json": { exists: true, content: files[0].content } }, gen, {
      settings: {},
      prevSettings: { small_model: "prov/small", protocol: "openai-responses" },
    })
    const doc2 = JSON.parse(files2[0].content)
    expect(doc2.small_model).toBeUndefined()
    expect(doc2.provider.magpie.npm).toBe("@ai-sdk/openai-compatible")
  })

  test("grok merge writes every Magpie model table, safety defaults and effort clearing", () => {
    const models = [
      { id: "prov/m1", label: "M1", context: 200000, reasoningLevels: ["low", "high"] },
      { id: "prov/gpt", label: "GPT", context: 0, reasoningLevels: [], nativeEndpoints: ["/v1/responses"] },
    ]
    const files = mergeGrok(
      { ".grok/config.toml": { exists: true, content: '[models]\ndefault = "grok-4"\nsession_summary = "grok-4"\n' } },
      {
        modelId: "prov/m1",
        modelInfo: models[0],
        models,
        gatewayUrl: "http://gw:3425",
        gatewayKey: "k",
        settings: { effort: "high" },
        prevSettings: {},
      }
    )
    const text = files[0].content
    expect(tableEntries(text, "models").default).toBe("magpie/prov/m1")
    expect(tableEntries(text, "models").default_reasoning_effort).toBe("high")
    expect(tableEntries(text, "models").session_summary).toBe("grok-4")
    expect(tableEntries(text, "features").campaigns).toBe("false")
    expect(tableEntries(text, 'model."magpie/prov/m1"').model).toBe("prov/m1")
    expect(tableEntries(text, 'model."magpie/prov/gpt"').api_backend).toBe("responses")
    const cleared = mergeGrok({ ".grok/config.toml": { exists: true, content: text } }, {
      modelId: "prov/m1",
      modelInfo: models[0],
      models: [models[0]],
      gatewayUrl: "http://gw:3425",
      gatewayKey: "k",
      settings: {},
      prevSettings: { effort: "high" },
    })
    expect(tableEntries(cleared[0].content, "models").default_reasoning_effort).toBeUndefined()
  })

  test("codex merge clears keys for settings removed later and keeps user keys", () => {
    const gen = [
      { path: ".codex/config.toml", content: 'model = "p/m"\nmodel_provider = "magpie"\n' },
      { path: ".codex/magpie-models.json", content: "{}" },
    ]
    const files = mergeCodex({}, gen, {
      settings: { approval_policy: "never", default_subagent_model: "prov/sub", allow_login_shell: false },
      prevSettings: {},
    })
    let text = files[0].content
    expect(getTopLevelValue(text, "approval_policy")).toBe("never")
    expect(tableEntries(text, "agents").default_subagent_model).toBe("prov/sub")
    expect(getTopLevelValue(text, "allow_login_shell")).toBe("false")
    const cleared = mergeCodex({ ".codex/config.toml": { exists: true, content: text + '\n[projects."/x"]\ntrust_level = "trusted"\n' } }, gen, {
      settings: {},
      prevSettings: { approval_policy: "never", default_subagent_model: "prov/sub", allow_login_shell: false },
    })
    text = cleared[0].content
    expect(getTopLevelValue(text, "approval_policy")).toBe("")
    expect(tableEntries(text, "agents").default_subagent_model).toBeUndefined()
    expect(getTopLevelValue(text, "allow_login_shell")).toBe("")
    expect(text).toContain('[projects."/x"]')
  })
})

describe("agent-specific model filtering and disconnect catalog safety", () => {
  test("filters Codex, Claude and OpenCode generated model lists to the agent's visible models", () => {
    const files = [
      {
        path: ".codex/magpie-models.json",
        content: JSON.stringify({ models: [{ slug: "prov/a" }, { slug: "prov/b" }] }),
      },
      {
        path: ".claude/settings.json",
        content: JSON.stringify({
          model: "prov/a[1m]",
          modelPicker: { options: [{ model: "prov/a[1m]" }, { model: "prov/b" }] },
        }),
      },
      {
        path: ".config/opencode/opencode.json",
        content: JSON.stringify({ model: "magpie/prov/a", provider: { magpie: { models: { "prov/a": {}, "prov/b": {} } } } }),
      },
    ]
    const filtered = filterGeneratedFiles(files, ["prov/a"])
    expect(JSON.parse(filtered[0].content).models).toEqual([{ slug: "prov/a" }])
    expect(JSON.parse(filtered[1].content).modelPicker.options).toEqual([{ model: "prov/a[1m]" }])
    expect(Object.keys(JSON.parse(filtered[2].content).provider.magpie.models)).toEqual(["prov/a"])
    // unchanged when every generated model is visible, and when no list is given
    const all = filterGeneratedFiles(files, ["prov/a", "prov/b"])
    expect(all[0].content).toBe(files[0].content)
    expect(filterGeneratedFiles(files, null)).toBe(files)
  })

  test("keeps a plugin-created model catalog when the restored Codex config references it", () => {
    const finalContents = new Map([
      [".codex/config.toml", 'model = "x"\nmodel_catalog_json = "/home/alice/.codex/magpie-models.json"\n'],
    ])
    const deletes = [".codex/magpie-models.json"]
    expect(keepReferencedModelCatalog(finalContents, deletes)).toEqual([])
    const deletes2 = [".codex/magpie-models.json"]
    expect(keepReferencedModelCatalog(new Map([[".codex/config.toml", 'model = "x"\n']]), deletes2)).toEqual([
      ".codex/magpie-models.json",
    ])
  })
})

describe("agent definitions and edge cases", () => {
  test("agentDefinition and readPathsForAgent cover all five agents", () => {
    expect(AGENTS.map((a) => a.id)).toEqual(["claude", "codex", "opencode", "grok", "dsh"])
    expect(agentDefinition("claude")).toMatchObject({ name: "Claude Code", bin: "claude", effort: false })
    expect(agentDefinition("codex")).toMatchObject({ effort: true })
    expect(agentDefinition("grok")).toMatchObject({ effort: true })
    expect(agentDefinition("dsh")).toMatchObject({ effort: false, freshOnly: true })
    expect(agentDefinition("nope")).toBeNull()
    expect(readPathsForAgent("claude")).toEqual([".claude/settings.json"])
    expect(readPathsForAgent("codex")).toEqual([".codex/config.toml"])
    expect(readPathsForAgent("opencode")).toEqual([".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"])
    expect(readPathsForAgent("grok")).toEqual([".grok/config.toml"])
    expect(readPathsForAgent("dsh")).toEqual([
      ".dsh/settings.yaml",
      ".dsh/profiles/web/cordis.patch.yml",
      ".dsh/.env",
      ".dsh/.credentials.yaml",
    ])
    expect(readPathsForAgent("nope")).toEqual([])
  })

  test("summarizeAgent handles missing, invalid and fallback config shapes", () => {
    expect(summarizeAgent("claude", {})).toMatchObject({ connected: false, model: "", baseUrl: "", provider: "" })
    expect(
      summarizeAgent("claude", {
        ".claude/settings.json": JSON.stringify({
          env: { ANTHROPIC_MODEL: "prov/m2[1m]", ANTHROPIC_BASE_URL: "http://gw:3425" },
        }),
      })
    ).toMatchObject({ connected: true, model: "prov/m2", rawModel: "prov/m2[1m]", baseUrl: "http://gw:3425", provider: "custom" })
    expect(summarizeAgent("claude", { ".claude/settings.json": "{bad" })).toMatchObject({ connected: false, model: "" })

    expect(summarizeAgent("codex", {})).toMatchObject({ connected: false, model: "", baseUrl: "" })
    expect(
      summarizeAgent("codex", {
        ".codex/config.toml": 'model = "p/m"\nmodel_provider = "custom"\nopenai_base_url = "http://gw:1/v1"\n',
      })
    ).toMatchObject({ connected: true, model: "p/m", provider: "custom", baseUrl: "http://gw:1/v1", effort: "" })
    expect(
      summarizeAgent("codex", {
        ".codex/config.toml": 'model = "p/m"\nmodel_reasoning_effort = "high"\n',
      })
    ).toMatchObject({ connected: true, model: "p/m", provider: "", baseUrl: "", effort: "high" })

    expect(
      summarizeAgent("opencode", {
        ".config/opencode/opencode.jsonc":
          '// comment\n{"model":"acme/m","provider":{"acme":{"options":{"baseUrl":"http://acme/v1"}}}}',
      })
    ).toMatchObject({ connected: true, model: "acme/m", rawModel: "acme/m", provider: "acme", baseUrl: "http://acme/v1" })
    const both = summarizeAgent("opencode", {
      ".config/opencode/opencode.json": JSON.stringify({
        model: "magpie/p/m",
        provider: { magpie: { options: { baseURL: "http://gw/v1" } } },
      }),
      ".config/opencode/opencode.jsonc": JSON.stringify({ $schema: "x" }),
    })
    expect(both).toMatchObject({
      connected: true,
      model: "p/m",
      provider: "magpie",
      baseUrl: "http://gw/v1",
      notes: "同时存在 opencode.json 与 opencode.jsonc",
    })
    expect(summarizeAgent("opencode", { ".config/opencode/opencode.json": "not json" })).toMatchObject({ connected: false })

    expect(summarizeAgent("grok", {})).toMatchObject({ connected: false })
    expect(summarizeAgent("grok", { ".grok/config.toml": '[models]\ndefault = "other/m"\n' })).toMatchObject({
      connected: true,
      model: "other/m",
      provider: "",
      baseUrl: "",
    })

    expect(
      summarizeAgent("dsh", {
        ".dsh/settings.yaml": "providers:\n  magpie:\n    baseURL: http://gw:3425/v1\n    apiKeyEnv: MAGPIE_GATEWAY_KEY\n",
      })
    ).toMatchObject({ connected: true, provider: "magpie", baseUrl: "http://gw:3425/v1" })
    expect(summarizeAgent("dsh", {})).toMatchObject({ connected: false, provider: "", baseUrl: "" })
    expect(summarizeAgent("unknown", {})).toMatchObject({ connected: false, model: "" })
  })

  test("merge functions reject missing generated files and unreadable existing files", () => {
    expect(() => mergeClaude({}, [{ path: ".claude.json", content: "{}" }])).toThrow("Magpie 没有返回 Claude 的配置文件")
    expect(() =>
      mergeClaude({ ".claude/settings.json": { exists: true, content: "[]" } }, [
        { path: ".claude/settings.json", content: '{"model":"m"}' },
      ])
    ).toThrow(/JSON 对象/)
    const genClaudeMin = [
      { path: ".claude/settings.json", content: JSON.stringify({ model: "m" }) },
      { path: ".claude.json", content: "{}" },
    ]
    const unreadableOnboard = mergeClaude({ ".claude.json": { exists: true, content: "{bad" } }, genClaudeMin)
    expect(unreadableOnboard.find((f) => f.path === ".claude.json")).toBeUndefined()
    expect(unreadableOnboard[0].content).toContain('"model": "m"')

    expect(() => mergeCodex({}, [])).toThrow("Magpie 没有返回 Codex 的配置文件")
    expect(() =>
      mergeCodex({ ".codex/config.toml": { exists: true } }, [
        { path: ".codex/config.toml", content: 'model = "m"' },
        { path: ".codex/magpie-models.json", content: "{}" },
      ])
    ).toThrow(/太大或无法读取/)

    expect(() => mergeOpencode({}, [])).toThrow("Magpie 没有返回 OpenCode 的配置文件")
    expect(() =>
      mergeOpencode({ ".config/opencode/opencode.json": { exists: true, content: "[]" } }, [
        { path: ".config/opencode/opencode.json", content: JSON.stringify({ model: "magpie/m", provider: { magpie: {} } }) },
      ])
    ).toThrow(/JSON/)
    const emptyExisting = mergeOpencode({ ".config/opencode/opencode.json": { exists: true, content: "   " } }, [
      { path: ".config/opencode/opencode.json", content: JSON.stringify({ model: "magpie/m", provider: { magpie: { options: {} } } }) },
    ])
    expect(JSON.parse(emptyExisting[0].content).model).toBe("magpie/m")
  })

  test("grokModelBlock formats context, reasoning efforts and backend selection", () => {
    const block = grokModelBlock({
      modelId: "p/m",
      modelInfo: { label: "L", context: 1000.6, reasoningLevels: ["low", "high"], nativeEndpoints: ["/v1/chat/completions", "/v1/responses"] },
      gatewayUrl: "http://gw:1///",
      gatewayKey: "k",
    })
    const text = block.join("\n")
    expect(text).toContain('model = "p/m"')
    expect(text).toContain('name = "L"')
    expect(text).toContain('base_url = "http://gw:1/v1"')
    expect(text).toContain('api_key = "k"')
    expect(text).toContain('api_backend = "chat_completions"')
    expect(text).toContain("context_window = 1001")
    expect(text).toContain('reasoning_efforts = ["low", "high"]')
    const minimal = grokModelBlock({ modelId: "p/m", modelInfo: {}, gatewayUrl: "http://gw", gatewayKey: "k" }).join("\n")
    expect(minimal).toContain('name = "p/m"')
    expect(minimal).toContain('api_backend = "chat_completions"')
    expect(minimal).not.toContain("context_window")
    expect(minimal).not.toContain("reasoning_efforts")
  })
})

describe("remote scripts, report parser and transport errors", () => {
  const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64")
  const wrap = (text) => b64(text).match(/.{1,76}/g).join("\n")

  test("b64Lines wraps at 76 columns and expandHome resolves ~ paths", () => {
    const wrapped = b64Lines("x".repeat(200))
    expect(wrapped.split("\n").every((line) => line.length <= 76)).toBe(true)
    expect(Buffer.from(wrapped.replace(/\n/g, ""), "base64").toString("utf8")).toBe("x".repeat(200))
    expect(b64Lines("").split("\n")).toEqual([""])
    const home = os.homedir()
    expect(expandHome("~")).toBe(home)
    expect(expandHome("~/project")).toBe(path.join(home, "project"))
    expect(expandHome("relative/path")).toBe("relative/path")
  })

  test("probe and read scripts include candidates, bearer header and file list", () => {
    const probe = buildProbeScript({
      candidateUrls: ["http://192.168.1.10:3425/", "http://10.0.0.2:3425"],
    })
    expect(probe).toContain('echo "PROTO 1"')
    expect(probe).not.toContain("Authorization")
    expect(probe).not.toContain("sk-test")
    expect(probe).toContain("magpie gateway key")
    expect(probe).toContain('echo "GW $(b64 "$u") $(b64 "${code:-000}") $mag"')
    expect(probe).toContain("http://192.168.1.10:3425")
    expect(probe).toContain("http://10.0.0.2:3425")
    expect(probe).toContain("emit_file '.magpie-ssh-agents/state.json'")
    expect(probe).toContain("emit_file '.codex/config.toml'")
    expect(probe.trimEnd().endsWith('echo "END"')).toBe(true)

    const read = buildReadScript([".codex/config.toml"], { candidateUrls: ["http://gw:3425"] })
    expect(read).toContain("emit_file '.codex/config.toml'")
    expect(read).toContain("GW_BEGIN")
    expect(read).not.toContain("Authorization")
    expect(buildReadScript([], {})).toContain("for u in ; do")
  })

  test("parseReport handles file states, gateway lines, CRLF and incomplete files", () => {
    const state = '{"version":1,"agents":{}}\n'
    const out = [
      "PROTO 2",
      "ERROR something",
      `KV user ${b64("alice")}`,
      `BIN codex ${b64("")}`,
      "EXISTS .codex 1",
      "EXISTS .grok 0",
      "FILE .claude/settings.json 2",
      "ENDFILE",
      "FILE .claude.json 3",
      "ENDFILE",
      "FILE .codex/config.toml 1",
      ...wrap('model = "m"\n').split("\n"),
      "ENDFILE",
      "FILE .magpie-ssh-agents/state.json 1",
      ...wrap(state).split("\n"),
      "ENDFILE",
      "GW_BEGIN",
      `GW ${b64("http://gw:1")} ${b64("200")}`,
      "GW badline",
      "GW_END",
      "END",
    ].join("\r\n")
    const r = parseReport(out)
    expect(r.proto).toBe(2)
    expect(r.errors).toEqual(["something"])
    expect(r.kv.user).toBe("alice")
    expect(r.bins.codex).toBe("")
    expect(r.exists).toEqual({ ".codex": true, ".grok": false })
    expect(r.fileState).toEqual({
      ".claude/settings.json": 2,
      ".claude.json": 3,
      ".codex/config.toml": 1,
      ".magpie-ssh-agents/state.json": 1,
    })
    expect(r.files[".claude/settings.json"]).toBeNull()
    expect(r.files[".claude.json"]).toBeNull()
    expect(r.files[".codex/config.toml"]).toBe('model = "m"\n')
    expect(r.files[".magpie-ssh-agents/state.json"]).toBe(state)
    expect(r.gateway).toEqual([{ url: "http://gw:1", code: "200" }])
    expect(r.complete).toBe(true)
    const flagged = parseReport("PROTO 1\nGW_BEGIN\n" + `GW ${b64("http://gw:1")} ${b64("401")} 1\nGW ${b64("http://other:1")} ${b64("200")} 0\n` + "GW_END\nEND\n")
    expect(flagged.gateway).toEqual([
      { url: "http://gw:1", code: "401", magpie: true },
      { url: "http://other:1", code: "200", magpie: false },
    ])

    const broken = parseReport("PROTO 1\nFILE .x 1\nAAAA\n")
    expect(broken.complete).toBe(false)
    expect(broken.errors).toContain("incomplete-file")
    expect(broken.files[".x"]).toBeUndefined()
  })

  test("probeRemote decodes a successful report and maps transport errors", async () => {
    const state = JSON.stringify({ version: 1, agents: { codex: { model: "p/m" } } }) + "\n"
    const stdout = [
      "PROTO 1",
      `KV user ${b64("alice")}`,
      `KV home ${b64("/home/alice")}`,
      `KV host ${b64("box")}`,
      `KV os ${b64("Test OS")}`,
      `KV kernel ${b64("Linux 6")}`,
      `KV curl ${b64("1")}`,
      `BIN codex ${b64("/usr/bin/codex")}`,
      "FILE .magpie-ssh-agents/state.json 1",
      ...wrap(state).split("\n"),
      "ENDFILE",
      "FILE .codex/config.toml 1",
      ...wrap('model = "m"\n').split("\n"),
      "ENDFILE",
      "GW_BEGIN",
      `GW ${b64("http://gw:3425")} ${b64("401")}`,
      `GW ${b64("http://gw:3425")} ${b64("200")}`,
      "GW_END",
      "END",
    ].join("\n")
    const res = await probeRemote({ run: async () => ({ code: 0, stdout, stderr: "", timedOut: false }) }, { candidateUrls: [], gatewayKey: "k" })
    expect(res.remote).toEqual({ user: "alice", home: "/home/alice", host: "box", os: "Test OS", kernel: "Linux 6", hasCurl: true })
    expect(res.bins.codex).toBe("/usr/bin/codex")
    expect(res.files[".codex/config.toml"]).toBe('model = "m"\n')
    expect(res.stateText).toBe(state)
    expect(res.gateway).toEqual([
      { url: "http://gw:3425", code: "401" },
      { url: "http://gw:3425", code: "200" },
    ])

    const reject = (run, pattern) => expect(probeRemote({ run }, {})).rejects.toThrow(pattern)
    await reject(async () => ({ code: 0, stdout: "PROTO 1\nERROR base64-missing\nEND\n", stderr: "" }), /缺少 base64/)
    await reject(async () => ({ code: 255, stdout: "", stderr: "Permission denied (publickey)." }), /SSH 认证失败/)
    await reject(async () => ({ code: 255, stdout: "", stderr: "Host key verification failed." }), /主机密钥校验失败/)
    await reject(async () => ({ code: 255, stdout: "", stderr: "ssh: Could not resolve hostname foo" }), /无法解析主机名/)
    await reject(async () => ({ code: 255, stdout: "", stderr: "Connection refused" }), /无法连接 SSH 服务器/)
    await reject(async () => ({ code: 127, stdout: "", stderr: "sh: base64: not found" }), /远端缺少命令/)
    await reject(async () => ({ code: 0, stdout: "PROTO 1\n", stderr: "" }), /探测服务器失败/)
    await reject(async () => ({ code: 0, stdout: "", stderr: "", timedOut: true }), /超时/)
  })

  test("readRemote reports existence, unreadable states and the managed manifest", async () => {
    const state = JSON.stringify({ version: 1, agents: {} }) + "\n"
    const stdout = [
      "PROTO 1",
      "FILE .codex/config.toml 1",
      ...wrap('model = "m"\n').split("\n"),
      "ENDFILE",
      "FILE .grok/config.toml 2",
      "ENDFILE",
      "FILE .magpie-ssh-agents/state.json 1",
      ...wrap(state).split("\n"),
      "ENDFILE",
      "GW_BEGIN",
      `GW ${b64("http://gw:3425")} ${b64("200")}`,
      "GW_END",
      "END",
    ].join("\n")
    const res = await readRemote(
      { run: async () => ({ code: 0, stdout, stderr: "", timedOut: false }) },
      [".codex/config.toml", ".grok/config.toml", ".claude.json"],
      { candidateUrls: ["http://gw:3425"], gatewayKey: "k" }
    )
    expect(res.entries).toEqual({
      ".codex/config.toml": { exists: true, content: 'model = "m"\n' },
      ".grok/config.toml": { exists: true, content: null },
      ".claude.json": { exists: false, content: null },
    })
    expect(res.stateText).toBe(state)
    expect(res.gateway).toEqual([{ url: "http://gw:3425", code: "200" }])

    await expect(
      readRemote({ run: async () => ({ code: 0, stdout: "PROTO 1\n", stderr: "" }) }, [], {})
    ).rejects.toThrow(/读取远端文件失败/)
  })
})

describe("action summaries and preconditions", () => {
  const raw = {
    remote: { user: "alice", home: "/home/alice", host: "box", os: "Linux" },
    bins: { codex: "/usr/bin/codex", claude: "" },
    exists: { ".codex": true, ".claude": true, ".config/opencode/opencode.jsonc": true },
    files: {
      ".claude/settings.json": JSON.stringify({ model: "prov/m1", env: { ANTHROPIC_BASE_URL: "http://192.168.1.10:3425" } }),
      ".codex/config.toml":
        'model = "p/m"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://192.168.1.10:3425/v1"\n',
      ".config/opencode/opencode.jsonc": '{"model":"acme/m","provider":{"acme":{"options":{"baseURL":"http://other:1/v1"}}}}',
    },
    stateText: JSON.stringify({
      version: 1,
      agents: {
        codex: {
          model: "p/m",
          effort: "high",
          gateway: "http://192.168.1.10:3425",
          connectedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      },
    }),
    gateway: [
      { url: "http://192.168.1.10:3425", code: "401" },
      { url: "http://192.168.1.10:3425", code: "200" },
    ],
  }

  test("summarizeProbe computes detection, gateway preference, linking and managed state", () => {
    const p = summarizeProbe(raw, {
      server: { gatewayUrl: "http://192.168.1.10:3425" },
      candidateUrls: ["http://192.168.1.10:3425"],
    })
    expect(p.ok).toBe(true)
    expect(p.probedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(p.remote).toEqual(raw.remote)
    expect(p.gateway).toEqual({
      candidates: raw.gateway,
      reachable: ["http://192.168.1.10:3425"],
      preferred: "http://192.168.1.10:3425",
    })
    const byId = Object.fromEntries(p.agents.map((a) => [a.id, a]))
    expect(byId.codex).toMatchObject({
      detected: true,
      linked: true,
      managedByPlugin: true,
      effortSupported: true,
      freshOnly: false,
      configPath: "~/.codex/config.toml",
    })
    expect(byId.codex.managed).toEqual({
      model: "p/m",
      effort: "high",
      gateway: "http://192.168.1.10:3425",
      connectedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    })
    expect(byId.claude).toMatchObject({ detected: true, linked: true, managedByPlugin: false, managed: null, effortSupported: false })
    expect(byId.opencode).toMatchObject({
      detected: true,
      linked: false,
      configPath: "~/.config/opencode/opencode.jsonc",
      effortSupported: false,
    })
    expect(byId.opencode.connection).toMatchObject({ model: "acme/m", baseUrl: "http://other:1/v1", provider: "acme" })
    expect(byId.grok.detected).toBe(false)
    expect(byId.dsh).toMatchObject({ detected: false, freshOnly: true })
  })

  test("summarizeProbe prefers the first reachable gateway and handles empty probes", () => {
    const p = summarizeProbe(
      {
        ...raw,
        gateway: [
          { url: "http://192.168.1.10:3425", code: "000" },
          { url: "http://10.0.0.2:3425", code: "200" },
        ],
      },
      { server: { gatewayUrl: "http://192.168.1.10:3425" } }
    )
    expect(p.gateway.preferred).toBe("http://10.0.0.2:3425")
    expect(p.agents.find((a) => a.id === "codex").linked).toBe(true)
    expect(summarizeProbe(raw, {}).agents.find((a) => a.id === "codex").linked).toBe(false)

    const none = summarizeProbe({}, {})
    expect(none.gateway).toEqual({ candidates: [], reachable: [], preferred: "" })
    expect(none.agents.every((a) => !a.detected)).toBe(true)
  })

  test("connectAgent and disconnectAgent validate inputs before touching the transport", async () => {
    const transport = { run: async () => { throw new Error("transport should not be called") } }
    await expect(connectAgent(transport, {}, { agentId: "unknown", modelId: "m" })).rejects.toThrow(/不支持的 agent/)
    await expect(connectAgent(transport, { gatewayKey: "k" }, { agentId: "codex", modelId: "" })).rejects.toThrow(/请选择一个模型/)
    await expect(connectAgent(transport, {}, { agentId: "codex", modelId: "m" })).rejects.toThrow(/网关密钥/)
    await expect(
      connectAgent(transport, { gatewayKey: "k" }, { agentId: "claude", modelId: "m", effort: "high" })
    ).rejects.toThrow(/不支持设置推理强度/)
    await expect(
      connectAgent(transport, { gatewayKey: "k", modelInfo: { reasoningLevels: ["low"] } }, { agentId: "codex", modelId: "m", effort: "high" })
    ).rejects.toThrow(/不支持推理强度/)
    await expect(disconnectAgent(transport, {}, { agentId: "unknown" })).rejects.toThrow(/不支持的 agent/)
  })

  test("connectAgent only writes the key for an explicit or identified Magpie gateway", async () => {
    const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64")
    const reportFor = (url, flag) => ["PROTO 1", "GW_BEGIN", `GW ${b64(url)} ${b64("401")} ${flag}`, "GW_END", "END"].join("\n")
    const transportFor = (url, flag) => ({
      run: async (script) => {
        if (script.includes("GW_BEGIN")) return { code: 0, stdout: reportFor(url, flag), stderr: "", timedOut: false }
        return { code: 0, stdout: "OK\n", stderr: "", timedOut: false }
      },
    })
    const base = { gatewayKey: "k", modelInfo: { reasoningLevels: [] }, candidateUrls: ["http://10.0.0.5:3425"] }
    await expect(
      connectAgent(transportFor("http://10.0.0.5:3425", 0), base, { agentId: "grok", modelId: "prov/m1" })
    ).rejects.toThrow(/无法访问本机 Magpie 网关/)
    // An address the user typed (server or plugin option) may be used.
    const explicit = await connectAgent(
      transportFor("http://10.0.0.5:3425", 0),
      { ...base, server: { gatewayUrl: "http://10.0.0.5:3425" } },
      { agentId: "grok", modelId: "prov/m1" }
    )
    expect(explicit.gatewayUrl).toBe("http://10.0.0.5:3425")
    // An autodetected candidate needs to identify itself as Magpie.
    const identified = await connectAgent(
      transportFor("http://10.0.0.5:3425", 1),
      base,
      { agentId: "grok", modelId: "prov/m1" }
    )
    expect(identified.gatewayUrl).toBe("http://10.0.0.5:3425")
  })

  test("connectAgent explains unreachable gateway errors", async () => {
    const reportFor = (code) => {
      const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64")
      return ["PROTO 1", "GW_BEGIN", `GW ${b64("http://gw:1")} ${b64(code)}`, "GW_END", "END"].join("\n")
    }
    const transportFor = (code) => ({
      run: async () => ({ code: 0, stdout: reportFor(code), stderr: "", timedOut: false }),
    })
    const cfg = { gatewayKey: "k", candidateUrls: ["http://gw:1"] }
    await expect(connectAgent(transportFor("000"), cfg, { agentId: "codex", modelId: "prov/m1" })).rejects.toThrow(
      /无法访问本机 Magpie 网关/
    )
  })
})
