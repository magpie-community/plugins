// A copy of packages/agy-cli/usage.mjs from UsageError to parseUsageReport
// (each package is published alone): a change to one goes to the other.
// What agy's own `agy usage` report says, read as agy-cli reads it; the
// export line at the end is this copy's own.
import { catalogFamilies, familiesInGroup, isOrchestrator, listsModels } from "./model-ids.mjs"

// kind: "auth" (agy says it needs a sign-in), "timeout" (output: what agy
// had printed by then, never shown), "cancel", or none. slow: ran out of
// time where no sign-in is waited on (agy --version), asked again as soon
// as a timeout is.
class UsageError extends Error {
  constructor(message, { kind = "", output = "", slow = false } = {}) {
    super(message)
    this.kind = kind
    this.output = output
    this.slow = slow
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

function commandFailure(output) {
  if (/not (?:logged|signed) in(?:to)?\b|unauthenticated|authentication required|login required|please (?:log|sign) in|sign in again|\binvalid_grant\b/i.test(withoutDiagnostics(output))) {
    return new UsageError("agy usage needs authentication. Run `agy` in a terminal to sign in again.", { kind: "auth" })
  }
  if (LICENSE_REFUSAL.test(withoutDiagnostics(output))) return new UsageError(LICENSE_REFUSED)
  const eligibility = ELIGIBILITY.test(output)
  const network = NETWORK.test(output)
  if (network) return new UsageError(`agy usage ${eligibility ? "eligibility check " : ""}failed on a network request. Check network or proxy settings.`)
  if (eligibility) return Object.assign(new UsageError("agy reports that this account is not eligible for Antigravity."), { ineligible: true })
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

export { UsageError, commandFailure }
