import { expect, test } from "bun:test"
import { downgraded, shippedAt, unbumped } from "./bumped.mjs"

const versions = { "packages/a": ["0.1.0", "0.1.0"], "packages/b": ["0.1.0", "0.1.1"], "packages/new": [null, "0.1.0"], "packages/gone": ["0.1.0", null] }
const versionAt = (dir, at) => (versions[dir] ?? [null, null])[at === "base" ? 0 : 1]
const packed = () => ["index.mjs", "opencode2.mjs", "package.json", "README.md"]

test("a shipped file changed under the same version is named (plugins#1131)", () => {
  expect(unbumped(["packages/a/index.mjs", "packages/a/opencode2.mjs"], versionAt, packed)).toEqual(["packages/a@0.1.0: index.mjs, opencode2.mjs"])
})

test("a bumped, new or removed package passes", () => {
  expect(unbumped(["packages/b/index.mjs", "packages/new/index.mjs", "packages/gone/index.mjs"], versionAt, packed)).toEqual([])
})

test("README.md, tests and files outside packages need no bump", () => {
  expect(unbumped(["packages/a/README.md", "packages/a/index.test.mjs", "scripts/check.mjs", "registry.json"], versionAt, packed)).toEqual([])
})

// A deleted shipped file is in no head tarball, so packed() has to name
// what the base shipped too, or deleting opencode2.mjs under the same
// version sails through and dist keeps serving it.
test("shippedAt names what the base packed, deleted files included", () => {
  const tree = ["index.mjs", "opencode2.mjs", "lib/util.mjs", "index.test.mjs", "package.json", "README.md", "LICENSE"]
  expect(shippedAt(["index.mjs", "opencode2.mjs", "lib"], tree).sort()).toEqual(
    ["LICENSE", "README.md", "index.mjs", "lib/util.mjs", "opencode2.mjs", "package.json"])
  expect(shippedAt(["*.mjs", "!index.test.mjs"], tree).sort()).toEqual(
    ["LICENSE", "README.md", "index.mjs", "opencode2.mjs", "package.json"])
  // no files field: npm packs the tree as it stands
  expect(shippedAt(undefined, tree).sort()).toEqual([...tree].sort())
})

test("deleting a shipped file under the same version is named", () => {
  const withBase = () => [...packed(), "lib/util.mjs"]
  expect(unbumped(["packages/a/opencode2.mjs", "packages/a/lib/util.mjs"], versionAt, withBase)).toEqual(
    ["packages/a@0.1.0: lib/util.mjs, opencode2.mjs"])
})

test("a version that goes down fails even though it changed (semver order)", () => {
  const at = (dir, side) => ({
    "packages/notify": side === "base" ? "0.1.9" : "0.1.8",
    "packages/a": side === "base" ? "0.1.0" : "0.1.10",
    "packages/b": side === "base" ? "0.1.9" : "0.1.10",
    "packages/new": side === "base" ? null : "0.1.0",
    "packages/gone": side === "base" ? "0.1.0" : null,
  }[dir] ?? null)
  const ships = () => [...packed(), "channels.mjs"]
  expect(downgraded(["packages/notify/channels.mjs", "packages/a/index.mjs", "packages/b/index.mjs", "packages/new/index.mjs", "packages/gone/index.mjs"], at, ships)).toEqual(
    ["packages/notify: 0.1.9 -> 0.1.8"])
  // numeric comparison, not string comparison: 0.1.10 > 0.1.9
  expect(downgraded(["packages/b/index.mjs"], at, ships)).toEqual([])
  expect(downgraded(["packages/a/index.mjs"], () => "0.1.0", ships)).toEqual([])
  // a test-only file does not ship, so it cannot strand users on an old version
  expect(downgraded(["packages/notify/channels.test.mjs"], at, ships)).toEqual([])
})
