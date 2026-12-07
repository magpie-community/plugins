import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { resolveProviderIcon } from "../src/logos.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-pricing-logos-"));
  fs.mkdirSync(path.join(dir, "icons"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("uses Magpie data-URI marks and rejects remote or oversized images", () => {
  const data = "data:image/png;base64,aGVsbG8=";
  assert.equal(resolveProviderIcon(data, "/unused"), data);
  assert.equal(resolveProviderIcon("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E", "/unused"), "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E");
  const oversized = `data:image/png;base64,${Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64")}`;
  for (const value of ["", "generic", "https://example.com/logo.png", "data:text/html;base64,PGgxPng=", oversized]) {
    assert.equal(resolveProviderIcon(value, "/unused"), "");
  }
});

test("rejects symlinks escaping Magpie's icons directory", (t) => {
  const dir = fixture(t);
  const outside = path.join(dir, "outside.png");
  fs.writeFileSync(outside, "outside-secret");
  try {
    fs.symlinkSync(outside, path.join(dir, "icons", "1acced0492a72369.png"));
  } catch {
    t.skip("symlinks are unavailable on this platform");
    return;
  }
  assert.equal(resolveProviderIcon("file:1acced0492a72369.png", dir), "");
});

test("rejects oversized custom icon files and Windows-style paths", (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "icons", "1acced0492a72369.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  for (const value of ["file:1acced0492a72369.png", "file:..\\1acced0492a72369.png", "file:C:\\secret.png", "file:/secret.png"]) {
    assert.equal(resolveProviderIcon(value, dir), "");
  }
});

test("reads only hashed files from Magpie's icons directory", (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "icons", "1acced0492a72369.png"), "host-mark");
  assert.equal(resolveProviderIcon("file:1acced0492a72369.png", dir), "data:image/png;base64,aG9zdC1tYXJr");
  for (const value of ["file:../../secret.png", "file:1acced0492a72369.svg", "file:1acced0492a72369.png/extra", "file:missing.png"]) {
    assert.equal(resolveProviderIcon(value, dir), "");
  }
});
