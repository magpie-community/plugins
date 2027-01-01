import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ALONE, PARTS, filtersOf, packagesIn } from "./test-part.mjs"

const ROOT = join(import.meta.dir, "..")

test("every package, and scripts, is in one part and only one", () => {
  const all = PARTS.flatMap((part) => filtersOf(part, packagesIn()))
  expect([...all].sort()).toEqual(["scripts/", ...packagesIn().map((p) => `packages/${p}/`)].sort())
  expect(filtersOf("rest", ["agy-cli", "brand-new"])).toEqual(["scripts/", "packages/brand-new/"])
})

test("a package with a part of its own exists, and no other part is taken", () => {
  for (const p of ALONE) expect(existsSync(join(ROOT, "packages", p, "package.json"))).toBe(true)
  expect(() => filtersOf("agy", [])).toThrow("no such part")
  expect(() => filtersOf(undefined, [])).toThrow("no such part")
})

test("both workflows run every part", () => {
  for (const f of ["publish.yml", "pr.yml"]) {
    const yml = readFileSync(join(ROOT, ".github", "workflows", f), "utf8")
    expect([f, /^ +part: \[(.*)\]$/m.exec(yml)?.[1].split(", ")]).toEqual([f, PARTS])
    expect([f, yml.includes("bun scripts/test-part.mjs ${{ matrix.part }}")]).toEqual([f, true])
  }
})
