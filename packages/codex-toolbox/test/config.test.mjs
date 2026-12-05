import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setInjection, state } from "../lib/config.mjs";

const tmpRoot = process.env.TEMP || process.env.TMP || "C:\\Windows\\Temp";

function fixture() {
  const root = fs.mkdtempSync(path.join(tmpRoot, "codex-toolbox-"));
  const magpieDir = path.join(root, "magpie");
  const codexDir = path.join(root, "codex");
  fs.mkdirSync(magpieDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(path.join(magpieDir, "gateway.json"), JSON.stringify({ addr: "[::]:3425" }));
  fs.writeFileSync(path.join(magpieDir, "settings.json"), JSON.stringify({ codexSubagentModel: "group/dp" }));
  const original = [
    "# keep me",
    "model_provider = \"custom\"",
    "model = \"old-model\"",
    "approval_policy = \"never\"",
    "model_reasoning_summary = \"concise\"",
    "[features]",
    "foo = 1",
    "[windows]",
    "theme = \"blue\"",
    "[features.in_app_local_automation]",
    "enabled = true",
    "[desktop]",
    "appearanceTheme = \"dark\"",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(codexDir, "config.toml"), original);
  const auth = JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "fixture-key" });
  fs.writeFileSync(path.join(codexDir, "auth.json"), auth);
  return { root, magpieDir, codexDir, original, auth, env: { MAGPIE_CONFIG_DIR: magpieDir, CODEX_HOME: codexDir } };
}

function authText(codexDir) {
  return fs.readFileSync(path.join(codexDir, "auth.json"), "utf8");
}

function configText(codexDir) {
  return fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

test("inject keeps settings the user already changed and never touches auth.json", () => {
  const f = fixture();
  try {
    assert.equal(state(f.env).enabled, false);
    const after = setInjection(true, f.env);
    assert.equal(after.enabled, true);
    assert.equal(after.configOk, true);
    assert.equal(after.model, "old-model");
    const text = configText(f.codexDir);
    assert.match(text, /# keep me/);
    assert.match(text, /model_provider = "magpie"/);
    assert.match(text, /openai_base_url = "http:\/\/127\.0\.0\.1:3425\/backend-api\/codex"/);
    assert.match(text, /approval_policy = "never"/);
    assert.match(text, /model_reasoning_summary = "concise"/);
    assert.doesNotMatch(text, /approval_policy = "on-request"/);
    assert.match(text, /\[model_providers\.magpie\]/);
    assert.match(text, /in_app_local_automation = false/);
    assert.doesNotMatch(text, /\[features\.in_app_local_automation\]/);
    assert.match(text, /appearanceTheme = "dark"/);
    assert.equal(authText(f.codexDir), f.auth);
    assert.ok(fs.existsSync(path.join(f.codexDir, "config.toml.codex-toolbox.bak")));
  } finally { cleanup(f.root); }
});

test("inject fills missing safe defaults without overwriting user values", () => {
  const f = fixture();
  try {
    const text = configText(f.codexDir)
      .replace('approval_policy = "never"\n', "")
      .replace('model_reasoning_summary = "concise"\n', "");
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), text);
    setInjection(true, f.env);
    const patched = configText(f.codexDir);
    assert.match(patched, /approval_policy = "on-request"/);
    assert.match(patched, /sandbox_mode = "read-only"/);
    assert.match(patched, /model_reasoning_summary = "auto"/);
  } finally { cleanup(f.root); }
});

test("turning injection off restores original provider and keeps user sections", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    const after = setInjection(false, f.env);
    assert.equal(after.enabled, false);
    const text = configText(f.codexDir);
    assert.match(text, /model_provider = "custom"/);
    assert.match(text, /foo = 1/);
    assert.match(text, /\[features\]/);
    assert.match(text, /theme = "blue"/);
    assert.match(text, /\[features\.in_app_local_automation\]/);
    assert.match(text, /appearanceTheme = "dark"/);
    assert.doesNotMatch(text, /model_provider = "magpie"/);
    assert.doesNotMatch(text, /\[model_providers\.magpie\]/);
    assert.doesNotMatch(text, /sandbox = "unelevated"/);
    assert.equal(authText(f.codexDir), f.auth);
  } finally { cleanup(f.root); }
});

test("stored switch state survives gateway port drift", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    fs.writeFileSync(path.join(f.magpieDir, "gateway.json"), JSON.stringify({ addr: "[::]:3426" }));
    const current = state(f.env);
    assert.equal(current.enabled, true);
    assert.equal(current.configOk, false);
    assert.match(configText(f.codexDir), /model_provider = "magpie"/);
  } finally { cleanup(f.root); }
});

test("user edits to managed keys survive toggle-off", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    const text = configText(f.codexDir).replace('model_provider = "magpie"', 'model_provider = "custom-edit"');
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), text);
    setInjection(false, f.env);
    assert.match(configText(f.codexDir), /model_provider = "custom-edit"/);
    assert.match(configText(f.codexDir), /foo = 1/);
  } finally { cleanup(f.root); }
});

test("toggle-off without a stored original restores from the backup file", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    const stateFile = path.join(f.magpieDir, "codex-toolbox-state.json");
    const stored = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    delete stored.original;
    fs.writeFileSync(stateFile, JSON.stringify(stored, null, 2));
    setInjection(false, f.env);
    const text = configText(f.codexDir);
    assert.match(text, /model_provider = "custom"/);
    assert.match(text, /model = "old-model"/);
    assert.doesNotMatch(text, /magpie/);
  } finally { cleanup(f.root); }
});

test("toggle-off after a gateway port change removes every injected key", () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), configText(f.codexDir).replace('[windows]\ntheme = "blue"\n', ""));
    setInjection(true, f.env);
    fs.writeFileSync(path.join(f.magpieDir, "gateway.json"), JSON.stringify({ addr: "[::]:3426" }));
    setInjection(false, f.env);
    const text = configText(f.codexDir);
    assert.match(text, /model_provider = "custom"/);
    assert.doesNotMatch(text, /magpie/);
    assert.doesNotMatch(text, /openai_base_url/);
    assert.doesNotMatch(text, /chatgpt_base_url/);
    assert.doesNotMatch(text, /sandbox = "unelevated"/);
    assert.doesNotMatch(text, /^\[windows\]$/m);
    assert.match(text, /foo = 1/);
  } finally { cleanup(f.root); }
});

test("values containing a hash survive the inject and restore round trip", () => {
  const f = fixture();
  try {
    const text = configText(f.codexDir).replace('model_provider = "custom"', 'model_provider = "custom#tag"');
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), text);
    setInjection(true, f.env);
    setInjection(false, f.env);
    assert.match(configText(f.codexDir), /model_provider = "custom#tag"/);
  } finally { cleanup(f.root); }
});

test("plugin defaults are removed again when the switch goes off", () => {
  const f = fixture();
  try {
    const text = configText(f.codexDir)
      .replace('approval_policy = "never"\n', "")
      .replace('model_reasoning_summary = "concise"\n', "");
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), text);
    setInjection(true, f.env);
    assert.match(configText(f.codexDir), /approval_policy = "on-request"/);
    setInjection(false, f.env);
    const out = configText(f.codexDir);
    for (const key of ["approval_policy", "sandbox_mode", "web_search", "model_verbosity", "model_reasoning_summary", "model_reasoning_effort"]) {
      assert.doesNotMatch(out, new RegExp("^" + key, "m"));
    }
  } finally { cleanup(f.root); }
});

test("refuses a gateway on the plugin's own panel port", () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.magpieDir, "gateway.json"), JSON.stringify({ addr: "[::]:4399" }));
    const before = configText(f.codexDir);
    assert.throws(() => setInjection(true, f.env), /panel port/);
    assert.equal(configText(f.codexDir), before);
  } finally { cleanup(f.root); }
});

test("toggle-off leaves a config that another tool rewrote alone", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    const rewritten = configText(f.codexDir)
      .replace('model_provider = "magpie"\n', "")
      .replace('model_catalog_json = "magpie-models.json"\n', "");
    fs.writeFileSync(path.join(f.codexDir, "config.toml"), rewritten);
    setInjection(false, f.env);
    const out = configText(f.codexDir);
    assert.match(out, /^model = "old-model"$/m);
    assert.match(out, /openai_base_url = "http:\/\/127\.0\.0\.1:3425\/backend-api\/codex"/);
    assert.match(out, /chatgpt_base_url = "https:\/\/localhost:8000\/backend-api\/"/);
  } finally { cleanup(f.root); }
});

test("a removed section comes back where it was", () => {
  const f = fixture();
  try {
    setInjection(true, f.env);
    setInjection(false, f.env);
    const lines = configText(f.codexDir).split("\n");
    const section = lines.indexOf("[features.in_app_local_automation]");
    const desktop = lines.indexOf("[desktop]");
    assert.ok(section >= 0 && desktop >= 0);
    assert.ok(section < desktop);
  } finally { cleanup(f.root); }
});
