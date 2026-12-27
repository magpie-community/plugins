import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoverAgents, discoveredNative } from "../lib/agents.mjs";
import { createActivity } from "../lib/activity.mjs";
import { agentPolicy, configuration } from "../lib/config.mjs";

test("agent discovery reports installation, policy evidence and native events without exporting log text", async () => {
  const home = await mkdtemp(join(tmpdir(), "magpie-hindsight-inventory-"));
  const configDir = join(home, ".config", "magpie");
  const fixture = {
    ".config/magpie/applied.json": { hermes: { secret: "fixture-value" }, opencode: {} },
    ".hermes/config.yaml": "memory:\n  provider: hindsight\n",
    ".hermes/hindsight/config.json": { bank_id: "hermes", auto_recall: false },
    ".dsh/cordis.patch.yml": "- insert:\n    - id: hindsight\n      name: fixture\n",
    ".hindsight/coding-agent.json": { retainSessions: true, harnesses: { dsh: { retainSessions: false } } },
    ".hindsight/coding-agents-logs/usage.jsonl": JSON.stringify({
      ts: new Date().toISOString(), harness: "dsh", calls: ["hindsight_reflect"], query: "fixture-query"
    }) + "\n"
  };
  for (const [name, content] of Object.entries(fixture)) {
    const path = join(home, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  const data = await discoverAgents({ home, configDir, env: {} });
  assert.equal(data.native.hermes.recall, "inactive");
  assert.equal(data.native.hermes.capture, "active");
  assert.equal(data.native.dsh.recall, "active");
  assert.equal(data.native.dsh.capture, "inactive");
  assert.equal(data.agents.find(agent => agent.id === "dsh").activity.tools, 1);
  assert.ok(data.agents.find(agent => agent.id === "opencode").connected);
  assert.doesNotMatch(JSON.stringify(data), /fixture-value|fixture-query/);
});

test("gateway activity reports counts and config revision without submitting conversation data", async () => {
  const time = new Date("2026-08-01T01:02:00Z").getTime();
  const dir = await mkdtemp(join(tmpdir(), "magpie-hindsight-activity-"));
  const events = createActivity({ dir, clock: () => time });
  events.observe({ agent: "claude", action: "request", code: "seen", revision: "346789bc4321", bank: "hermes" });
  events.observe({ agent: "claude", action: "recall", code: "hit", bank: "hermes", bytes: 300 });
  const data = await events.summary();
  assert.equal(data.runtime.revision, "346789bc4321");
  assert.equal(data.rows.find(row => row.code === "hit").n, 1);
  assert.equal(data.rows.find(row => row.code === "hit").bytes, 300);
  assert.ok(Array.isArray(data.series) && data.series.length >= 2);
});

test("inventory distinguishes Windows Hermes, custom Codex hooks, OpenCode JSONC and DSH profiles", async () => {
  const home = await mkdtemp(join(tmpdir(), "magpie-hindsight-profile-detection-"));
  const configDir = join(home, ".config", "magpie");
  const fixture = {
    ".config/magpie/applied.json": { hermes: {}, dsh: {}, codex: {}, opencode: {}, mimocode: {}, codebuddy: {} },
    ".hermes/config.yaml": "model: default\n",
    "AppData/Local/hermes/config.yaml": "memory:\n  provider: hindsight\n",
    "AppData/Local/hermes/hindsight/config.json": JSON.stringify({ bank_id: "hermes", auto_recall: true, auto_retain: false }),
    ".dsh/profiles/desktop/cordis.patch.yml": "- insert:\n    - id: hindsight\n      name: fixture\n",
    ".codex/hooks.json": JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ command: "python hooks/hindsight_recall.py" }] }] } }),
    ".config/opencode/opencode.jsonc": '{ /* plugin */ "plugin": ["file:///C:/fixture/.hindsight/coding-agents/index.js",], }',
    ".codebuddy/settings.json": "{}"
  };
  for (const [name, content] of Object.entries(fixture)) {
    const path = join(home, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  const data = await discoverAgents({ home, configDir, env: {} });
  assert.deepEqual(data.native.hermes, { recall: "active", capture: "inactive", bank: "hermes", variableBank: false, evidence: "hermes-provider" });
  assert.equal(data.native.dsh.recall, "active");
  assert.equal(data.native.codex.evidence, "custom-hook");
  assert.equal(data.native.codex.recall, "active");
  assert.equal(data.native.codex.capture, "unknown");
  assert.equal(data.native.opencode.recall, "active");
  assert.equal(data.native.mimocode.evidence, "unsupported");
  assert.equal(data.native.codebuddy.recall, "inactive");
  assert.equal(data.native.codebuddy.capture, "unknown");
  await writeFile(join(home, ".hermes/config.yaml"), "memory:\n  provider: hindsight\n");
  await mkdir(join(home, ".hermes/hindsight"), { recursive: true });
  await writeFile(join(home, ".hermes/hindsight/config.json"), JSON.stringify({
    bank_id: "hermes", auto_recall: false, auto_retain: false
  }));
  const conflictingHermes = (await discoverAgents({ home, configDir, env: {} })).native.hermes;
  assert.deepEqual(conflictingHermes, {
    recall: "unknown", capture: "inactive", bank: "hermes", variableBank: false, evidence: "multiple-profiles"
  });
  const decision = agentPolicy(configuration({ capture: true }), "hermes", conflictingHermes);
  assert.deepEqual(decision.recall, { owner: "pending", reason: "native-profile-unknown" });
  assert.equal(decision.capture.owner, "gateway");
  await writeFile(join(home, ".hermes/hindsight/config.json"), JSON.stringify({
    bank_id: "fixture-native-bank", auto_recall: true, auto_retain: true
  }));
  const conflictingBank = (await discoverAgents({ home, configDir, env: {} })).native.hermes;
  assert.deepEqual(conflictingBank, {
    recall: "active", capture: "unknown", bank: "", variableBank: true, evidence: "multiple-profiles"
  });
  await writeFile(join(home, ".codex/config.toml"), "[features]\ncodex_hooks = false\n");
  assert.equal((await discoverAgents({ home, configDir, env: {} })).native.codex.recall, "inactive");
  const dsh = join(home, ".dsh/profiles/desktop");
  await writeFile(join(dsh, "cordis.patch.yml"), "- insert:\n    - id: another-plugin\n");
  await writeFile(join(dsh, "package.json"), JSON.stringify({ dependencies: { "@vectorize-io/hindsight-coding-agents": "*" } }));
  const installed = (await discoverAgents({ home, configDir, env: {} })).native.dsh;
  assert.equal(installed.evidence, "installed-profile");
  assert.equal(installed.recall, "unknown");
});

test("discovery handles dsh bundles, claude variants, mimocode JSONC, cold start and diag write/session counts", async () => {
  const home = await mkdtemp(join(tmpdir(), "magpie-hindsight-extended-"));
  const configDir = join(home, ".config", "magpie");
  const now = new Date().toISOString();
  const fixture = {
    ".config/magpie/applied.json": { dsh: {}, "claude#mom": {}, mimocode: {} },
    ".dsh/profiles/desktop/package.json": { dsh: { profile: { bundles: ["@vectorize-io/hindsight-coding-agents"] } } },
    ".claude-mom/settings.json": { hooks: {} },
    ".config/mimocode/mimocode.jsonc": '{ /* mcp only */ "mcp": { "hindsight": { "enabled": true } }, }',
    ".hindsight/coding-agents-logs/diag.jsonl": [
      JSON.stringify({ ts: now, harness: "pi", event: "session_start" }),
      JSON.stringify({ ts: now, harness: "pi", event: "retain_ok" }),
      JSON.stringify({ ts: now, harness: "pi", event: "retain_failed" })
    ].join("\n") + "\n"
  };
  for (const [name, content] of Object.entries(fixture)) {
    const path = join(home, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  }
  assert.equal(discoveredNative({ native: {} }, "codex").evidence, "unknown");
  assert.equal(discoveredNative({ native: {}, checkedAt: 1 }, "custom").evidence, "unsupported");
  const data = await discoverAgents({ home, configDir, env: {} });
  assert.equal(data.native.dsh.evidence, "wired");
  assert.equal(data.native.dsh.recall, "active");
  assert.equal(data.native["claude#mom"].evidence, "no-supported-integration");
  assert.equal(data.native["claude#mom"].recall, "inactive");
  assert.equal(data.native.mimocode.evidence, "no-supported-integration");
  assert.equal(data.native.mimocode.recall, "inactive");
  const pi = data.agents.find(agent => agent.id === "pi").activity;
  assert.equal(pi.sessions, 1);
  assert.equal(pi.writes, 1);
  assert.equal(pi.writeErrors, 1);
});

test("repeated identical policy events increment hourly totals without flooding recent events", { skip: !globalThis.Bun }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "magpie-hindsight-policy-dedup-"));
  const time = new Date("2026-12-18T12:00:00Z").getTime();
  const events = createActivity({ dir, clock: () => time });
  events.observe({ agent: "codex", action: "policy", code: "native-active", bank: "hermes" });
  events.observe({ agent: "codex", action: "policy", code: "native-active", bank: "hermes" });
  events.observe({ agent: "codex", action: "policy", code: "native-unsupported", bank: "hermes" });
  events.observe({ agent: "codex", action: "policy", code: "native-active", bank: "hermes" });
  const summary = await events.summary(24);
  assert.equal(summary.rows.find(row => row.code === "native-active").n, 3);
  assert.equal(summary.rows.find(row => row.code === "native-unsupported").n, 1);
  assert.equal(summary.recent.length, 3);
});

test("pending retain is marked completed only after polling the operation", { skip: !globalThis.Bun }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "magpie-hindsight-operations-"));
  let time = Date.now();
  let requests = 0;
  const events = createActivity({
    dir, clock: () => time,
    fetcher: async (_url, init) => {
      requests++;
      assert.equal(init.method, "GET");
      return Response.json({ status: "completed", task_payload: "private" });
    }
  });
  const connection = configuration();
  events.observe({ agent: "dsh", action: "capture", code: "submitted", bank: "hermes",
    operation: "59cbb852-3a3c-5bc0-a357-31519cde1357" }, connection);
  assert.ok(!(await events.summary()).rows.some(row => row.code === "completed"));
  time += 3000;
  await events.poll(connection);
  const summary = await events.summary();
  assert.equal(requests, 1);
  assert.equal(summary.rows.find(row => row.code === "completed").n, 1);
  assert.doesNotMatch(JSON.stringify(summary), /private|59cbb852/);
});

test("inventory labels additional gateway agents from KNOWN", async () => {
  const home = await mkdtemp(join(tmpdir(), "magpie-hindsight-known-agents-"));
  const configDir = join(home, ".config", "magpie");
  await mkdir(configDir, { recursive: true });
  const expected = {
    mimocode: "MiMo Code", workbuddy: "WorkBuddy", tianshu: "天枢 Tianshu",
    vscode: "VS Code", claude: "Claude Code", "claude#work": "Claude Code · work",
    "claude-desktop": "Claude Desktop", agy: "Antigravity CLI", antigravity: "Antigravity",
    qoder: "Qoder", "qoder-cn": "Qoder CN", zcode: "ZCode",
    kimi: "Kimi Code", openclaw: "OpenClaw", openmausbot: "OpenMausBot"
  };
  await writeFile(join(configDir, "applied.json"), JSON.stringify(
    Object.fromEntries(Object.keys(expected).map(id => [id, {}]))
  ));
  const data = await discoverAgents({ home, configDir, env: {} });
  for (const [id, label] of Object.entries(expected)) {
    const row = data.agents.find(agent => agent.id === id);
    assert.ok(row, `missing agent ${id}`);
    assert.equal(row.name, label);
    assert.equal(row.connected, true);
  }
});

test("inventory detects Hindsight MCP config without suppressing gateway policy", async () => {
  const home = await mkdtemp(join(tmpdir(), "magpie-hindsight-mcp-"));
  const configDir = join(home, ".config", "magpie");
  await mkdir(join(home, ".gemini", "antigravity"), { recursive: true });
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, "applied.json"), JSON.stringify({ agy: {} }));
  await writeFile(join(home, ".gemini", "antigravity", "mcp_config.json"), JSON.stringify({
    mcpServers: { hindsight: { serverUrl: "http://127.0.0.1:8888/mcp/hermes/" } }
  }));
  const data = await discoverAgents({ home, configDir, env: {} });
  const agy = data.agents.find(a => a.id === "agy");
  assert.equal(agy?.mcp, true);
  assert.notEqual(agy?.native?.recall, "active");
});

test("activity windows use exactly 24 hourly buckets including the current hour", async () => {
  const dir = await mkdtemp(join(tmpdir(), "magpie-hindsight-window-"));
  const hour = 3600000;
  let now = Date.UTC(2026, 11, 17, 10, 30);
  const events = createActivity({ dir, clock: () => now });
  for (let i = 0; i <= 24; i++) {
    if (i) now += hour;
    events.observe({ agent: "codex", action: "recall", code: "reused", bank: "hermes" });
    if (i === 10) await events.flush();
  }
  const stats = await events.summary(24);
  assert.equal(stats.series.length, 24);
  assert.equal(stats.since, Math.floor(now / hour) * hour - 23 * hour);
  assert.equal(stats.rows.reduce((sum, row) => sum + row.n, 0), 24);
});
