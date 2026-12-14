import test from "node:test";
import assert from "node:assert/strict";
import { updateClaude } from "../native/claude/adapter.mjs";

const id = "41111111-1111-4111-8111-111111111111";
function fixture(customTitle) {
  const info = { sessionId: id, customTitle };
  let state;
  const store = { read() { return state; }, write(key, x) { assert.equal(key, id); state = x; } };
  const sdk = {
    getSessionInfo() { return { ...info }; },
    renameSession(key, title, { dir }) {
      assert.equal(key, info.sessionId);
      assert.equal(dir, "/project");
      info.customTitle = title;
    },
  };
  const run = input => updateClaude({ cwd: "/project", session_id: id, ...input }, sdk, store);
  return {
    info, sdk,
    prompt: (prompt, extra) => run({ hook_event_name: "UserPromptSubmit", prompt, ...extra }),
    stop: last_assistant_message => run({ hook_event_name: "Stop", last_assistant_message }),
  };
}

test("Claude Code supplies a native working name and writes the final title through the SDK", async () => {
  const f = fixture();
  const result = await f.prompt("修复登录异常");
  f.info.customTitle = result.hookSpecificOutput.sessionTitle;
  assert.equal(f.info.customTitle, "(进行中) BUG-修复登录异常");
  await f.stop("测试通过");
  assert.equal(f.info.customTitle, "(已完成) BUG-修复登录异常");
  await f.prompt("继续");
  await f.stop("请验证");
  assert.equal(f.info.customTitle, "(待验证) BUG-修复登录异常");
  await f.prompt("验证通过");
  await f.stop("收到。");
  assert.equal(f.info.customTitle, "(已完成) BUG-修复登录异常");
});

test("Claude Code preserves manual names before and during work, and ignores child prompts", async () => {
  assert.equal(await fixture("custom").prompt("hello"), undefined);
  const f = fixture();
  assert.equal(await f.prompt("hello", { agent_id: "child" }), undefined);
  await f.prompt("修复登录异常");
  f.info.customTitle = "manual";
  await f.stop("测试通过");
  assert.equal(f.info.customTitle, "manual");
  assert.equal(await f.prompt("分析原理"), undefined);
});
