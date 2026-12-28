// Runs the suites in test/ (brought over from gitxm/yce-magpie-agy, MIT), each
// in a bun process of its own: they mock node:child_process, move the clock and
// set the bridge's environment, and smoke.mjs ends with process.exit.
import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const dir = path.join(import.meta.dir, "test")
const hook = path.join(dir, "cp-hook.mjs")

function run(args, timeout, env = {}) {
  const result = Bun.spawnSync({ cmd: [process.execPath, ...args], cwd: dir, env: { ...process.env, AGY_BRIDGE_STORED_SIGNIN: "skip", ...env }, stdout: "pipe", stderr: "pipe", timeout })
  const output = result.stdout.toString() + result.stderr.toString()
  if (result.exitCode !== 0) console.error(output)
  return { code: result.exitCode, output }
}

for (const [name, mocks] of [
  ["platform.mjs", true],
  ["away-folder.mjs", false],
  ["mei-temp.mjs", false],
  ["compat.mjs", true],
  ["prefill.mjs", false],
  ["images.mjs", false],
  ["usage.mjs", true],
  ["signin.mjs", false],
  ["catalog.mjs", false],
  ["levels.mjs", false],
  ["local-models.mjs", false],
  ["degraded-session.mjs", false],
  ["step-usage.mjs", false],
  ["tool-schema.mjs", false],
  ["tool-summary.mjs", false],
  ["call-mcp-tool.mjs", false],
  ["usage-settlement.mjs", false],
  ["steer-in-session.mjs", false],
  ["dropped-call.mjs", false],
  ["dropped-step.mjs", false],
  ["rebase-resume.mjs", false],
  ["failed-step-kept.mjs", false],
  ["superseded-result.mjs", false],
  ["repeat-batch.mjs", false],
  ["planned-tools.mjs", false],
  ["bare-empty-ending.mjs", false],
  ["compaction-loop.mjs", false],
  ["unmatched-results.mjs", false],
  ["conversation-key.mjs", false],
  ["history-rewrite.mjs", false],
  ["windows-nc.mjs", false],
  ["spare.mjs", false],
  ["account-scope.mjs", false],
  ["import-concurrency.mjs", false],
  ["stateless-reuse.mjs", false],
  ["tools-listed.mjs", false],
  ["mcp-list-read.mjs", false],
  ["long-tool-names.mjs", false],
  ["bridge-heal.mjs", false],
  ["slash-commands.mjs", false],
  ["concurrent-convs.mjs", false],
  ["concurrent-fork.mjs", false],
  ["masking-drift.mjs", false],
  ["spilled-output.mjs", false],
  ["web-search.mjs", false],
  ["hosted-search.mjs", false],
  ["native-search.mjs", false],
  ["tool-result-prefill.mjs", false],
  ["tool-step-retry.mjs", false],
  ["image-bytes.mjs", false],
  ["invalid-prompt.mjs", false],
  ["media-limit.mjs", false],
  ["dsh-replay-state.mjs", false],
  ["duplicate-result-notice.mjs", false],
  ["image-slim.mjs", false],
  ["transient-history.mjs", false],
  ["collapsed-tool-output.mjs", false],
  ["prompt-suggestion.mjs", false],
  ["agent-summary.mjs", false],
  ["seed-replay.mjs", false],
  ["session-continuity.mjs", false],
  ["park-reread.mjs", false],
  ["same-opening.mjs", false],
  ["claude-code-sessions.mjs", false],
  ["media-input.mjs", false],
  ["default-agent.mjs", false],
  ["no-magpie-upstream.mjs", false],
  ["workspace-handoff.mjs", false],
  ["late-after-reply.mjs", false],
  ["restart-resume.mjs", false],
  ["idle-reuse.mjs", false],
  ["session-mcp.mjs", false],
  ["status-ending.mjs", false],
  ["estimate-booked.mjs", false],
  ["history-gc.mjs", false],
  ["shim-noexec.mjs", false],
  ["owed-usage.mjs", false],
  ["unified.mjs", false],
]) {
  test(`test/${name}`, () => {
    // bun's 5s default per test is a fixed wait these process-spawning tests
    // overrun on a loaded machine; the 240s run bounds a real hang.
    const { code, output } = run(["test", "--timeout", "120000", ...(mocks ? ["--preload", hook] : []), `./${name}`], 240_000)
    expect(output).toMatch(/\b[1-9]\d* pass\b/)
    expect(code).toBe(0)
  }, 250_000)
}


test("test/re2-pattern-unit.mjs", () => {
  const { code, output } = run([path.join(dir, "re2-pattern-unit.mjs")], 60_000)
  expect(output).toMatch(/ALL OK/)
  expect(code).toBe(0)
}, 70_000)

test("test/image-signature-unit.mjs", () => {
  const { code, output } = run([path.join(dir, "image-signature-unit.mjs")], 60_000)
  expect(output).toMatch(/ALL OK/)
  expect(code).toBe(0)
}, 70_000)

test("test/smoke.mjs against a fake agy", () => {
  // Bun reads the home at startup. Keep host gateway settings and saved
  // accounts out of this subprocess's fake account tests.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agy-smoke-home-"))
  try {
    const env = {
      HOME: home, USERPROFILE: home, XDG_STATE_HOME: path.join(home, "state"),
      // Invalid overrides must leave the four probes and eight links intact.
      AGY_CLI_IMPORT_CONCURRENCY: "0", AGY_CLI_OAUTH_CONCURRENCY: "1.5",
    }
    const { code, output } = run([path.join(dir, "smoke.mjs")], 240_000, env)
    expect(output).toMatch(/ALL OK \(\d+ checks\)/)
    expect(code).toBe(0)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}, 250_000)

test("test/array-items-unit.mjs", () => {
  const { code, output } = run([path.join(dir, "array-items-unit.mjs")], 60_000)
  expect(output).toMatch(/ALL OK/)
  expect(code).toBe(0)
}, 70_000)

test("test/documents-unit.mjs", () => {
  const { code, output } = run([path.join(dir, "documents-unit.mjs")], 60_000)
  expect(output).toMatch(/ALL OK/)
  expect(code).toBe(0)
}, 70_000)
