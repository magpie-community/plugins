import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { agent, connect } from "./freefall.agent.js";

const gateway = {
  url: "http://127.0.0.1:3425",
  v1: "http://127.0.0.1:3425/v1",
  key: "magpie-freefall",
};

test("agent descriptor points magpie at Freefall's config", () => {
  assert.equal(agent.id, "freefall");
  assert.equal(agent.bin, "freefall");
  assert.equal(agent.config, "~/.config/freefall/config.toml");
  // App-only installs have no ~/.config/freefall; detect via the app folder.
  assert.equal(agent.dir, "~/Library/Application Support/Freefall");
  assert.equal(agent.model, "provider");
  // Freefall's planner spec is "vendor:model"; magpie's id is the model.
  assert.equal(agent.prefix, "openai-compatible:");
  assert.equal(agent.prefix + "claude/claude-opus-5-5",
    "openai-compatible:claude/claude-opus-5-5");
  assert.equal(agent.prefix + "group/daily", "openai-compatible:group/daily");
  assert.deepEqual(agent.ua, ["freefall"]);
});

test("connect wires base URL and key env name, never a key value", () => {
  const out = connect({ gateway, model: { id: "claude/claude-opus-5-5" }, models: [], decisionModels: [] });
  assert.deepEqual(out, {
    "base_urls.openai-compatible": "http://127.0.0.1:3425/v1",
    "keys.openai-compatible": "OPENAI_COMPATIBLE_API_KEY",
    decider: "structured:openai-compatible:claude/claude-opus-5-5",
  });
  assert.ok(!JSON.stringify(out).includes(gateway.key));
});

test("launch injects the key by env and adds no model flag", () => {
  // Freefall's --provider is a subcommand flag, so it cannot be injected
  // before the subcommand; the model lives in config.toml instead.
  assert.equal(agent.launch.model, "");
  assert.equal(agent.launch.env.OPENAI_COMPATIBLE_API_KEY, "{key}");
  assert.equal(agent.launch.env.FREEFALL_OPENAI_COMPATIBLE_BASE_URL, "{v1}");
});

test("package.json declares the agent module that exists", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  assert.equal(pkg.name, "@magpie-community/agent-freefall");
  assert.ok(pkg.keywords.includes("magpie-agent"));
  assert.ok(existsSync(new URL("./" + pkg.magpie.agent.replace("./", ""), import.meta.url)));
});
