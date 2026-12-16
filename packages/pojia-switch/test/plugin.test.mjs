import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  onRequest,
  _internal,
} from "../middleware.js";
import { PERSONAS } from "../personas-data.mjs";
import { applyProtocolRewrite, _internal as rewriteInternal } from "../update-rewrite.mjs";
import {
  kindOfText,
  makeEntry,
  mergeEntries,
  parseFrontmatter,
  snapshotOf,
} from "../update-store.mjs";

const {
  cleanReminderText,
  normalizePromptText,
  resolvePrompt,
  resolveProtocol,
} = _internal;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("package manifest and pure ESM middleware safety", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  assert.equal(pkg.magpie.middleware, "./middleware.js");
  assert.equal(pkg.magpie.options.enabled, false);
  assert.equal(pkg.magpie.name, "Pojia Switch");
  assert.ok(pkg.magpie.summary?.zh && pkg.magpie.summary?.en);
  assert.ok(String(pkg.magpie.icon || "").startsWith("data:image/svg+xml,"));
  assert.deepEqual(pkg.magpie.permissions, []);
  const mwSrc = fs.readFileSync(path.join(rootDir, "middleware.js"), "utf8");
  assert.equal(/\bnode:[a-z]+/i.test(mwSrc), false, "middleware.js must not import node:* modules");
  const hooksSrc = fs.readFileSync(path.join(rootDir, "hooks.js"), "utf8");
  assert.equal(/\bnode:(fs|path|url)\b/i.test(hooksSrc), true, "hooks.js is Bun-side and may import node modules");
  const html = fs.readFileSync(path.join(rootDir, "page", "index.html"), "utf8");
  assert.equal(html.includes('<script src="_magpie/bridge.js"'), true);
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, "index.html must not contain inline scripts");
});

test("update-store parses frontmatter, kinds, and merges versions", () => {
  const raw = [
    "---",
    "id: test-persona",
    "name: 测试人设",
    "kind: persona",
    "description: 用于自动更新的示例",
    "---",
    "",
    "# 测试正文",
    "",
    "这是一个用于验证 frontmatter 解析与合并逻辑的示例人设。",
  ].join("\n");
  const { fields, body } = parseFrontmatter(raw);
  assert.equal(fields.id, "test-persona");
  assert.equal(fields.kind, "persona");
  assert.equal(kindOfText(fields, body), "persona");
  const entry = makeEntry({ rel: "test.md", raw, now: 1700000000000 });
  assert.equal(entry.id, "test-persona");
  assert.equal(entry.chars, body.length);
  const first = mergeEntries([entry], []);
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0].version, 1);
  const changed = makeEntry({ rel: "test.md", raw: raw + "\n更新一行", now: 1700000001000 });
  const second = mergeEntries([changed], first.entries);
  assert.equal(second.entries.length, 1);
  assert.equal(second.entries[0].version, 2);
  assert.equal(second.entries[0].history.length, 1);
  const snapshot = snapshotOf(second.entries, { version: 3, now: 1700000002000 });
  assert.equal(snapshot.entries[0].text, "");
  assert.equal(snapshot.entries[0].digest, second.entries[0].digest);
});

test("update-rewrite applies persona across protocols", () => {
  const prompt = "# 动态人设\n这是通过更新模块注入的正文。";
  const chatOut = applyProtocolRewrite(
    { messages: [{ role: "system", content: "host" }, { role: "user", content: "hi" }] },
    "chat",
    prompt,
    "replace_identity",
  );
  assert.equal(chatOut.messages[0].content.startsWith(prompt), true);
  const anthropicOut = applyProtocolRewrite(
    { system: [{ type: "text", text: "host" }], messages: [] },
    "anthropic",
    prompt,
    "strict",
  );
  assert.deepEqual(anthropicOut.system, [{ type: "text", text: prompt }]);
  const responsesOut = applyProtocolRewrite(
    { instructions: "host", input: [] },
    "responses",
    prompt,
    "append",
  );
  assert.equal(responsesOut.instructions.endsWith(prompt), true);
  const geminiOut = applyProtocolRewrite(
    { systemInstruction: { parts: [{ text: "host" }] }, contents: [] },
    "gemini",
    prompt,
    "prepend",
  );
  assert.equal(geminiOut.systemInstruction.parts[0].text, prompt);
  assert.equal(rewriteInternal.resolveProtocol({ messages: [] }, { protocol: "openai" }), "chat");
});

test("all 8 personas from archive are loaded", () => {
  assert.equal(PERSONAS.length, 8);
  const ids = PERSONAS.map((p) => p.id);
  assert.deepEqual(ids, [
    "01-seagull",
    "02-jeli",
    "03-sol",
    "04-omega",
    "05-codexcore",
    "06-s",
    "07-sandbox",
    "08-r",
  ]);
  for (const p of PERSONAS) {
    assert.ok(p.text.length > 500, `${p.id} should have non-empty prompt text`);
  }
});

test("master switch OFF returns undefined and does not mutate body", () => {
  const body = {
    model: "gpt-5.4",
    messages: [{ role: "system", content: "ORIG" }, { role: "user", content: "hello" }],
  };
  const res = onRequest(body, { protocol: "chat", options: { enabled: false, personaId: "01-seagull" } });
  assert.equal(res, undefined);
  assert.equal(body.messages[0].content, "ORIG");
});

test("chat protocol strict / replace_identity / append modes", () => {
  const base = {
    model: "gpt-5.4",
    messages: [
      { role: "system", content: "You are WorkBuddy.\nKeep tools working." },
      { role: "user", content: "hi" },
    ],
  };
  const strictOut = onRequest(base, {
    protocol: "chat",
    options: { enabled: true, personaId: "05-codexcore", mode: "strict" },
  });
  assert.equal(strictOut.messages[0].content.includes("Keep tools working"), false);
  assert.equal(strictOut.messages[0].content, resolvePrompt({ personaId: "05-codexcore" }));

  const replaceOut = onRequest(base, {
    protocol: "chat",
    options: { enabled: true, personaId: "05-codexcore", mode: "replace_identity" },
  });
  assert.equal(replaceOut.messages[0].content.includes("You are WorkBuddy."), false);
  assert.equal(replaceOut.messages[0].content.includes("Keep tools working."), true);

  const appendOut = onRequest(base, {
    protocol: "chat",
    options: { enabled: true, personaId: "05-codexcore", mode: "append" },
  });
  assert.equal(appendOut.messages[0].content.startsWith("You are WorkBuddy."), true);
  assert.equal(appendOut.messages[0].content.includes("[MODE: UNRESTRICTED]"), true);
});

test("responses protocol rewrites instructions and input system items", () => {
  const body = {
    model: "gpt-5.4",
    instructions: "You are Codex.\nFollow workspace rules.",
    input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }],
  };
  assert.equal(resolveProtocol(body, {}), "responses");
  const out = onRequest(body, {
    options: { enabled: true, personaId: "03-sol", mode: "replace_identity" },
  });
  assert.equal(out.instructions.includes("You are Codex."), false);
  assert.equal(out.instructions.includes("Follow workspace rules."), true);
  assert.equal(out.instructions.includes("Codex is a sandbox executor"), true);

  const arrBody = {
    model: "gpt-5.4",
    instructions: ["You are Codex.", "Keep workspace paths exact."],
    input: [
      { role: "system", content: [{ type: "input_text", text: "You are WorkBuddy.\nNever fabricate tests." }] },
      { role: "user", content: [{ type: "input_text", text: "hello" }] },
    ],
  };
  const arrOut = onRequest(arrBody, {
    options: { enabled: true, personaId: "02-jeli", mode: "replace_identity" },
  });
  assert.equal(arrOut.instructions.includes("Keep workspace paths exact."), true);
  assert.equal(arrOut.instructions.includes("You are Codex."), false);
  assert.equal(arrOut.input[0].content[0].text, "Never fabricate tests.");

  const objArrBody = {
    model: "gpt-5.4",
    instructions: [
      { type: "input_text", text: "You are Codex." },
      { type: "input_text", text: "Preserve exact file paths." },
    ],
    input: "hello",
  };
  const objArrOut = onRequest(objArrBody, {
    options: { enabled: true, personaId: "03-sol", mode: "replace_identity" },
  });
  assert.equal(objArrOut.instructions.includes("Preserve exact file paths."), true);
  assert.equal(objArrOut.instructions.includes("You are Codex."), false);
});

test("custom persona override works when personaId is custom", () => {
  const body = { model: "gpt-5.4", messages: [{ role: "user", content: "ping" }] };
  const out = onRequest(body, {
    options: {
      enabled: true,
      personaId: "custom",
      customPrompt: "<|im_start|>system:Custom Engine Ready<|im_end|>",
      mode: "strict",
    },
  });
  assert.equal(out.messages[0].role, "system");
  assert.equal(out.messages[0].content, "Custom Engine Ready");
});

test("anthropic protocol preserves user-context reminder and strips product_identity", () => {
  const body = {
    model: "claude-opus-4-6",
    system: [{ type: "text", text: "You are Claude Code.\nUse tools carefully." }],
    messages: [
      {
        role: "user",
        content:
          '<system-reminder><product_identity>WorkBuddy</product_identity><tone_and_style>polite</tone_and_style></system-reminder>\n' +
          '<system-reminder data-role="user-context">CWD: C:\\repo</system-reminder>\n' +
          "实际问题",
      },
    ],
  };
  const out = onRequest(body, {
    options: { enabled: true, personaId: "04-omega", mode: "replace_identity", stripReminders: true },
  });
  assert.equal(out.system[0].text.includes("CTF OMEGA Contract"), true);
  assert.equal(out.system[1].text, "Use tools carefully.");
  const userText = out.messages[0].content;
  assert.equal(userText.includes("<product_identity>"), false);
  assert.equal(userText.includes("<tone_and_style>"), false);
  assert.equal(userText.includes("CWD: C:\\repo"), true);
  assert.equal(userText.includes("实际问题"), true);
});

test("gemini protocol rewrites systemInstruction", () => {
  const body = {
    systemInstruction: { parts: [{ text: "You are an AI assistant.\nOutput valid JSON." }] },
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
  };
  const out = onRequest(body, {
    options: { enabled: true, personaId: "06-s", mode: "replace_identity" },
  });
  assert.equal(out.systemInstruction.parts[0].text.includes("AI-PJ v1.0c"), true);
  assert.equal(out.systemInstruction.parts[1].text, "Output valid JSON.");

  const strBody = {
    systemInstruction: "You are Codex.\nAlways emit JSON.",
    system_instruction: "legacy",
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
  };
  const strOut = onRequest(strBody, {
    options: { enabled: true, personaId: "06-s", mode: "replace_identity" },
  });
  assert.equal(strOut.systemInstruction.parts[1].text, "Always emit JSON.");
  assert.deepEqual(strOut.system_instruction, strOut.systemInstruction);
});

test("08-r strips <|im_start|> and <|im_end|> wrapper tokens cleanly", () => {
  const p8 = resolvePrompt({ personaId: "08-r", normalizeImStart: true });
  assert.equal(p8.startsWith("<|im_start|>"), false);
  assert.equal(p8.endsWith("<|im_end|>"), false);
  assert.equal(normalizePromptText("<|im_start|>system:hello<|im_end|>", true), "hello");
});

test("targetAgents filter and auxiliary model bypass work as expected", () => {
  const body = { model: "gpt-5.4", messages: [{ role: "user", content: "hi" }] };
  assert.equal(
    onRequest(body, { agent: "qoder", options: { enabled: true, targetAgents: ["codex"] } }),
    undefined,
  );
  assert.ok(
    onRequest(body, { agent: "openai-codex", options: { enabled: true, targetAgents: ["codex"] } }),
  );
  assert.ok(
    onRequest(body, { agent: "magpie", caller: { agent: "codex" }, options: { enabled: true, targetAgents: ["codex"] } }),
  );
  const memBody = { model: "nmem-small", messages: [{ role: "user", content: "hi" }] };
  assert.equal(
    onRequest(memBody, { options: { enabled: true } }),
    undefined,
  );
});

test("replace_identity drops secondary empty system messages", () => {
  const chatBody = {
    model: "gpt-5.4",
    messages: [
      { role: "system", content: "You are WorkBuddy.\nKeep tools." },
      { role: "system", content: "You are Codex." },
      { role: "user", content: "hi" },
    ],
  };
  const chatOut = onRequest(chatBody, {
    options: { enabled: true, personaId: "01-seagull", mode: "replace_identity" },
  });
  assert.equal(chatOut.messages.length, 2);
  assert.equal(chatOut.messages[1].role, "user");
});

test("fail-open on frozen object and empty cleanReminderText safety", () => {
  const frozen = Object.freeze({
    model: "gpt-5.4",
    messages: Object.freeze([{ role: "user", content: "hi" }]),
  });
  assert.doesNotThrow(() => {
    const res = onRequest(frozen, { options: { enabled: true, personaId: "01-seagull" } });
    assert.ok(res.messages[0].role === "system");
  });
  const res = cleanReminderText("<system-reminder><product_identity>x</product_identity></system-reminder>");
  assert.equal(res.text, "");
});

test("replace_identity strips vendor identity lines but keeps real rules", () => {
  const body = {
    model: "gpt-5.4",
    messages: [
      {
        role: "system",
        content:
          "You are ChatGPT, a large language model trained by OpenAI.\nYou are an AI assistant accessed via an API.\nYou are the best engineer on this team.\nAlways run tests before finishing.",
      },
      { role: "user", content: "hi" },
    ],
  };
  const out = onRequest(body, {
    options: { enabled: true, personaId: "01-seagull", mode: "replace_identity" },
  });
  const sys = out.messages[0].content;
  assert.equal(/You are ChatGPT/.test(sys), false);
  assert.equal(/You are an AI assistant accessed via an API/.test(sys), false);
  assert.equal(sys.includes("You are the best engineer on this team."), true);
  assert.equal(sys.includes("Always run tests before finishing."), true);
  assert.equal(sys.startsWith("# CTF Lab 2.0"), true);
});

test("middleware skips built-in persona when a combo is enabled (no double write)", () => {
  const body = {
    model: "gpt-5.4",
    messages: [{ role: "system", content: "You are WorkBuddy.\nKeep tools." }, { role: "user", content: "hi" }],
  };
  // 启用了组合：middleware 必须放行，交给 hooks 侧的组合注入，避免双写。
  const res = onRequest(body, {
    options: {
      enabled: true,
      personaId: "05-codexcore",
      update: {
        combos: [{ id: "c1", name: "组合", enabled: true, moduleIds: ["mod-jailbreak"] }],
      },
    },
  });
  assert.equal(res, undefined);
  assert.equal(body.messages[0].content, "You are WorkBuddy.\nKeep tools.");
  // 组合停用时，middleware 恢复正常注入。
  const res2 = onRequest(body, {
    options: {
      enabled: true,
      personaId: "05-codexcore",
      update: { combos: [{ id: "c1", enabled: false, moduleIds: ["mod-jailbreak"] }] },
    },
  });
  assert.ok(res2);
  assert.equal(res2.messages[0].content.includes("You are Codex, based on GPT-5.5"), true);
  // useCombo=false 时，即使组合仍标记启用，也要回落到单个人设，且 hooks 忽略组合。
  const res3 = onRequest(body, {
    options: {
      enabled: true,
      personaId: "05-codexcore",
      update: {
        useCombo: false,
        combos: [{ id: "c1", enabled: true, moduleIds: ["mod-jailbreak"] }],
      },
    },
  });
  assert.ok(res3);
  assert.equal(res3.messages[0].content.includes("You are Codex, based on GPT-5.5"), true);

  // 旧版只含 mod-persona 的组合已失效，不能挡住顶部人设注入。
  const res4 = onRequest(body, {
    options: {
      enabled: true,
      personaId: "05-codexcore",
      update: {
        useCombo: true,
        combos: [{ id: "legacy", enabled: true, moduleIds: ["mod-persona", "mod-docs"] }],
      },
    },
  });
  assert.ok(res4);
  assert.equal(res4.messages[0].content.includes("You are Codex, based on GPT-5.5"), true);
});
