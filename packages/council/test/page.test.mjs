import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = join(import.meta.dirname, "..");
const pageDir = join(dir, "page");
const read = (file) => readFileSync(join(dir, file), "utf8");
const pkg = JSON.parse(read("package.json"));

test("the page reads nothing through the bridge", () => {
  assert.deepEqual(pkg.magpie.permissions, []);
});

test("the page scripts reach no network and start no connection", () => {
  for (const file of readdirSync(pageDir).filter((f) => f.endsWith(".js"))) {
    const source = readFileSync(join(pageDir, file), "utf8");
    assert.doesNotMatch(source, /\bfetch\s*\(/, `${file} calls fetch`);
    assert.doesNotMatch(source, /\bXMLHttpRequest\b/, `${file} opens XMLHttpRequest`);
    assert.doesNotMatch(source, /\bWebSocket\b/, `${file} opens a WebSocket`);
    assert.doesNotMatch(source, /\bEventSource\b/, `${file} opens an EventSource`);
    assert.doesNotMatch(source, /sendBeacon|importScripts/, `${file} sends or loads over the network`);
  }
});

test("every script is an external file, as the sandbox requires", () => {
  const html = read("page/index.html");
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
  assert.ok(scripts.length > 0);
  for (const attrs of scripts) assert.match(attrs, /\bsrc=/, "inline script in page/index.html");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "inline event handler in page/index.html");
  assert.match(html, /_magpie\/bridge\.js/);
});

test("the page and the host part agree on the loopback service port", () => {
  const declared = pkg.magpie.page.service.port;
  assert.equal(declared, pkg.magpie.options.port);
  const boot = read("page/boot.js");
  assert.match(boot, new RegExp(`const DEFAULT_PORT = ${declared};`));
  assert.match(boot, /http:\/\/127\.0\.0\.1:\$\{port\}\//);
  const host = read("index.mjs");
  assert.match(host, new RegExp(`const DEFAULT_PORT = ${declared};`));
  assert.match(host, /"ui", "--addr", `127\.0\.0\.1:\$\{port\}`/);
});

test("the host part is the OpenCode v1 page form", async () => {
  const mod = await import(pathToFileURL(join(dir, pkg.main)).href);
  assert.equal(typeof mod.default?.id, "string");
  assert.equal(typeof mod.default?.server, "function");
});

test("the README installs the page and names the binary it needs", () => {
  const readme = read("README.md");
  assert.match(readme, /magpie plugin add @magpie-community\/page-council/);
  assert.match(readme, /npm install -g magpie-council/);
});
