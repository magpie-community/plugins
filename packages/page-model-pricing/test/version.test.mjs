import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkVersion } from "../scripts/check-version.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("package version and SERVICE_BUILD stay aligned", () => {
  const result = checkVersion(root);
  assert.equal(result.version, "1.1.0");
  assert.equal(result.serviceBuild, `model-pricing@${result.version}`);
});

test("version check rejects a mismatched service build", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-version-"));
  try {
    fs.mkdirSync(path.join(fixture, "src"));
    fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "fixture", version: "9.8.7" }));
    fs.writeFileSync(path.join(fixture, "src", "service.js"), 'export const SERVICE_BUILD = "model-pricing@9.8.6";\n');
    assert.throws(() => checkVersion(fixture), /version mismatch: package\.json=9\.8\.7, SERVICE_BUILD=9\.8\.6/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test("version check rejects a missing static service build", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-version-"));
  try {
    fs.mkdirSync(path.join(fixture, "src"));
    fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0" }));
    fs.writeFileSync(path.join(fixture, "src", "service.js"), "export const SERVICE_BUILD = process.env.BUILD;\n");
    assert.throws(() => checkVersion(fixture), /SERVICE_BUILD is missing/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
