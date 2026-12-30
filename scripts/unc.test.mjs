import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { uncTargets } from "./sync-unc.mjs";
import { strangersPath } from "./unc.mjs";

const on = (path, more = {}) => strangersPath(path, { platform: "win32", domain: "", home: "C:\\Users\\me", ...more });

test("a path on a stranger's computer, or a device, is refused on Windows", () => {
  for (const path of [
    "\\\\evil.example\\share\\app", "//evil.example/share/app", "\\/evil.example/share", "\\\\\\evil.example\\share",
    "\\\\8.8.8.8\\share", "\\\\300.1.1.1\\share", "\\\\evil.example@SSL@443\\dav", "\\\\3232235777\\share", "\\\\0xc0a80101\\share",
    "\\\\2001-db8--1.ipv6-literal.net\\share", "\\\\?\\UNC\\evil.example\\share", "\\\\.\\UNC\\evil.example\\share",
    "\\??\\UNC\\evil.example\\share", "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example\\share", "\\\\.\\pipe\\x", "\\\\?\\C:\\a\\..\\b",
    "\\\\host\\..\\x", "\\\\", "\\\\.\\", "\\\\?\\UNC", "\\\\.local\\share",
  ]) assert.equal(on(path), true, path);
});

test("this computer's own paths and its network's are fine", () => {
  for (const path of [
    "C:\\Users\\me\\app", "c:/app", "\\app", "/app", "/mnt/c/app", "app", "", "~/app", "\\\\?\\C:\\app", "\\\\?\\Volume{1234}\\app",
    "\\\\wsl$\\Ubuntu\\home", "\\\\wsl.localhost\\Ubuntu\\home", "\\\\nas\\work", "\\\\nas.local\\work", "\\\\192.168.1.5\\work",
    "\\\\10.0.0.2\\work", "\\\\172.16.0.1\\work", "\\\\?\\UNC\\nas\\work",
  ]) assert.equal(on(path), false, path);
});

test("the user's own domain and home are fine, a name that only looks like them is not", () => {
  assert.equal(on("\\\\files.corp.example\\work"), true);
  assert.equal(on("\\\\files.corp.example\\work", { domain: "CORP.EXAMPLE" }), false);
  assert.equal(on("\\\\evilcorp.example\\work", { domain: "corp.example" }), true);
  assert.equal(on("\\\\x.example\\work", { domain: "example" }), true);
  assert.equal(on("\\\\homes.example\\me\\app", { home: "\\\\homes.example\\me" }), false);
});

test("nothing is refused off Windows", () => {
  for (const platform of ["darwin", "linux"]) assert.equal(on("//evil.example/share", { platform }), false);
});

test("each package's copy is the same", () => {
  const own = readFileSync(new URL("./unc.mjs", import.meta.url), "utf8");
  for (const target of uncTargets) assert.equal(readFileSync(new URL(`../${target}`, import.meta.url), "utf8"), own, `${target}: run node scripts/sync-unc.mjs`);
});
