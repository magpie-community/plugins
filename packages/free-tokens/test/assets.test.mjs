import { test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/icons.js";
import { MAPPING } from "../src/mapping.js";
import { OFFICIAL_PROVIDERS } from "../src/allowlist.js";
import "../page/view.js";

const pageDir = fileURLToPath(new URL("../page/", import.meta.url));

test("every brand icon file exists in page/brand", () => {
  for (const [prov, file] of Object.entries(BRAND)) assert.ok(fs.existsSync(pageDir + "brand/" + file), `${prov} -> ${file}`);
});
test("index.html local assets exist (except magpie bridge & generated data.js)", () => {
  const html = fs.readFileSync(pageDir + "index.html", "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !/^(https?:|data:|#)/.test(u));
  for (const r of refs) { if (r.startsWith("_magpie/") || r === "data.js") continue; assert.ok(fs.existsSync(pageDir + r), `missing asset: ${r}`); }
});
test("load order: view.js before app.js", () => {
  const html = fs.readFileSync(pageDir + "index.html", "utf8");
  assert.ok(html.indexOf("view.js") >= 0 && html.indexOf("app.js") > html.indexOf("view.js"));
});
test("popover and row metadata classes used by the page have matching CSS rules", () => {
  const markup = ["index.html", "app.js", "view.js"].map((file) => fs.readFileSync(pageDir + file, "utf8")).join("\n");
  const css = fs.readFileSync(pageDir + "style.css", "utf8");
  const classes = [...markup.matchAll(/\bclass(?:Name)?\s*=\s*"([^"\n]*)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter((name) => /^(?:pop|rmeta)(?:-[\w-]+)?$|^toast$/.test(name));
  const selectors = [...css.matchAll(/^\s*(\.[^{\n]+)\s*\{/gm)].map((match) => match[1]).join("\n");
  for (const name of new Set(classes)) {
    assert.match(selectors, new RegExp(`\\.${name}(?![\\w-])`), `missing selector for .${name}`);
  }
});
test("popover has a fixed, centered backdrop and a distinct panel surface", () => {
  const css = fs.readFileSync(pageDir + "style.css", "utf8");
  const backdrop = css.match(/^\.pop-wrap\s*\{([^}]+)\}/m)?.[1] ?? "";
  const panel = css.match(/^\.pop\s*\{([^}]+)\}/m)?.[1] ?? "";
  assert.match(backdrop, /\bposition:\s*fixed\b/);
  assert.match(backdrop, /\binset:\s*0\s*;/);
  assert.match(backdrop, /\bbackground:\s*rgba\(/);
  assert.match(backdrop, /\balign-items:\s*center\b/);
  assert.match(backdrop, /\bjustify-content:\s*center\b/);
  assert.match(panel, /\bbackground:\s*var\(--bg\)/);
  assert.match(panel, /\bborder:\s*1px\s+solid\b/);
});
test("reduced motion keeps a fade on the same popover panel", () => {
  const css = fs.readFileSync(pageDir + "style.css", "utf8");
  assert.match(css, /^\.pop\s*\{[^}]+animation:\s*pop-in\s+\.2s\b/m);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.pop\s*\{\s*animation-name:\s*pop-fade\s*;/);
  assert.match(css, /@keyframes\s+pop-fade\s*\{\s*from\s*\{\s*opacity:\s*0\s*;\s*\}\s*\}/);
});
test("every mapping provider is in the official allowlist (else it'd never show)", () => {
  for (const k of Object.keys(MAPPING)) assert.ok(OFFICIAL_PROVIDERS.has(k), `mapping provider not allowlisted: ${k}`);
});
test("allowlist non-empty; kept vendor present; dropped providers excluded", () => {
  assert.ok(OFFICIAL_PROVIDERS.size > 0);
  assert.ok(OFFICIAL_PROVIDERS.has("DeepSeek"));
  for (const p of ["Nace AI", "硅基流动", "秒悟 Meoo", "魔搭社区"]) assert.ok(!OFFICIAL_PROVIDERS.has(p), `should be dropped: ${p}`);
});
test("view KIND covers every classify kind", () => {
  const V = globalThis.FTView;
  for (const k of ["daily", "weekly", "monthly", "once", "limited", "free"]) assert.ok(V.KIND[k], `missing KIND ${k}`);
});
