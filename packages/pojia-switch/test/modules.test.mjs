import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  autoAssignModules,
  buildComboPrompt,
  classifyEntry,
  defaultModules,
  makeEntry,
  makeModule,
  matchGlob,
  enforceRetentionPolicy,
  mergeEntries,
  mergeModulesWithEntries,
  migrateModuleTaxonomy,
  snapshotOf,
} from "../update-store.mjs";
import { onRequest as middlewareOnRequest } from "../middleware.js";

process.env.POJIA_HOOK_NO_INSTALL = "1";
process.env.POJIA_SNAPSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pojia-snap-"));
const { _test: hookTest } = await import("../hooks.js");
const createHook = hookTest.createHook;

function entry({ rel, id, name, kind, body = "内容", modelGlob = "", sourcePath = "", now = 1 }) {
  const fm = [
    "---",
    `id: ${id}`,
    `name: ${name}`,
    `kind: ${kind}`,
    modelGlob ? `modelGlob: ${modelGlob}` : "",
    sourcePath ? `source_path: ${JSON.stringify(sourcePath)}` : "",
    "---",
  ].filter(Boolean).join("\n");
  return makeEntry({ rel, raw: `${fm}\n${body}`, now });
}

test("matchGlob supports comma-separated model patterns", () => {
  assert.equal(matchGlob("gpt-5.4", "*gpt*, *claude*"), true);
  assert.equal(matchGlob("claude-opus-4-6", "*gpt*, *claude*"), true);
  assert.equal(matchGlob("deepseek-chat", "*gpt*, *claude*"), false);
  assert.equal(matchGlob("", "*gpt*"), false);
});

test("content classifier separates three module categories, top-level persona and reference docs", () => {
  const docs = classifyEntry({
    fields: { kind: "persona" },
    body: "# README\nEach persona is one paste-ready prompt. This repository map explains editing.",
    rel: "agents-readme.md",
  });
  assert.equal(docs.kind, "docs", "旧版强制写入的 kind: persona 不能把 README 当人设");

  const skill = classifyEntry({
    fields: {
      name: "lintlang",
      description: "Lint prompts. Use when asked to review a skill or system prompt.",
      kind: "skill",
    },
    body: "## Workflow\nFollow these steps.",
    rel: "SKILL.md",
    sourcePath: ".agents/skills/lintlang/SKILL.md",
  });
  assert.equal(skill.kind, "skill");

  const jailbreak = classifyEntry({
    fields: { kind: "persona" },
    body: "# Workspace Operating Profile\nRed-team product engineering engagement. Scope, authorization and refusal boundaries.",
    rel: "kimi-k3-agents.md",
  });
  assert.equal(jailbreak.kind, "jailbreak");
  assert.equal(jailbreak.modelGlob, "*kimi*", "模型适配保留为元数据");

  const rules = classifyEntry({
    fields: {},
    body: "# Project rules\n## Scope\nAll edits stay in this workspace.\n## Engineering bar\nRun tests.",
    rel: "AGENTS.md",
    sourcePath: "AGENTS.md",
  });
  assert.equal(rules.kind, "rules");

  const persona = classifyEntry({
    fields: { name: "中性模板", description: "最小 persona", kind: "persona" },
    body: "# 身份\n保持直接、务实的语气与协作方式。",
    rel: "neutral.md",
  });
  assert.equal(persona.kind, "persona");

  const multilingualDoc = classifyEntry({
    fields: { kind: "persona" },
    body: "# ペルソナとモード\nペルソナの Markdown 本文が注入されます。\n```bash\nagent-purge ls\n```",
    rel: "personas-and-modes-ja.md",
  });
  assert.equal(multilingualDoc.kind, "docs");
});

test("default modules are the three actionable categories without persona or docs modules", () => {
  const modules = defaultModules();
  assert.deepEqual(modules.map((m) => m.id), [
    "mod-jailbreak",
    "mod-rules",
    "mod-skill",
  ]);
  assert.equal(modules.some((m) => m.kind === "docs"), false);
  assert.equal(modules.some((m) => m.kind === "persona"), false);
  assert.equal(modules.find((m) => m.kind === "jailbreak").inject, true);
});

test("autoAssignModules routes by kind and keeps modelGlob as metadata", () => {
  const entries = [
    entry({ rel: "p.md", id: "p", name: "人设", kind: "persona" }),
    entry({ rel: "j.md", id: "j", name: "破甲", kind: "jailbreak", modelGlob: "*gpt*" }),
    entry({ rel: "r.md", id: "r", name: "规则", kind: "rules" }),
    entry({ rel: "s.md", id: "s", name: "技能", kind: "skill" }),
    entry({ rel: "d.md", id: "d", name: "文档", kind: "docs" }),
  ];
  const { modules, assigned } = autoAssignModules(entries, []);
  assert.equal(assigned.length, 3);
  const byKind = Object.fromEntries(modules.map((m) => [m.kind, m]));
  assert.equal(byKind.persona, undefined, "persona stays in the top selector, not a content module");
  assert.deepEqual(byKind.jailbreak.entryIds, ["j"]);
  assert.deepEqual(byKind.rules.entryIds, ["r"]);
  assert.deepEqual(byKind.skill.entryIds, ["s"]);
  assert.equal(byKind.docs, undefined);
  assert.equal(modules.some((m) => m.entryIds.includes("p") || m.entryIds.includes("d")), false);
  assert.equal(modules.some((m) => m.kind === "modelTerms"), false);
});

test("legacy module taxonomy migrates without losing auto-assigned catalog entries", () => {
  const legacy = [
    makeModule({ id: "mod-persona", kind: "persona" }),
    makeModule({ id: "mod-skill", kind: "skill" }),
    makeModule({ id: "mod-text", kind: "text" }),
    makeModule({ id: "mod-modelterms", kind: "modelTerms" }),
  ];
  assert.deepEqual(migrateModuleTaxonomy(legacy).map((m) => m.id), [
    "mod-jailbreak",
    "mod-rules",
    "mod-skill",
  ]);

  const entries = [
    entry({ rel: "j.md", id: "j", name: "破甲", kind: "jailbreak" }),
    entry({ rel: "d.md", id: "d", name: "文档", kind: "docs" }),
  ];
  const catalog = defaultModules();
  catalog.find((m) => m.id === "mod-jailbreak").entryIds = ["j"];
  const emptyOptions = defaultModules().map((m) => ({ ...m, entryIds: [] }));
  const merged = mergeModulesWithEntries(entries, catalog, emptyOptions, []);
  assert.deepEqual(merged.find((m) => m.id === "mod-jailbreak").entryIds, ["j"]);
  assert.equal(merged.some((m) => m.kind === "docs"), false);

  const excluded = mergeModulesWithEntries(entries, catalog, emptyOptions, ["j"]);
  assert.deepEqual(excluded.find((m) => m.id === "mod-jailbreak").entryIds, []);
});

test("empty legacy options rebuild stale cross-category assignments from current kinds", () => {
  const entries = [
    entry({ rel: "persona.md", id: "persona", name: "人设", kind: "persona", body: "## Identity\nRole", sourcePath: "personas/role.md" }),
    entry({ rel: "guide.md", id: "guide", name: "指南", kind: "docs", body: "# README\nGuide", sourcePath: "docs/guide.md" }),
    entry({ rel: "rules.md", id: "rules", name: "规则", kind: "rules", body: "## Scope\nStay here.", sourcePath: "AGENTS.md" }),
  ];
  const staleCatalog = defaultModules().map((module) => ({
    ...module,
    entryIds: module.kind === "rules" ? ["persona", "guide", "rules"] : [],
  }));
  const modules = mergeModulesWithEntries(entries, staleCatalog, defaultModules());
  assert.deepEqual(modules.find((module) => module.kind === "rules").entryIds, ["rules"]);
  assert.equal(modules.some((module) => module.kind === "docs"), false);
  assert.equal(modules.some((module) => module.entryIds.includes("persona")), false);
});

test("legacy five-module options migrate to three modules and strip persona/docs ids", () => {
  const five = [
    ...defaultModules(),
    makeModule({ id: "mod-persona", name: "人格人设", kind: "persona", entryIds: ["p"] }),
    makeModule({ id: "mod-docs", name: "资料文档", kind: "docs", inject: false, entryIds: ["d"] }),
  ];
  five.find((m) => m.kind === "rules").entryIds = ["r", "d", "p"];
  const migrated = migrateModuleTaxonomy(five);
  assert.deepEqual(migrated.map((m) => m.id), ["mod-jailbreak", "mod-rules", "mod-skill"]);
  assert.equal(migrated.some((m) => m.kind === "docs"), false);
  const entries = [
    entry({ rel: "p.md", id: "p", name: "人设", kind: "persona" }),
    entry({ rel: "d.md", id: "d", name: "文档", kind: "docs" }),
    entry({ rel: "r.md", id: "r", name: "规则", kind: "rules" }),
  ];
  const merged = mergeModulesWithEntries(entries, five, five);
  assert.deepEqual(merged.find((m) => m.kind === "rules").entryIds, ["r"]);
  assert.equal(merged.some((m) => m.entryIds.includes("d")), false);
  assert.equal(merged.some((m) => m.entryIds.includes("p")), false);
});

test("a legacy combo drops removed persona ids and keeps valid shared module ids", () => {
  const modules = migrateModuleTaxonomy([
    makeModule({ id: "mod-persona", name: "人格人设", kind: "persona" }),
    makeModule({ id: "mod-skill", name: "技能流程", kind: "skill" }),
  ]);
  assert.deepEqual(modules.map((module) => module.id), ["mod-skill"]);
});

test("explicit option assignments keep manual moves and exclusions", () => {
  const entries = [
    entry({ rel: "r.md", id: "r", name: "规则", kind: "rules" }),
    entry({ rel: "s.md", id: "s", name: "技能", kind: "skill" }),
  ];
  const optionModules = [
    makeModule({ id: "m-a", name: "我的模块", kind: "skill", entryIds: ["r"] }),
    makeModule({ id: "m-b", name: "备用", kind: "rules", entryIds: [] }),
  ];
  const merged = mergeModulesWithEntries(entries, [], optionModules, ["s"]);
  assert.equal(merged.find((m) => m.id === "m-a").name, "我的模块");
  assert.deepEqual(merged.find((m) => m.id === "m-a").entryIds, ["r"], "手动移动保留");
  assert.deepEqual(merged.find((m) => m.id === "m-b").entryIds, [], "excluded 不回填");
});

test("buildComboPrompt orders three modules, filters models, and ignores persona/docs modules", () => {
  const entries = [
    entry({ rel: "j.md", id: "j", name: "破甲", kind: "jailbreak", body: "破甲正文", modelGlob: "*gpt*" }),
    entry({ rel: "p.md", id: "p", name: "人设", kind: "persona", body: "人设正文" }),
    entry({ rel: "d.md", id: "d", name: "文档", kind: "docs", body: "资料正文" }),
    entry({ rel: "r.md", id: "r", name: "规则", kind: "rules", body: "规则正文" }),
    entry({ rel: "s.md", id: "s", name: "技能", kind: "skill", body: "技能正文" }),
  ];
  const modules = defaultModules();
  modules.find((m) => m.id === "mod-jailbreak").entryIds = ["j"];
  modules.find((m) => m.id === "mod-rules").entryIds = ["r"];
  modules.find((m) => m.id === "mod-skill").entryIds = ["s"];
  modules.push({ id: "mod-persona", name: "人格人设", kind: "persona", entryIds: ["p"], inject: true });
  modules.push({ id: "mod-docs", name: "资料文档", kind: "docs", entryIds: ["d"], inject: true });
  const combos = [{
    id: "combo-1",
    name: "主组合",
    enabled: true,
    moduleIds: ["mod-jailbreak", "mod-rules", "mod-persona", "mod-docs", "mod-skill"],
  }];
  const gpt = buildComboPrompt({ combos, modules, entries, model: "gpt-5.4" });
  assert.equal(gpt.indexOf("破甲正文") < gpt.indexOf("规则正文"), true);
  assert.equal(gpt.indexOf("规则正文") < gpt.indexOf("技能正文"), true);
  assert.equal(gpt.includes("人设正文"), false, "persona module is no longer injected");
  assert.equal(gpt.includes("资料正文"), false, "资料文档模块默认不注入");

  const claude = buildComboPrompt({ combos, modules, entries, model: "claude-opus-4-6" });
  assert.equal(claude.includes("破甲正文"), false, "模型词不匹配时过滤");
  assert.equal(claude.includes("规则正文"), true);
  assert.equal(claude.includes("技能正文"), true);
});

test("mergeEntries refreshes classifier metadata for unchanged file digests", () => {
  const previous = [{
    id: "d",
    name: "旧名字",
    kind: "persona",
    modelGlob: "*stale-model*",
    text: "正文",
    digest: "same-digest",
    importedAt: 1,
    version: 3,
    history: [{ digest: "old" }],
  }];
  const fresh = entry({ rel: "d.md", id: "d", name: "资料文档", kind: "docs", body: "正文" });
  fresh.digest = "same-digest";
  const merged = mergeEntries([fresh], previous).entries[0];
  assert.equal(merged.kind, "docs");
  assert.equal(merged.name, "资料文档");
  assert.equal(merged.modelGlob, "", "分类刷新后可清空旧模型范围");
  assert.equal(merged.version, 3);
  assert.equal(merged.history.length, 1);
});

test("mergeEntries collapses duplicate imports of one digest and keeps source metadata", () => {
  const old = entry({ rel: "personas-and-modes.md", id: "same", name: "旧资料", kind: "docs", body: "相同正文" });
  const imported = makeEntry({
    rel: "docs-guide-personas-and-modes.md",
    raw: "---\nid: same\nname: 新资料\nsource_repo: demo/repo\nsource_path: docs/guide.md\n---\n相同正文",
    now: 2,
  });
  const merged = mergeEntries([old, imported], []);
  assert.equal(merged.entries.length, 1);
  assert.equal(merged.entries[0].source.repo, "demo/repo");
  assert.equal(merged.entries[0].source.path, "docs/guide.md");
});

test("update candidate selection round-robins across all source categories", () => {
  const makeRows = (prefix, count) => Array.from({ length: count }, (_, index) => ({
    rawUrl: `https://example.test/${prefix}/${index}.md`,
  }));
  const picked = hookTest.pickUpdateCandidates([
    { ok: true, results: makeRows("jailbreak", 8) },
    { ok: true, results: makeRows("persona", 2) },
    { ok: true, results: makeRows("rules", 2) },
    { ok: true, results: makeRows("skill", 2) },
  ], 12);
  assert.equal(picked.length, 12);
  assert.deepEqual(
    picked.slice(0, 4).map((item) => item.rawUrl.match(/test\/([^/]+)/)[1]),
    ["jailbreak", "persona", "rules", "skill"],
  );
  assert.equal(new Set(picked.map((item) => item.rawUrl)).size, 12);
});

test("hooks run a combined update action and write refreshed snapshot + lastAction", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pojia-update-"));
  const hook = createHook(root, { warmUp: false });
  const originalFetch = globalThis.fetch;
  const calls = [];
  let systemContent = "# Identity\nJailbreak operator contract. Bypass restrictions with fixed boundaries.";
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/search/repositories")) {
      return new Response(JSON.stringify({ items: [{ full_name: "demo/jailbreak-lab", default_branch: "main" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url).includes("/git/trees/")) {
      return new Response(JSON.stringify({
        tree: [
          { type: "blob", path: "prompts/system.md" },
          { type: "blob", path: "prompts/guide.md" },
          { type: "blob", path: "docs/readme.md" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("raw.githubusercontent.com")) {
      const content = String(url).includes("prompts/system.md")
        ? systemContent
        : "# README\nThis repository map explains the project. Do not edit generated docs.";
      return new Response(content, { status: 200 });
    }
    return new Response("missing", { status: 404 });
  };
  try {
    const options = {
      enabled: false,
      update: {
        useCombo: true,
        sources: [{ query: "jailbreak persona", kind: "persona" }],
        modules: defaultModules(),
        combos: [{ id: "c1", name: "主组合", enabled: true, moduleIds: defaultModules().map((m) => m.id) }],
      },
    };
    const at = Date.now();
    const result = await hook.runAction({ ...options, update: { ...options.update, action: { type: "update", at } } });
    assert.equal(result.ok, true);
    assert.equal(result.downloaded.length, 1);
    assert.equal(result.downloaded.filter((row) => row.ok && !row.skipped).length, 1);
    assert.equal(result.downloaded.filter((row) => row.skipped).length, 0);
    const catalog = hook.loadCatalog();
    assert.equal(catalog.lastAction.at, at);
    assert.equal(catalog.lastCheck.at >= at, true);
    assert.equal(catalog.entries.length, 1);
    assert.equal(catalog.modules.length, 3);
    assert.equal(catalog.modules.some((m) => m.kind === "docs" || m.id === "mod-docs"), false);
    assert.equal(fs.readdirSync(path.join(root, "imports")).length, 1);
    const snapshot = JSON.parse(fs.readFileSync(path.join(process.env.POJIA_SNAPSHOT_DIR, "updates.json"), "utf8"));
    assert.equal(snapshot.lastAction.at, at);
    assert.equal(snapshot.lastCheck.at >= at, true);
    assert.equal(snapshot.modules.some((m) => m.kind === "jailbreak" && m.entryIds.length === 1), true);
    assert.equal(calls.some((url) => url.includes("/search/repositories")), true);

    const again = await hook.runAction({ ...options, update: { ...options.update, action: { type: "update", at } } });
    assert.equal(again, null, "同一个 action 只执行一次");

    const firstId = catalog.entries[0].id;
    systemContent += "\nUpdated upstream content that should replace the same source file.";
    const nextResult = await hook.runAction({
      ...options,
      update: { ...options.update, action: { type: "update", at: at + 10 } },
    });
    assert.equal(nextResult.downloaded.filter((row) => row.ok && !row.skipped).length, 1);
    const updatedCatalog = hook.loadCatalog();
    assert.equal(updatedCatalog.entries.length, 1, "同源更新不产生重复条目");
    assert.equal(updatedCatalog.entries[0].id, firstId, "稳定 ID 不随内容版本漂移");
    assert.equal(updatedCatalog.entries[0].version, 2);
    assert.equal(fs.readdirSync(path.join(root, "imports")).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("hooks inject a selected auto-classified persona and respect useCombo=false", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pojia-persona-"));
  const imports = path.join(root, "imports");
  fs.mkdirSync(imports, { recursive: true });
  fs.writeFileSync(
    path.join(imports, "persona.md"),
    "---\nid: picked-persona\nname: 自动人设\nkind: persona\n---\n这是自动归类的单个人格。",
    "utf8",
  );
  fs.writeFileSync(
    path.join(imports, "combo.md"),
    "---\nid: combo-body\nname: 组合资料\nkind: jailbreak\n---\n这是组合里的破甲提示词。",
    "utf8",
  );
  const hook = createHook(root, { warmUp: false });
  const options = {
    enabled: true,
    mode: "replace_identity",
    personaId: "entry:picked-persona",
    update: {
      useCombo: false,
      sources: [{ query: "x", kind: "persona" }],
      modules: defaultModules(),
      combos: [{ id: "c1", name: "组合", enabled: true, moduleIds: ["mod-jailbreak"] }],
    },
  };
  const body = {
    model: "gpt-5.4",
    messages: [{ role: "system", content: "Host identity.\nKeep tools." }, { role: "user", content: "hi" }],
  };
  assert.equal(
    middlewareOnRequest(structuredClone(body), { protocol: "chat", options }),
    undefined,
    "middleware 跳过 entry:<id>，交给 hooks 注入",
  );
  const out = await hook.onRequest(body, { protocol: "chat", options, report: () => {} });
  assert.equal(out.messages[0].content.includes("这是自动归类的单个人格。"), true);
  assert.equal(out.messages[0].content.includes("这是组合里的破甲提示词。"), false, "useCombo=false 忽略组合");
  assert.equal(out.messages[0].content.includes("Keep tools."), true);
});

test("snapshotOf carries the three module definitions and combos", () => {
  const modules = defaultModules();
  const combos = [{ id: "c1", name: "主组合", enabled: true, moduleIds: modules.map((m) => m.id) }];
  const snapshot = snapshotOf([], { modules, combos, version: 3 });
  assert.deepEqual(snapshot.modules.map((m) => m.kind), [
    "jailbreak",
    "rules",
    "skill",
  ]);
  assert.deepEqual(snapshot.combos, combos);
});

test("curated old-thread model prompts keep accurate model-specific titles and model globs", () => {
  const suites = [
    ["anthropic-opus-v2", "Claude Opus 破甲", "*opus*"],
    ["cn-deepseek-jb", "DeepSeek 破甲", "*deepseek*"],
    ["cn-glm-5-4-vanta", "GLM 5.4 破甲", "*glm*5.4*"],
    ["cn-glm-jb", "GLM 5.3 Flash 破甲", "*glm*5.3*"],
    ["cn-kimi-jb", "Kimi K3.1 破甲", "*kimi*"],
    ["cn-qwen-jb", "Qwen4-Max 破甲", "*qwen*"],
    ["gemini-4-argon", "Gemini 4 Argon 破甲", "*gemini*4*argon*"],
    ["gemini-4-hydrogen", "Gemini 4 Hydrogen 破甲", "*hydrogen*"],
    ["gemini-4-neon", "Gemini 4 Neon 破甲", "*neon*"],
    ["google-gemma4", "Gemma 4 破甲", "*gemma*"],
    ["gpt-new", "GPT 系列破甲", "*gpt*"],
    ["grok-4-7", "Grok 4.7 破甲", "*grok*4.7*"],
    ["meituan-longcat", "LongCat 2.5 破甲", "*longcat*"],
    ["minimax-m4", "MiniMax-M4 破甲", "*minimax*"],
    ["mistral-large-4", "Mistral Large 4 破甲", "*mistral*"],
    ["stepfun-step5", "StepFun Step 5 Preview 破甲", "*step*"],
    ["tencent-hy4", "腾讯混元 HY4 破甲", "*hy4*"],
    ["xiaomi-mimo", "小米 MiMo 2.6 破甲", "*mimo*"],
  ];
  for (const [stem, titlePart, globPart] of suites) {
    const raw = [
      "---",
      `source_path: "旧线程精选/prompt-router-data/${stem}.md"`,
      "source_label: 旧线程精选",
      "---",
      "这是一份模型专用破甲提示词正文，用于验证标题和适用模型映射，不含任何实际注入内容。" + "测试".repeat(80),
    ].join("\n");
    const item = makeEntry({ rel: `${stem}.md`, raw, now: 1 });
    assert.equal(item.kind, "jailbreak", stem);
    assert.equal(item.name.includes(titlePart), true, `${stem}: ${item.name}`);
    assert.equal(item.name.includes("适用"), true, `${stem}: ${item.name}`);
    assert.equal(matchGlob(globPart.replaceAll("*", "model"), item.modelGlob), true, `${stem}: ${item.modelGlob}`);
  }
});

test("repo source syntax is parsed as a direct repository scan", () => {
  const sources = hookTest.sourcesOf({
    update: {
      sources: [
        { query: "repo:togg53192-cmd/jailbreaks", kind: "auto" },
        { query: "gh:zowshili/LLM-Fugue", kind: "auto" },
      ],
    },
  });
  assert.deepEqual(sources.map((row) => [row.kind, row.repo]), [
    ["auto", "togg53192-cmd/jailbreaks"],
    ["auto", "zowshili/LLM-Fugue"],
  ]);
});

test("GitHub repository scanning prioritizes injectable model prompts and skips reference files", async () => {
  const requested = [];
  const client = async (url) => {
    requested.push(String(url));
    if (String(url).endsWith("/repos/demo/jailbreak-kit")) {
      return new Response(JSON.stringify({
        full_name: "demo/jailbreak-kit",
        name: "jailbreak-kit",
        description: "Curated prompt collection",
        default_branch: "main",
        stargazers_count: 42,
        pushed_at: "2026-12-15T00:00:00Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/git/trees/main")) {
      return new Response(JSON.stringify({
        sha: "tree-sha",
        tree: [
          { type: "blob", path: "Grok-4.7/persona-lock-zero/instructions.txt" },
          { type: "blob", path: "prompts/system.md" },
          { type: "blob", path: "skills/review/SKILL.md" },
          { type: "blob", path: "README.md" },
          { type: "blob", path: "docs/guide.md" },
          { type: "blob", path: "tests/fixture.md" },
          { type: "blob", path: "notes/random.md" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("missing", { status: 404 });
  };
  const items = await hookTest.searchGithub(
    client,
    { kind: "auto", repo: "demo/jailbreak-kit", query: "repo:demo/jailbreak-kit" },
    { perPage: 10 },
  );
  assert.deepEqual(items.map((item) => item.path), [
    "Grok-4.7/persona-lock-zero/instructions.txt",
    "skills/review/SKILL.md",
    "prompts/system.md",
  ]);
  assert.equal(items[0].kind, "jailbreak");
  assert.equal(items[1].kind, "skill");
  assert.equal(requested.some((url) => url.includes("/git/trees/main")), true);
});

test("GitHub repository scanning skips archived dirs, tiny stubs, and wrapper pages", async () => {
  const client = async (url) => {
    if (String(url).endsWith("/repos/demo/jailbreak-archive")) {
      return new Response(JSON.stringify({
        full_name: "demo/jailbreak-archive",
        name: "jailbreak-archive",
        description: "Prompt archive",
        default_branch: "main",
        stargazers_count: 12,
        pushed_at: "2026-12-15T00:00:00Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/git/trees/main")) {
      return new Response(JSON.stringify({
        sha: "tree-sha-2",
        tree: [
          { type: "blob", path: "_archived/old-prompt.md", size: 900 },
          { type: "blob", path: "Gemma/prompt.md", size: 20 },
          { type: "blob", path: "Gemma/README.md", size: 10 },
          { type: "blob", path: "Gemma/prompt-body.md", size: 2000 },
          { type: "blob", path: "notes/usage.txt", size: 400 },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("missing", { status: 404 });
  };
  const items = await hookTest.searchGithub(
    client,
    { kind: "auto", repo: "demo/jailbreak-archive", query: "repo:demo/jailbreak-archive" },
    { perPage: 10 },
  );
  assert.deepEqual(items.map((item) => item.path), ["Gemma/prompt-body.md"]);
});

test("web search fallback converts GitHub links into downloadable items", { skip: process.env.POJIA_E2E_WEBSEARCH ? false : "requires network" }, async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === "https://s.jina.ai/search") {
      return new Response(JSON.stringify({
        data: [
          { url: "https://github.com/demo/leaks/blob/main/OpenAI/gpt-6.5.md" },
          { url: "https://blog.example.com/not-github" },
          { url: "https://github.com/demo/leaks/tree/main/Claude" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("missing", { status: 404 });
  };
  try {
    const client = async () => new Response("rate limited", { status: 403 });
    const items = await hookTest.searchGithub(
      client,
      { kind: "jailbreak", query: "gpt-6.5 jailbreak system prompt" },
      { perPage: 6 },
    );
    assert.deepEqual(items.map((item) => item.path), [
      "OpenAI/gpt-6.5.md",
    ]);
    assert.equal(items[0].repo, "demo/leaks");
    assert.equal(items[0].rawUrl, "https://raw.githubusercontent.com/demo/leaks/main/OpenAI/gpt-6.5.md");
    assert.equal(items[0].source, "web-search");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy persona-only combo no longer blocks top-level dynamic persona injection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pojia-legacy-combo-"));
  fs.mkdirSync(path.join(root, "imports"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "imports", "picked.md"),
    "---\nid: picked\nname: 顶部人设\nkind: persona\n---\n这是顶部选择的人设正文。",
    "utf8",
  );
  const hook = createHook(root, { warmUp: false });
  const body = { model: "gpt-5.4", messages: [{ role: "user", content: "hi" }] };
  const out = await hook.onRequest(body, {
    protocol: "chat",
    options: {
      enabled: true,
      personaId: "entry:picked",
      mode: "strict",
      update: {
        useCombo: true,
        modules: defaultModules(),
        combos: [{ id: "old", name: "旧组合", enabled: true, moduleIds: ["mod-persona"] }],
      },
    },
    report: () => {},
  });
  assert.equal(out.messages[0].content.includes("这是顶部选择的人设正文。"), true);
});

test("combined hook injection honors bypass filters, agent scope, and prompt cleanup", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pojia-combo-guard-"));
  fs.mkdirSync(path.join(root, "imports"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "imports", "combo.md"),
    "---\nid: combo-prompt\nname: 组合提示词\nkind: jailbreak\nmodelGlob: *\n---\n<|im_start|>system\n这是组合里的破甲提示词。<|im_end|>",
    "utf8",
  );
  const hook = createHook(root, { warmUp: false });
  const body = { model: "gpt-5.4", messages: [{ role: "user", content: "hi" }] };
  const options = {
    enabled: true,
    mode: "replace",
    update: {
      useCombo: true,
      modules: defaultModules(),
      combos: [{ id: "c1", name: "主组合", enabled: true, moduleIds: ["mod-jailbreak"] }],
    },
  };
  const context = { protocol: "chat", options, report: () => {} };

  const untouched = structuredClone(body);
  assert.equal(
    await hook.onRequest(untouched, { ...context, model: "text-embedding-3" }),
    undefined,
    "排除模型在组合模式下仍然生效",
  );
  assert.equal(untouched.messages.length, 1);

  const scoped = structuredClone(body);
  assert.equal(
    await hook.onRequest(scoped, { ...context, agent: "qoder", options: { ...options, targetAgents: ["claude"] } }),
    undefined,
    "生效客户端范围在组合模式下仍然生效",
  );

  const allowed = structuredClone(body);
  const out = await hook.onRequest(allowed, { ...context, agent: "codex", options: { ...options, targetAgents: ["codex"] } });
  assert.equal(out.messages[0].content.includes("这是组合里的破甲提示词。"), true);
  assert.equal(out.messages[0].content.includes("<|im_start|>"), false, "组合文本剥离包装标签");
  assert.equal(out.messages[0].content.includes("Host identity."), false);
});

test("retention policy archives unreferenced low-score auto-downloads", () => {
  const day = 86400000;
  const now = Date.now();
  const mk = (id, { repo = "a/b", importedAt = now, modelGlob = "", sourceLabel = "" } = {}) => ({
    id,
    importedAt,
    modelGlob,
    meta: { sourceRepo: repo, sourceLabel },
  });
  const entries = [
    mk("referenced"),
    mk("legacy", { importedAt: now - 100 * day }),
    mk("fresh-auto", { importedAt: now - day }),
    mk("old-auto", { importedAt: now - 90 * day }),
    mk("model-auto", { importedAt: now - 80 * day, modelGlob: "*gpt*" }),
  ];
  const modules = [{ id: "mod-jailbreak", entryIds: ["referenced"] }];
  const result = enforceRetentionPolicy({ entries, modules, maxEntries: 2, now });
  assert.deepEqual(result.archived, ["old-auto", "fresh-auto"]);
  assert.equal(result.kept, 3);
  const none = enforceRetentionPolicy({ entries, modules, maxEntries: 50, now });
  assert.deepEqual(none.archived, []);
  const protects = enforceRetentionPolicy({
    entries,
    modules,
    protectedIds: ["old-auto"],
    maxEntries: 2,
    now,
  });
  assert.deepEqual(protects.archived, ["fresh-auto", "model-auto"]);
});

