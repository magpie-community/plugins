import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agySpawnSpec, childEnv as agyChildEnv } from "./platform.mjs"
import { catalogFamilies, familiesInGroup, isOrchestrator, listsModels, nameIndex } from "./model-ids.mjs"
import { cannotSignIn, isDead, noteDead, renewalStalled, storedSignIn } from "./signin.mjs"
import { writeDefaultAgentFiles } from "./default-agent.mjs"
import { agyHasUsageSubcommand, agyTooOld, MIN_AGY_VERSION } from "./agy-version.mjs"
import { currentHome } from "./account.mjs"

// agy's own read, --version included. Magpie waits 20 seconds for a usage
// call; a read that takes longer goes on past it (createUsageReader).
const DEFAULT_TIMEOUT_MS = 45_000
const USAGE_INSTRUCTIONS = "Do not run model prompts or tools."
const MAX_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 1024 * 1024

// kind: "auth" (agy says it needs a sign-in), "timeout" (output: what agy
// had printed by then, never shown), "cancel", or none. slow: ran out of
// time where no sign-in is waited on (agy --version), asked again as soon
// as a timeout is.
// unstarted: a timeout whose deadline was spent before agy was started, so
// agy said nothing because it never ran. A failure's output is all agy
// printed, its diagnostics included, so settle can tell a renewal that
// never reached Google (renewalStalled) from Google refusing the sign-in.
class UsageError extends Error {
  constructor(message, { kind = "", output = "", slow = false, unstarted = false } = {}) {
    super(message)
    this.kind = kind
    this.output = output
    this.slow = slow
    this.unstarted = unstarted
  }
}

const SIGN_IN_TALK = /accounts\.google\.com|oauth|sign[ -]?in|log[ -]?in|authenticat|browser/i

const text = value => typeof value === "string" ? value.trim() : ""
const field = (value, camel, snake) => value?.[camel] ?? value?.[snake]

// agy logs unauthenticated cache lookups before loading its keyring.
function withoutDiagnostics(output) {
  return output.split(/\r?\n/)
    .filter(line => !/^\s*[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+[^\]]+\]/.test(line))
    .join("\n")
}

const ELIGIBILITY = /eligibility check failed|not eligible|unsupported (?:country|region)|does not support google tos/i
const NETWORK = /\b(?:eof|timeout|timed out|deadline exceeded|no such host|connection (?:refused|reset)|network|proxy|tls|ssl|certificate)\b/i

// Google's 403 #3501 at agy's eligibility check: Google turns the account
// itself away, and agy refuses every command with it, `agy models`, print
// mode and a turn alike (agy 1.5.9 against a Code Assist answering it):
//   Eligibility check failed: PERMISSION_DENIED (code 403): You do not have
//   a valid license of this product. ... (#3501). Please log out (/logout)
//   and log back in (/login).
// Three people on X (11-16) got only a list of fallback models, "model …
// is unavailable to this agy account" or "not eligible" from the plugin.
const LICENSE_REFUSAL = /valid license of this product|\(#3501\)/i

export const LICENSE_REFUSED = "Google refuses this Google account for Antigravity " +
  "(403 #3501: \"You do not have a valid license of this product\"). agy itself gets the same " +
  "answer, so this account can't be used until Google accepts it. Update agy, then sign in to " +
  "the account again (in magpie, or run `agy` in a terminal and /logout, then /login); sign in " +
  "with a personal Google account (@gmail.com) rather than a Workspace one; unset AGY_ADC_AUTH " +
  "if it is set; and turn off a VPN or proxy that puts you in a region Antigravity isn't offered in."

const ACCOUNT_DISABLED_REFUSAL = /PERMISSION_DENIED \(code 403\):\s*This\s+service\s+has\s+been\s+disabled\s+in\s+this\s+account\s+for\s+violation\s+of\s+Terms\s+of\s+Service\.\s*Please\s+submit\s+an\s+appeal\s+to\s+continue\s+using\s+this\s+product\./
export const ACCOUNT_DISABLED_REFUSED = "Google has disabled this account's access to Antigravity " +
  "for violating the Terms of Service (HTTP 403: \"This service has been disabled in this account " +
  "for violation of Terms of Service\"). Submit an appeal with Google before using this account again."

// Google asks for the account to be verified (Cloud Code's 403
// VALIDATION_REQUIRED). agy 1.5.9 words it three ways: a turn's model call
// ends the reply with "⚠ Verification Required" alone (kidgpt on X, 11-16:
// that bare line was the whole answer in Claude Code), and its eligibility
// check says "…\n\nPlease verify your account in your browser to
// continue:\n<link>", or "Verification required. Please complete
// verification in your browser to continue." when Google gave no link.
const VERIFY_REFUSAL = /please verify your account in your browser to continue|verification required\. please complete verification|verify your account to continue/i

// The words magpie's gateway reads as Google's verification refusal
// (provider.verifyAdvice), and its link in them (provider.verifyLink): it
// rests the account as "verify" and shows Verify with the link, as it does
// for the Antigravity and Gemini CLI routes.
export const VERIFY_ADVICE = "this Google account needs to be verified"

// The validation link of Google's google.rpc.Help detail, as Gemini CLI's
// classifyValidationRequiredError takes it (and magpie's
// provider.Verification): the first of its links that isn't the "Learn
// more" one, which is on support.google.com. Only in a VALIDATION_REQUIRED
// body: another error's Help links (an API to enable) are not a way to
// verify.
function helpLinkIn(said) {
  if (!/VALIDATION_REQUIRED/.test(said)) return ""
  for (const [object] of said.matchAll(/\{[^{}]*"url"\s*:\s*"https:\/\/[^"]+"[^{}]*\}/g)) {
    const url = /"url"\s*:\s*"(https:\/\/[^"\s\\<>]+)"/.exec(object)?.[1] || ""
    const description = /"description"\s*:\s*"([^"]*)"/.exec(object)?.[1] || ""
    if (!url || /^\s*learn more\s*$/i.test(description)) continue
    try {
      if (new URL(url).hostname === "support.google.com") continue
    } catch {
      continue
    }
    return url
  }
  return ""
}

// verifyLinkIn is the https link agy's output or log gives to verify the
// account at, "" when it gives none: the validation_link before the
// validation_url, else the Help detail's link (helpLinkIn), else the link
// agy prints after "continue:", else an accounts.google.com one.
export function verifyLinkIn(output) {
  const said = String(output ?? "").replace(/\\u0026/g, "&").replace(/&amp;/g, "&")
  const named = (key) => new RegExp(`"?${key}"?\\s*[:=]\\s*"?(https://[^\\s"'\\\\<>]+)`, "i").exec(said)?.[1]
  const link = named("validation_?link") || named("validation_?url") || helpLinkIn(said) ||
    /in your browser to continue:\s*(https:\/\/[^\s"'\\<>]+)/i.exec(said)?.[1] ||
    /(https:\/\/accounts\.google\.com\/[^\s"'\\<>]+)/i.exec(said)?.[1] || ""
  const trimmed = link.replace(/[).,;\]}]+$/, "")
  try {
    const u = new URL(trimmed)
    return u.protocol === "https:" && u.host ? trimmed : ""
  } catch {
    return ""
  }
}

// agy's eligibility check, which runs when agy starts and at sign-in, asks
// in these words and prints the link; a model call's refusal is the bare
// "Verification Required"
const VERIFY_AT_SIGN_IN = /please verify your account in your browser to continue|verification required\. please complete verification|eligibility check failed:[^\n]*verify your account/i

export function verifyAskedAtSignIn(text) {
  return VERIFY_AT_SIGN_IN.test(String(text ?? ""))
}

// verifyRefused is what the agent is told when Google wants the account
// verified: with the link to do it at when agy gave one, else where to go.
//
// Asked on a model call (request), Google's 403 VALIDATION_REQUIRED
// reaches agy 1.5.21 as "Verification Required" alone: its
// CustomUserErrorMessageFromHTTPError keeps only the reason, and its log
// line only Google's message, so neither carries the link. agy's own
// sign-in check doesn't ask then, and `agy` in a terminal can answer on
// the same account (0xiaoge0 on X, 12-03: Codex's requests to
// gemini-4-neon at high refused, agy in a terminal at Medium answering).
// So "run agy in a terminal" verifies nothing there. `google` is
// Google's own words from agy's log, when it logged them.
export function verifyRefused(link, { request = false, google = "" } = {}) {
  // Google's message, without a body agy logged after it
  const words = String(google ?? "").split(/:?\s*\{/)[0].replace(/\s+/g, " ").trim().slice(0, 300)
  const said = "Google wants this account verified before Antigravity serves it again (agy: \"Verification Required\"" +
    (words ? `; Google: "${words}"` : "") + ")"
  if (link) return `${said} — ${VERIFY_ADVICE}: open ${link} in a browser signed in to it, verify it, then try again`
  if (!request) {
    return `${said} — ${VERIFY_ADVICE}: open the Antigravity app, or run \`agy\` in a terminal, signed in to it and do what it asks, then try again`
  }
  return `${said} — ${VERIFY_ADVICE}, and agy passed on no link to do it at. Google asked on this model request, ` +
    "not at sign-in, so signing in again won't show it, and `agy` in a terminal can still answer on the same account. " +
    "Verify where Google shows the link when it asks: the Antigravity app or Gemini CLI, signed in to this account. " +
    "If `agy` in a terminal answers this model, Google may be turning away this request rather than the account: " +
    "try a lower reasoning level or a new conversation."
}

// agyRefusal is what to tell the user when agy's output says Google turned
// the account away at its eligibility check, or "" when it doesn't: the
// license refusal (#3501), or any other refusal of the check that isn't a
// network failure ("Eligibility check failed: EOF"), in agy's own words.
// agy's diagnostic log lines are not read: a background poll it logs can
// fail on its own.
// agy's eligibility check refused (agyRefusal), not a license, a disabled
// account or a verification: agy's print mode and `agy models` refuse an
// account whose loadCodeAssist names any ineligible tier, which agy acp
// may still serve (plugins#1602)
const ELIGIBILITY_REFUSED = "Google refuses this account for Antigravity: "

export function isEligibilityRefusal(why) {
  return String(why ?? "").startsWith(ELIGIBILITY_REFUSED)
}

export function agyRefusal(output) {
  const said = withoutDiagnostics(String(output ?? ""))
  if (LICENSE_REFUSAL.test(said)) return LICENSE_REFUSED
  if (ACCOUNT_DISABLED_REFUSAL.test(said)) return ACCOUNT_DISABLED_REFUSED
  if (VERIFY_REFUSAL.test(said)) return verifyRefused(verifyLinkIn(said))
  if (!ELIGIBILITY.test(said) || NETWORK.test(said)) return ""
  const line = said.split(/\r?\n/).map(l => l.trim().replace(/^error:\s*/i, "")).find(l => ELIGIBILITY.test(l)) || ""
  return `${ELIGIBILITY_REFUSED}${line.slice(0, 400)}. agy itself gets the same answer. ` +
    "Antigravity isn't offered in every region, and Google goes by where the request reaches it from: send agy through a VPN or proxy in a region Google serves, or turn off one that puts you in a region it doesn't, or use an account Google serves there."
}

// INELIGIBLE_READ is what a usage read says when agy's usage command
// stops at Google's eligibility check (index.mjs words it again for an
// account agy acp named a tier for, plugins#2258)
export const INELIGIBLE_READ = "agy reports that this account is not eligible for Antigravity."

function commandFailure(output, raw = "") {
  const said = withoutDiagnostics(output)
  const rawSaid = raw ? withoutDiagnostics(raw) : ""
  if (/not (?:logged|signed) in(?:to)?\b|unauthenticated|authentication required|login required|please (?:log|sign) in|sign in again|\binvalid_grant\b/i.test(said)) {
    return new UsageError("agy usage needs authentication. Run `agy` in a terminal to sign in again.", { kind: "auth" })
  }
  if (LICENSE_REFUSAL.test(said)) return new UsageError(LICENSE_REFUSED)
  if (VERIFY_REFUSAL.test(said) || VERIFY_REFUSAL.test(rawSaid)) {
    return new UsageError(verifyRefused(verifyLinkIn(said) || verifyLinkIn(rawSaid)))
  }
  const eligibility = ELIGIBILITY.test(output)
  const network = NETWORK.test(output)
  if (network) return new UsageError(`agy usage ${eligibility ? "eligibility check " : ""}failed on a network request. Check network or proxy settings.`)
  if (eligibility) return Object.assign(new UsageError(INELIGIBLE_READ), { ineligible: true })
  return new UsageError("agy could not read usage. Run `agy` in a terminal to check its status.")
}

function resetTime(value) {
  if (value == null || value === "" || typeof value === "boolean") return undefined
  const raw = String(value)
  let ms
  if (/^\d+(?:\.\d+)?$/.test(raw)) ms = Number(raw) * (Number(raw) < 1e11 ? 1000 : 1)
  else if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) ms = Date.parse(raw)
  if (!Number.isFinite(ms) || ms <= 0 || ms > 253402300799999) return undefined
  return new Date(ms).toISOString()
}

function cadence(bucket, id, name) {
  // An explicit, unfamiliar window must not be overridden by an older ID/label.
  const value = text(bucket.window) || `${id} ${name}`
  if (/^(?:5h|five[_ -]?hours?|five_hour|session)$/i.test(value) || !text(bucket.window) && /(?:5h|five[ _-]hour|session)/i.test(value)) {
    return { name: "5 hours", span: 5 * 60 * 60 }
  }
  if (/^(?:weekly|week|7d|seven[_ -]?days?)$/i.test(value) || !text(bucket.window) && /(?:weekly|week|7d)/i.test(value)) {
    return { name: "7 days", span: 7 * 24 * 60 * 60 }
  }
  return { name: name || id }
}

// vendorOf is a model's family as magpie's cards group them (Gemini,
// Claude, GPT-OSS), as the retired antigravity plugin named them.
function vendorOf(id, name) {
  const l = id.toLowerCase()
  if (l.startsWith("gemini")) return "Gemini"
  if (l.startsWith("claude")) return "Claude"
  if (l.startsWith("gpt-oss")) return "GPT-OSS"
  return String(name ?? "").trim().split(" ")[0] || id.split("-")[0]
}

// agy's command report is not its token-usage object or a model-availability list.
// Unknown quota is not evidence of exhaustion or a full allowance.
//
// Each group is a pool its models share: its windows go as the pool's
// ({ pool: "Gemini", name: "5 hours" }), and each model family the group
// names gets a window of its own in that pool, reading the pool's most
// used bucket, the one that stops it. That is what Google's own per-model
// reading said: the retired antigravity plugin's fetchAvailableModels
// read of 2026-11-11 gave every model of a pool the pool's figure, to the
// digit (each Gemini model 1.58104% with Gemini's 7 days). So magpie's
// card shows the pools, and "Every model" lists the models, as it did for
// the antigravity plugin.
//
// A model's own window is not set aside: it is what routing weighs the
// account by for that model, as the antigravity plugin's were, so a
// routing group of Opus 5.5 reads the account's Claude & GPT share, not
// "not known yet" behind every account known (will930128 on X). The
// pool's own windows stay aside and hold their models at a cap the user
// sets on the pool (magpie's PoolWindow), as the antigravity plugin's did.
export function parseUsageReport(value) {
  let report
  try { report = typeof value === "string" ? JSON.parse(value) : value } catch {
    throw new UsageError("agy returned an invalid usage report.")
  }
  if (report?.status !== "SUCCESS" || report?.command?.name !== "usage") {
    throw commandFailure(text(report?.error) || text(report?.response))
  }
  const groups = Array.isArray(report.command.data?.groups) ? report.command.data.groups : []
  const named = groups.map(group => familiesInGroup(group))
  // A family the catalog serves that no group names is in the pool of its
  // vendor's models (Gemini, Claude, GPT-OSS), when one group that lists
  // its models has that vendor's, as the statusLine's buckets are read
  // (parseStatusLineQuota). agy's "Gemini Models" names Gemini 4 Hydrogen
  // and Gemini 3.8 Flash, not Gemini 4 Neon, so Neon had no window:
  // routing read every account's share of it as not known, and the first
  // in the order was asked for it with Gemini's week spent there and
  // refused, the next account's Gemini left (CNYellowMaster on X). An
  // Orchestrator, a group that lists none (Argon's), or two that could hold
  // it, and it is left without one, not guessed.
  const covered = new Set(named.flat().map(f => f.id))
  for (const f of catalogFamilies()) {
    if (covered.has(f.id) || isOrchestrator({ id: f.id, name: f.name })) continue
    const vendor = vendorOf(f.id, f.name)
    const homes = groups.flatMap((group, i) => listsModels(group) && named[i].some(g => vendorOf(g.id, g.name) === vendor) ? [i] : [])
    if (homes.length === 1) named[homes[0]].push(f)
  }
  const windows = []
  const models = new Map() // family id -> its window
  for (const [at, group] of groups.entries()) {
    const pool = (text(field(group, "displayName", "display_name")) || text(group?.name) || "Quota")
      .replace(/\s+models$/i, "").replace(/\s+and\s+/gi, " & ")
    const families = named[at]
    const ids = [...new Set(families.flatMap(f => f.ids))].sort()
    let tightest
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      const id = text(field(bucket, "bucketId", "bucket_id")) || text(bucket?.id)
      if (!id || bucket?.disabled === true) continue
      const label = text(field(bucket, "displayName", "display_name")) || text(bucket?.name)
      const period = cadence(bucket, id, label)
      const remaining = bucket.remaining
      const fraction = field(bucket, "remainingFraction", "remaining_fraction")
        ?? field(remaining, "remainingFraction", "remaining_fraction")
        ?? (remaining?.case === "remainingFraction" ? remaining.value : undefined)
      const known = typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
      const resetsAt = resetTime(field(bucket, "resetTime", "reset_time"))
      const w = {
        name: period.name,
        pool,
        // the pool's own: its models' windows stop them (below)
        aside: true,
        ...(ids.length ? { models: ids } : {}),
        ...(known ? { used: Math.round((1 - fraction) * 1e8) / 1e6 } : { display: "Limits not available" }),
        ...(period.span ? { span: period.span } : {}),
        ...(resetsAt ? { resetsAt } : {}),
      }
      windows.push(w)
      if (known && (!tightest || w.used > tightest.used)) tightest = w
    }
    if (!tightest) continue
    for (const f of families) {
      const had = models.get(f.id)
      // a model two groups name reads the one that stops it first
      if (had && had.used >= tightest.used) continue
      models.set(f.id, {
        name: f.name,
        model: f.id,
        family: vendorOf(f.id, f.name),
        pool,
        models: f.ids,
        used: tightest.used,
        ...(tightest.span ? { span: tightest.span } : {}),
        ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
      })
    }
  }
  if (!windows.some(w => w.used !== undefined)) {
    throw new UsageError("Limits not available: agy returned no enabled, measured quota buckets.")
  }
  // /usage has no verified account or plan identity: none is made up from
  // it.
  return { windows: [...[...models.values()].sort((a, b) => a.name.localeCompare(b.name)), ...windows] }
}

function timeout(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS
}

// What agy --version said, by the binary that said it: its real path, size
// and modification time, so an updated agy is asked again.
const versionCache = new Map()

async function binaryKey(file) {
  try {
    const real = await fs.realpath(file)
    const st = await fs.stat(real)
    return `${real}\0${st.size}\0${st.mtimeMs}`
  } catch {
    return ""
  }
}

function run(file, args, { cwd, env, deadline, signal, maxOutputBytes, onTreeKill }) {
  return new Promise((resolve, reject) => {
    let child
    let settled = false
    let stopped = false
    let bytes = 0
    const stdout = []
    const stderr = []
    let timer
    let treeKillTimer
    let fallbackKillTimer
    const killWindowsTree = () => {
      let spawned = false
      try {
        const killer = spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true })
        killer?.unref?.()
        spawned = Boolean(killer)
        if (typeof killer?.once === "function") {
          const done = new Promise(r => {
            killer.once("error", () => { try { child.kill("SIGKILL") } catch {}; r() })
            killer.once("close", code => { if (code !== 0) try { child.kill("SIGKILL") } catch {}; r() })
          })
          onTreeKill?.(done)
        }
      } catch {}
      if (!spawned) {
        try { child.kill("SIGKILL") } catch {}
      } else {
        fallbackKillTimer = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 500)
        fallbackKillTimer.unref?.()
      }
    }
    const stop = (fromExit = false) => {
      if (!child?.pid || stopped) return
      if (process.platform === "win32") {
        if (fromExit && child.exitCode !== null) {
          treeKillTimer = setTimeout(() => {
            if (!settled && !stopped) {
              stopped = true
              killWindowsTree()
            }
          }, 30)
          treeKillTimer.unref?.()
          return
        }
        stopped = true
        clearTimeout(treeKillTimer)
        killWindowsTree()
        return
      }
      stopped = true
      // Only this detached child/group is ours, never an existing user agy.
      try { process.kill(-child.pid, "SIGKILL") } catch {
        try { child.kill("SIGKILL") } catch {}
      }
    }
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(treeKillTimer)
      clearTimeout(fallbackKillTimer)
      signal?.removeEventListener("abort", abort)
      if (process.platform !== "win32" || error || child?.exitCode === null) {
        stop() // Also stop MCP descendants if the parent exited first.
      }
      child?.stdout?.destroy()
      child?.stderr?.destroy()
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => finish(new UsageError("agy usage query was cancelled.", { kind: "cancel" }))
    const late = () => finish(new UsageError("agy usage query timed out.", {
      kind: "timeout", output: Buffer.concat(stdout).toString("utf8") + "\n" + Buffer.concat(stderr).toString("utf8"),
    }))
    if (signal?.aborted) return abort()
    // A deadline spent before this child starts (a slow --version, plugins#856)
    // is the same timeout as one spent while it runs.
    if (Date.now() >= deadline) return finish(new UsageError("agy usage query timed out.", { kind: "timeout", unstarted: true }))
    try {
      const command = agySpawnSpec(file, args)
      child = spawn(command.file, command.args, {
        cwd,
        env,
        detached: process.platform !== "win32",
        ...command.options,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch {
      finish(new UsageError("agy usage could not start the CLI."))
      return
    }
    signal?.addEventListener("abort", abort, { once: true })
    timer = setTimeout(late, Math.max(1, deadline - Date.now()))
    const collect = chunks => chunk => {
      if (settled) return
      bytes += chunk.length
      if (bytes > maxOutputBytes) return finish(new UsageError("agy usage output exceeded the size limit."))
      chunks.push(chunk)
    }
    child.stdout.on("data", collect(stdout))
    child.stderr.on("data", collect(stderr))
    child.on("error", () => finish(new UsageError("agy usage could not start the CLI.")))
    // exit, not close: a descendant may inherit the pipe and keep it open.
    // Drain the already-written output through close for a normal parent exit.
    child.on("exit", () => stop(true))
    child.on("close", code => finish(null, {
      code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
    }))
  })
}

// What usage says while Antigravity's app has a gateway on in agy's folder
// and this agy can't be given another (plugins#1591): agy reads that file,
// and on a gateway its /usage asks Google nothing and lists no quota.
export const GATEWAY_NO_FOLDER = "Antigravity's app is set to a gateway (~/.gemini/config/config.json, magpie's Antigravity takeover writes one), " +
  "which agy reads too, and on a gateway agy reads no Google quota. This agy can't be pointed past it: update agy (`agy update`)."

// agy's flag parser naming --gemini_dir as one it doesn't know
const NO_GEMINI_DIR_FLAG = /flags? provided but not defined:\s*-+gemini[-_]dir/i

// plugins#1602 (cyclonevox, agy 1.5.18, Google AI Pro in SG): Google's
// loadCodeAssist names a tier the account can't have (free-tier,
// UNSUPPORTED_LOCATION) beside the ones it is served on (current
// standard-tier, paid g1-pro-tier). agy's print mode, `agy models` and its
// headless runs refuse on any such entry ("Eligibility check failed"),
// while its ACP server and its TUI serve the account: the TUI's /usage
// warns "Eligibility Check" and shows the whole panel. So when print mode
// refuses, agy is asked twice more, the way it serves its own clients:
//
// 1. agy acp's session/new says the account's tier
//    (_meta.antigravity.tier). With none, the account is turned away for
//    real (only the refused tier, nothing allowed), and the error stays.
// 2. agy's TUI, run in a terminal of the plugin's with a statusLine of
//    this run only (--settings, never saved), hands that command the
//    quota agy read, as JSON on its stdin (agy's documented statusLine).
//    agy is stopped once it has. It comes while agy's first screen
//    (onboarding, the folder's trust) is still up: nothing is typed or
//    agreed to, and no prompt goes to a model.
//
// Each request Google sees is one agy makes at its own start; nothing is
// asked of Google here (U7). The terminal is Bun's (the plugin host runs
// Bun), so this is POSIX only: on Windows the error stays.
const STATUS_LINE_POLL_MS = 100

function terminalSpawn() {
  const bun = globalThis.Bun
  return process.platform !== "win32" && typeof bun?.spawn === "function" && typeof bun?.Terminal === "function" ? bun.spawn : null
}

function killGroup(pid) {
  try { process.kill(-pid, "SIGKILL") } catch {
    try { process.kill(pid, "SIGKILL") } catch {}
  }
}

// acpTier is the tier agy acp's session/new names for the signed-in
// account ({ id, name }), or null when it names none or doesn't answer.
// acpArgs and clientInfo are what a turn's agy acp is run with (index.mjs:
// the same flags and client name), so this one looks like any other.
// session/new leaves a session in agy's folder: its id goes to onSession,
// tier or not, so the plugin writes it down and removes it with the rest
// of its sessions (history-gc.mjs, plugins#2059).
export function acpTier(file, folderArgs, { cwd, env, deadline, signal, acpArgs = [], clientInfo, onSession = () => {} }) {
  return new Promise((resolve) => {
    let child
    let done = false
    let buf = ""
    let timer
    const finish = (tier) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", abortNow)
      if (child?.pid) killGroup(child.pid)
      child?.stdout?.destroy()
      resolve(tier)
    }
    const abortNow = () => finish(null)
    if (signal?.aborted || Date.now() >= deadline) return finish(null)
    try {
      child = spawn(file, ["acp", ...acpArgs, ...folderArgs], { cwd, env, detached: true, stdio: ["pipe", "pipe", "ignore"] })
    } catch {
      return finish(null)
    }
    signal?.addEventListener("abort", abortNow, { once: true })
    timer = setTimeout(() => finish(null), Math.max(1, deadline - Date.now()))
    const send = (id, method, params) => {
      try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n") } catch { finish(null) }
    }
    child.on("error", () => finish(null))
    child.on("close", () => finish(null))
    child.stdin.on("error", () => finish(null))
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      buf += chunk
      if (buf.length > MAX_OUTPUT_BYTES) return finish(null)
      let n
      while ((n = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, n)
        buf = buf.slice(n + 1)
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message?.method && message.id != null) {
          // agy asks nothing before session/new; whatever it asks is declined
          try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not served" } }) + "\n") } catch {}
          continue
        }
        if (message?.id === 1) {
          if (message.error) return finish(null)
          send(2, "session/new", { cwd, mcpServers: [] })
        } else if (message?.id === 2) {
          const sessionId = message.result?.sessionId
          if (typeof sessionId === "string" && sessionId) {
            try { onSession(sessionId) } catch {}
          }
          const tier = message.result?._meta?.antigravity?.tier
          const id = text(tier?.id)
          finish(id ? { id, name: text(tier?.name) } : null)
        }
      }
    })
    send(1, "initialize", { protocolVersion: 1, ...(clientInfo ? { clientInfo } : {}), clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  })
}

// What agy's TUI asks of its terminal before it draws (a cursor position,
// the terminal's kind, its colours, the keyboard protocol): with no answer
// it waits and draws nothing, and runs no statusLine.
const TERMINAL_ANSWERS = [
  [/\x1b\[6n/g, "\x1b[1;1R"],
  [/\x1b\[>0?c/g, "\x1b[>0;276;0c"],
  [/\x1b\[0?c/g, "\x1b[?62;22c"],
  [/\x1b\]11;\?/g, "\x1b]11;rgb:0000/0000/0000\x1b\\"],
  [/\x1b\]10;\?/g, "\x1b]10;rgb:ffff/ffff/ffff\x1b\\"],
  [/\x1b\[\?u/g, "\x1b[?0u"],
]

// statusLineQuota is the quota agy's TUI hands its statusLine command
// (bucket id -> { remaining_fraction, reset_time, … }), or null.
export async function statusLineQuota(file, folderArgs, { cwd, env, deadline, signal }) {
  const start = terminalSpawn()
  if (!start || signal?.aborted || Date.now() >= deadline) return null
  // a file of the plugin's own: the command is its quoted path, read by
  // any shell agy runs it with
  const script = path.join(cwd, "status-line")
  const out = path.join(cwd, "status-line.json")
  if (/['\\\n\r]/.test(script)) return null
  await fs.writeFile(script, '#!/bin/sh\nd=$(dirname "$0")\ncat > "$d/status-line.$$" && mv -f "$d/status-line.$$" "$d/status-line.json"\n', { mode: 0o700 })
  const settings = JSON.stringify({ statusLine: { type: "command", command: `'${script}'` } })
  let proc
  let exited = false
  let tail = ""
  try {
    proc = start([file, ...folderArgs, "--settings", settings], {
      cwd,
      env,
      terminal: {
        cols: 120,
        rows: 40,
        data(term, data) {
          // a query split across two reads is seen whole once, with the
          // end of the read before it
          const said = tail + Buffer.from(data).toString("utf8")
          for (const [asked, answer] of TERMINAL_ANSWERS) {
            for (const match of said.matchAll(asked)) {
              if (match.index + match[0].length > tail.length) try { term.write(answer) } catch {}
            }
          }
          tail = said.slice(-16)
        },
      },
    })
  } catch {
    return null
  }
  proc.exited?.then?.(() => { exited = true }, () => { exited = true })
  try {
    while (!exited && !signal?.aborted && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, STATUS_LINE_POLL_MS))
      let payload
      try { payload = JSON.parse(await fs.readFile(out, "utf8")) } catch { continue }
      const quota = payload?.quota
      if (quota && typeof quota === "object" && !Array.isArray(quota) && Object.keys(quota).length) return quota
    }
    return null
  } finally {
    if (proc?.pid) killGroup(proc.pid)
    try { proc?.terminal?.close?.() } catch {}
    await proc?.exited?.catch?.(() => {})
  }
}

// The statusLine names each bucket by its id alone (gemini-5h,
// gemini-weekly, 3p-5h, 3p-weekly, gemini-argon-wtu-weekly), not the
// groups /usage prints. Each goes to the group /usage puts it in, by the
// same names, and the group lists the catalog's models of that family, so
// the card reads as it does from /usage.
const STATUS_POOLS = [
  { bucket: /^gemini-argon-/i, name: "Gemini 4 Argon", family: id => /^gemini-.*argon/i.test(id) },
  { bucket: /^gemini-/i, name: "Gemini Models", family: (id, argon) => /^gemini-/i.test(id) && !(argon && /argon/i.test(id)) },
  { bucket: /^3p-/i, name: "Claude and GPT Models", family: id => /^(?:claude|gpt)/i.test(id) },
]

// /usage's order: Gemini, Claude and GPT, Argon, then the week before the
// 5 hours
const POOL_ORDER = ["Gemini Models", "Claude and GPT Models", "Gemini 4 Argon"]
const bucketSpan = id => /weekly|7d$/i.test(id) ? 604800 : /daily|1d$/i.test(id) ? 86400 : /5h$/i.test(id) ? 18000 : 0

export function parseStatusLineQuota(quota) {
  const rank = id => {
    const at = POOL_ORDER.indexOf(STATUS_POOLS.find(p => p.bucket.test(id))?.name)
    return at < 0 ? POOL_ORDER.length : at
  }
  const ids = Object.keys(quota && typeof quota === "object" ? quota : {}).filter(Boolean)
    .sort((a, b) => rank(a) - rank(b) || bucketSpan(b) - bucketSpan(a) || (a < b ? -1 : a > b ? 1 : 0))
  const argon = ids.some(id => STATUS_POOLS[0].bucket.test(id))
  const families = [...new Map([...nameIndex().values()].map(e => [e.family, e])).values()]
  const groups = new Map()
  for (const id of ids) {
    const value = quota[id]
    if (!value || typeof value !== "object") continue
    const pool = STATUS_POOLS.find(p => p.bucket.test(id))
    const name = pool?.name || id.replace(/-(?:5h|weekly|daily|\d+[hd])$/i, "")
    if (!groups.has(name)) {
      const names = pool ? families.filter(e => pool.family(e.family, argon)).map(e => e.name).filter(n => !/,|\sand\s/i.test(n)) : []
      groups.set(name, {
        displayName: name,
        // the Argon group's own name is its model's
        ...(names.length && pool !== STATUS_POOLS[0] ? { description: `Models within this group: ${names.join(", ")}` } : {}),
        buckets: [],
      })
    }
    groups.get(name).buckets.push({
      bucketId: id,
      remainingFraction: field(value, "remainingFraction", "remaining_fraction"),
      resetTime: field(value, "resetTime", "reset_time"),
      ...(value.disabled === true ? { disabled: true } : {}),
    })
  }
  return parseUsageReport({ status: "SUCCESS", command: { name: "usage", data: { groups: [...groups.values()] } } })
}

// served is the quota of an account print mode refused at the eligibility
// check while agy serves it (above), or null: the refusal then stands.
async function servedQuota(agy, folder, options, acp = {}) {
  if (!terminalSpawn()) return null
  const agyDir = path.join(folder?.gateway ? folder.dir : path.join(currentHome() || os.homedir(), ".gemini"), "antigravity-cli")
  const onSession = acp.onSession ?? (() => {})
  const tier = await acpTier(agy, folder?.gateway ? ["--gemini-dir", folder.dir] : [], { ...options, ...acp, onSession: (id) => onSession(id, agyDir) })
  if (!tier) return null
  const quota = await statusLineQuota(agy, folder?.gateway ? ["--gemini_dir", folder.dir] : [], options)
  if (!quota) return null
  try { return parseStatusLineQuota(quota) } catch { return null }
}

async function withUsageWorkspace({
  env = process.env,
  timeoutMs = env.AGY_BRIDGE_USAGE_TIMEOUT_MS,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  signal,
  tempRoot = os.tmpdir(),
  folder = null,
}, fn) {
  const limit = timeout(timeoutMs)
  const deadline = Date.now() + limit
  const directory = await fs.mkdtemp(path.join(tempRoot, "agy-usage-"))
  let pendingTreeKill = null
  try {
    await fs.chmod(directory, 0o700)
    // agy's default agent, as every session the plugin opens
    // (default-agent.mjs): /usage is agy's own command, and should a model
    // ever see it, no tool of agy's runs
    const hookEnv = await writeDefaultAgentFiles(directory, {
      instructions: USAGE_INSTRUCTIONS,
      allowed: [],
      geminiDir: folder?.gateway ? folder.dir : path.join(currentHome() || os.homedir(), ".gemini"),
    })
    if (process.platform === "win32") {
      await fs.writeFile(path.join(directory, "open.cmd"), "@exit /b 1\r\n")
    } else {
      for (const name of ["open", "xdg-open"]) {
        await fs.writeFile(path.join(directory, name), "#!/bin/sh\nexit 1\n", { mode: 0o700 })
      }
    }
    const baseEnv = { ...env }
    const inheritedPath = env.PATH || baseEnv.Path || (process.platform === "win32" ? "" : "/usr/bin:/bin")
    for (const key of Object.keys(baseEnv)) {
      if (/^path$/i.test(key) && key !== "PATH") delete baseEnv[key]
    }
    const childEnv = agyChildEnv(baseEnv, {
      ...hookEnv,
      TEMP: directory,
      TMP: directory,
      TMPDIR: directory,
      PATH: directory + path.delimiter + inheritedPath,
      BROWSER: path.join(directory, process.platform === "win32" ? "open.cmd" : "open"),
    })
    const options = { cwd: directory, env: childEnv, deadline, signal, maxOutputBytes, onTreeKill: p => { pendingTreeKill = p } }
    return await fn({ options, limit, deadline })
  } finally {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.rm(directory, { recursive: true, force: true })
        break
      } catch (error) {
        if (attempt === 3 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error?.code)) break
        if (pendingTreeKill) {
          const waitKill = pendingTreeKill
          pendingTreeKill = null
          await Promise.race([waitKill, new Promise(resolve => setTimeout(resolve, 800))])
        }
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
  }
}

// --version needs no sign-in, so its hang is never read as one. It gets the
// whole deadline, and its answer is kept for the binary it came from: a 266 MB
// agy on a one-CPU Linux host takes 5 to 17 seconds just to say its version
// (plugins#1544), which left no time for the quota read. With requireUsageCmd,
// an agy without `agy usage` is neither accepted nor written to versionCache.
async function readVerifiedAgyVersion(agy, options, limit, { requireUsageCmd = false } = {}) {
  const binary = await binaryKey(agy)
  let version = binary && versionCache.get(binary)
  if (!version) {
    version = await run(agy, ["--version"], options).catch((error) => {
      // not kind "timeout": --version needs no sign-in, so its hang is
      // never agy waiting on one
      if (error?.kind === "timeout") throw new UsageError(`agy didn't say its version in ${limit / 1000}s (its first start after an update can take that long), so the quota wasn't read.`, { slow: true })
      throw error
    })
    if (version.code !== 0) throw Object.assign(commandFailure(version.stderr), { output: version.stderr + "\n" + version.stdout })
    const reported = version.stdout.trim()
    if (!/^\d+\.\d+\.\d+$/.test(reported)) throw new UsageError(`agy usage reports require a verified agy version ${MIN_AGY_VERSION} or later. Update the CLI.`)
    const tooOld = agyTooOld(reported)
    if (tooOld) throw new UsageError(tooOld)
    if (requireUsageCmd && !agyHasUsageSubcommand(reported)) return reported
    if (binary) versionCache.set(binary, { code: 0, stdout: version.stdout, stderr: "" })
  }
  return version.stdout.trim()
}

export async function fetchUsage(agy, {
  env = process.env,
  timeoutMs = env.AGY_BRIDGE_USAGE_TIMEOUT_MS,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  signal,
  tempRoot = os.tmpdir(),
  // the folder agy reads in place of ~/.gemini when the app's gateway is on
  // there: { gateway, dir } (index.mjs's usageGeminiDir)
  geminiDir = async () => ({ gateway: false, dir: null }),
  // takes out of the folder's summaries file what agy would resume
  // (index.mjs): /usage starts agy's backend, which reads that file too
  quietSummaries = async () => {},
  // a usage read alone: an eligibility refusal stands, and neither agy acp
  // nor agy's TUI (servedQuota) is started for it. magpie asks so for the
  // one reading it makes, when the user asks for it: agy's own /usage (the
  // `agy usage` subcommand on 1.5.22+, `agy -p /usage` before), and nothing
  // else (plugins#1824)
  printOnly = false,
  // magpie's own ten-minute auto-read: `agy usage` alone, and `{ notRead: true }`
  // without running any quota command whenever the chosen agy lacks `agy usage`,
  // its version is unknown, no agy is found, or the app's gateway is on
  usageCmdOnly = false,
  // what a turn's agy acp is run with (index.mjs): its flags, by agy
  // (async), and its client name
  acpArgs = async () => [],
  clientInfo,
  // the folder of agy's quota read alone for the folder agy would read
  // (index.mjs's usageOnlyDir from gateway-free.mjs), or null
  usageDir = () => null,
  // the read may renew agy's sign-in (its access token ends soon): it runs
  // on the folder agy keeps the sign-in in, so a renewed token lands there
  renewDue = false,
  // (sessionId, agyDir) of the session agy acp opens to name the tier
  // (servedQuota), so the plugin removes it in time (index.mjs noteSession)
  onSession = () => {},
} = {}) {
  if (!agy) {
    if (usageCmdOnly) return { notRead: true }
    throw new UsageError(NO_AGY)
  }
  const folder = await geminiDir(agy, ...(usageCmdOnly ? [{ usageCmdOnly: true }] : []))
  if (usageCmdOnly && folder?.gateway) return { notRead: true }
  if (folder?.gateway && !folder.dir) throw new UsageError(GATEWAY_NO_FOLDER)
  await quietSummaries(folder?.quiet)
  // a hidden flag of agy's top level (agy 1.5.18), --gemini-dir's own on acp
  const folderArgs = folder?.gateway ? ["--gemini_dir", folder.dir] : []
  return withUsageWorkspace({ env, timeoutMs, maxOutputBytes, signal, tempRoot, folder }, async ({ options, limit, deadline }) => {
    let reportedVersion
    try {
      reportedVersion = await readVerifiedAgyVersion(agy, options, limit, { requireUsageCmd: usageCmdOnly })
    } catch (error) {
      if (usageCmdOnly) return { notRead: true }
      throw error
    }
    if (usageCmdOnly && !agyHasUsageSubcommand(reportedVersion)) return { notRead: true }
    // Only agy asks Google for the quota: its own /usage, so every request
    // Google sees is one agy makes itself. agy -p /usage makes about twelve
    // Code Assist calls in six rounds, one after another (loadCodeAssist
    // four times, fetchUserInfo, fetchAvailableModels, fetchAdminControls,
    // listExperiments…, recorded from agy 1.5.12 on 2026-11-20), before
    // the quota: 5 to 10 seconds on a quick network, 20 or more behind a
    // slow proxy (2 to 3 seconds a call, plugins#1255), or on agy's first
    // start. It gets the whole deadline.
    // agy 1.5.22 added `agy usage`, which asks the same question without
    // entering print mode (and does not accept --print-timeout, nor
    // --gemini_dir after it). --gemini_dir before it, as agy's top-level
    // flag, is taken (agy 1.5.22 and 1.5.23 parse it, plugins#1935; 1.5.24
    // reads the quota with it, 2026-12-05).
    // On agy with `agy usage`, the quota is read on a folder of its own
    // (usageOnlyDir in gateway-free.mjs): the sign-in and settings of the
    // folder agy would read, and none of the conversations its backend
    // otherwise goes through on every start. A read that may renew the
    // sign-in (renewDue), or with no such folder, reads where agy would:
    // the user's folder, or the gateway-free one by -p /usage.
    const source = folder?.gateway ? folder.dir : path.join(currentHome() || os.homedir(), ".gemini")
    let own = null
    if (!renewDue && agyHasUsageSubcommand(reportedVersion)) {
      try { own = await usageDir(source) } catch {}
    }
    const usageArgs = (dirArgs) => [...dirArgs, "usage", "--output-format", "json"]
    const printArgs = (dirArgs) => [...dirArgs, "-p", "/usage", "--output-format", "json", "--print-timeout", `${Math.max(1, Math.ceil((deadline - Date.now()) / 1000))}s`]
    const argsFor = (dirArgs, alone) => (usageCmdOnly || (alone && agyHasUsageSubcommand(reportedVersion))) ? usageArgs(dirArgs) : printArgs(dirArgs)
    const readUsage = (args) => run(agy, args, options).catch((error) => {
      if (error?.kind !== "timeout") throw error
      throw new UsageError(`agy's own usage read didn't finish in ${limit / 1000}s. agy asks Google about twelve times, one after another, before it has the quota, which takes longer behind a slow network or proxy. If this stays, check agy's network or proxy.`, { kind: "timeout", output: error.output, unstarted: error.unstarted })
    })
    const noFolderFlag = (result) => result.code !== 0 && NO_GEMINI_DIR_FLAG.test(result.stderr + "\n" + result.stdout)
    const answered = (result) => {
      let report
      try { report = JSON.parse(result.stdout) } catch {}
      return { report, ok: result.code === 0 && (report?.status === "SUCCESS" || !report?.status && !!result.stdout.trim()) }
    }
    let result = own ? await readUsage(argsFor(["--gemini_dir", own], true)) : null
    // anything but a quota from that folder (an agy that doesn't take the
    // flag, a sign-in agy finds only in its own folder) is read again where
    // agy would read it, as before: a sign-in is never called ended, nor
    // an error shown, for the folder alone. A read out of time isn't run
    // twice.
    if (!result || !answered(result).ok) result = await readUsage(argsFor(folderArgs, !folderArgs.length))
    if (folderArgs.length && noFolderFlag(result)) throw new UsageError(GATEWAY_NO_FOLDER)
    const { report } = answered(result)
    if (result.code === 0 && report?.status === "SUCCESS") return parseUsageReport(report)
    if (result.code === 0 && !report?.status && result.stdout.trim()) return parseUsageReport(result.stdout)
    const said = report?.status && report.status !== "SUCCESS"
      ? text(report.error) || text(report.response)
      : result.stderr + "\n" + result.stdout
    const failure = commandFailure(said, result.stderr + "\n" + result.stdout)
    failure.output ||= result.stderr + "\n" + result.stdout
    if (failure.ineligible && !printOnly && !usageCmdOnly) {
      const served = await servedQuota(agy, folder, options, { acpArgs: await acpArgs(agy).catch(() => []), clientInfo, onSession })
      if (served) return served
    }
    throw failure
  })
}

// A read that failed isn't run again for this long, doubled for each
// failure in a row, up to BACKOFF_MOST: agy is a process of its own, and one
// that fails every few minutes all day helps nobody. One that ran out of
// time is asked again sooner, and never held past BACKOFF_SLOW_MOST: a slow
// minute on the network (or agy's first start after an update) said "timed
// out" for ten (flmaximwang on plugins#1522), a newly added account showed
// no quota for as long (Jayc1world on X), and a slow first start must not
// grow into hours.
const BACKOFF_FIRST_MS = 10 * 60 * 1000
const BACKOFF_SLOW_MS = 60 * 1000
const BACKOFF_SLOW_MOST_MS = BACKOFF_FIRST_MS
const BACKOFF_MOST_MS = 6 * 60 * 60 * 1000

// A renewal that didn't reach Google (plugins#2304) is asked again every ten
// minutes, not doubled into hours: the sign-in is fine once the network is,
// and agy may start a Google sign-in when its renewal fails, so not sooner.
const RENEWAL_STALLED_HOLD_MS = BACKOFF_FIRST_MS
export const RENEWAL_STALLED = "agy couldn't renew its Google sign-in: the renewal didn't reach Google " +
  "(a network, proxy or DNS failure, or a slow keyring). Google didn't refuse the sign-in, so it is kept; " +
  "if this stays, check agy's network or proxy."

function backoff(n, slow = false) {
  return Math.min((slow ? BACKOFF_SLOW_MS : BACKOFF_FIRST_MS) * 2 ** Math.max(0, Math.min(n, 20) - 1), slow ? BACKOFF_SLOW_MOST_MS : BACKOFF_MOST_MS)
}

// when a held failure is tried again, in the words its error ends with
export function retryIn(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return minutes === 1 ? "a minute" : `${minutes} minutes`
  const hours = Math.round(minutes / 6) / 10
  return hours === 1 ? "an hour" : `${hours} hours`
}

function heldError(held, at) {
  return `${held.error} magpie asks agy again in ${retryIn(held.until - at)}.`
}

// what usage says while no agy is found: never held (createUsageReader),
// and in noAgy's words, so it says how magpie gets one
export const NO_AGY = "agy CLI not found. Sign in to this account again in magpie to have it installed, or install Antigravity CLI yourself."

const NEEDS_SIGN_IN = "Sign in again from this account's Sign in in magpie, or run `agy` in a terminal; magpie doesn't run agy for usage until then."

// what usage says while agy's access token is due to be renewed (below)
export const DUE_FOR_RENEWAL = "agy's sign-in is due to be renewed. Refresh this account's usage in magpie to have agy renew it and read the quota (`magpie quota refresh agy-cli` does too; magpie v0.1.5492 or later); a chat on this account renews it as well. " +
  "magpie doesn't renew it in a read it makes by itself: a renewal that fails can open a Google sign-in in the browser. " +
  "The plugin's \"Renew sign-in for background reads\" switch lets those reads renew it too."

// USAGE_RENEW_OPTION is the plugin's switch (auth.options) that lets a read
// magpie makes by itself run agy, which renews an ended access token, as a
// read the user asked for does (plugins#1923). Off by default: a renewal
// that fails can open Google's sign-in in the browser with nobody there
// (plugins#1234).
export const USAGE_RENEW_OPTION = "renew_in_background"

// usageRenewEnabled is whether that switch is on: AGY_BRIDGE_USAGE_RENEW
// (1 or 0, and the like) over magpie's switch, over the plugin's own
// options (OpenCode's), else off.
export function usageRenewEnabled(env = process.env, { magpieOption, pluginOptions } = {}) {
  const raw = String(env?.AGY_BRIDGE_USAGE_RENEW ?? "").trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (typeof magpieOption === "boolean") return magpieOption
  if (typeof pluginOptions?.[USAGE_RENEW_OPTION] === "boolean") return pluginOptions[USAGE_RENEW_OPTION]
  if (typeof pluginOptions?.renewInBackground === "boolean") return pluginOptions.renewInBackground
  return false
}

// what usage says while agy is still reading, past what the caller waits
export const STILL_READING = "agy is still reading this account's quota (its own read takes longer here: a slow network or proxy, or agy's first start). " +
  "It shows on the next refresh."

// No completed-result cache: sequential refreshes must see account/allowance changes.
// What is kept is what keeps agy from being run when it can't answer:
// - agy's stored sign-in is read first (signin.mjs), and agy isn't run when
//   there is none, or it has ended with nothing to renew it: the read says
//   the sign-in has expired (signIn "expired"), which magpie shows on the
//   account, and nothing starts a Google sign-in in the background.
// - while its access token has ended (or ends within two minutes) with a
//   refresh token to renew it, agy isn't run either: agy renews the token
//   when it runs, and when that renewal fails, even for a moment (DNS at
//   startup, a slow keyring), agy starts its own Google sign-in, which on
//   Windows opens the browser past every shim (plugins#1234). agy's chats
//   renew it; a refresh after one reads the quota (DUE_FOR_RENEWAL):
//   nothing reads it by itself once a chat has renewed the token. A read
//   the user started (asked: a refresh they pressed or ran, which magpie
//   says) runs agy -p /usage all the same, and agy renews the token on its
//   own path first: the user is there if Google asks them to sign in, and
//   an account only watched for its quota (nothing chats through magpie)
//   is read again (plugins#1923). So does magpie's own read when the user
//   turned on USAGE_RENEW_OPTION (renew: an account only watched, which
//   nothing else ever renews). The plugin never renews it, nor asks
//   Google itself, and never sends a model request to have it renewed.
// - an explicit authentication rejection, or an ended token hanging silently
//   or with sign-in talk, blocks further background runs for that credential.
//   Diagnostic-only output isn't evidence of a browser sign-in.
// - any other failure isn't run again for backoff(n), and says when it is
//   (heldError). The hold is for one agy binary: an agy updated in place
//   (same path, another size or modification time; plugins#1761) is read
//   at once, and starts its count again. No agy found is not
//   held: finding it costs a few stat calls, and an agy installed since (a
//   sign-in installs it; tmr11235 on X saw it) is used on the next read,
//   not after hours of "not found" while its chats already run.
//
// Magpie waits 20 seconds for a usage call; agy's own read can take
// longer (fetchUsage). A call waits waitMs at most and then says agy is
// still reading (STILL_READING); the read goes on to its own deadline, and
// what it reads with nobody waiting is kept until the next call takes it:
// nothing reads usage in the background (0.1.186), so a refresh is the only
// reader, and "It shows on the next refresh" holds however long the user
// takes to refresh again (#1877). The next call:
// - within LATE_FRESH_MS takes it as its answer, without running agy again;
// - later reads again, and answers with the kept reading in place of
//   STILL_READING when agy is slow again: a reading of minutes or hours
//   ago, with its windows' reset times, says more than "still reading".
// It is let go when it can no longer be right, or isn't this account's:
// once one of its windows has reset (its use then says too much), and at
// LATE_KEPT_MS at most, the shortest window agy reports (5h), for a reading
// with no reset time; when the sign-in changes (another account, signed
// out or ended) or another agy is found; and when a read after it fails,
// which is then what the account shows (held as any other failure is).
const CALL_WAIT_MS = 17_000
const LATE_FRESH_MS = 3 * 60 * 1000
const LATE_KEPT_MS = 5 * 60 * 60 * 1000

// until when a reading taken at `at` can be kept (above)
function keptUntil(reply, at) {
  let until = at + LATE_KEPT_MS
  for (const w of reply?.windows ?? []) {
    const reset = Date.parse(w?.resetsAt ?? "")
    if (Number.isFinite(reset)) until = Math.min(until, reset)
  }
  return until
}

// One usage read runs at a time in this process, whichever account it is
// for: each reader shares its own read with every call that comes while it
// runs (pending, below), but each account has a reader of its own, and a
// refresh of the usage page asks every account at once. tmr11235 on X saw
// seven `agy usage` at once on a four-core server, each a 400 MB agy
// reading its account's conversations (index.mjs, SUMMARIES_FILE). A read
// waits for the one before it to end, and its deadline starts when it
// runs; a caller that stops waiting (waitMs) is answered by the next call,
// as for any slow read.
let usageTurn = Promise.resolve()
// agy renews an access token a few minutes before it ends; a usage read
// on the usage folder (usageOnlyDir) leaves well before that to the folder
// agy keeps the sign-in in.
export const USAGE_DIR_RENEW_MS = 15 * 60 * 1000

function oneAtATime(read) {
  const before = usageTurn
  const mine = (async () => { await before; return read() })()
  usageTurn = mine.then(() => {}, () => {})
  return mine
}

export function createUsageReader(resolveAgy, options = {}) {
  const { signIn = () => storedSignIn(), now = () => Date.now(), waitMs = CALL_WAIT_MS, onSettled = () => {}, ...fetchOptions } = options
  const pending = new Map()
  let held = null
  let late = null
  const expired = (why) => ({ windows: [], error: `${why}. ${NEEDS_SIGN_IN}`, signIn: "expired" })
  const notRead = () => ({ windows: [], notRead: true, signIn: "kept" })
  // Pre-check for magpie's ten-minute auto-read (usageCmdOnly): verifies that
  // an agy is found, the Antigravity app's gateway is off, and the chosen agy
  // supports `agy usage` (>= 1.5.22) BEFORE touching storedSignIn, held or
  // pending, so an older/missing/unrunnable agy has zero side effects (never
  // marks the account expired and never enters held backoff).
  const canAutoRead = async () => {
    const agy = resolveAgy()
    if (!agy) return false
    const geminiDir = fetchOptions.geminiDir ?? (async () => ({ gateway: false, dir: null }))
    let folder
    try { folder = await geminiDir(agy, { usageCmdOnly: true }) } catch { return false }
    if (folder?.gateway) return false
    const binary = await binaryKey(agy)
    const cached = binary && versionCache.get(binary)
    if (cached) return agyHasUsageSubcommand(cached.stdout.trim())
    const configured = timeout(fetchOptions.timeoutMs ?? fetchOptions.env?.AGY_BRIDGE_USAGE_TIMEOUT_MS)
    const probeTimeoutMs = waitMs >= 1000 ? Math.min(configured, waitMs) : configured
    try {
      const reported = await oneAtATime(() => withUsageWorkspace({ ...fetchOptions, timeoutMs: probeTimeoutMs, folder }, ({ options, limit }) =>
        readVerifiedAgyVersion(agy, options, limit, { requireUsageCmd: true }),
      ))
      return agyHasUsageSubcommand(reported)
    } catch {
      return false
    }
  }
  // what a finished read says, worked out once for whoever takes it.
  // A clean read is agy using this sign-in now, so it says "renewed"
  // every time, not only after this reader said "expired": a lapse magpie
  // marked before a restart, or before 0.1.245 for a renewal that never
  // reached Google, or from a request, is cleared by the next clean read
  // (plugins#2309). magpie keeps a request's 401 told after the read began
  // over it, and "renewed" on an account that isn't lapsed changes nothing.
  const settle = (outcome, { agy, binary, key, stored }) => {
    if (!outcome.error) {
      if (outcome.result?.notRead) return notRead()
      const result = { ...structuredClone(outcome.result), signIn: "renewed" }
      held = null
      late = null
      return result
    }
    const error = outcome.error
    const message = error instanceof UsageError ? error.message : "agy usage query failed. Check the CLI and temporary-directory permissions."
    if (error?.kind === "cancel") return { windows: [], error: message, signIn: "kept" }
    late = null
    const output = String(error.output ?? "")
    // agy said it needs a sign-in, or hung with an ended token on nothing
    // (a deadline spent before it started isn't that) or on sign-in talk
    const signInTalk = error?.kind === "auth" || error?.kind === "timeout" && !error.unstarted &&
      stored?.state === "present" && stored.expired && (!output.trim() || SIGN_IN_TALK.test(withoutDiagnostics(output)))
    // ...because its renewal of a sign-in it can renew never got Google's
    // answer (a 502 on the way, a keyring or proxy stall): Google didn't
    // refuse it, so it is kept and asked again later (plugins#2304)
    const stalled = signInTalk && !(stored?.state === "present" && !stored.canRenew) && renewalStalled(output)
    const auth = signInTalk && !stalled
    if (auth && stored?.state === "present") {
      noteDead(stored)
      return expired("agy's sign-in no longer works")
    }
    const n = held?.key === key && held.agy === agy && held.binary === binary ? held.n + 1 : 1
    const at = now()
    const until = at + (stalled ? RENEWAL_STALLED_HOLD_MS : backoff(n, !auth && (error?.kind === "timeout" || error?.slow === true)))
    held = { key, agy, binary, n, until, error: stalled ? RENEWAL_STALLED : message, auth }
    return { windows: [], error: heldError(held, at), signIn: auth ? "expired" : "kept" }
  }
  // printOnly: a usage read alone (fetchUsage); such a call never joins
  // or takes a read that could have gone on to agy acp or agy's TUI.
  // usageCmdOnly: magpie's own ten-minute auto-read (`agy usage` alone, else
  // notRead with no command run and no sign-in or backoff side effect).
  // asked: the user started this read (above); without it, as from a
  // magpie that doesn't say, the read is magpie's own. renew: the user
  // turned on USAGE_RENEW_OPTION, so magpie's own reads renew it too.
  const reader = async ({ printOnly = false, asked: userAsked = false, renew = false, usageCmdOnly = false } = {}) => {
    if (usageCmdOnly && !(await canAutoRead())) return notRead()
    const asked = Date.now()
    let stored
    try { stored = await signIn() } catch { stored = { state: "unknown" } }
    const why = cannotSignIn(stored)
    // signed out or ended: a reading kept from before isn't kept
    if (why || isDead(stored)) late = null
    // out of this process's reach, signing in again here mends nothing
    if (why && stored?.state === "unreachable") return { windows: [], error: `${why}.`, signIn: "expired" }
    if (why) return expired(why)
    if (isDead(stored)) return expired("agy's sign-in no longer works")
    const key = stored?.state === "present" ? stored.fp : "unknown"
    const agy = resolveAgy()
    // another sign-in or another agy, or past what it can be kept for
    if (late && (late.key !== key || late.agy !== agy || now() >= late.until)) late = null
    if (!agy) return usageCmdOnly ? notRead() : { windows: [], error: NO_AGY, signIn: "kept" }
    // a reading kept for a printOnly call is any read's; one a read that
    // could fall back made is no printOnly call's (it runs agy -p alone)
    const keptFor = () => late && late.key === key && late.agy === agy && (late.printOnly || !printOnly) && (!usageCmdOnly || late.usageCmdOnly) && now() < late.until ? late : null
    // read while nobody waited, minutes ago: this call's answer, once. It
    // was read before this call began, so it says nothing of the sign-in
    // since (a request's 401 in between stands)
    const kept = keptFor()
    if (kept && now() - kept.at < LATE_FRESH_MS) {
      late = null
      return { ...structuredClone(kept.reply), signIn: "kept" }
    }
    // a failure held for another agy (gone, another found since, or this
    // one updated in place) isn't this one's
    const binary = await binaryKey(agy)
    const at = now()
    if (held && held.key === key && held.agy === agy && held.binary === binary && at < held.until) {
      return { windows: [], error: heldError(held, at), signIn: held.auth ? "expired" : "kept" }
    }
    const reading = usageCmdOnly ? agy + "\0usage" : printOnly ? agy + "\0print" : agy
    let read = pending.get(reading)
    if (!read) {
      // an access token that has ended or ends within two minutes, with a
      // refresh token: agy isn't run (plugins#1234, above), unless the
      // user asked for this read, or turned the switch on (plugins#1923)
      if (userAsked !== true && renew !== true && stored?.state === "present" && stored.canRenew && stored.expiresAt > 0 && stored.expiresAt - now() < 2 * 60 * 1000) {
        return { windows: [], error: DUE_FOR_RENEWAL, signIn: "kept" }
      }
      const entry = { waiting: 0 }
      // a read agy may renew the sign-in in runs on the folder agy keeps it
      // in (fetchUsage's usageDir): an access token said to end within
      // USAGE_DIR_RENEW_MS, or one whose end isn't known
      const renewDue = stored?.state !== "present" || !(stored.expiresAt > 0) || stored.expiresAt - now() < USAGE_DIR_RENEW_MS
      entry.done = oneAtATime(() => fetchUsage(agy, { ...fetchOptions, printOnly, usageCmdOnly, renewDue })).then(result => ({ result }), error => ({ error })).then((outcome) => {
        if (pending.get(reading) === entry) pending.delete(reading)
        const reply = settle(outcome, { agy, binary, key, stored })
        // nobody waits for it any more: the next call takes it
        if (entry.waiting === 0 && !outcome.error && !reply.notRead) {
          const at = now()
          late = { key, agy, reply, printOnly, usageCmdOnly, at, until: keptUntil(reply, at) }
        }
        onSettled(reply)
        return reply
      })
      pending.set(reading, entry)
      read = entry
    }
    read.waiting++
    let timer
    const gaveUp = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, waitMs - (Date.now() - asked)), null) })
    const reply = await Promise.race([read.done, gaveUp])
    clearTimeout(timer)
    read.waiting--
    if (reply) return structuredClone(reply)
    // agy is slow again: what was read before, while it reads on
    const before = keptFor()
    if (before) return { ...structuredClone(before.reply), signIn: "kept" }
    return { windows: [], error: STILL_READING, signIn: "kept" }
  }
  reader.canAutoRead = canAutoRead
  return reader
}
