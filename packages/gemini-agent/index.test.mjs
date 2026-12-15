// Cross-platform (macOS + Linux CI) unit tests for GeminiAgent Magpie tools plugin.
// Compatible with both `bun test` (magpie-community/plugins CI) and `node --test`.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import * as mod from "./index.mjs"
import {
  GeminiAgentToolError,
  STRICT_BACKGROUND_BLOCKED_CODE,
  buildCallerId,
  checkPlatform,
  invokeBridge,
} from "./magpie_plugin/bridge.mjs"

test("exports only plugin factory function and async-only 55s-safe tool schemas", async () => {
  const keys = Object.keys(mod)
  assert.deepEqual(keys, ["GeminiAgentTools"])
  assert.equal(typeof mod.GeminiAgentTools, "function")

  const hooks = await mod.GeminiAgentTools({ agent: "claude" })
  assert.equal(typeof hooks.tool, "object")
  const names = Object.keys(hooks.tool)
  assert.deepEqual(
    names.sort(),
    [
      "cancel",
      "capabilities",
      "get_result",
      "get_task",
      "manage_pool",
      "prepare_pool",
      "status",
      "submit",
      "submit_followup",
    ],
  )
  // Long-blocking sync wrappers must NOT be exposed to Magpie tools (55s ToolTimeout).
  assert.equal("dispatch" in hooks.tool, false)
  assert.equal("followup" in hooks.tool, false)
  assert.equal("rename_slot" in hooks.tool, false)

  for (const [name, tool] of Object.entries(hooks.tool)) {
    assert.match(name, /^[A-Za-z0-9_-]{1,48}$/)
    assert.equal(typeof tool.description, "string")
    assert.ok(tool.description.length > 10)
    assert.equal(typeof tool.execute, "function")
    assert.equal(tool.args?.type, "object")
  }
  assert.match(hooks.tool.submit.description, /Never place API keys/i)
  assert.match(hooks.tool.submit.description, /all_busy/i)
  assert.match(hooks.tool.submit.description, /host_app/i)
  assert.match(hooks.tool.submit.description, /wait_seconds/i)
  assert.equal(hooks.tool.submit.args?.properties?.wait_seconds?.type, "number")
  assert.match(hooks.tool.submit_followup.description, /reusing/i)
  assert.equal(hooks.tool.submit_followup.args?.properties?.wait_seconds?.type, "number")
  assert.match(hooks.tool.get_task.description, /waiting_approval/i)
  assert.match(hooks.tool.get_task.description, /wait_seconds/i)
  assert.equal(hooks.tool.get_task.args?.properties?.wait_seconds?.type, "number")
  assert.match(hooks.tool.get_result.description, /include_patch=true/i)
  assert.match(hooks.tool.capabilities.description, /next_steps/i)
  assert.match(hooks.tool.capabilities.description, /slots_summary/i)
  assert.match(hooks.tool.prepare_pool.description, /without looping/i)
  assert.match(hooks.tool.manage_pool.description, /reset_circuit/i)
  assert.deepEqual(hooks.tool.manage_pool.args?.properties?.action?.enum, [
    "list",
    "unquarantine",
    "reset_circuit",
    "rename_slot",
  ])
  assert.match(hooks.tool.status.description, /recent_terminal_tasks/i)
  assert.equal(hooks.tool.prepare_pool.args?.properties?.name?.type, "string")
})

test("prepare_pool and manage_pool(rename_slot) disabled throw GeminiAgentToolError with code 12 (isError: true)", async () => {
  const prev = process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL
  const prevAuto = process.env.GEMINI_AGENT_AUTO_PREPARE_SLOT
  delete process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL
  delete process.env.GEMINI_AGENT_AUTO_PREPARE_SLOT
  try {
    const hooks = await mod.GeminiAgentTools({ agent: "codex" }, { allowPreparePool: false, autoPrepareSlot: false })
    await assert.rejects(
      async () => {
        await hooks.tool.prepare_pool.execute({ dir: "/tmp/nonexistent", count: 1 }, { agent: "codex" })
      },
      (err) => {
        assert.ok(err instanceof GeminiAgentToolError)
        assert.equal(err.code, STRICT_BACKGROUND_BLOCKED_CODE)
        assert.equal(err.code, 12)
        assert.match(err.message, /allowPreparePool=true/)
        assert.match(err.message, /PYTHONPATH=.*python3 -m gemini_agent\.cli/)
        return true
      },
    )
    await assert.rejects(
      async () => {
        await hooks.tool.manage_pool.execute(
          { action: "rename_slot", conv_id: "sidebar.conversation.c_demo", name: "New" },
          { agent: "codex" },
        )
      },
      (err) => {
        assert.ok(err instanceof GeminiAgentToolError)
        assert.equal(err.code, 12)
        assert.match(err.message, /allowPreparePool=true/)
        return true
      },
    )
    // Even when autoPrepareSlot=true, rename_slot remains strictly gated on allowPreparePool=true.
    const hooksAutoOnly = await mod.GeminiAgentTools(
      { agent: "codex" },
      { allowPreparePool: false, autoPrepareSlot: true },
    )
    await assert.rejects(
      async () => {
        await hooksAutoOnly.tool.manage_pool.execute(
          { action: "rename_slot", conv_id: "sidebar.conversation.c_demo", name: "New" },
          { agent: "codex" },
        )
      },
      (err) => {
        assert.ok(err instanceof GeminiAgentToolError)
        assert.equal(err.code, 12)
        return true
      },
    )
  } finally {
    if (prev !== undefined) process.env.GEMINI_AGENT_ALLOW_PREPARE_POOL = prev
    if (prevAuto !== undefined) process.env.GEMINI_AGENT_AUTO_PREPARE_SLOT = prevAuto
  }
})

test("buildCallerId isolates callers and rejects wildcards", () => {
  assert.equal(buildCallerId({ agent: "claude" }, {}), "magpie_claude")
  assert.equal(buildCallerId({ agent: "*" }, {}), "magpie_tools")
  assert.equal(buildCallerId({}, { agent: "  " }), "magpie_tools")
  assert.equal(buildCallerId({ agent: "Cursor/Agent 1" }, {}), "magpie_Cursor_Agent_1")
})

test("non-macOS platforms throw GeminiAgentToolError without spawning python", async () => {
  assert.equal(checkPlatform("darwin"), null)
  const linuxErr = checkPlatform("linux")
  assert.equal(linuxErr.ok, false)
  assert.match(linuxErr.error, /macOS/)

  await assert.rejects(
    async () => {
      await invokeBridge("capabilities", {}, { agent: "ci" }, {}, { platform: "linux" })
    },
    (err) => {
      assert.ok(err instanceof GeminiAgentToolError)
      assert.match(err.message, /macOS/)
      return true
    },
  )
})

test("bridge surfaces python tool failures as thrown errors and honors AbortSignal", async () => {
  // Pre-aborted signal rejects immediately without spawning a lingering job.
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    async () => {
      await invokeBridge("capabilities", {}, { agent: "ci", abort: ac.signal }, {}, { platform: "darwin" })
    },
    /aborted/i,
  )

  // Invalid tool argument returned by plugin_bridge.py must throw GeminiAgentToolError (so Magpie sets isError: true).
  const tmpState = mkdtempSync(join(tmpdir(), "ga-js-bridge-"))
  const prevState = process.env.GEMINI_AGENT_STATE_DIR
  process.env.GEMINI_AGENT_STATE_DIR = tmpState
  try {
    await assert.rejects(
      async () => {
        await invokeBridge("submit", { dir: "", brief_text: "" }, { agent: "ci" }, {}, { platform: "darwin" })
      },
      (err) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /dir|brief_text|ok":false/i)
        return true
      },
    )
  } finally {
    if (prevState === undefined) delete process.env.GEMINI_AGENT_STATE_DIR
    else process.env.GEMINI_AGENT_STATE_DIR = prevState
    rmSync(tmpState, { recursive: true, force: true })
  }
})
