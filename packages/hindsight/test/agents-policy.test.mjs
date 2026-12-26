import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { discoverAgents } from "../lib/agents.mjs";
import { agentPolicy, configuration } from "../lib/config.mjs";

async function fixture(t, files, env = {}) {
  const home = await mkdtemp(join(tmpdir(), "magpie-agent-policy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const [file, data] of Object.entries(files)) {
    const path = join(home, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof data === "string" ? data : JSON.stringify(data));
  }
  return discoverAgents({ home, configDir: join(home, ".config", "magpie"), env });
}

const nested = command => [{ hooks: [{ type: "command", command }] }];
const hooks = (prompt, stop) => ({
  hooks: { UserPromptSubmit: nested(prompt), Stop: nested(stop) }
});
const codex = hooks("hindsight-codex-hook", "node /tmp/coding-agents/dist/codex-stop-hook.js");
const disabled = { autoInject: "none", retainSessions: false };
const states = native => [native.recall, native.capture];

test("Codex official CLI, npm shim and quoted JS paths obey the same harness switches", async t => {
  for (const config of [codex, hooks('"C:\\Program Files\\node.exe" "C:\\My Dir\\dist\\codex-hook.js"',
    "node /tmp/.hindsight/coding-agents/dist/codex-stop-hook.js"), hooks("hindsight-codex-hook.cmd", "hindsight-codex-stop-hook")]) {
    const { native } = await fixture(t, {
      ".codex/hooks.json": config,
      ".hindsight/coding-agent.json": { bankId: "shared", harnesses: { codex: disabled } }
    });
    assert.deepEqual(states(native.codex), ["inactive", "inactive"]);
    assert.equal(native.codex.bank, "shared");
    assert.equal(native.codex.evidence, "wired");
  }
});

test("custom scripts remain independent of official switches, in either direction", async t => {
  for (const [prompt, stop, expected] of [
    ["python hooks/hindsight_recall.py", "node /tmp/.hindsight/dist/codex-stop-hook.js", ["active", "inactive"]],
    ["hindsight-codex-hook", "python hooks/hindsight_retain.py", ["inactive", "active"]]
  ]) {
    const { native } = await fixture(t, {
      ".codex/hooks.json": { description: "codex-hook.js", ...hooks(prompt, stop) },
      ".hindsight/coding-agent.json": { disabled: true, bankId: "official" }
    });
    assert.deepEqual(states(native.codex), expected);
    assert.equal(native.codex.evidence, "custom-hook");
    assert.equal(native.codex.bank, "");
  }
});

test("unrecognized wrappers, arguments and unrelated event handlers cannot establish activation", async t => {
  const { native } = await fixture(t, {
    ".codex/hooks.json": hooks("echo hindsight-codex-hook", "node .hindsight/unknown.js"),
    ".claude/settings.json": { hooks: { SessionStart: nested("hindsight-claude-hook") } },
    ".hindsight/coding-agent.json": disabled
  });
  assert.deepEqual(states(native.codex), ["unknown", "unknown"]);
  assert.equal(agentPolicy(configuration({ capture: true }), "codex", native.codex).recall.owner, "pending");
  assert.deepEqual(states(native.claude), ["inactive", "unknown"]);
});

test("Codex honors both feature keys and ignores unrelated TOML tables", async t => {
  for (const [toml, state] of [
    ["[features]\nhooks = false # user setting", "inactive"],
    ["[features]\ncodex_hooks = false", "inactive"],
    ["features.hooks = false", "inactive"],
    ["[features]\nhooks = true\n[other]\nhooks = false", "active"]
  ]) {
    const { native } = await fixture(t, { ".codex/hooks.json": codex, ".codex/config.toml": toml });
    assert.deepEqual(states(native.codex), [state, state]);
  }
});

test("conflicting flags, inline events and scoped overrides cannot silently opt into gateway writes", async t => {
  for (const [toml, overrides, expected] of [
    ["[features]\nhooks=true\ncodex_hooks=false", {}, ["unknown", "unknown"]],
    ["[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ncommand='hindsight_retain'", {}, ["active", "unknown"]],
    ["[hooks]\nUserPromptSubmit=[]", {}, ["unknown", "inactive"]],
    ["[hooks.state]\n# hindsight trust entries", {}, ["active", "inactive"]],
    ["", { paths: { "/projects": { retainSessions: true, autoInject: "none" } } }, ["unknown", "unknown"]]
  ]) {
    const { native } = await fixture(t, {
      ".codex/hooks.json": codex, ".codex/config.toml": toml,
      ".hindsight/coding-agent.json": { retainSessions: false, ...overrides }
    });
    assert.deepEqual(states(native.codex), expected);
  }
});

test("environment defaults yield to config files and per-harness overrides", async t => {
  const { native } = await fixture(t, {
    ".codex/hooks.json": codex,
    ".claude/settings.json": hooks("hindsight-claude-hook", "node /tmp/dist/claude-stop-hook.js"),
    ".hindsight/coding-agent.json": { disabled: false, harnesses: { codex: { autoInject: "recall" } } }
  }, { HINDSIGHT_DISABLED: "yes", HINDSIGHT_AUTO_INJECT: "none", HINDSIGHT_RETAIN_SESSIONS: "0" });
  assert.deepEqual(states(native.codex), ["active", "inactive"]);
  assert.deepEqual(states(native.claude), ["inactive", "inactive"]);
});

test("legacy Copilot events and Claude's global disable switch remain distinct", async t => {
  const { native } = await fixture(t, {
    ".copilot/hooks/hindsight-coding-agents.json": { hooks: {
      userPromptSubmitted: [{ command: "hindsight-copilot-hook" }],
      sessionEnd: [{ command: "hindsight-copilot-stop-hook" }]
    } },
    ".claude/settings.json": { disableAllHooks: true, ...hooks("hindsight-claude-hook", "hindsight-claude-stop-hook") },
    ".codex/hooks.json": { hooks: { UserPromptSubmit: [{ enabled: false, command: "hindsight-codex-hook" }] } }
  });
  assert.deepEqual(states(native.copilot), ["active", "active"]);
  assert.deepEqual(states(native.claude), ["inactive", "inactive"]);
  assert.deepEqual(states(native.codex), ["unknown", "unknown"]);
});

test("CLI clients use their own hook locations, lifecycle events and harness overrides", async t => {
  const { native, agents } = await fixture(t, {
    ".cursor/hooks.json": { version: 1, hooks: {
      beforeSubmitPrompt: [{ command: "hindsight-cursor-hook" }], stop: [{ command: "hindsight-cursor-stop-hook" }]
    } },
    ".copilot/hooks/hindsight-coding-agents.json": { version: 1, hooks: {
      userPromptTransformed: [{ command: "node /tmp/dist/copilot-hook.js" }],
      agentStop: [{ command: "node /tmp/dist/copilot-stop-hook.js" }]
    } },
    ".gemini/config/hooks.json": { "coding-agents": {
      PreInvocation: nested("node /tmp/dist/antigravity-hook.js"), Stop: nested("node /tmp/dist/antigravity-stop-hook.js")
    } },
    ".workbuddy/settings.json": hooks("hindsight-workbuddy-hook", "hindsight-workbuddy-stop-hook"),
    ".codebuddy/settings.json": hooks("hindsight-codebuddy-hook", "hindsight-codebuddy-stop-hook"),
    ".hindsight/coding-agent.json": { harnesses: {
      "cursor-cli": { autoInject: "none" }, "copilot-cli": { retainSessions: false },
      "antigravity-cli": { autoReflect: false }, codebuddy: { disabled: true }
    } }
  });
  assert.deepEqual(states(native.cursor), ["inactive", "active"]);
  assert.deepEqual(states(native.copilot), ["active", "inactive"]);
  assert.deepEqual(states(native.agy), ["inactive", "active"]);
  assert.equal(agents.find(item => item.id === "agy").installed, true);
  assert.equal(native.gemini.evidence, "unsupported");
  assert.deepEqual(states(native.workbuddy), ["active", "active"]);
  assert.deepEqual(states(native.codebuddy), ["inactive", "inactive"]);
});
