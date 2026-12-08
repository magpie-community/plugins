import { expect, test } from "bun:test"
import { agyTailOf, refusalOfAgyFailure } from "../error-map.mjs"
import { isShape, Refusal } from "../refusal.mjs"

function mapped(text, context) {
  const refusal = refusalOfAgyFailure(text, context)
  expect(refusal).toBeInstanceOf(Refusal)
  expect(isShape(refusal)).toBe(false)
  return refusal
}

function check(text, status, kind, headers = {}, context) {
  const refusal = mapped(text, context)
  expect(refusal.status).toBe(status)
  expect(refusal.kind).toBe(kind)
  expect(refusal.headers).toEqual(headers)
  return refusal
}

test("401: UNAUTHENTICATED and an expired authentication map with the sign-in header", () => {
  for (const text of [
    "⚠ UNAUTHENTICATED (code 401): Request is missing required authentication credential. Expected OAuth 2 access token.",
    "⚠ Authentication expired. Please log back in.",
  ]) {
    check(text, 401, "authentication_error", { "X-Magpie-Sign-In": "expired" })
  }
})

test("403: a disabled account, an invalid license and any permission denial are permission errors", () => {
  check("⚠ PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.", 403, "permission_error", { "x-should-retry": "false" })
  check("Eligibility check failed: PERMISSION_DENIED (code 403): You do not have a valid license of this product. (#3501). Please log out (/logout) and log back in (/login).", 403, "permission_error", { "x-should-retry": "false" })
  check("⚠ PERMISSION_DENIED (code 403): something else", 403, "permission_error", { "x-should-retry": "false" })
})

test("403: Verification Required maps as a request refusal, with the link when agy gave one", () => {
  const bare = check("⚠ Verification Required", 403, "permission_error", { "x-should-retry": "false" })
  expect(bare.message).toContain("Verification Required")
  const linked = check("Please verify your account in your browser to continue:\nhttps://accounts.google.com/o/oauth2/auth?client_id=x", 403, "permission_error", { "x-should-retry": "false" })
  expect(linked.message).toContain("https://accounts.google.com/o/oauth2/auth?client_id=x")
})

test("429: credits and quota endings are rate limits without a shape header", () => {
  check("⚠ Your AI credits balance is too low to continue.", 429, "rate_limit_error")
  check("⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s.", 429, "rate_limit_error")
  check("⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 3h22m19s.", 429, "rate_limit_error")
  check("⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).", 429, "rate_limit_error")
})

test("429: a bare 429 is a rate limit unless the system prompt context says it was refused", () => {
  const detail = "Run: attempt 1 failed (transport error (ResourceExhausted, HTTP 429): code 429: resource has been exhausted), retrying in 4s"
  check(detail, 429, "rate_limit_error")
  check(detail, 400, "invalid_request_error", { "x-should-retry": "false" }, { systemPromptRefused: true })
})

test("503: no capacity and high traffic are overloaded errors", () => {
  check("⚠ UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server", 503, "overloaded_error")
  check("⚠ Our servers are experiencing high traffic right now, please try again in a minute.", 503, "overloaded_error")
  check("No capacity available for model gemini-4-hydrogen on the server", 503, "overloaded_error", {}, { useLogTail: true })
})

test("a model's answer ending in error words is not the tail", () => {
  for (const text of [
    "Here is a summary of last week.\nThe quota reached its limit.\nLet me know if you need more.",
    "A 503 is the HTTP status for an unavailable service.\nNothing failed here.",
    "I cannot sign in to websites, but I can explain the OAuth flow.",
    "The code 429 appears in the retry example in the manual.\nThat is all.",
  ]) {
    expect(refusalOfAgyFailure(text)).toBeNull()
  }
})

test("only agy's tail is read: an old user message is not the account's failure", () => {
  const history = [
    "User: please explain this error: ⚠ UNAUTHENTICATED (code 401)",
    "Assistant: that is an authentication error.",
    ...Array.from({ length: 20 }, (_, i) => `Assistant: ordinary line ${i + 1}`),
    "Assistant: here is the answer.",
  ].join("\n")
  expect(refusalOfAgyFailure(history)).toBeNull()
  expect(agyTailOf(history)).not.toContain("UNAUTHENTICATED")
})

test("a warning the user quoted, or one followed by a normal answer, is not the tail", () => {
  expect(refusalOfAgyFailure("User: ⚠ UNAUTHENTICATED (code 401)\nAssistant: that is an authentication error.\nAssistant: ask me more.")).toBeNull()
  expect(refusalOfAgyFailure("⚠ Individual quota reached. Resets in 1h.\nAssistant: the quota is back.\nAssistant: here is the answer.")).toBeNull()
  expect(refusalOfAgyFailure("User: what does ⚠ UNAUTHENTICATED (code 401) mean?\nAssistant: it means the token was rejected.")).toBeNull()
})

test("a warning block keeps its detail lines, even when agy adds an Error ID", () => {
  check("⚠ Individual quota reached. Resets in 1h.\nError ID: 1", 429, "rate_limit_error")
  check("⚠ PERMISSION_DENIED (code 403): This service has been disabled in this account\nfor violation of Terms of Service. Please submit an appeal to continue using this product.", 403, "permission_error", { "x-should-retry": "false" })
  check("⚠ RESOURCE_EXHAUSTED (code 429): Resource has been\nexhausted (e.g. check quota).", 429, "rate_limit_error")
  check("⚠ QUOTA_EXHAUSTED (code 429): Resets in\n1h.", 429, "rate_limit_error")
})

test("each agy source is read on its own, screen first, then transcript, then log", () => {
  check({ screen: "⚠ UNAUTHENTICATED (code 401)", transcriptTail: "Assistant: partial" }, 401, "authentication_error", { "X-Magpie-Sign-In": "expired" })
  check({ screen: "⚠ UNAUTHENTICATED (code 401)", logTail: "Run: attempt 1 failed (other)" }, 401, "authentication_error", { "X-Magpie-Sign-In": "expired" }, { useLogTail: true })
  check({ screen: "Assistant: all well.", transcriptTail: "⚠ UNAUTHENTICATED (code 401)" }, 401, "authentication_error", { "X-Magpie-Sign-In": "expired" })
})

test("the model's own words are not an account failure", () => {
  for (const text of [
    "Here is the code:\nRESOURCE_EXHAUSTED (code 429)",
    "When Google returns code 429: resource has been exhausted, retry later.",
    "This account is not eligible for the discount.",
  ]) {
    expect(refusalOfAgyFailure(text)).toBeNull()
  }
  // a model quoting a warning and then an indented code block is not agy's tail
  expect(refusalOfAgyFailure("User: explain\n⚠ UNAUTHENTICATED (code 401)\n  meaning: token expired\n  Please log back in.")).toBeNull()
})

test("tail markers are anchored at line start and take only their own suffix", () => {
  check("QUOTA_EXHAUSTED", 429, "rate_limit_error")
  check("QUOTA_EXHAUSTED (code 429): Resets in 1h.", 429, "rate_limit_error")
  check("MODEL_CAPACITY_EXHAUSTED (code 503)", 429, "rate_limit_error")
  check("UNAUTHENTICATED (code 401): Request is missing required authentication credential. Expected OAuth 2 access token.", 401, "authentication_error", { "X-Magpie-Sign-In": "expired" })
  check("Our servers are experiencing high traffic right now", 503, "overloaded_error")
  for (const text of [
    "status: QUOTA_EXHAUSTED",
    "The response said MODEL_CAPACITY_EXHAUSTED twice.",
    "The log said UNAUTHENTICATED (code 401) yesterday.",
    "A guide says our servers are experiencing high traffic right now.",
  ]) {
    expect(refusalOfAgyFailure(text)).toBeNull()
  }
})

test("a bare 429 is only agy's attempt, transport, or core line", () => {
  check("⚠ API error (attempt 1): code 429: resource has been exhausted", 429, "rate_limit_error")
  check("code 429: resource has been exhausted", 429, "rate_limit_error")
  check("code 429: resource has been exhausted", 400, "invalid_request_error", { "x-should-retry": "false" }, { systemPromptRefused: true })
  expect(refusalOfAgyFailure("The retry example says code 429: resource has been exhausted often.")).toBeNull()
})

test("a log tail is not read over a normal answer unless asked", () => {
  const screen = "Assistant: the file says HELLO."
  const log = "Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model x), retrying in 4s"
  expect(refusalOfAgyFailure({ screen, logTail: log })).toBeNull()
  check({ screen, logTail: log }, 503, "overloaded_error", {}, { useLogTail: true })
})

test("the separate agy tails can be read together", () => {
  const refusal = refusalOfAgyFailure({
    screen: "some lines",
    transcriptTail: "Assistant: partial",
    logTail: "Authentication expired. Please log back in.",
  }, { useLogTail: true })
  expect(refusal?.status).toBe(401)
})
