import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createHooks, replyOutcome } from "../smart-title.hooks.mjs";
import { encodeSnapshot } from "../snapshot.mjs";
import { deriveTitle } from "../title-policy.mjs";

const query = "请帮我修复设置页崩溃";
const verified = {
  choices: [{ finish_reason: "stop", message: { content: "已修复，回归测试全部通过。" } }],
};
const tools = {
  choices: [{ finish_reason: "tool_calls", message: { content: "先检查错误日志。", tool_calls: [{}] } }],
};

function context(agent, overrides = {}) {
  return {
    origin: "local", agent, session: "same-session-id", query, protocol: "chat",
    state: {}, options: {}, stream: true, success: true, ...overrides,
  };
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "magpie-smart-title-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "sessions.generated.js");
  const rows = async () => {
    const scope = {};
    runInNewContext(await readFile(file, "utf8"), scope);
    return JSON.parse(JSON.stringify(scope.smartTitleSessions));
  };
  return { ...createHooks({ directory: dir }), file, rows };
}

test("updates progress for a streamed tool loop without changing request or reply", async (t) => {
  const hooks = await fixture(t);
  const first = context("codex");
  const body = { model: "example", tools: [{ name: "read" }] };
  assert.equal(await hooks.onRequest(body, first), undefined);
  assert.deepEqual(body, { model: "example", tools: [{ name: "read" }] });
  await hooks.onResponse(tools, first);
  assert.equal((await hooks.rows())[0].title, "(进行中) BUG-修复设置页崩溃");

  const final = context("codex", { query: "" });
  await hooks.onRequest(body, final);
  await hooks.onResponse(verified, final);
  assert.equal((await hooks.rows())[0].title, "(已完成) BUG-修复设置页崩溃");
});

test("keys are scoped by agent and late replies cannot overwrite newer turns", async (t) => {
  const hooks = await fixture(t);
  const old = context("codex");
  const next = context("codex", { query: "添加导出按钮" });
  const other = context("opencode", { query: "分析浏览器缓存" });
  for (const item of [old, next, other]) await hooks.onRequest({}, item);
  await Promise.all([hooks.onResponse(verified, other), hooks.onResponse(tools, next)]);
  await hooks.onResponse(verified, old);
  const rows = await hooks.rows();
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].key, rows[1].key);
  assert.equal(rows.find((row) => row.agent === "codex").title, "(进行中) 需求-添加导出按钮");
  assert.equal(rows.find((row) => row.agent === "opencode").status, "已完成");
  assert.ok(!JSON.stringify(rows).includes("same-session-id"));
});

test("skips anonymous, nonlocal, title-generation, disabled and excluded requests", async (t) => {
  const hooks = await fixture(t);
  for (const [body, ctx] of [
    [{}, context("codex", { origin: "gateway-key" })],
    [{}, context("codex", { session: "" })],
    [{}, context("codex", { kind: "subagent" })],
    [{ client_metadata: { parent_thread_id: "parent" } }, context("codex", { kind: "subagent" })],
    [{ client_metadata: { thread_id: "parent", parent_thread_id: "parent" } }, context("codex")],
    [{}, context("codex", { options: { enabled: false } })],
    [{}, context("codex", { options: { agents: ["dsh"] } })],
    [{ text: { format: { name: "thread_title" } } }, context("codex")],
  ]) {
    await hooks.onRequest(body, ctx);
    await hooks.onResponse(verified, ctx);
  }
  await assert.rejects(readFile(hooks.file), { code: "ENOENT" });
});

test("extracts status signals from Anthropic, Responses and Gemini shapes", () => {
  assert.deepEqual(replyOutcome({
    stop_reason: "end_turn",
    content: [{ type: "thinking", thinking: "private" }, { type: "text", text: "尚未测试" }],
  }, "anthropic", true), { phase: "final", text: "尚未测试" });
  assert.deepEqual(replyOutcome({
    status: "completed",
    output: [{ type: "function_call" }],
  }, "responses", true), { phase: "working" });
  assert.deepEqual(replyOutcome({
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "检查通过" }] }],
  }, "responses", true), { phase: "final", text: "检查通过" });
  assert.deepEqual(replyOutcome({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: "private", thought: true }, { text: "完成" }] } }],
  }, "gemini", true), { phase: "final", text: "完成" });
  assert.deepEqual(replyOutcome(verified, "chat", false), { phase: "failed" });
});

test("tracks pending verification, explicit confirmation and ongoing work", () => {
  const prior = deriveTitle({ userText: query, assistantText: "已修复，未运行测试。" });
  assert.equal(prior.status, "待验证");
  assert.equal(deriveTitle({ userText: "已验证通过。", previous: prior }).title, "(已完成) BUG-修复设置页崩溃");
  assert.equal(deriveTitle({ userText: "长期维护工程规范", assistantText: "已提供第一版。" }).status, "持续优化");
  const suspicious = deriveTitle({ userText: "api_key=not-for-display 防止日志泄露" });
  assert.ok(!suspicious.title.includes("not-for-display"));
  assert.ok([...deriveTitle({ userText: "修复" + "😀".repeat(90), maxTitleChars: 20 }).title].length <= 20);
});

test("shared gateway sessions isolate agents, Codex parents and sibling threads", async (t) => {
  const hooks = await fixture(t);
  for (const agent of ["codex", "claude", "opencode", "gemini", "dsh", "cursor"]) {
    const root = context(agent);
    await hooks.onRequest({}, root);
    await hooks.onResponse(verified, root);
  }
  for (const thread_id of ["worker-private-A", "worker-private-B"]) {
    const ctx = context("codex", { kind: "subagent", protocol: "responses", query: "优化索引读取" });
    const body = { client_metadata: { parent_thread_id: ctx.session, thread_id } };
    await hooks.onRequest(body, ctx);
    await hooks.onResponse({ output: [{ type: "function_call" }] }, ctx);
  }
  const rows = await hooks.rows();
  assert.equal(new Set(rows.map(row => row.key)).size, 8);
  assert.equal(rows.filter(row => row.agent === "codex" && row.kind === "subagent" &&
    row.title === "(进行中) 优化-索引读取").length, 2);
  assert.equal(rows.filter(row => row.kind === "main" && row.status === "已完成").length, 6);
  assert.doesNotMatch(JSON.stringify(rows), /worker-private|same-session-id/);
});

test("a Claude Code subagent with only kind cannot replace its parent's title", async (t) => {
  const hooks = await fixture(t);
  const root = context("claude", { protocol: "anthropic" });
  await hooks.onRequest({}, root);
  await hooks.onResponse({ stop_reason: "end_turn", content: [{ type: "text", text: "已修复，测试通过" }] }, root);
  const before = await hooks.rows();
  assert.equal(before[0].title, "(已完成) BUG-修复设置页崩溃");
  const child = context("claude", { protocol: "anthropic", kind: "subagent", query: "检查子任务" });
  await hooks.onRequest({}, child);
  await hooks.onResponse({ stop_reason: "tool_use" }, child);
  assert.deepEqual(await hooks.rows(), before);
});

test("Codex thread metadata, empty tool continuations and explicit opt-out", async (t) => {
  const hooks = await fixture(t);
  const body = { client_metadata: { thread_id: "child-A", parent_thread_id: "parent" } };
  for (const [text, reply] of [[query, tools], ["", verified]]) {
    const ctx = context("codex", { query: text, session: "" });
    await hooks.onRequest(body, ctx);
    await hooks.onResponse(reply, ctx);
  }
  for (const overrides of [
    { options: { includeSubagents: false } }, { caller: { agent: "codex", via: ["other"] } },
    { options: { agents: "codex" } }, { query: "<subagent_notification>private" },
    { origin: "remote" }, { key: { id: "private" } },
  ]) {
    const ctx = context("codex", overrides);
    await hooks.onRequest(body, ctx);
    await hooks.onResponse(tools, ctx);
  }
  const rows = await hooks.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "subagent");
  assert.equal(rows[0].title, "(已完成) BUG-修复设置页崩溃");
});

test("gateway caller, case-insensitive allowlist, malformed identity and reused state", async (t) => {
  const hooks = await fixture(t);
  const ctx = context("proxy", {caller: { agent: "OpenCode", via: [] }, options: { agents: ["OPENCODE"] }});
  await hooks.onRequest({}, ctx);
  await hooks.onResponse(verified, ctx);
  ctx.origin = "gateway-key";
  await hooks.onRequest({}, ctx);
  assert.equal(ctx.state.smartTitle, undefined);
  const row = (await hooks.rows())[0];
  assert.equal(row.agent, "opencode");
  for (const session of ["   ", "x".repeat(513), {}]) {
    const bad = context("codex", { session });
    await hooks.onRequest({}, bad);
    assert.equal(bad.state.smartTitle, undefined);
  }
});

test("failed checks and tool loops take precedence over optimistic wording", () => {
  const previous = deriveTitle({ userText: query });
  for (const assistantText of ["单测已通过，但回归测试失败", "18 tests passed, 1 failed", "修复后测试未通过"]) {
    assert.equal(deriveTitle({ userText: "已解决", previous, assistantText }).status, "进行中");
  }
  assert.equal(deriveTitle({ userText: "已解决", previous, phase: "working" }).status, "进行中");
});

for (const [field, query] of [
  ["password", '修复配置 {"password":"private-secret"}'],
  ["密钥", "检查 {'密钥': 'private-secret'}"],
]) {
  test("redacts quoted " + field + " even when the full value fits in the title", async (t) => {
    const hooks = await fixture(t);
    const ctx = context("claude", { query, options: { maxTitleChars: 100 } });
    await hooks.onRequest({}, ctx);
    await hooks.onResponse(verified, ctx);
    const [row] = await hooks.rows();
    assert.doesNotMatch(JSON.stringify(row), /private-secret/);
    assert.match(row.topic, /\[凭据\]/);
    assert.match(row.title, /\[凭据\]/);
  });
}

test("the snapshot limits both title and topic independently of redaction", async (t) => {
  const hooks = await fixture(t);
  const ctx = context("claude", { query: "修复" + "a".repeat(25) + "trailing-text", options: { maxTitleChars: 24 } });
  await hooks.onRequest({}, ctx);
  await hooks.onResponse(verified, ctx);
  const [row] = await hooks.rows();
  assert.equal([...row.topic].length, 24);
  assert.equal([...row.title].length, 24);
  assert.doesNotMatch(JSON.stringify(row), /trailing-text/);
});

test("the snapshot replaces Windows and POSIX paths before truncation", async (t) => {
  const hooks = await fixture(t);
  for (const path of ["C:\\Users\\private-user\\project", "/home/private-user/project"]) {
    const ctx = context("codex", { query: "检查 " + path + " 日志", options: { maxTitleChars: 100 } });
    await hooks.onRequest({}, ctx);
    await hooks.onResponse(verified, ctx);
    const [row] = await hooks.rows();
    assert.equal(row.event, ctx.state.smartTitle.event);
    assert.equal(row.topic, "检查 [路径] 日志");
    assert.match(row.title, /检查 \[路径\] 日志/);
    assert.doesNotMatch(JSON.stringify(row), /private-user/);
  }
});

test("a Codex compaction prompt leaves an existing session unchanged", async (t) => {
  const hooks = await fixture(t);
  const root = context("codex");
  await hooks.onRequest({}, root);
  await hooks.onResponse(verified, root);
  const before = await hooks.rows();
  const compact = context("codex", {
    protocol: "responses", query: "You are performing a CONTEXT CHECKPOINT COMPACTION. Summarize the conversation.",
  });
  await hooks.onRequest({}, compact);
  await hooks.onResponse({ status: "completed", output: [] }, compact);
  assert.deepEqual(await hooks.rows(), before);
});

test("snapshot escapes inline HTML script boundaries and recovers expired lock files", async (t) => {
  const malicious = [{ title: "</SCRIPT><script>alert(1)</script>\u2028" }];
  const encoded = encodeSnapshot(malicious);
  assert.ok(!/[<>\u2028]/.test(encoded));
  const scope = {};
  runInNewContext(encoded, scope);
  assert.equal(scope.smartTitleSessions[0].title, malicious[0].title);

  const hooks = await fixture(t);
  const lock = hooks.file + ".lock";
  await writeFile(lock, "");
  const expired = new Date(Date.now() - 60_000);
  await utimes(lock, expired, expired);
  const ctx = context("codex");
  await hooks.onRequest({}, ctx);
  await hooks.onResponse(verified, ctx);
  assert.equal((await hooks.rows())[0].status, "已完成");
  await assert.rejects(readFile(lock), { code: "ENOENT" });
});
