import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("entry and package follow Magpie's single v1 factory and tool discovery conventions", async () => {
  const packageInfo = JSON.parse(await readFile(new URL("../package.json", import.meta.url)));
  assert.equal(packageInfo.type, "module");
  assert.equal(packageInfo.main, "./index.mjs");
  assert.equal(packageInfo.exports["."], "./index.mjs");
  assert.ok(packageInfo.keywords.includes("magpie-plugin"));
  assert.ok(packageInfo.keywords.includes("opencode-plugin"));
  assert.equal(typeof packageInfo.magpie.summary.en, "string");
  assert.equal(typeof packageInfo.magpie.summary.zh, "string");
  assert.equal(packageInfo.dependencies, undefined);
  assert.equal(packageInfo.scripts.postinstall, undefined);
});
