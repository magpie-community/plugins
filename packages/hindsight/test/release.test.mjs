import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { checkRelease } from "../scripts/release-check.mjs";
import { DEFAULTS, configuration } from "../lib/config.mjs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
test("release check rejects credential defaults without logging the value", () => {
  checkRelease(manifest);
  for (const key of ["api_key", "api_key_env", "authorizationEnv", "apiKey", "Authorization", "access_token", "clientSecret"]) {
    const data = structuredClone(manifest);
    data.magpie.options[key] = "fixture-secret";
    assert.throws(() => checkRelease(data), { message: "Unsafe credential default" });
    assert.throws(() => checkRelease(manifest, { ...DEFAULTS, [key]: "fixture-secret" }), /Unsafe credential/);
  }
  const nested = structuredClone(manifest);
  nested.magpie.options.headers = { authorization: "not-allowed" };
  assert.throws(() => checkRelease(nested), /Unsafe credential/);
});
test("release guard prevents unbounded, divergent and missing replay defaults", () => {
  for (const field of ["max_replay_blocks", "injection_max_bytes"]) {
    for (const value of [undefined, 0, -1, 999999, Infinity, "0", 1.25, 7]) {
      const data = structuredClone(manifest);
      data.magpie.options[field] = value;
      assert.throws(() => checkRelease(data), /replay/);
      assert.throws(() => checkRelease(manifest, { ...DEFAULTS, [field]: value }), /replay/);
    }
  }
  for (const n of [1, 64]) assert.equal(configuration({ max_replay_blocks: n }).max_replay_blocks, n);
  for (const n of [0, 65, false, -1, "8", 1.2]) assert.throws(() => configuration({ max_replay_blocks: n }), /max_replay_blocks/);
});
