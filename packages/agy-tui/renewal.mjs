// A sign-in ends only when agy or Google refuses it (plugins#2304, #2305).
// renewalStalled and its patterns are a copy of packages/agy-cli/signin.mjs's,
// and RENEWAL_STALLED of packages/agy-cli/usage.mjs's (each package is
// published alone): a change to one goes to the other. cannotRenew and
// stalledRenewal are this copy's own.
import fs from "node:fs"
import path from "node:path"

// renewalStalled is whether agy's output, its diagnostic log lines
// included, says agy's renewal of its stored sign-in never got Google's
// answer: a line about the renewal (its token refresh, keyringAuth, the
// token endpoint) that names a failure on the way (a 5xx from a proxy or
// gateway, a timeout, DNS, a refused or reset connection), and nothing in
// it that is Google's own refusal of the sign-in (invalid_grant, a revoked
// token). agy then says it needs a sign-in, or waits on one, while the
// refresh token still holds (TODD257, plugins#2304):
//   token refresh failed: Post "https://oauth2.googleapis.com/token": Bad Gateway
//   keyringAuth: timed out after 10s, skipping keyring auth
const GLOG_PREFIX = /^\s*[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+[^\]]+\]\s*/
const RENEWING = /\btoken refresh|\brefresh(?:ing)? (?:the )?(?:access |oauth )?token|keyringAuth|\bsaved token\b|oauth2\.googleapis\.com|\btoken source\b/i
const IN_TRANSIT = /\bbad gateway\b|\bservice unavailable\b|\bgateway time-?out\b|\binternal server error\b|\b50[0-4]\b|\btimed out\b|\btimeout\b|\bdeadline exceeded\b|\bno such host\b|\bconnection (?:refused|reset)\b|\bnetwork is unreachable\b|\bEOF\b|\bproxyconnect\b|\btls handshake\b|\bskipping keyring auth\b/i
const GOOGLE_ENDED = /\binvalid_grant\b|\b(?:invalid|unauthorized)_client\b|\brevoked\b/i

export function renewalStalled(output) {
  const text = String(output ?? "")
  if (!text || GOOGLE_ENDED.test(text)) return false
  return text.split(/\r?\n/).some((raw) => {
    const line = raw.replace(GLOG_PREFIX, "")
    return RENEWING.test(line) && IN_TRANSIT.test(line)
  })
}

export const RENEWAL_STALLED = "agy couldn't renew its Google sign-in: the renewal didn't reach Google " +
  "(a network, proxy or DNS failure, or a slow keyring). Google didn't refuse the sign-in, so it is kept; " +
  "if this stays, check agy's network or proxy."

// cannotRenew is whether the account's stored sign-in is known to have
// nothing to renew it with: agy's token file, read, with no refresh token.
// A file that can't be read or isn't agy's shape says nothing (agy-cli's
// parseStored "unknown").
export function cannotRenew(home) {
  let stored
  try { stored = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8")) } catch { return false }
  const token = stored?.token
  if (!token || typeof token !== "object") return false
  return !(typeof token.refresh_token === "string" && token.refresh_token !== "")
}

// stalledRenewal is whether agy's output says its renewal of the
// account's sign-in never got Google's answer, for a sign-in that isn't
// known to have nothing to renew it with (agy-cli's stalledRenewal).
// `also` is more of agy's output from the same read (an earlier run of
// it): Google's refusal there ends the sign-in too.
export function stalledRenewal(output, home, also = "") {
  return renewalStalled(output) && !GOOGLE_ENDED.test(String(also ?? "")) && !(home && cannotRenew(home))
}
