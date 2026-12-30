// The daily droid-models workflow and the scripts it runs. The workflow
// itself reaches the network (it downloads droid); these tests don't: they
// run droid-diff on the saved dumps, droid-check.sh with a curl that answers
// from files and a droid that prints a saved dump, and the workflow's own
// shell with a gh that writes down what it was asked.
import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// for the tests that run the shell scripts: each run starts some twenty
// processes, seconds on a busy machine
const SHELLS = 120_000

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const WORKFLOW = readFileSync(here("../../.github/workflows/droid-models.yml"), "utf8")
const YML = Bun.YAML.parse(WORKFLOW)
const CHECK = readFileSync(here("./scripts/droid-check.sh"), "utf8")

function cli(file, version) {
  const run = Bun.spawnSync([process.execPath, here("./scripts/droid-diff.mjs"), file, version], { stdout: "pipe", stderr: "pipe" })
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() }
}

test("droid-diff says 0 for droid's table, 1 for a difference, 2 for a file that isn't a dump", () => {
  const same = cli(here("./testdata/droid-1.39.0-models.json"), "1.39.0")
  expect(same.code).toBe(0)
  expect(same.out).toBe("droid 1.39.0: the factory plugin offers every model droid's /model picker does, as droid has it.\n")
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
  // no permission unless a job asks for it, and each job asks for one
  expect(WORKFLOW).toMatch(/^permissions: \{\}$/m)
  const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:"))
  const part = (name, next) => jobs.slice(jobs.indexOf(`\n  ${name}:`), next ? jobs.indexOf(`\n  ${next}:`) : undefined)
  const check = part("check", "issue")
  expect(Object.keys(YML.jobs)).toEqual(["check", "issue", "failed"])
  expect(YML.jobs.check.permissions).toEqual({ contents: "read" })
  expect(YML.jobs.issue.permissions).toEqual({ issues: "write" })
  expect(YML.jobs.failed.permissions).toEqual({ issues: "write" })
  // droid runs where the token is read-only and never on disk
  expect(check).toContain("persist-credentials: false")
  expect(check).toContain("droid-check.sh")
  expect(check).not.toContain("GH_TOKEN")
  expect(check).not.toContain("secrets.")
  // the jobs that may file an issue run neither droid nor this repository's code
  for (const job of [part("issue", "failed"), part("failed")]) {
    expect(job).toContain("gh issue create")
    expect(job).not.toContain("actions/checkout")
    expect(job).not.toContain("droid-check.sh")
    expect(job).not.toContain("bun ")
  }
  for (const word of ["npm publish", "git push", "git commit", "contents: write", "pull-requests: write", "id-token"]) {
    expect(WORKFLOW).not.toContain(word)
  }
  // what came out of droid reaches a shell only through a file or a checked
  // value, never pasted into a script by ${{ }}
  for (const line of WORKFLOW.split("\n").filter((l) => l.includes("${{"))) {
    expect(line).not.toMatch(/^\s+(run:|bash|echo|gh |title=|printf)/)
  }
})

test("a check or an issue that failed runs the failed job; a fork's skipped check doesn't", () => {
  const job = YML.jobs.failed
  expect(job.needs).toEqual(["check", "issue"])
  // the expression, as GitHub reads it: its operators are JavaScript's
  const runs = (check, issue, cancelled = false) =>
    new Function("needs", "cancelled", `return ${job.if}`)({ check: { result: check }, issue: { result: issue } }, () => cancelled)
  expect(runs("failure", "skipped")).toBe(true)
  expect(runs("cancelled", "skipped")).toBe(true) // the job timed out
  expect(runs("success", "failure")).toBe(true)
  expect(runs("success", "success")).toBe(false)
  expect(runs("success", "skipped")).toBe(false)
  expect(runs("skipped", "skipped")).toBe(false)
  expect(runs("cancelled", "skipped", true)).toBe(false)
  // a job that hangs ends within the hour, not after GitHub's six
  for (const j of Object.values(YML.jobs)) expect(j["timeout-minutes"]).toBeLessThanOrEqual(20)
})

// step runs a job's last script as the runner does, in an empty folder with
// the files given, and a gh that answers `issue list` with issues and keeps
// what `issue create` was given.
function step(job, { files = {}, env = {}, issues = [], listFails = false }) {
  const dir = mkdtempSync(join(tmpdir(), "droid-models-"))
  try {
    const bin = join(dir, "bin")
    const cwd = join(dir, "work")
    mkdirSync(bin)
    mkdirSync(join(cwd, "droid-check"), { recursive: true })
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, "droid-check", name), text)
    writeFileSync(join(dir, "issues.json"), JSON.stringify(issues))
    writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >>"${dir}/gh.log"
case "$1 $2" in
"issue list") ${listFails ? "echo 'HTTP 502' >&2; exit 1" : `cat "${dir}/issues.json"`} ;;
"issue create") cp body.md "${dir}/filed.md" ;;
esac
`)
    chmodSync(join(bin, "gh"), 0o755)
    expect(YML.defaults.run.shell).toBe("bash")
    writeFileSync(join(dir, "step.sh"), YML.jobs[job].steps.at(-1).run)
    const run = Bun.spawnSync(["bash", "--noprofile", "--norc", "-eo", "pipefail", join(dir, "step.sh")], {
      cwd,
      env: { PATH: `${bin}:${process.env.PATH}`, OPEN: "true", RUN: "https://github.com/o/r/actions/runs/1", ...env },
      stdout: "pipe",
      stderr: "pipe",
    })
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "")
    return { code: run.exitCode, out: run.stdout.toString(), gh: read("gh.log"), filed: read("filed.md") }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a failed check opens one issue with its error, and none while one is open", () => {
  const title = "factory: the daily droid check fails"
  const env = { CHECK: "failure", ISSUE: "skipped" }
  const files = { "check.log": "curl: (22) The requested URL returned error: 403\ndroid-check: \u001b[31m@someone LATEST can't be read\n" }
  const first = step("failed", { env, files })
  expect(first.code).toBe(0)
  expect(first.gh).toContain(`issue create --title ${title} --body-file body.md`)
  expect(first.filed).toContain("https://github.com/o/r/actions/runs/1 (check: failure, issue: skipped)")
  // quoted as an indented block, control characters gone
  expect(first.filed).toContain("\n\n    curl: (22) The requested URL returned error: 403\n    droid-check: [31m@someone LATEST can't be read\n")
  // the check stopped before it had a log: still an issue
  const bare = step("failed", { env })
  expect(bare.code).toBe(0)
  expect(bare.filed).toContain("actions/runs/1")
  expect(bare.filed).not.toContain("errors")
  // open already: not again. Another title isn't it.
  const open = step("failed", { env, files, issues: [{ number: 7, title }] })
  expect(open.code).toBe(0)
  expect(open.out).toContain("#7 already reports it")
  expect(open.gh).not.toContain("issue create")
  expect(step("failed", { env, files, issues: [{ number: 8, title: title + " on Windows" }] }).gh).toContain("issue create")
  expect(open.gh).toContain("--state open")
  // issues that can't be read aren't "none"
  const unread = step("failed", { env, files, listFails: true })
  expect(unread.code).not.toBe(0)
  expect(unread.gh).not.toContain("issue create")
  // a run by hand with open_issue off prints it
  const dry = step("failed", { env: { ...env, OPEN: "false" }, files })
  expect(dry.code).toBe(0)
  expect(dry.gh).not.toContain("issue create")
  expect(dry.out).toContain("not opened (open_issue is off): " + title)
  expect(dry.out).toContain("actions/runs/1")
}, SHELLS)

test("a difference opens one issue per droid release", () => {
  const title = "factory: droid 9.9.9's models differ from the plugin's"
  const env = { VERSION: "9.9.9" }
  const files = { "report.md": "- `new-model` (new)\n" }
  const first = step("issue", { env, files })
  expect(first.code).toBe(0)
  expect(first.gh).toContain(`issue create --title ${title} --body-file body.md`)
  expect(first.filed).toContain("- `new-model` (new)")
  expect(first.filed).toContain("actions/runs/1")
  expect(step("issue", { env, files, issues: [{ number: 7, title }] }).gh).not.toContain("issue create")
  expect(step("issue", { env: { VERSION: "9.9.9$(id)" }, files }).code).not.toBe(0)
  const dry = step("issue", { env: { ...env, OPEN: "false" }, files })
  expect(dry.code).toBe(0)
  expect(dry.gh).not.toContain("issue create")
  expect(dry.out).toContain("- `new-model` (new)")
}, SHELLS)

// checked runs droid-check.sh with curl answering for npm's registry from a
// made-up release whose droid prints the saved 1.39.0 dump and leaves a mark
// when it runs. The sandbox commands only set OFFLINE, which that curl heeds.
function checked(args, { tamper = false, leaky = false, probeDead = false, latest = "1.39.0", integrity } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "droid-check-"))
  try {
    const bin = join(dir, "bin")
    mkdirSync(bin)
    mkdirSync(join(dir, "package/bin"), { recursive: true })
    const exe = (path, text) => {
      writeFileSync(path, text)
      chmodSync(path, 0o755)
    }
    exe(join(dir, "package/bin/droid"), `#!/bin/sh\necho "$*" >"${dir}/ran"\ncat "${here("./testdata/droid-1.39.0-models.json")}"\n`)
    writeFileSync(join(dir, "package/other"), "not wanted\n")
    expect(Bun.spawnSync(["tar", "-czf", join(dir, "cli.tgz"), "-C", dir, "package"]).exitCode).toBe(0)
    const sha = "sha512-" + createHash("sha512").update(readFileSync(join(dir, "cli.tgz"))).digest("base64")
    if (tamper) writeFileSync(join(dir, "cli.tgz"), Buffer.concat([readFileSync(join(dir, "cli.tgz")), Buffer.from([0])]))
    const os = process.platform === "darwin" ? "darwin" : "linux"
    const cli = `cli-${os}-${process.arch === "arm64" ? "arm64" : "x64"}`
    writeFileSync(join(dir, "droid.json"), JSON.stringify({ name: "droid", version: latest, optionalDependencies: { [`@factory/${cli}`]: "1.39.0" } }))
    writeFileSync(join(dir, "cli.json"), JSON.stringify({ name: `@factory/${cli}`, version: "1.39.0", dist: { integrity: integrity ?? sha } }))
    exe(join(bin, "curl"), `#!/bin/bash
out=/dev/stdout
while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
echo "\${OFFLINE:+offline }$1" >>"${dir}/curl.log"
if [ -n "\${OFFLINE:-}" ] && [ -z "${leaky ? 1 : ""}" ]; then exit 6; fi
# the probe is the one that throws its answer away
if [ "$out" = /dev/null ] && [ -n "${probeDead ? 1 : ""}" ]; then exit 22; fi
case $1 in
https://registry.npmjs.org/droid/latest | https://registry.npmjs.org/droid/1.39.0) cat "${dir}/droid.json" >"$out" ;;
https://registry.npmjs.org/@factory/${cli}/1.39.0) cat "${dir}/cli.json" >"$out" ;;
https://registry.npmjs.org/@factory/${cli}/-/${cli}-1.39.0.tgz) cat "${dir}/cli.tgz" >"$out" ;;
*) echo "curl: (22) The requested URL returned error: 403" >&2; exit 22 ;;
esac
`)
    exe(join(bin, "sandbox-exec"), `#!/bin/sh\nshift 2\nOFFLINE=1 exec "$@"\n`)
    exe(join(bin, "unshare"), `#!/bin/sh\nshift\nOFFLINE=1 exec "$@"\n`)
    const run = Bun.spawnSync(["bash", here("./scripts/droid-check.sh"), args[0] ?? "", join(dir, "out")], {
      env: { PATH: `${bin}:${join(process.execPath, "..")}:${process.env.PATH}`, HOME: dir, TMPDIR: tmpdir() },
      stdout: "pipe",
      stderr: "pipe",
    })
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "")
    return {
      code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString(),
      ran: read("ran"), curl: read("curl.log"), version: read("out/version"),
      left: existsSync(join(dir, "out")) ? readdirSync(join(dir, "out")).sort() : [],
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("with no version, droid-check reads npm's latest droid and its models", () => {
  const got = checked([])
  expect(got.err).toBe("")
  expect(got.code).toBe(0)
  expect(got.version).toBe("1.39.0\n")
  expect(got.out).toContain("droid 1.39.0: the factory plugin offers every model")
  expect(got.ran).toBe("--version\n")
  expect(got.curl).toContain("https://registry.npmjs.org/droid/latest\n")
  expect(got.curl).not.toContain("factory.ai")
  // nothing of the download is left behind
  expect(got.left).toEqual(["droid-1.39.0-models.json", "droid.log", "report.md", "version"])
  expect(checked(["1.39.0"]).code).toBe(0)
}, SHELLS)

test("droid-check never runs a droid it can't trust, or with the network on", () => {
  const stops = (got, why) => {
    expect(got.err).toContain(why)
    expect(got.code).toBe(2)
    expect(got.ran).toBe("")
    expect(got.version).toBe("")
  }
  stops(checked([], { tamper: true }), "npm publishes sha512-")
  stops(checked([], { integrity: "sha1-AAAA" }), "has no SHA-512")
  stops(checked([], { latest: "1.40.0-beta" }), "not a droid version")
  stops(checked(["1.39.0; id"]), "not a droid version")
  stops(checked(["9.9.9"]), "droid/9.9.9 can't be read")
  // the network answers from inside the sandbox
  stops(checked([], { leaky: true }), "the network is still reachable offline")
  // a probe that never answers proves nothing by failing offline
  stops(checked([], { probeDead: true }), "can't show that offline is offline")
}, SHELLS)

test("droid-check runs droid only offline, with its SHA-512 checked first", () => {
  const runs = CHECK.split("\n").filter((l) => l.includes('"$work/droid"') && !l.trim().startsWith("#"))
  // unpacked, seen not to be empty, made executable, run
  const exec = runs.filter((l) => !l.includes("tar ") && !l.includes("-s ") && !l.includes("chmod"))
  expect(exec).toEqual(['  "$work/droid" --version >"$work/models.json" 2>"$out/droid.log" || fail "droid $version didn\'t print its models (droid.log)"'])
  const at = CHECK.indexOf(exec[0])
  // the line before it is the offline env -i call, after the hash and the probe
  expect(CHECK.lastIndexOf("offline env -i ", at)).toBeGreaterThan(CHECK.indexOf('[ "$got" = "$want" ]'))
  expect(CHECK.indexOf('[ "$got" = "$want" ]')).toBeLessThan(CHECK.indexOf("tar -xzOf"))
  expect(CHECK.indexOf("tar -xzOf")).toBeLessThan(CHECK.indexOf('chmod +x "$work/droid"'))
  expect(CHECK.indexOf("the network is still reachable offline")).toBeLessThan(at)
  // and no way through without a sandbox
  expect(CHECK).toContain('fail "no way to run droid offline here"')
})
