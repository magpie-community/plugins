import test from "node:test";
import assert from "node:assert/strict";
import smartTitle from "../native/pi.mjs";

function fixture(name = "") {
  const handlers = {};
  const entries = [];
  function append(row) {
    entries.push({ ...row, id: String(entries.length + 1), parentId: entries.at(-1)?.id });
  }
  const api = {
    on(key, fn) { handlers[key] = fn; },
    getSessionName: () => name,
    setSessionName(value) { name = value; append({ type: "session_info", name }); },
    appendEntry(customType, data) { append({ type: "custom", customType, data }); },
  };
  const ctx = { sessionManager: {
    getSessionId: () => "local-pi",
    getEntries: () => entries,
    getLeafId: () => entries.at(-1)?.id,
    getEntry: id => entries[Number(id) - 1],
  } };
  function start() { smartTitle(api); handlers.session_start({}, ctx); }
  start();
  return {
    api, start, entries,
    turn(prompt, text, aborted = false) {
      append({ type: "message", message: { role: "user", content: prompt } });
      append({ type: "message", message: { role: "assistant", stopReason: "stop",
        content: [{ type: "thinking", thinking: "测试失败" }, { type: "text", text }] } });
      handlers.agent_settled({ aborted }, ctx);
      return name;
    },
  };
}

test("Pi updates the native name after resume and respects /name", () => {
  const f = fixture();
  assert.equal(f.turn("修复登录", "已修复，请验证"), "(待验证) BUG-修复登录");
  f.start();
  assert.equal(f.turn("继续", "测试通过"), "(已完成) BUG-修复登录");
  f.api.setSessionName("自己取名");
  assert.equal(f.turn("继续", "还需验证"), "自己取名");
  f.start();
  assert.equal(f.turn("分析性能", "测试通过"), "自己取名");
});

test("Pi leaves pre-named and aborted sessions untouched", () => {
  assert.equal(fixture("custom").turn("repair", "tests passed"), "custom");
  assert.equal(fixture().turn("repair", "tests passed", true), "");
});
