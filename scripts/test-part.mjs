// Runs one part of the tests, so that CI runs the parts at the same time:
//
//   bun scripts/test-part.mjs <part>
//
// The whole suite took 37 minutes in one process (12-30), and a publish waits
// for it, one publish at a time. agy-tui's tests were 14 of them and
// agy-cli's 10, so each is a part of its own, and everything else is "rest":
// a new package is in it without being named here. The parts together are
// what a plain `bun test` runs; publish.yml and pr.yml run all of them
// (test-part.test.mjs holds them to it).
import { readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

// ALONE are the packages slow enough to be a part of their own.
export const ALONE = ["agy-tui", "agy-cli"]
export const PARTS = [...ALONE, "rest"]

// filtersOf is what `bun test` is given for part: the folders it holds, each
// ending in a slash so that "agy" is not "agy-tui" too.
export function filtersOf(part, packages) {
  if (!PARTS.includes(part)) throw new Error(`no such part: ${part} (${PARTS.join(", ")})`)
  if (part !== "rest") return [`packages/${part}/`]
  return ["scripts/", ...packages.filter((p) => !ALONE.includes(p)).map((p) => `packages/${p}/`)]
}

export const packagesIn = (root = ROOT) =>
  readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()

if (import.meta.main) {
  const [part, ...more] = process.argv.slice(2)
  const ran = Bun.spawnSync([process.execPath, "test", ...more, ...filtersOf(part, packagesIn())], { cwd: ROOT, stdio: ["inherit", "inherit", "inherit"] })
  process.exit(ran.exitCode ?? 1)
}
