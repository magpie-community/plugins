import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { apply, name } from "./index.mjs";

function host() {
  const sessions = new Map();
  const titles = new Map();
  let dispatch, provider, unload;
  const ctx = {
    sessions,
    on(event, listener) {
      assert.equal(event, "session/event");
      dispatch = listener;
    },
    effect(setup) { unload = setup(); },
    sessionTitle: {
      register(value) { provider = value; },
      get(session) { return titles.get(session); },
      async refresh(session, signal) {
        const next = await provider.generate({ session, messages: session.messages, signal });
        titles.set(session, next);
      },
    },
  };
  apply(ctx);
  function session(id) {
    const value = { id, messages: [] };
    sessions.set(id, value);
    return value;
  }
  function prompt(session, text, seq = 1) {
    session.messages.push({ seq, text });
    dispatch(session, {
      type: "user/message", seq, data: { source: { kind: "user" }, content: [{ type: "text", text }] },
    });
  }
  function finish(session, text, reason = "completed") {
    dispatch(session, {
      type: "assistant/message",
      data: { turn: 1, message: { content: [{ type: "reasoning", text: "测试通过" }, { type: "text", text }] } },
    });
    dispatch(session, { type: "turn/end", data: { turn: 1, reason: { kind: reason } } });
  }
  return { session, prompt, finish, titles, provider, unload };
}

test("DSH uses the local provider at prompt time and final text at turn end", async () => {
  const h = host();
  assert.equal(h.provider.id, name);
  assert.equal(h.provider.automatic, "all-prompts");
  const session = h.session("root");
  h.prompt(session, "修复登录");
  const first = await h.provider.generate({ session, messages: session.messages, signal: new AbortController().signal });
  assert.equal(first.title, "(进行中) BUG-修复登录");
  h.finish(session, "已修复，等待验证");
  await settle();
  assert.equal(h.titles.get(session).title, "(待验证) BUG-修复登录");
  h.prompt(session, "继续", 9);
  h.finish(session, "测试通过");
  await settle();
  assert.deepEqual(h.titles.get(session), { title: "(已完成) BUG-修复登录", messageSeqs: [1, 9] });
});

test("DSH separates inherited prompts and siblings from their parent", async () => {
  const h = host();
  const parent = h.session("p"), child = h.session("child"), sibling = h.session("sibling");
  h.prompt(parent, "修复登录");
  child.messages = [...parent.messages];
  child.inheritedEventCount = 5;
  h.prompt(child, "继续", 6);
  h.prompt(sibling, "优化下载");
  h.finish(sibling, "测试通过");
  h.finish(child, "正在分析");
  h.finish(parent, "还在修复");
  await settle();
  assert.equal(h.titles.get(child).title, "(进行中) 新会话");
  assert.equal(h.titles.get(parent).title, "(进行中) BUG-修复登录");
  assert.equal(h.titles.get(sibling).title, "(已完成) 优化-下载");
});

test("DSH never unpins a user title or refreshes a stale or interrupted turn", async () => {
  for (const reason of ["aborted", "error", "user", "newer", "replaced", "unloaded"]) {
    const h = host();
    const session = h.session("x");
    h.prompt(session, "优化查询");
    h.finish(session, "测试通过", ["aborted", "error"].includes(reason) ? reason : "completed");
    if (reason === "user") h.titles.set(session, { title: "保留", source: { kind: "user" } });
    if (reason === "newer") h.prompt(session, "新增导出", 7);
    if (reason === "replaced") h.session("x");
    if (reason === "unloaded") h.unload();
    await settle();
    assert.equal(h.titles.get(session)?.title, reason === "user" ? "保留" : undefined, reason);
  }
});
