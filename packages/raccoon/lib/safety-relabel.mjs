/**
 * Raccoon safety-refusal error relabel.
 *
 * SenseNova (which serves Raccoon) answers a content-policy refusal with HTTP
 * 400 `invalid_request_error` and one of:
 *   - raccoon's `code: 100041` with "Inappropriate input/output rejected for
 *     security reasons" (yetone/magpie#7050)
 *   - the plain sentence with `code: null` (the token-plan channel's form,
 *     measured 32 times on this machine)
 *   - an InternLM-style `code: content_check_rejected` /
 *     `type: content_check_error` body (yetone/magpie#5221)
 * These carry `type: invalid_request_error`, which magpie's core reads as
 * `fail: other` — a request the vendor says is malformed — so a group does
 * not fail over and the agent is told the request itself was wrong. But a
 * safety refusal is about the CONTENT: another account or model may answer it
 * (that is how core treats Azure's content_filter and OpenAI's
 * content_policy_violation, internal/gateway/fallback.go policyRefusal).
 *
 * This wrapper rewrites the ERROR CLASSIFICATION ONLY: the status stays 400,
 * the vendor's message is kept (as `upstream_message` and inside the new
 * message), and the error `type`/`code` become `content_filter` — the shape
 * core's policyRefusal already understands. Nothing else changes; a 200, a
 * generic invalid 400, a 429 or any other response is returned untouched.
 *
 * This is a classification fix, not a content fix: the request is still
 * refused by the vendor.
 *
 * Evidence note: on this machine's routing logs the 33 recorded refusals all
 * came from the sensenova/token-plan channels; none came from raccoon. The
 * `code: 100041` shape is raccoon's own (magpie#7050), so this is the
 * defensive half of the same fix (plugins#2368 is the sensenova half), not
 * something measured on this machine's raccoon traffic.
 */

const SECURITY_TEXT = /Inappropriate input\/output rejected for security reasons/i
const RACCOON_CODE = /"code"\s*:\s*"100041"/
const CHECK_CODE = /"code"\s*:\s*"content_check_rejected"/
const CHECK_TYPE = /"type"\s*:\s*"content_check_error"/

export function isSafetyRefusalBody(status, bodyText) {
  if (status !== 400) return false
  if (!bodyText || typeof bodyText !== "string") return false
  return SECURITY_TEXT.test(bodyText) || RACCOON_CODE.test(bodyText) ||
    CHECK_CODE.test(bodyText) || CHECK_TYPE.test(bodyText)
}

/**
 * Return a relabelled 400 Response, or null when the response should pass
 * through as received. `vendorMessage` keeps the vendor's own words.
 */
export function relabelledResponse(res, bodyText) {
  let vendorMessage = ""
  try {
    const parsed = JSON.parse(bodyText)
    const msg = parsed?.error?.message ?? parsed?.message
    if (typeof msg === "string") vendorMessage = msg
  } catch {
    /* a non-JSON 400 body still carries the generic text */
  }
  const trimmed = vendorMessage.trim()
  const message = "the request was refused by the vendor's content filter" +
    (trimmed ? `; upstream said: ${trimmed}` : "")
  return new Response(JSON.stringify({
    error: {
      type: "content_filter",
      code: "content_filter",
      message,
      ...(trimmed ? { upstream_message: trimmed } : {}),
    },
  }), {
    status: 400,
    headers: { "content-type": "application/json" },
  })
}

/**
 * Build the reply-side wrapper. On a 400 whose body carries one of the
 * safety-refusal shapes, return a relabelled error; every other response is
 * returned as the very same object (streams untouched).
 *
 * `enabled` is on by default. Turning it off keeps every symbol and every
 * read (the body is still cloned and classified) and only skips the relabel,
 * which is what the revert-fix test switches to see the vendor's own
 * invalid_request_error class come back through this very function.
 */
export function safetyRelabelFetch(next, { enabled = true } = {}) {
  return async function raccoonSafetyFetch(input, init = {}) {
    const res = await next(input, init)
    if (res.status !== 400) return res
    let text = ""
    try {
      text = await res.clone().text()
    } catch {
      return res
    }
    if (!isSafetyRefusalBody(res.status, text)) return res
    if (!enabled) return res
    return relabelledResponse(res, text)
  }
}
