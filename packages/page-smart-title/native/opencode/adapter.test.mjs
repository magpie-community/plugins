import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setupSmartTitle } from "./adapter.mjs";

const sessionID = "ses_test";
const directory = resolve("project");
const location = { directory, project: { id: "project-id" } };
const initialText = "修复登录错误";
const reply = "已经修复，测试全部通过";

function visible(text) {
  return { type: "text", text };
}

function turn(userText, assistantText, id = "assistant-message", time = 1) {
  return [
    { type: "user", text: userText, time: { created: time } },
    {
      type: "assistant",
      id,
      time: { created: time + 1 },
      finish: "stop",
      content: [{ type: "reasoning", text: "请测试" }, visible(assistantText)],
    },
  ];
}

async function harness(t, { sessionFields, maxTitleChars } = {}) {
  const session = { id: sessionID, projectID: location.project.id, location: { directory }, ...sessionFields };
  const state = new Map();
  const writes = [];
  let titleHook;
  let contextReads = 0;
  let onContext = () => {};
  let messages = turn(initialText, reply);
  const queue = [];
  let wake;
  let subscribed = true;
  let disposed = false;

  const close = await setupSmartTitle({
    options: { maxTitleChars },
    location,
    session: {
      hook: async (name, callback) => {
        assert.equal(name, "title");
        titleHook = callback;
        return { dispose() { disposed = true; } };
      },
      get: async () => ({ ...session }),
      context: async () => {
        contextReads++;
        onContext();
        return messages;
      },
      update: async (update) => {
        writes.push(update);
        session.title = update.title;
      },
    },
    storage: {
      get: async (key) => state.get(key),
      set: async (key, value) => state.set(key, value),
      remove: async (key) => state.delete(key),
    },
    event: {
      async *subscribe({ signal, types }) {
        assert.deepEqual(types, ["session.execution.succeeded", "session.deleted"]);
        signal.addEventListener("abort", () => wake?.(), { once: true });
        while (!signal.aborted) {
          if (queue.length === 0) await new Promise((resolve) => { wake = resolve; });
          const next = queue.shift();
          if (next) {
            yield next.event;
            next.resolve();
          }
        }
        subscribed = false;
      },
    },
  });
  t.after(async () => {
    await close();
    assert.equal(subscribed, false);
    assert.equal(disposed, true);
  });

  return {
    session,
    state,
    writes,
    contextReads: () => contextReads,
    setMessages: (value) => { messages = value; },
    onContext: (callback) => { onContext = callback; },
    async name(text = initialText) {
      const event = { sessionID, messages: [{ role: "user", content: [visible(text)] }] };
      await titleHook(event);
      if (event.result !== undefined) session.title = event.result;
      return event.result;
    },
    send(type = "session.execution.succeeded", created = 100, location) {
      return new Promise((resolve) => {
        queue.push({ event: { type, created, location, data: { sessionID } }, resolve });
        wake?.();
      });
    },
  };
}

test("overrides the host's title model and updates a managed title on completion", async (t) => {
  const h = await harness(t);
  assert.equal(await h.name(), "(进行中) BUG-修复登录错误");
  await h.send();
  assert.deepEqual(h.writes, [{ sessionID, title: "(已完成) BUG-修复登录错误" }]);
  await h.send();
  assert.equal(h.writes.length, 1);
  await h.send("session.deleted");
  assert.equal(h.state.size, 0);
});

test("only the newest visible response participates and state survives a terse follow-up", async (t) => {
  const h = await harness(t);
  await h.name();
  h.setMessages(turn(initialText, "已修复，仍需测试"));
  await h.send();
  assert.match(h.session.title, /^\(待验证\) BUG-修复登录错误$/);
  h.setMessages([...turn(initialText, "已修复，仍需测试"), ...turn("已验证", "收到", "a2", 5)]);
  await h.send();
  assert.match(h.session.title, /^\(已完成\) BUG-修复登录错误$/);
});

test("preserves a custom title and a rename while reading context", async (t) => {
  const h = await harness(t, { sessionFields: { title: "用户手动改名" } });
  assert.equal(await h.name(), undefined);
  await h.send();
  assert.equal(h.contextReads(), 0);
  delete h.session.title;
  await h.name();
  h.onContext(() => { h.session.title = "正在编辑时改名"; });
  await h.send();
  assert.equal(h.session.title, "正在编辑时改名");
  assert.deepEqual(h.writes, []);
});

test("recovers the last managed title after a server stop between rename and bookkeeping", async (t) => {
  const h = await harness(t);
  const stateKey = `sessions/${sessionID}`;
  await h.name();
  const beforeWrite = h.state.get(stateKey);
  await h.send();
  h.state.set(stateKey, { ...beforeWrite, pending: h.state.get(stateKey) });
  h.setMessages([...turn(initialText, reply), ...turn("优化查询性能", "已修改，还需要验证", "a2", 5)]);
  await h.send();
  assert.equal(h.session.title, "(待验证) 优化-查询性能");
});

for (const fields of [
  { parentID: "ses_parent" },
  { revert: { messageID: "msg_reverted" } },
  { projectID: "another-project" },
  { location: { directory: resolve("other-directory") } },
  { time: { archived: 1 } },
]) {
  test(`ignores out-of-scope session attributes ${JSON.stringify(fields)}`, async (t) => {
    const h = await harness(t, { sessionFields: fields });
    assert.equal(await h.name(), undefined);
    await h.send();
    assert.equal(h.contextReads(), 0);
    assert.deepEqual(h.writes, []);
  });
}

test("ignores events from another workspace at the same directory", async (t) => {
  const h = await harness(t);
  await h.name();
  await h.send("session.execution.succeeded", 100, { directory, workspaceID: "another-workspace" });
  assert.equal(h.contextReads(), 0);
});

test("skips a stale completion event after a newer prompt is present", async (t) => {
  const h = await harness(t);
  await h.name();
  h.setMessages([...turn(initialText, reply), ...turn("继续优化查询", "已修复", "a2", 15)]);
  await h.send("session.execution.succeeded", 10);
  assert.deepEqual(h.writes, []);
});

test("a manual rename between turns prevents future updates", async (t) => {
  const h = await harness(t);
  await h.name();
  await h.send();
  h.session.title = "我的自定义标题";
  h.setMessages(turn("优化查询性能", "还需测试", "new-turn"));
  await h.send();
  assert.equal(h.session.title, "我的自定义标题");
  assert.equal(h.contextReads(), 1);
  assert.equal(h.writes.length, 1);
});

test("both initial and final titles follow Magpie length and redaction rules", async (t) => {
  const h = await harness(t, { maxTitleChars: 20 });
  const text = "查询 token=abcdefg 的登录失败问题及后续跟踪";
  const first = await h.name(text);
  assert.ok([...first].length <= 20);
  assert.doesNotMatch(first, /abcdefg/);
  h.setMessages(turn(text, "测试通过"));
  await h.send();
  assert.match(h.session.title, /^\(已完成\)/);
  assert.ok([...h.session.title].length <= 20);
  assert.doesNotMatch(JSON.stringify([...h.state.values()]), /abcdefg/);
});
