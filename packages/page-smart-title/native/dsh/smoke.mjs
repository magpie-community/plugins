// Optional integration check against an installed DSH SDK. No profile or model required.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setImmediate as settle } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import * as plugin from "./index.mjs";

const sdk = process.argv[2];
if (!sdk) throw new Error("Pass the path to DSH's node_modules/@deepseek-ai directory.");
const load = pkg => import(pathToFileURL(resolve(sdk, pkg, "lib/index.js")).href);
const { Context } = await load("cordis");
const { createUserMessage, createAssistantMessage } = await load("dsh-llm");
const ctx = new Context();
const source = { provider: "fixture", model: "fixture" };
const text = value => [{ type: "text", text: value }];

async function prompt(session, turn, value) {
  session.append("turn/start", { turn });
  session.append("user/message", createUserMessage({
    source: { kind: "user" }, content: text(value),
  }), { surfaceOp: "append" });
  session.append("request/header", { header: { config: source } });
  await settle();
}

async function answer(session, turn, value) {
  session.append("assistant/message", {
    turn, step: 1, stream: [], message: createAssistantMessage({ source, content: text(value) }),
  }, { surfaceOp: "append" });
  session.append("turn/end", { turn, reason: { kind: "completed" } });
  await settle();
}

try {
  await ctx.plugin((await load("dsh-session-projection")).default);
  await ctx.plugin((await load("dsh-session")).default);
  await ctx.plugin((await load("dsh-session-title")).default, {
    fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80,
  });
  await ctx.plugin(plugin);
  const root = ctx.sessions.create();
  const child = ctx.sessions.create(undefined, { meta: { parentSession: root.id } });
  await prompt(root, 1, "修复登录");
  assert.equal(ctx.sessionTitle.get(root).title, "(进行中) BUG-修复登录");
  await prompt(child, 1, "优化导出");
  await answer(root, 1, "测试通过");
  await answer(child, 1, "还需验证");
  assert.equal(ctx.sessionTitle.get(root).title, "(已完成) BUG-修复登录");
  assert.equal(ctx.sessionTitle.get(child).title, "(待验证) 优化-导出");
  assert.equal(ctx.sessionTitle.get(root).source.provider, plugin.name);
  await prompt(root, 2, "继续");
  await answer(root, 2, "请验证");
  assert.equal(ctx.sessionTitle.get(root).title, "(待验证) BUG-修复登录");
  ctx.sessionTitle.rename(root, "手动命名");
  await prompt(root, 3, "新增按钮");
  await answer(root, 3, "测试通过");
  assert.equal(ctx.sessionTitle.get(root).title, "手动命名");
  assert.equal(ctx.sessionTitle.get(root).source.kind, "user");
  console.log("DSH native title updates, child isolation and pinned titles passed.");
} finally {
  await ctx.fiber.dispose();
}
