import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fixed, minified, recipes } from "./built.mjs";

// a stand-in for a bundle: statements run together, the way a minifier
// writes them
const bundle = (n) => Array.from({ length: n }, (_, i) => `var a${i}=function(b){return b+${i}};`).join("");

test("a bundle reads as minified, on one line or broken into lines just under the limit", () => {
  assert.equal(minified(bundle(200)), true);
  assert.equal(minified(bundle(4000).match(/.{1,2900}/g).join("\n")), true);
});

test("hand-written code, and data a page carries, don't read as minified", () => {
  const code = Array.from({ length: 2000 }, (_, i) => `  const value${i} = compute(${i}); // step ${i}`).join("\n");
  assert.equal(minified(code), false);
  const image = "A".repeat(50_000);
  assert.equal(minified(`export const logo = "data:image/png;base64,${image}"\n`), false);
  assert.equal(minified(`globalThis.bg = '${image}'\n`), false);
  assert.equal(minified(`const prompt = "${"Answer in the user's language. ".repeat(300)}"\n`), false);
});

test("every recipe names a package and outputs that are committed", () => {
  const tracked = execFileSync("git", ["ls-files", "packages"], { encoding: "utf8" }).split("\n");
  for (const r of recipes) {
    assert.ok(existsSync(`packages/${r.pkg}/package.json`), r.pkg);
    assert.ok(["package", "scratch"].includes(r.in), r.pkg);
    for (const o of r.outputs) {
      const path = `packages/${r.pkg}/${typeof o === "string" ? o : o.path}`;
      assert.ok(tracked.some((f) => f === path || f.startsWith(path + "/")), path);
    }
    for (const f of r.copy ?? []) assert.ok(tracked.includes(`packages/${r.pkg}/${f}`), f);
  }
  for (const f of Object.keys(fixed)) assert.ok(tracked.includes(f), f);
});

test("every file on main that reads as minified has a recipe or is fixed", () => {
  const outputs = recipes.flatMap((r) => r.outputs.map((o) => `packages/${r.pkg}/${typeof o === "string" ? o : o.path}`));
  const loose = execFileSync("git", ["ls-files", "packages"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(m?js|cjs)$/.test(f) && !fixed[f] && !outputs.some((p) => f === p || f.startsWith(p + "/")))
    .filter((f) => minified(readFileSync(f, "utf8")));
  assert.deepEqual(loose, []);
});
