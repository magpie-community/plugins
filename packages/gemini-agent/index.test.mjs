// Cross-platform unit tests for @magpie-community/tools-gemini-agent.
// Runs cleanly on Linux CI and macOS without touching real HOME or Gemini.app.
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import * as mod from "./index.mjs"
import { buildCallerId, checkPlatform, invokeBridge } from "./magpie_plugin/bridge.mjs"

const ALL_TOOLS = [
  "submit",
  "submit_followup",
  "get_task",
  "get_result",
  "cancel",
  "capabilities",
  "prepare_pool",
  "dispatch",
  "followup",
  "status",
]

test("exports only plugin factory function and valid tool schemas", async () => {
  assert.deepEqual(Object.keys(mod), ["GeminiAgentTools"])
  assert.equal(typeof mod.GeminiAgentTools, "function")

  const hooks = await mod.GeminiAgentTools({ agent: "claude" })
  assert.equal(typeof hooks.tool, "object")
  assert.deepEqual(Object.keys(hooks.tool).sort(), [...ALL_TOOLS].sort())
  for (const [name, tool] of Object.entries(hooks.tool)) {
    assert.match(name, /^[A-Za-z0-9_-]{1,48}$/)
    assert.equal(typeof tool.description, "string")
    assert.ok(tool.description.length > 10)
    assert.equal(typeof tool.execute, "function")
    assert.equal(tool.args?.type, "object")
  }
})

test("prepare_pool is disabled by default to preserve strict zero-popup mode", async () => {
  const prev = process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL
  delete process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL
  try {
    const hooks = await mod.GeminiAgentTools({ agent: "codex" }, { allowPreparePool: false })
    const res = await hooks.tool.prepare_pool.execute({ dir: "/tmp/demo", count: 1 }, { agent: "codex" })
    assert.equal(res.ok, false)
    assert.equal(res.code, 15)
    assert.match(res.error, /allowPreparePool=true/)
  } finally {
    if (prev !== undefined) process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL = prev
  }
})

test("buildCallerId isolates callers and rejects wildcards", () => {
  assert.equal(buildCallerId({ agent: "claude" }, {}), "magpie_claude")
  assert.equal(buildCallerId({ agent: "*" }, {}), "magpie_tools")
  assert.equal(buildCallerId({}, { agent: "   " }), "magpie_tools")
  assert.equal(buildCallerId({ agent: "Cursor/Agent 1" }, {}), "magpie_Cursor_Agent_1")
})

test("non-macOS platforms fail gracefully without spawning python", async () => {
  assert.equal(checkPlatform("darwin"), null)
  const linuxErr = checkPlatform("linux")
  assert.equal(linuxErr.ok, false)
  assert.match(linuxErr.error, /macOS/)

  const res = await invokeBridge("capabilities", {}, { agent: "ci" }, {}, { platform: "linux" })
  assert.equal(res.ok, false)
  assert.match(res.error, /macOS/)
})

test("every tool execute forwards payload cleanly via stub bridge", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ga-magpie-stub-"))
  const stub = join(scratch, "fake-python.sh")
  writeFileSync(
    stub,
    `#!/bin/sh
cat <<'EOF'
{"ok":true,"is_error":false,"result":{"ok":true,"stub":true}}
EOF
`,
    "utf8",
  )
  chmodSync(stub, 0o755)
  const prevPy = process.env.GEMINI_AGENT_PYTHON
  process.env.GEMINI_AGENT_PYTHON = stub
  try {
    const hooks = await mod.GeminiAgentTools({ agent: "claude" }, { allowPreparePool: true })
    const sampleArgs = {
      submit: { dir: "/tmp/proj", brief_text: "read-only check" },
      submit_followup: { conv_id: "c_1", dir: "/tmp/proj", text: "more details" },
      get_task: { task_id: "t_1" },
      get_result: { task_id: "t_1" },
      cancel: { task_id: "t_1" },
      capabilities: {},
      prepare_pool: { dir: "/tmp/proj", count: 1 },
      dispatch: { dir: "/tmp/proj", brief_text: "sync check" },
      followup: { conv_id: "c_1", dir: "/tmp/proj", text: "sync followup" },
      status: { all: false },
    }
    for (const name of ALL_TOOLS) {
      const res = await hooks.tool[name].execute(sampleArgs[name], { agent: "claude" })
      if (process.platform === "darwin") {
        assert.equal(res.ok, true, `${name} should succeed via stub on macOS`)
        assert.equal(res.stub, true)
      } else {
        assert.equal(res.ok, false, `${name} should report macOS requirement on non-macOS`)
        assert.match(res.error, /macOS/)
      }
    }
  } finally {
    if (prevPy === undefined) delete process.env.GEMINI_AGENT_PYTHON
    else process.env.GEMINI_AGENT_PYTHON = prevPy
    rmSync(scratch, { recursive: true, force: true })
  }
})
