// Maps the words agy ends a turn with to a Refusal for the Messages route.
// Only agy's own tail is read: a model that writes "quota reached" in its
// answer, or a user's earlier message, is not an account failure.
import { Refusal } from "./refusal.mjs"
import { agyRefusal, verifyLinkIn, verifyRefused } from "./usage-report.mjs"

const TAIL_LINES = 12
const READY = "? for shortcuts"

const linesOf = (text) => String(text ?? "")
  .split(/\r?\n/)
  .map((line) => line.trimEnd())
  .filter((line) => line.trim())
const rule = (line) => /^\s*─{3,}/.test(line)
const status = (line) => line.includes(READY) || /^\s*(?:esc\b|Generating\b)/i.test(line)
const content = (line) => /^(?:User|Assistant|Tool|System):/.test(line)
const clean = (line) => line.replace(/^⚠\s*/, "")

function tailOf(text, lines = TAIL_LINES) {
  return linesOf(text)
    .filter((line) => !status(line))
    .slice(-lines)
    .join("\n")
}

// warningOf is the last warning agy drew, from it to the rule or status bar.
// Wrapped continuation lines stay. An indented line after the warning, or an
// ordinary User/Assistant line after it, is quoted text, not agy's ending.
function warningOf(text) {
  const lines = linesOf(text)
  let at = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("⚠")) {
      at = i
      break
    }
  }
  if (at < 0) return null
  const out = []
  for (let i = at; i < lines.length; i++) {
    const line = lines[i]
    if (i > at && (rule(line) || status(line))) break
    if (i > at && (/^[ \t]/.test(line) || content(line))) return { quoted: true, text: "" }
    out.push(line)
  }
  return { quoted: false, text: out.join("\n") }
}

// candidateOf gives the one part of a source to read: the last warning block,
// or the last line when there is none. A quoted warning leaves only its last
// line, so a code block under "⚠ …" cannot become the account's error.
function candidateOf(text) {
  const warn = warningOf(text)
  if (warn && !warn.quoted) return { warning: true, text: warn.text }
  const lines = linesOf(text).filter((line) => !status(line))
  if (!lines.length) return null
  // A verification link is drawn on the line after its sentence.
  if (lines.length > 1 && /^https?:\/\//i.test(lines.at(-1).trim())) return { warning: false, text: lines.slice(-2).join("\n") }
  return { warning: false, text: lines.at(-1) }
}

const AUTH = /^(?:⚠\s*)?(?:UNAUTHENTICATED\s*\(code 401\)(?::\s*(?:Request is missing required authentication credential|Request had invalid authentication credentials).*)?|Authentication expired\. Please log back in\.?|Request (?:is missing|had invalid) (?:required )?authentication credential(?:s)?\b.*|invalid_grant\b.*)$/i
const AUTH_WARN = /^(?:⚠\s*)?(?:UNAUTHENTICATED\s*\(code 401\)|Authentication expired)\b.*$/i
const DENIED = /^(?:⚠\s*)?PERMISSION_DENIED\s*\(code 403\).*$/i
const DISABLED = /^(?:⚠\s*)?(?:This service has been disabled in this account for violation of Terms of Service.*|You do not have a valid license of this product.*)$/i
const ELIGIBILITY = /^(?:⚠\s*)?Eligibility check failed\b.*$/i
const VERIFY = /^(?:⚠\s*)?(?:Verification Required\b.*|Please verify your account in your browser to continue.*|Verification required\. Please complete verification.*|verify your account to continue.*)$/i
const CREDITS = /^(?:⚠\s*)?(?:Your AI credits balance is too low to continue|AI credits (?:balance is )?too low)\b.*$/i
const QUOTA = /^(?:⚠\s*)?(?:Individual|Third-party) quota reached\b(?:\.\s*(?:Please (?:upgrade your subscription to increase your limits|switch to Gemini models or upgrade your subscription to increase your limits)\.)?\s*(?:Resets in [0-9hms]+\.?|Your quota will reset after [0-9hms]+\.?)?)?\s*$/i
const QUOTA_CODE = /^(?:⚠\s*)?(?:QUOTA_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED)(?:\s*\(code (?:429|503)\))?(?:\s*:\s*(?:.*?\b(?:Resets in|Your quota will reset after)\b[^.\n]*\.?|Resource has been exhausted(?: \(e\.g\. check quota\))?\.?|No capacity available for model\b.*))?\s*$/i
const QUOTA_CODE_WARN = /^(?:⚠\s*)?(?:QUOTA_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED)(?:\s*\(code (?:429|503)\))?(?:\s*:.*)?$/i
const RESOURCE = /^(?:⚠\s*)?RESOURCE_EXHAUSTED\s*\(code 429\)(?:\s*:.*)?$/i
const QUOTA_EXTRA = /^(?:⚠\s*)?(?:You have exhausted your capacity\b.*|Your quota will reset after [0-9hms]+\.?)\s*$/i
const BUSY = /^(?:⚠\s*)?(?:UNAVAILABLE\s*\(code 503\)(?::.*)?|Our servers are experiencing high traffic right now\b.*|No capacity available for model \S+(?: on the server)?\.?)\s*$/i
const ATTEMPT_429 = /^(?:⚠\s*)?API error \(attempt \d+\):\s*.*\bcode 429\b.*resource has been exhausted.*$/i
const CORE_429 = /^code 429:\s*resource has been exhausted\.?\s*$/i
const TRANSPORT_429 = /^Run: attempt \d+ failed \(transport error \([^)]*HTTP 429\):\s*.*\bcode 429\b.*resource has been exhausted.*\), retrying in \d+(?:\.\d+)?s\.?$/i
const TRANSPORT_503 = /^Run: attempt \d+ failed \(transport error \([^)]*HTTP 503\):\s*.*\bNo capacity available for model\b.*\), retrying in \d+(?:\.\d+)?s\.?$/i

const lastLine = (text, pattern) => linesOf(text).filter((line) => pattern.test(line)).at(-1) || ""

function classify(text, { warning, context }) {
  const lines = linesOf(text)

  const authLine = lastLine(text, AUTH) || (warning ? lastLine(text, AUTH_WARN) : "")
  if (authLine) {
    return new Refusal(401, "agy: the account's sign-in expired; sign in again" + (clean(authLine) ? ` (${clean(authLine)})` : ""), {
      kind: "authentication_error",
      headers: { "X-Magpie-Sign-In": "expired" },
    })
  }

  if (lines.some((line) => ELIGIBILITY.test(line) || DISABLED.test(line) || DENIED.test(line))) {
    const refused = agyRefusal(text)
    if (refused) {
      return new Refusal(403, refused, { kind: "permission_error", headers: { "x-should-retry": "false" } })
    }
  }

  const verifyLine = lastLine(text, VERIFY)
  if (verifyLine) {
    const message = verifyRefused(verifyLinkIn(text), { request: true })
    return new Refusal(403, message, { kind: "permission_error", headers: { "x-should-retry": "false" } })
  }

  const deniedLine = lastLine(text, DENIED)
  if (deniedLine) {
    return new Refusal(403, `agy: Antigravity refused this account: ${clean(deniedLine)}`, {
      kind: "permission_error",
      headers: { "x-should-retry": "false" },
    })
  }

  const creditsLine = lastLine(text, CREDITS)
  if (creditsLine) {
    return new Refusal(429, `agy: Antigravity AI credits balance is too low to continue${clean(creditsLine) ? `: ${clean(creditsLine)}` : ""}`, {
      kind: "rate_limit_error",
    })
  }

  const quotaLine = lastLine(text, QUOTA) || lastLine(text, QUOTA_CODE) || lastLine(text, QUOTA_EXTRA) ||
    (warning ? lastLine(text, QUOTA_CODE_WARN) : "")
  if (quotaLine) {
    return new Refusal(429, `agy: Antigravity quota or rate limit reached: ${clean(quotaLine)}`, { kind: "rate_limit_error" })
  }

  const resourceLine = lastLine(text, RESOURCE)
  if (resourceLine && (warning || resourceLine.startsWith("⚠") || /Resource has been exhausted/i.test(resourceLine))) {
    return new Refusal(429, `agy: Antigravity quota or rate limit reached: ${clean(resourceLine)}`, { kind: "rate_limit_error" })
  }

  const retryLine = lastLine(text, ATTEMPT_429) || lastLine(text, CORE_429) || lastLine(text, TRANSPORT_429)
  if (retryLine) {
    const systemPromptRefused = context.systemPromptRefused === true
    if (systemPromptRefused) {
      return new Refusal(400, `agy: Antigravity answered 429 to this system prompt: ${clean(retryLine)}`, {
        kind: "invalid_request_error",
        headers: { "x-should-retry": "false" },
      })
    }
    return new Refusal(429, `agy: Antigravity rate limit reached: ${clean(retryLine)}`, { kind: "rate_limit_error" })
  }

  const busyLine = lastLine(text, TRANSPORT_503) || lastLine(text, BUSY)
  if (busyLine) {
    return new Refusal(503, `agy: Antigravity has no capacity for this model now${clean(busyLine) ? `: ${clean(busyLine)}` : ""}`, {
      kind: "overloaded_error",
    })
  }

  return null
}

// agyTailOf is the last lines of each piece of agy's own output, for a
// caller that has screen, transcript and log separately.
export function agyTailOf(input) {
  if (typeof input === "string") return tailOf(input)
  if (!input || typeof input !== "object") return ""
  return [input.screen, input.transcriptTail, input.logTail]
    .filter((text) => typeof text === "string" && text)
    .map((text) => tailOf(text))
    .join("\n")
}

// refusalOfAgyFailure returns the Refusal for what agy ended the turn with,
// or null when the tail says nothing this map knows. Each of screen,
// transcriptTail and logTail is read on its own, never joined: screen's last
// warning wins, then transcriptTail, then logTail. A log is read only when
// asked (useLogTail/logOnly) or when screen and transcript say nothing, so a
// retry that succeeded cannot turn a normal answer into a failure.
export function refusalOfAgyFailure(screenOrText, context = {}) {
  const input = screenOrText && typeof screenOrText === "object" ? screenOrText : { screen: screenOrText }
  const screen = candidateOf(input.screen)
  const transcript = candidateOf(context.transcriptTail ?? input.transcriptTail)
  const log = candidateOf(context.logTail ?? input.logTail)
  const seen = [screen, transcript].filter(Boolean)
  const useLog = context.useLogTail === true || context.logOnly === true || !seen.length
  const candidates = [...seen, ...(useLog ? [log] : [])].filter(Boolean)
  for (const candidate of candidates) {
    const refusal = classify(candidate.text, { warning: candidate.warning, context })
    if (refusal) return refusal
  }
  return null
}
