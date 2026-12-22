import test from "node:test";
import assert from "node:assert/strict";
import { agentAllowed, configuration, DEFAULTS } from "../lib/config.mjs";
import { recallTimeout } from "../lib/hindsight.mjs";

test("defaults match the public contract", () => {
  const config = configuration();
  assert.equal(config.hindsight_api, "http://127.0.0.1:8888");
  assert.equal(config.bank, "hermes");
  assert.equal(config.recall_max_tokens, 1024);
  assert.equal(config.capture, false);
  assert.deepEqual(config.agents, []);
  assert.equal(config.gatewayTimeoutMs, 1000);
  assert.equal(DEFAULTS.capture, false);
  assert.equal(agentAllowed(config, undefined), true);
});

test("default recall budget fits the host's 1000 ms hook timeout fallback", () => {
  // Magpie's plugin host holds a gateway request hook to 1000 ms when the
  // plugin's saved options do not carry an integer gatewayTimeoutMs, so the
  // plugin's own default budget (gatewayTimeoutMs - 200) must not exceed it.
  const config = configuration();
  assert.ok(recallTimeout(config.gatewayTimeoutMs) <= 1000);
});

test("agents with native injection are skipped by default, can be force-enabled", () => {
  const open = configuration();
  assert.equal(agentAllowed(open, "claude"), true);
  assert.equal(agentAllowed(open, "hermes"), false);
  assert.equal(agentAllowed(open, "dsh"), false);
  const forced = configuration({ agents: ["hermes"] });
  assert.equal(agentAllowed(forced, "hermes"), true);
  assert.equal(agentAllowed(forced, "dsh"), false);
});

test("remote Hindsight API is opt-in, insecure remote HTTP needs a second opt-in", () => {
  const remote = { hindsight_api: "https://hindsight.example.com" };
  assert.throws(() => configuration(remote));
  assert.equal(configuration({ ...remote, allowRemote: true }).hindsight_api, "https://hindsight.example.com");
  const insecure = { hindsight_api: "http://hindsight.example.com" };
  assert.throws(() => configuration({ ...insecure, allowRemote: true }));
  assert.equal(configuration({ ...insecure, allowRemote: true, allowInsecureHttp: true }).hindsight_api, "http://hindsight.example.com");
  // Loopback needs no opt-in at all.
  assert.equal(configuration({ hindsight_api: "http://127.0.0.1:8888" }).allowRemote, false);
});

test("overrides are normalized without changing the bank id", () => {
  const config = configuration({
    hindsight_api: "http://localhost:8888/",
    bank: "hermes-dsh",
    recall_max_tokens: 256,
    capture: true,
    agents: ["Hermes Agent", "hermes agent", "DSH"],
    gatewayTimeoutMs: 5000
  });
  assert.equal(config.hindsight_api, "http://localhost:8888");
  assert.equal(config.bank, "hermes-dsh");
  assert.equal(config.recall_max_tokens, 256);
  assert.equal(config.capture, true);
  assert.deepEqual(config.agents, ["hermes agent", "dsh"]);
  assert.equal(config.gatewayTimeoutMs, 5000);
  assert.equal(agentAllowed(config, "HERMES AGENT"), true);
  assert.equal(agentAllowed(config, "other"), false);
});

test("invalid options fail closed", () => {
  const bad = [
    { hindsight_api: "file:///tmp/memory" },
    { hindsight_api: "http://user@localhost:8888" },
    { bank: "" },
    { bank: "hermes/dsh" },
    { recall_max_tokens: 0 },
    { recall_max_tokens: 1.5 },
    { capture: "true" },
    { agents: "all" },
    { agents: [""] },
    { gatewayTimeoutMs: 50 },
    { gatewayTimeoutMs: 10001 },
    { recall_budget: "ultra" },
    { recall_types: ["invalid"] },
    { recall_tags_match: "fuzzy" },
    { recall_prefer_observations: "yes" },
    { retain_observation_scopes: "invalid" }
  ];
  for (const options of bad) assert.throws(() => configuration(options));
});

test("native Hindsight parity options validate and normalize cleanly", () => {
  const cfg = configuration({
    recall_budget: "mid",
    recall_types: ["observation", "world", "observation"],
    recall_tags_match: "all_strict",
    recall_prefer_observations: true,
    retain_observation_scopes: "shared"
  });
  assert.equal(cfg.recall_budget, "mid");
  assert.deepEqual(cfg.recall_types, ["observation", "world"]);
  assert.equal(cfg.recall_tags_match, "all_strict");
  assert.equal(cfg.recall_prefer_observations, true);
  assert.equal(cfg.retain_observation_scopes, "shared");
});
