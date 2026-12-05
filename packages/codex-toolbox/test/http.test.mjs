import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { _internal } from "../index.mjs";

const { isSameOrigin, panelHtml, runSteps, staticPath, wantsHtml } = _internal;

test("same-origin check allows loopback and rejects opaque or foreign origins", () => {
  assert.equal(isSameOrigin("", 4399), true);
  assert.equal(isSameOrigin("http://127.0.0.1:4399", 4399), true);
  assert.equal(isSameOrigin("http://localhost:4399", 4399), true);
  assert.equal(isSameOrigin("null", 4399), false);
  assert.equal(isSameOrigin("http://wails.localhost", 4399), false);
  assert.equal(isSameOrigin("http://evil.example", 4399), false);
});

test("static path guard rejects traversal and unknown extensions", () => {
  const index = staticPath("/index.html");
  assert.ok(index && index.endsWith(path.join("ui", "index.html")));
  assert.equal(staticPath("/../package.json"), null);
  assert.equal(staticPath("/../ui-backup/secret.txt"), null);
  assert.equal(staticPath("/secret.js"), null);
  assert.equal(staticPath("/%2e%2e/package.json"), null);
});

test("panel renders all three switches and escapes the error text", () => {
  const html = panelHtml("tok", { inject: false, skin: true, dashboard: false }, "<b>bad</b>");
  assert.match(html, /id="toggle-inject"[^>]*aria-checked="false"/);
  assert.match(html, /id="toggle-skin"[^>]*aria-checked="true"/);
  assert.match(html, /id="toggle-dashboard"[^>]*aria-checked="false"/);
  assert.match(html, /href="\/api\/inject\?token=tok"/);
  assert.match(html, /href="\/api\/host\/skin\?token=tok"/);
  assert.match(html, /href="\/api\/host\/dashboard\?token=tok"/);
  assert.match(html, /&lt;b&gt;bad&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>bad<\/b>/);
  assert.match(panelHtml("tok", { inject: true, skin: false, dashboard: true }, ""), /id="toggle-inject"[^>]*aria-checked="true"/);
});

test("browser navigations get HTML while API clients still get JSON", () => {
  const withAccept = (accept) => ({ headers: accept === undefined ? {} : { accept } });
  assert.equal(wantsHtml(withAccept("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")), true);
  assert.equal(wantsHtml(withAccept("*/*")), true);
  assert.equal(wantsHtml(withAccept(undefined)), true);
  assert.equal(wantsHtml(withAccept("application/json")), false);
  assert.equal(wantsHtml(withAccept("application/json; charset=utf-8")), false);
  assert.equal(wantsHtml(withAccept("text/html,application/json")), false);
});

test("a failing step does not stop the remaining steps", async () => {
  const order = [];
  const errors = await runSteps([
    ["first", async () => { order.push("first"); }],
    ["boom", async () => { order.push("boom"); throw new Error("nope"); }],
    ["last", async () => { order.push("last"); }]
  ]);
  assert.deepEqual(order, ["first", "boom", "last"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /boom: nope/);
});
