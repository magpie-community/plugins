// The daily droid-models workflow and the scripts it runs. The workflow
// itself reaches the network (it downloads droid); these tests don't: they
// run droid-diff on the saved dumps and read the workflow's text.
import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const here = (p) => new URL(p, import.meta.url).pathname
const WORKFLOW = readFileSync(here("../../.github/workflows/droid-models.yml"), "utf8")
const CHECK = readFileSync(here("./scripts/droid-check.sh"), "utf8")

function cli(file, version) {
  const run = Bun.spawnSync([process.execPath, here("./scripts/droid-diff.mjs"), file, version], { stdout: "pipe", stderr: "pipe" })
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() }
}

test("droid-diff says 0 for droid's table, 1 for a difference, 2 for a file that isn't a dump", () => {
  const same = cli(here("./testdata/droid-1.38.0-models.json"), "1.38.0")
  expect(same.code).toBe(0)
  expect(same.out).toBe("droid 1.38.0: the factory plugin offers every model droid's /model picker does, as droid has it.\n")
  const older = cli(here("./testdata/droid-1.34.0-models.json"), "1.34.0")
  expect(older.code).toBe(1)
  expect(older.out).toContain("- `gemini-helium` (gone): offered, and not in droid's picker")
  const dir = mkdtempSync(join(tmpdir(), "droid-diff-"))
  try {
    writeFileSync(join(dir, "bad.json"), '{"x":1}')
    writeFileSync(join(dir, "half.json"), '{"picker":["a"')
    for (const f of ["bad.json", "half.json", "none.json"]) expect(cli(join(dir, f), "9.9.9").code).toBe(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the workflow only reads and files: nothing is written, bumped or published", () => {
  // no permission unless a job asks for it, and the two jobs ask for one each
  expect(WORKFLOW).toMatch(/^permissions: \{\}$/m)
  const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:"))
  const check = jobs.slice(jobs.indexOf("\n  check:"), jobs.indexOf("\n  issue:"))
  const issue = jobs.slice(jobs.indexOf("\n  issue:"))
  expect(check).toContain("permissions:\n      contents: read\n")
  expect(issue).toContain("permissions:\n      issues: write\n")
  expect(jobs.match(/^ {6}[a-z-]+: (write|read)$/gm)).toEqual(["      contents: read", "      issues: write"])
  // droid runs where the token is read-only and never on disk
  expect(check).toContain("persist-credentials: false")
  expect(check).toContain("droid-check.sh")
  expect(check).not.toContain("GH_TOKEN")
  expect(check).not.toContain("secrets.")
  // the job that may file an issue runs neither droid nor this repository's code
  expect(issue).not.toContain("actions/checkout")
  expect(issue).not.toContain("droid-check.sh")
  expect(issue).not.toContain("bun ")
  for (const word of ["npm publish", "git push", "git commit", "contents: write", "pull-requests: write", "id-token"]) {
    expect(WORKFLOW).not.toContain(word)
  }
  // what came out of droid reaches a shell only through a file or a checked
  // value, never pasted into a script by ${{ }}
  for (const line of WORKFLOW.split("\n").filter((l) => l.includes("${{"))) {
    expect(line).not.toMatch(/^\s+(run:|bash|echo|gh |title=)/)
  }
})

test("droid-check runs droid only offline, with the SHA-256 checked first", () => {
  const runs = CHECK.split("\n").filter((l) => l.includes('"$work/droid"') && !l.trim().startsWith("#"))
  // downloaded, hashed, made executable, run
  expect(runs.some((l) => l.includes("curl") && l.includes('-o "$work/droid"'))).toBe(true)
  const exec = runs.filter((l) => !l.includes("curl") && !l.includes("sha256sum") && !l.includes("shasum") && !l.includes("chmod"))
  expect(exec).toEqual(['  "$work/droid" --version >"$work/models.json" 2>"$out/droid.log" || fail "droid $version didn\'t print its models (droid.log)"'])
  const at = CHECK.indexOf(exec[0])
  // the line before it is the offline env -i call, after the hash and the probe
  expect(CHECK.lastIndexOf("offline env -i ", at)).toBeGreaterThan(CHECK.indexOf('[ "$got" = "$want" ]'))
  expect(CHECK.indexOf('[ "$got" = "$want" ]')).toBeLessThan(CHECK.indexOf('chmod +x "$work/droid"'))
  expect(CHECK.indexOf("the network is still reachable offline")).toBeLessThan(at)
  // and no way through without a sandbox
  expect(CHECK).toContain('fail "no way to run droid offline here"')
})
