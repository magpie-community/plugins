import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { inAccount } from "./account.mjs"
import { storeCatalogRows } from "./model-ids.mjs"
import { commandFailure, parseUsageReport, UsageError } from "./usage-report.mjs"

// An account's quota, as agy says it: `agy usage --output-format json`
// (agy 1.5.22 and later), run in the account's home, the same command the
// agy-cli plugin reads it with (packages/agy-cli/usage.mjs's fetchUsage),
// and its report read by the same code (usage-report.mjs, a copy of
// agy-cli's). Only agy asks Google for it. agy before 1.5.22 is not read:
// agy-cli falls back to `agy -p /usage` there, print mode, which this
// plugin never runs.
//
// magpie reads it only when the user refreshes the account's card or row
// (it reads none of Antigravity's usage on its own), so nothing is kept
// here: magpie keeps the reading. Two reads of one account at once share
// one agy.

const TIMEOUT_MS = 45_000
const MAX_OUTPUT_BYTES = 1024 * 1024

const pending = new Map()

// readUsage is the account at home's usage, as magpie's usage hook answers
// it. env is what agy runs with (index.mjs's agyEnv); list, the models agy
// listed for the account, names the windows' models.
export function readUsage(agy, home, { env, list = [], signal, timeoutMs = TIMEOUT_MS } = {}) {
  let read = pending.get(home)
  if (!read) {
    read = fetchUsage(agy, home, { env, list, signal, timeoutMs }).finally(() => pending.delete(home))
    pending.set(home, read)
  }
  return read.then((r) => structuredClone(r))
}

async function fetchUsage(agy, home, { env, list, signal, timeoutMs }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "magpie-agy-tui-usage-"))
  try {
    // agy is run where nothing opens a browser, as agy-cli runs it: a
    // sign-in it asks for is the account's to do again in magpie
    for (const name of process.platform === "win32" ? ["open.cmd"] : ["open", "xdg-open"]) {
      fs.writeFileSync(path.join(directory, name), process.platform === "win32" ? "@exit /b 1\r\n" : "#!/bin/sh\nexit 1\n", { mode: 0o700 })
    }
    const childEnv = { ...env, PATH: directory + path.delimiter + (env?.PATH ?? env?.Path ?? ""), BROWSER: path.join(directory, process.platform === "win32" ? "open.cmd" : "open") }
    const result = await run(agy, ["usage", "--output-format", "json"], { cwd: directory, env: childEnv, signal, timeoutMs })
    if (result.timedOut) {
      return { windows: [], error: `agy's own usage read didn't finish in ${Math.round(timeoutMs / 1000)}s. agy asks Google about twelve times before it has the quota, which takes longer behind a slow network or proxy.`, signIn: "kept" }
    }
    if (result.canceled) return { windows: [], error: "the usage read was stopped", signIn: "kept" }
    let report
    try { report = JSON.parse(result.stdout) } catch {}
    const parsed = (value) => inAccount(home, () => {
      storeCatalogRows(list)
      return parseUsageReport(value)
    })
    try {
      // as agy-cli's fetchUsage: a report agy says it made, or output
      // that isn't one, read as a report; an empty stdout (agy 1.5.22
      // prints a failed request to stderr alone) is what stderr says
      if (result.code === 0 && report?.status === "SUCCESS") return { ...parsed(report), signIn: "kept" }
      if (result.code === 0 && !report?.status && result.stdout.trim()) return { ...parsed(result.stdout), signIn: "kept" }
      const said = report?.status && report.status !== "SUCCESS"
        ? String(report.error || report.response || "").trim()
        : result.stderr + "\n" + result.stdout
      throw commandFailure(said)
    } catch (error) {
      const message = error instanceof UsageError ? error.message : "agy's usage report couldn't be read."
      if (error?.kind === "auth") return { windows: [], error: "agy's sign-in for this account no longer works: sign in to it again", signIn: "expired" }
      return { windows: [], error: message, signIn: "kept" }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

function run(file, args, { cwd, env, signal, timeoutMs }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ code: -1, stdout: "", stderr: "", canceled: true })
    let child
    try {
      child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: error.message })
      return
    }
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let canceled = false
    const stop = () => { try { child.kill() } catch {} }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    const onAbort = () => { canceled = true; stop() }
    signal?.addEventListener("abort", onAbort, { once: true })
    const take = (add) => (d) => {
      add(d)
      if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) stop()
    }
    child.stdout.setEncoding("utf8").on("data", take((d) => (stdout += d)))
    child.stderr.setEncoding("utf8").on("data", take((d) => (stderr += d)))
    const done = (code, more = "") => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      resolve({ code, stdout, stderr: stderr + more, timedOut, canceled })
    }
    child.on("error", (error) => done(-1, error.message))
    child.on("close", (code) => done(code))
  })
}
