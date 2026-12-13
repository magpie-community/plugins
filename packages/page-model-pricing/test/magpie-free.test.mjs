import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectMagpie } from "../src/magpie.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-free-"));
  const catalog = [{
    id: "dumate",
    name: "百度搭子 DuMate",
    signedIn: true,
    accounts: [{}],
    models: [
      { id: "explicit-paid", name: "显式付费", rate: 0, free: false },
      { id: "explicit-free", name: "显式免费", rate: 0, free: true },
      { id: "legacy-free", name: "旧目录", rate: 0 },
    ],
  }];
  const state = {
    providers: [{ id: "dumate", name: "百度搭子 DuMate", models: ["explicit-paid", "explicit-free", "legacy-free"] }],
    groups: [],
  };
  fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify(catalog), "utf8");
  fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify(state), "utf8");
  return { dir, hiddenFile: path.join(dir, "hidden.json") };
}

test("an explicit Magpie free:false overrides a zero rate", () => {
  const { dir, hiddenFile } = fixture();
  try {
    const served = new Map([["dumate", ["explicit-paid", "explicit-free", "legacy-free"]]]);
    const data = collectMagpie({ dir, hiddenFile, served });
    const models = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.equal(models.get("explicit-paid").free, false);
    assert.equal(models.get("explicit-paid").rate, 0);
    assert.equal(models.get("explicit-free").free, true);
    assert.equal(models.get("legacy-free").free, true, "catalogs without a free flag keep the legacy zero-rate fallback");
    assert.equal(data.meta.freeCount, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("duplicate catalog rows keep free:false and unknown rates stay unknown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-free-merge-"));
  const hiddenFile = path.join(dir, "hidden.json");
  try {
    fs.writeFileSync(path.join(dir, "plugin-providers.json"), JSON.stringify([
      { id: "demo", models: [{ id: "same", name: "Same", rate: 0, free: true }] },
      { id: "DEMO", models: [
        { id: "same", name: "Same paid", rate: 0, free: false },
        { id: "unknown-free", name: "Unknown free", free: true },
      ] },
    ]), "utf8");
    fs.writeFileSync(path.join(dir, "providers.json"), JSON.stringify({ providers: [{ id: "demo", models: ["same", "unknown-free"] }] }), "utf8");
    const data = collectMagpie({ dir, hiddenFile });
    const models = new Map(data.channels[0].models.map((model) => [model.model, model]));
    assert.equal(models.get("same").free, false, "an explicit paid flag wins across duplicate rows");
    assert.equal(models.get("same").rate, 0);
    assert.equal(models.get("unknown-free").free, true);
    assert.equal(models.get("unknown-free").rate, null);
    assert.equal(models.get("unknown-free").priced, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
