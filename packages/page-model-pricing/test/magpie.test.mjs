import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { collectMagpie, saveHidden } from "../src/magpie.js";

/** A Magpie config directory with one plugin provider and one built-in provider. */
function makeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-magpie-test-"));
  const catalog = [
    {
      id: "qoder",
      name: "Qoder",
      signedIn: true,
      accounts: [{ id: "a" }, { id: "b" }],
      models: [
        { id: "cmodel", name: "Cantus", rate: 0, free: false, context: 180000, output: 64000, reasoning: true },
        { id: "ultimate", name: "Ultimate", rate: 0, free: false, context: 1000000, output: 64000 },
        { id: "GLM-5.3", name: "GLM-5.3", rate: 0.8, free: false, context: 200000, output: 32768 },
      ],
    },
    {
      id: "zcode",
      name: "ZCode",
      signedIn: true,
      accounts: [{ id: "a" }],
      models: [
        { id: "GLM-5.2", name: "GLM-5.2", rate: 0, free: false, context: 200000, output: 128000 },
        { id: "GLM-5.4", name: "GLM-5.4", rate: 0, free: false, context: 500000, output: 128000 },
      ],
    },
  ];
  const state = {
    providers: [
      { id: "qoder", key: "k", models: [] },
      { id: "zcode", key: "k", models: ["GLM-5.2"] },
      // Built-in provider: Magpie keeps its catalog only in providers.json, and the
      // discovered snapshot mixes plain id strings with {id, name} objects.
      {
        id: "siliconflow",
        name: "SiliconFlow",
        key: "public",
        models: ["deepseek-ai/DeepSeek-V4.1-Flash"],
        pickedFrom: [
          "deepseek-ai/DeepSeek-V4.1-Flash",
          { id: "zai-org/GLM-5.3-Flash", name: "GLM 5.3 Flash" },
          "MiniMaxAI/MiniMax-H3",
        ],
      },
      // No catalog anywhere: Magpie's preset list is inside the binary.
      { id: "opencode-zen", name: "OpenCode Zen", key: "public" },
    ],
    groups: [{ id: "glm-5.3-flash", name: "GLM-5.3f-lash", members: ["qoder/GLM-5.3"] }],
  };
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify(catalog));
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify(state));
  const hidden = path.join(dir, "hidden.json");
  saveHidden(["ZCODE/GLM-5.2", "siliconflow/zai-org/GLM-5.3-Flash"], hidden);
  return { dir, hidden, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function customFixture(catalog, state = { providers: [], groups: [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-magpie-custom-"));
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify(catalog));
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify(state));
  return { dir, hiddenFile: path.join(dir, "hidden.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("shows Magpie's own name for a model and keeps the id as the key", () => {
  const fixture = makeDir();
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden });
    const qoder = data.channels.find((channel) => channel.id === "qoder");
    const cantus = qoder.models.find((model) => model.model === "cmodel");
    assert.equal(cantus.displayName, "Cantus");
    assert.equal(cantus.model, "cmodel", "the id stays for hiding and routing");
  } finally {
    fixture.cleanup();
  }
});

test("matches hidden full refs when provider case differs", () => {
  const fixture = makeDir();
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden });
    const zcode = data.channels.find((channel) => channel.id === "zcode");
    const hidden = zcode.models.find((model) => model.model === "GLM-5.2");
    assert.equal(hidden.hidden, true, "hidden.json holds ZCODE/GLM-5.2 in capitals");
    const shown = zcode.models.find((model) => model.model === "GLM-5.4");
    assert.equal(shown.hidden, false);
  } finally {
    fixture.cleanup();
  }
});

test("hidden full refs keep model case while provider case stays compatible", () => {
  const fixture = customFixture([
    { id: "demo", name: "Demo", models: [
      { id: "Model", name: "Upper", rate: 1 },
      { id: "model", name: "Lower", rate: 1 },
      { id: "team/Model", name: "Slash upper", rate: 1 },
      { id: "team/model", name: "Slash lower", rate: 1 },
    ] },
    { id: "other", name: "Other", models: [
      { id: "DEMO/Model", name: "Literal bare id", rate: 1 },
    ] },
  ]);
  try {
    saveHidden(["DEMO/Model", "DEMO/team/Model"], fixture.hiddenFile);
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const demo = data.channels.find((channel) => channel.id === "demo");
    const byId = new Map(demo.models.map((model) => [model.model, model]));
    assert.equal(byId.get("Model").hidden, true, "full ref matches the exact model id");
    assert.equal(byId.get("model").hidden, false, "full ref must not fold model case");
    assert.equal(byId.get("team/Model").hidden, true, "full refs support slash-bearing model ids");
    assert.equal(byId.get("team/model").hidden, false, "slash-bearing model ids stay exact");
    const other = data.channels.find((channel) => channel.id === "other");
    assert.equal(other.models[0].hidden, true, "the same entry also remains an exact bare id");
  } finally {
    fixture.cleanup();
  }
});

test("hidden bare ids are exact including slash-bearing model ids", () => {
  const fixture = customFixture([
    { id: "demo", name: "Demo", models: [
      { id: "Model", name: "Upper", rate: 1 },
      { id: "model", name: "Lower", rate: 1 },
      { id: "team/Model", name: "Slash upper", rate: 1 },
      { id: "team/model", name: "Slash lower", rate: 1 },
    ] },
  ]);
  try {
    saveHidden(["model", "team/Model", "MODEL"], fixture.hiddenFile);
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const byId = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.equal(byId.get("model").hidden, true);
    assert.equal(byId.get("Model").hidden, false, "bare matching is case-sensitive");
    assert.equal(byId.get("team/Model").hidden, true, "a slash-bearing bare id matches exactly");
    assert.equal(byId.get("team/model").hidden, false, "a slash-bearing bare id does not fold case");
  } finally {
    fixture.cleanup();
  }
});

test("marks a model no agent is offered, by Magpie's own exposure rule", () => {
  const fixture = makeDir();
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden });
    const qoder = data.channels.find((channel) => channel.id === "qoder");
    assert.ok(
      qoder.models.every((model) => model.badge === ""),
      "qoder picks none, so all of its models fall in Magpie's first-24 exposure",
    );
    const zcode = data.channels.find((channel) => channel.id === "zcode");
    const picked = zcode.models.find((model) => model.model === "GLM-5.2");
    const unpicked = zcode.models.find((model) => model.model === "GLM-5.4");
    assert.equal(picked.badge, "");
    assert.equal(unpicked.badge, "未暴露");
    assert.match(unpicked.badgeTip, /勾选/);
  } finally {
    fixture.cleanup();
  }
});

test("exposes only the first 24 of a long list when the user picked none", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-magpie-24-"));
  const hidden = path.join(dir, "hidden.json");
  try {
    const models = Array.from({ length: 30 }, (_, index) => ({
      id: `model-${index + 1}`,
      name: `Model ${index + 1}`,
      rate: 0.1,
    }));
    fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify([{ id: "wide", name: "Wide", models }]));
    fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify({ providers: [{ id: "wide", key: "k" }], groups: [] }));
    const data = collectMagpie({ dir, hiddenFile: hidden });
    const wide = data.channels.find((channel) => channel.id === "wide");
    assert.equal(wide.models.length, 30, "the catalog keeps every model");
    const exposed = wide.models.filter((model) => model.badge === "");
    assert.equal(exposed.length, 24, "Magpie offers the first 24 to agents");
    const beyond = wide.models.find((model) => model.model === "model-25");
    assert.equal(beyond.badge, "未暴露");
    assert.match(beyond.note, /前 24 个/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lists the providers that only live in providers.json", () => {
  const fixture = makeDir();
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden });
    const silicon = data.channels.find((channel) => channel.id === "siliconflow");
    assert.ok(silicon, "a built-in provider is a channel of its own");
    assert.deepEqual(
      silicon.models.map((model) => model.model).sort(),
      ["MiniMaxAI/MiniMax-H3", "deepseek-ai/DeepSeek-V4.1-Flash", "zai-org/GLM-5.3-Flash"],
    );
    const named = silicon.models.find((model) => model.model === "zai-org/GLM-5.3-Flash");
    assert.equal(named.displayName, "GLM 5.3 Flash");
    assert.equal(named.hidden, true);
    const priced = silicon.models.find((model) => model.model === "MiniMaxAI/MiniMax-H3");
    assert.equal(priced.rateKnown, false, "built-in catalogs carry no rate in the config files");
    assert.equal(priced.rate, null);
  } finally {
    fixture.cleanup();
  }
});

test("keeps a channel whose model list Magpie never cached, and says so", () => {
  const fixture = makeDir();
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden });
    const zen = data.channels.find((channel) => channel.id === "opencode-zen");
    assert.ok(zen, "the channel is still listed");
    assert.equal(zen.models.length, 0);
    assert.equal(zen.catalogMissing, true);
    assert.match(zen.catalogNote, /Magpie/);
    assert.equal(data.meta.partial, true);
    assert.equal(data.meta.partialReason, "opencode-zen");
  } finally {
    fixture.cleanup();
  }
});
test("takes the gateway's own list as the answer to what agents are offered", () => {
  const fixture = makeDir();
  try {
    // The gateway lists exactly what it serves; the config files alone would have to
    // guess (picks, else the first 24). ZEN only lives in the gateway's own catalog.
    const served = new Map([
      ["qoder", new Set(["cmodel"])],
      ["opencode-zen", new Set(["kimi-k3", "glm-5.4"])],
    ]);
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hidden, served });
    const qoder = data.channels.find((channel) => channel.id === "qoder");
    const servedModel = qoder.models.find((model) => model.model === "cmodel");
    const other = qoder.models.find((model) => model.model === "ultimate");
    assert.equal(servedModel.badge, "", "the gateway serves cmodel");
    assert.equal(other.badge, "未暴露", "the gateway does not serve ultimate");
    assert.equal(other.note, "网关未提供");

    const zen = data.channels.find((channel) => channel.id === "opencode-zen");
    assert.ok(zen);
    assert.equal(zen.catalogMissing, false, "the gateway fills a channel the config never listed");
    assert.deepEqual(zen.models.map((model) => model.model).sort(), ["glm-5.4", "kimi-k3"]);
    assert.equal(zen.models[0].rateKnown, false);
    assert.equal(zen.models[0].note, "目录未收录");
    assert.equal(data.meta.gateway, undefined);
  } finally {
    fixture.cleanup();
  }
});

test("returns a usable empty snapshot for an empty catalog", () => {
  const fixture = customFixture([]);
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.deepEqual(data.channels, []);
    assert.equal(data.meta.empty, true);
    assert.equal(data.meta.channelCount, 0);
    assert.equal(data.meta.modelCount, 0);
    assert.equal(data.meta.modelsPending, false);
  } finally {
    fixture.cleanup();
  }
});

test("retains an explicitly empty catalog channel without marking its catalog missing", () => {
  const fixture = customFixture([{ id: "empty", name: "Empty", signedIn: true, models: [] }], {
    providers: [{ id: "EMPTY", key: "k" }], groups: [],
  });
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(data.channels.length, 1);
    assert.equal(data.channels[0].id, "empty");
    assert.deepEqual(data.channels[0].models, []);
    assert.equal(data.channels[0].empty, true);
    assert.equal(data.channels[0].catalogMissing, false);
    assert.equal(data.meta.empty, true);
    assert.equal(data.meta.modelsPending, false);
  } finally {
    fixture.cleanup();
  }
});

test("merges provider ids case-insensitively but keeps case-distinct models", () => {
  const fixture = customFixture([
    { id: "Qoder", name: "Qoder Display", models: [
      { id: "GLM-5.3", name: "GLM Display", rate: "0.8" },
      { id: "glm-5.3", name: "lowercase model", rate: 99 },
    ] },
    { id: "qoder", name: "duplicate provider", models: [{ id: "Other", name: "Other", rate: 1 }] },
  ], {
    providers: [{ id: "QODER", name: "State Display", key: "k", models: ["GLM-5.3", "glm-5.3", "OTHER"] }],
    groups: [{ id: "ambiguous", name: "Ambiguous", members: ["qoder/GlM-5.3"] }],
  });
  try {
    const served = new Map([["qOdEr", new Set(["GLM-5.3", "glm-5.3", "Other", "EXTRA"])]]);
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile, served });
    assert.equal(data.channels.length, 1, "mixed-case provider rows merge into one channel");
    const channel = data.channels[0];
    assert.equal(channel.id, "Qoder");
    assert.equal(channel.label, "Qoder Display");
    assert.equal(channel.added, true);
    assert.deepEqual(channel.models.map((model) => model.model), ["GLM-5.3", "Other", "glm-5.3", "EXTRA"]);
    assert.equal(channel.models.find((model) => model.model === "GLM-5.3").displayName, "GLM Display");
    assert.equal(channel.models.find((model) => model.model === "GLM-5.3").rate, 0.8);
    assert.equal(channel.models.find((model) => model.model === "glm-5.3").rate, 99);
    assert.equal(channel.models.every((model) => model.badge === ""), true);
    assert.equal(channel.models.every((model) => model.routePools.length === 0), true, "ambiguous folded pool refs are not guessed");
  } finally {
    fixture.cleanup();
  }
});

test("matches object pool members and keeps same-model accounts as separate members", () => {
  const fixture = customFixture([{ id: "qoder", name: "Qoder", models: [
    { id: "GLM-5.3", name: "GLM", rate: 1 },
  ] }], {
    providers: [{ id: "QODER", key: "k", models: ["GLM-5.3"] }],
    groups: [
      { id: "pool-a", name: "A", members: ["QODER/GLM-5.3#work", { provider: "qoder", model: { id: "glm-5.3" }, account: "work" }] },
      { id: "pool-b", name: "B", members: [{ id: "qoder/GLM-5.3#personal", provider: "Qoder", model: "GLM-5.3", account: "personal" }] },
    ],
  });
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const model = data.channels[0].models[0];
    assert.equal(model.badge, "");
    assert.deepEqual(model.routePools.map((pool) => pool.name), ["pool-a", "pool-b"]);
    assert.equal(data.pools["pool-a"].length, 2, "raw member shape stays backward compatible");
  } finally {
    fixture.cleanup();
  }
});

test("resolves pool effort and account suffixes without stealing colon-bearing model ids", () => {
  const fixture = customFixture([
    { id: "or", name: "OpenRouter", models: [
      { id: "odd", name: "Odd", rate: 1 },
      { id: "odd:high", name: "Odd High", rate: 2 },
      { id: "qwen:7b", name: "Qwen 7B", rate: 3 },
    ] },
  ], {
    providers: [{ id: "OR", key: "k", models: ["odd", "odd:high", "qwen:7b"] }],
    groups: [
      { id: "effort", name: "Effort", members: ["or/odd:high", "or/odd:low#work", "or/odd:high:max"] },
      { id: "colon-models", name: "Colon models", members: ["or/odd:high", "or/qwen:7b"] },
      { id: "nested-group", name: "Nested", members: ["group/effort"] },
    ],
  });
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const models = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.deepEqual(models.get("odd").routePools.map((pool) => pool.name), ["effort"]);
    assert.deepEqual(models.get("odd:high").routePools.map((pool) => pool.name), ["effort", "colon-models"]);
    assert.deepEqual(models.get("qwen:7b").routePools.map((pool) => pool.name), ["colon-models"]);
    assert.equal(data.pools["effort"].length, 3, "raw member spellings stay backward compatible");
  } finally {
    fixture.cleanup();
  }
});

test("deduplicates gateway extras against providers.json-only models without folding model case", () => {
  const fixture = customFixture([], {
    providers: [{ id: "SiliconFlow", name: "SiliconFlow", key: "public", models: ["Model-A"], pickedFrom: ["Model-A", "Model-B"] }],
    groups: [],
  });
  try {
    const served = new Map([["siliconflow", new Set(["Model-A", "Model-B", "model-c", "MODEL-A"])]]);
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile, served });
    assert.equal(data.channels.length, 1);
    assert.deepEqual(data.channels[0].models.map((model) => model.model).sort(), ["MODEL-A", "Model-A", "Model-B", "model-c"].sort());
    assert.equal(data.channels[0].catalogMissing, false);
  } finally {
    fixture.cleanup();
  }
});

test("surfaces malformed catalog JSON as a friendly Chinese error", () => {
  const fixture = customFixture([]);
  try {
    fs.writeFileSync(path.join(fixture.dir, "plugin-providers.json"), "{broken");
    assert.throws(
      () => collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile }),
      (error) => error.message.includes("Magpie 模型目录不可读") && !error.message.includes("Expected property"),
    );
  } finally {
    fixture.cleanup();
  }
});

test("degrades a malformed hidden list without losing the catalog", () => {
  const fixture = customFixture([{ id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }] }]);
  try {
    fs.writeFileSync(fixture.hiddenFile, "{broken");
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(data.meta.hiddenAvailable, false);
    assert.match(data.meta.note, /隐藏配置不可读/);
    assert.equal(data.channels[0].models[0].hidden, false);
  } finally {
    fixture.cleanup();
  }
});

test("treats a hidden file with the wrong shape as unavailable instead of empty", () => {
  const fixture = customFixture([{ id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }] }]);
  try {
    fs.writeFileSync(fixture.hiddenFile, JSON.stringify({ models: "m1" }));
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(data.meta.hiddenAvailable, false);
    assert.match(data.meta.note, /隐藏配置不可读/);
    assert.equal(data.channels[0].models[0].hidden, false);
  } finally {
    fixture.cleanup();
  }
});

test("prefers Magpie provider marks and resolves custom file icons without fetching", () => {
  const inline = "data:image/png;base64,aGVsbG8=";
  const fixture = customFixture([
    { id: "inline", name: "Inline", icon: inline, models: [{ id: "m1", rate: 1 }] },
    { id: "custom", name: "Custom", icon: "zcode", models: [{ id: "m1", rate: 1 }] },
    { id: "preferred", name: "Preferred", icon: "data:image/png;base64,cHJlZmVycmVk", models: [{ id: "m1", rate: 1 }] },
    { id: "remote", name: "Remote", icon: "https://example.com/logo.png", models: [{ id: "m1", rate: 1 }] },
    { id: "named", name: "Named", icon: "zcode", models: [{ id: "m1", rate: 1 }] },
  ], { providers: [{ id: "custom", name: "Custom", icon: "file:1acced0492a72369.png", models: ["m1"] }, { id: "preferred", name: "Preferred", icon: "file:1acced0492a72369.png", models: ["m1"] }], groups: [] });
  try {
    fs.mkdirSync(path.join(fixture.dir, "icons"));
    fs.writeFileSync(path.join(fixture.dir, "icons", "1acced0492a72369.png"), "host-mark");
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const channels = Object.fromEntries(data.channels.map((channel) => [channel.id, channel]));
    assert.equal(channels.inline.icon, inline);
    assert.equal(channels.custom.icon, "data:image/png;base64,aG9zdC1tYXJr");
    assert.equal(channels.preferred.icon, "data:image/png;base64,cHJlZmVycmVk");
    assert.equal(channels.remote.icon, "");
    assert.equal(channels.named.icon, "");
  } finally {
    fixture.cleanup();
  }
});

test("reports hidden-list write failures in Chinese and removes the temp file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-hidden-write-"));
  const target = path.join(dir, "hidden.json");
  const original = fs.renameSync;
  fs.renameSync = () => { throw new Error("fixture denied"); };
  try {
    assert.throws(
      () => saveHidden(["demo/m1"], target),
      (error) => error.message.includes("隐藏模型配置写入失败") && error.message.includes("fixture denied"),
    );
    assert.equal(fs.readdirSync(dir).some((name) => name.endsWith(".tmp")), false);
  } finally {
    fs.renameSync = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("does not coerce invalid rates to zero and accepts complete numeric strings", () => {
  const fixture = customFixture([{ id: "rates", name: "Rates", models: [
    { id: "numeric-string", name: "Numeric", rate: " 0.25 " },
    { id: "exponent", name: "Exponent", rate: "1e-3" },
    { id: "partial", name: "Partial", rate: "0.2usd" },
    { id: "empty", name: "Empty", rate: "" },
    { id: "negative", name: "Negative", rate: -1 },
    { id: "boolean", name: "Boolean", rate: false },
  ] }]);
  try {
    const data = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    const models = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.equal(models.get("numeric-string").rate, 0.25);
    assert.equal(models.get("exponent").rate, 0.001);
    for (const id of ["partial", "empty", "negative", "boolean"]) {
      assert.equal(models.get(id).rate, null, `${id} must stay unknown`);
      assert.equal(models.get(id).free, false, `${id} must not become free through an invalid rate`);
      assert.equal(models.get(id).priced, false);
    }
  } finally {
    fixture.cleanup();
  }
});

test("reuses unchanged prepared JSON but observes edits and recovers after malformed JSON", () => {
  const fixture = customFixture([{ id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }] }]);
  const originalParse = JSON.parse;
  let parses = 0;
  JSON.parse = (...args) => {
    parses += 1;
    return originalParse(...args);
  };
  try {
    collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(parses, 2, "catalog and state are prepared once");

    parses = 0;
    collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(parses, 0, "identical bytes reuse both prepared documents");

    fs.writeFileSync(path.join(fixture.dir, "plugin-providers.json"), JSON.stringify([
      { id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }, { id: "m2", name: "M2", rate: 2 }] },
    ]));
    parses = 0;
    const edited = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(parses, 1, "only the edited document is reparsed");
    assert.deepEqual(edited.channels[0].models.map((model) => model.model), ["m1", "m2"]);

    fs.writeFileSync(path.join(fixture.dir, "plugin-providers.json"), "{broken");
    parses = 0;
    assert.throws(() => collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile }), /Magpie 模型目录不可读/);
    assert.equal(parses, 1);

    fs.writeFileSync(path.join(fixture.dir, "plugin-providers.json"), JSON.stringify([
      { id: "demo", name: "Demo", models: [{ id: "m3", name: "M3", rate: 3 }] },
    ]));
    parses = 0;
    const recovered = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.equal(parses, 1, "a repaired file is parsed and cached again");
    assert.deepEqual(recovered.channels[0].models.map((model) => model.model), ["m3"]);
  } finally {
    JSON.parse = originalParse;
    fixture.cleanup();
  }
});

test("returned pool members cannot mutate the cached prepared state", () => {
  const fixture = customFixture(
    [{ id: "demo", name: "Demo", models: [{ id: "m1", name: "M1", rate: 1 }] }],
    { providers: [{ id: "demo", models: ["m1"] }], groups: [{ id: "g", name: "Group", members: [{ ref: "demo/m1", account: "a", effort: "high" }] }] },
  );
  try {
    const first = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    first.pools.g[0].account = "mutated";
    first.pools.g[0].effort = "low";
    const second = collectMagpie({ dir: fixture.dir, hiddenFile: fixture.hiddenFile });
    assert.deepEqual(second.pools.g, [{ ref: "demo/m1", account: "a", effort: "high" }]);
  } finally {
    fixture.cleanup();
  }
});
