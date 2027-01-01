import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { inAccount, readTokenText } from "./account.mjs"
import { storeCatalogRows } from "./model-ids.mjs"
import { RENEWAL_STALLED, stalledRenewal } from "./renewal.mjs"
import { agyRefusal, commandFailure, parseUsageReport, UsageError, VERIFY_ADVICE } from "./usage-report.mjs"
import { agySpawnSpec } from "./platform.mjs"
import { removeTempDir } from "./tempdirs.mjs"

// An account's quota, as agy says it: `agy usage --output-format json`
// (agy 1.5.22 and later), run with the account's home (on a folder of its
// own, usageOnlyDir, where it can be), the same command the
// agy-cli plugin reads it with (packages/agy-cli/usage.mjs's fetchUsage),
// and its report read by the same code (usage-report.mjs, a copy of
// agy-cli's). Only agy asks Google for it. agy before 1.5.22 is not read:
// agy-cli falls back to `agy -p /usage` there, print mode, which this
// plugin never runs.
//
// magpie reads it only when the user refreshes the account's card or row
// (it reads none of Antigravity's usage on its own), and keeps the
// reading. Two reads of one account at once share one agy.
//
// magpie waits 20 seconds for a usage call and then stops it (its signal);
// agy's own read can take longer (TIMEOUT_MS), more so for an account
// nothing chats through, whose sign-in agy renews first, beside another
// account's agy read at the same refresh (Blues on Discord: with two
// accounts, the second's quota was often missing). Stopping agy there
// made every refresh of that account end the same way. So, as agy-cli's
// reader (packages/agy-cli/usage.mjs, #1877): a call waits waitMs at most,
// or until its signal stops it, and then says agy is still reading
// (STILL_READING); agy reads on to its own deadline, and what it reads
// with nobody waiting is kept, for that account alone, for the next call:
// - within LATE_FRESH_MS it is that call's answer, and agy isn't run;
// - later agy reads again, and the kept reading answers in place of
//   STILL_READING if agy is slow again, until LATE_KEPT_MS or one of its
//   windows resets, or a read after it fails.

const TIMEOUT_MS = 45_000
// what a call waits for, under magpie's 20 seconds (agy-cli's CALL_WAIT_MS)
const CALL_WAIT_MS = 17_000
const LATE_FRESH_MS = 3 * 60 * 1000
const LATE_KEPT_MS = 5 * 60 * 60 * 1000

// what usage says while agy is still reading, past what the caller waits
// (agy-cli's STILL_READING)
export const STILL_READING = "agy is still reading this account's quota (its own read takes longer here: a slow network or proxy, or agy's first start). " +
  "It shows on the next refresh."
// agy renews an access token a few minutes before it ends; a read on the
// usage folder (usageOnlyDir) leaves well before that to the account's
// own folder, where agy keeps the sign-in (agy-cli's USAGE_DIR_RENEW_MS)
export const USAGE_DIR_RENEW_MS = 15 * 60 * 1000
const MAX_OUTPUT_BYTES = 1024 * 1024

// each account's read under way, and its reading made with nobody waiting,
// by the account's home
const pending = new Map()
const late = new Map()

// until when a reading taken at `at` can be kept: LATE_KEPT_MS, or the
// first of its windows to reset
function keptUntil(reply, at) {
  let until = at + LATE_KEPT_MS
  for (const w of reply?.windows ?? []) {
    const reset = Date.parse(w?.resetsAt ?? "")
    if (Number.isFinite(reset)) until = Math.min(until, reset)
  }
  return until
}

// readUsage is the account at home's usage, as magpie's usage hook answers
// it. env is what agy runs with (index.mjs's agyEnv); list, the models agy
// listed for the account, names the windows' models. signal and waitMs end
// the wait, never agy's read (above).
export async function readUsage(agy, home, { env, list = [], signal, timeoutMs = TIMEOUT_MS, waitMs = CALL_WAIT_MS, now = Date.now } = {}) {
  const asked = Date.now()
  const keptNow = () => {
    const k = late.get(home)
    if (k && now() >= k.until) late.delete(home)
    return late.get(home) ?? null
  }
  // read while nobody waited, minutes ago: this call's answer, once
  const kept = keptNow()
  if (kept && now() - kept.at < LATE_FRESH_MS) {
    late.delete(home)
    return { ...structuredClone(kept.reply), signIn: "kept" }
  }
  let read = pending.get(home)
  if (!read) {
    const entry = { waiting: 0 }
    const failed = (error) => ({ windows: [], error: `agy's usage couldn't be read: ${error?.message ?? error}`, signIn: "kept" })
    entry.done = fetchUsage(agy, home, { env, list, timeoutMs }).catch(failed).then((reply) => {
      pending.delete(home)
      if (reply.error) late.delete(home)
      else if (entry.waiting === 0) {
        // nobody waits for it any more: the next call takes it
        const at = now()
        late.set(home, { reply, at, until: keptUntil(reply, at) })
      }
      return reply
    })
    pending.set(home, entry)
    read = entry
  }
  read.waiting++
  let timer
  let onAbort
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(resolve, Math.max(0, waitMs - (Date.now() - asked)), null)
    onAbort = () => resolve(null)
    if (signal?.aborted) resolve(null)
    else signal?.addEventListener("abort", onAbort, { once: true })
  })
  const reply = await Promise.race([read.done, gaveUp])
  clearTimeout(timer)
  signal?.removeEventListener("abort", onAbort)
  read.waiting--
  if (reply) return structuredClone(reply)
  // agy is slow again: what was read before, while it reads on
  const before = keptNow()
  if (before) return { ...structuredClone(before.reply), signIn: "kept" }
  return { windows: [], error: STILL_READING, signIn: "kept" }
}

// settled is when the account at home's read under way, if any, has
// ended and kept what it read (the tests wait on it)
export function settled(home) {
  return pending.get(home)?.done.then(() => {}) ?? Promise.resolve()
}

async function fetchUsage(agy, home, { env, list, timeoutMs }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-"))
  try {
    // agy is run where nothing opens a browser, as agy-cli runs it: a
    // sign-in it asks for is the account's to do again in magpie
    for (const name of process.platform === "win32" ? ["open.cmd"] : ["open", "xdg-open"]) {
      fs.writeFileSync(path.join(directory, name), process.platform === "win32" ? "@exit /b 1\r\n" : "#!/bin/sh\nexit 1\n", { mode: 0o700 })
    }
    const childEnv = { ...env, PATH: directory + path.delimiter + (env?.PATH ?? env?.Path ?? ""), BROWSER: path.join(directory, process.platform === "win32" ? "open.cmd" : "open") }
    // On a folder of its own (usageOnlyDir), as agy-cli reads it: the
    // account's sign-in and settings, and none of the conversations the
    // account's live agy works in, so the backend `agy usage` starts never
    // goes through them beside it (PeratX, plugins#2252: a turn's 404 came
    // after a quota refresh, read in the account's own folder). Anything
    // but a quota from there, or a sign-in due to be renewed, is read in
    // the account's folder as before; a read out of time isn't run twice.
    const own = renewDue(home) ? null : usageOnlyDir(home)
    const args = ["usage", "--output-format", "json"]
    let result = own ? await run(agy, ["--gemini_dir", own, ...args], { cwd: directory, env: childEnv, timeoutMs }) : null
    const first = result
    if (!result || !result.timedOut && !answered(result)) {
      result = await run(agy, args, { cwd: directory, env: childEnv, timeoutMs })
    }
    if (result.timedOut) {
      return { windows: [], error: `agy's own usage read didn't finish in ${Math.round(timeoutMs / 1000)}s. agy asks Google about twelve times before it has the quota, which takes longer behind a slow network or proxy.`, signIn: "kept" }
    }
    let report
    try { report = JSON.parse(result.stdout) } catch {}
    const parsed = (value) => inAccount(home, () => {
      storeCatalogRows(list)
      return parseUsageReport(value)
    })
    let said = ""
    try {
      // as agy-cli's fetchUsage: a report agy says it made, or output
      // that isn't one, read as a report; an empty stdout (agy 1.5.22
      // prints a failed request to stderr alone) is what stderr says.
      // A clean read is agy using this sign-in now, so it says "renewed",
      // as agy-cli's does (plugins#2309): a lapse magpie marked before
      // (a renewal that failed on the network, a request's 401) is taken
      // off by it. "kept" left the account signed out in magpie while
      // `agy usage` and its quota read fine (CNYellowMaster on X). A
      // reading kept from before (readUsage's late) still says "kept".
      if (result.code === 0 && report?.status === "SUCCESS") return { ...parsed(report), signIn: "renewed" }
      if (result.code === 0 && !report?.status && result.stdout.trim()) return { ...parsed(result.stdout), signIn: "renewed" }
      said = report?.status && report.status !== "SUCCESS"
        ? String(report.error || report.response || "").trim()
        : result.stderr + "\n" + result.stdout
      throw commandFailure(said)
    } catch (error) {
      const message = error instanceof UsageError ? error.message : "agy's usage report couldn't be read."
      // a sign-in ends only when agy or Google refuses it: a renewal that
      // never reached Google (a proxy's 502, a timeout, a slow keyring)
      // keeps it, as agy-cli's does (plugins#2304, #2305). The run read
      // has to say so; Google's refusal in the run before it still ends it.
      const outputOf = (r) => r ? r.stderr + "\n" + r.stdout : ""
      if (error?.kind === "auth" && stalledRenewal(outputOf(result), home, first !== result ? outputOf(first) : "")) return { windows: [], error: RENEWAL_STALLED, signIn: "kept" }
      if (error?.kind === "auth") return { windows: [], error: "agy's sign-in for this account no longer works: sign in to it again", signIn: "expired" }
      // Google wants the account verified (agy 1.5.29: "Eligibility check
      // failed: Verify your account to continue." and its link): the card
      // says so, with the whole link, not that the account isn't eligible
      const verify = said ? agyRefusal(said) : ""
      if (verify.includes(VERIFY_ADVICE)) return { windows: [], error: verify, signIn: "kept" }
      return { windows: [], error: message, signIn: "kept" }
    }
  } finally {
    await removeTempDir(directory)
  }
}

// answered: agy read a quota (fetchUsage reads it as a report)
function answered(result) {
  let report
  try { report = JSON.parse(result.stdout) } catch {}
  return result.code === 0 && (report?.status === "SUCCESS" || !report?.status && !!result.stdout.trim())
}

// renewDue: the account's access token ends within USAGE_DIR_RENEW_MS, or
// when it ends can't be read
function renewDue(home, now = Date.now()) {
  try {
    const at = Date.parse(JSON.parse(readTokenText(home))?.token?.expiry ?? "")
    return !(at > 0) || at - now < USAGE_DIR_RENEW_MS
  } catch {
    return true
  }
}

// usageOnlyDir is a folder for an account's quota read alone, beside its
// home: agy's config folder and USAGE_ONLY_NAMES of its antigravity-cli
// folder linked from the account's .gemini (agy-cli's usageOnlyDir in
// gateway-free.mjs), so agy has the same sign-in, settings and
// installation, and no conversation. A link agy replaced with a file of its
// own is linked again on the next read, and one whose source is gone is
// taken away. The token file is never copied: where it can't be linked
// (Windows without the privilege) there is no such folder, null, and the
// read runs in the account's folder. agy 1.5.30's unified sign-in and its
// flag (account.mjs tokenFiles) are linked beside it.
export const USAGE_ONLY_NAMES = ["antigravity-oauth-token", "antigravity-oauth-token-unified", "antigravity-oauth-token-unified-session",
  "settings.json", "installation_id", "jetski_state.pbtxt"]
const TOKEN_NAMES = ["antigravity-oauth-token", "antigravity-oauth-token-unified"]

export function usageOnlyDir(home, platform = process.platform) {
  if (!home) return null
  const source = path.join(home, ".gemini")
  const id = createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 16)
  // <state>/usage/<id>, beside <state>/accounts (index.mjs stateDir)
  const dir = path.join(path.dirname(path.dirname(path.resolve(home))), "usage", id)
  try {
    fs.mkdirSync(path.join(dir, "antigravity-cli"), { recursive: true, mode: 0o700 })
    placeLink(path.join(source, "config"), path.join(dir, "config"), platform, false)
    for (const name of USAGE_ONLY_NAMES) {
      placeLink(path.join(source, "antigravity-cli", name), path.join(dir, "antigravity-cli", name), platform, !TOKEN_NAMES.includes(name))
    }
  } catch {
    return null
  }
  return dir
}

// placeLink has at link to target (a copy, where a file can't be linked
// and copy allows it), whatever agy left there; at goes with target.
function placeLink(target, at, platform, copy) {
  let stat
  try {
    stat = fs.statSync(target)
  } catch {
    let file = false
    try { file = !fs.statSync(at).isDirectory() } catch {}
    if (linked(at) || file) fs.rmSync(at, { force: true })
    return
  }
  if (linked(at) && sameTarget(at, target)) return
  if (linked(at) || fs.existsSync(at)) fs.rmSync(at, { recursive: true, force: true })
  if (stat.isDirectory()) return fs.symlinkSync(target, at, platform === "win32" ? "junction" : "dir")
  try {
    fs.symlinkSync(target, at, "file")
  } catch (error) {
    if (!copy || platform !== "win32") throw error
    fs.copyFileSync(target, at)
  }
}

function linked(at) {
  try {
    return fs.lstatSync(at).isSymbolicLink()
  } catch {
    return false
  }
}

function sameTarget(at, target) {
  try {
    return path.resolve(path.dirname(at), fs.readlinkSync(at)) === path.resolve(target)
  } catch {
    return false
  }
}

function run(file, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child
    try {
      // a .cmd on Windows goes through cmd.exe, which refuses to spawn it
      // directly (EINVAL) (#2602)
      const spec = agySpawnSpec(file, args, process.platform, env ?? process.env)
      child = spawn(spec.file, spec.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...spec.options })
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: error.message })
      return
    }
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const stop = () => { try { child.kill() } catch {} }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    const take = (add) => (d) => {
      add(d)
      if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) stop()
    }
    child.stdout.setEncoding("utf8").on("data", take((d) => (stdout += d)))
    child.stderr.setEncoding("utf8").on("data", take((d) => (stderr += d)))
    const done = (code, more = "") => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr: stderr + more, timedOut })
    }
    child.on("error", (error) => done(-1, error.message))
    child.on("close", (code) => done(code))
  })
}
