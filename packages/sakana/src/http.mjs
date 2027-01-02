export function fetchAuthenticated(url, init, fetchImpl) {
  return fetchImpl(url, { ...init, redirect: "error" })
}

export function isCloudflareChallenge(response, text) {
  if (response.status !== 403 && response.status !== 503) return false
  if (response.headers.get("cf-mitigated") === "challenge") return true
  const contentType = response.headers.get("content-type") || ""
  return /text\/html/i.test(contentType) &&
    /cloudflare|just a moment|attention required|cf-error|cf-browser-verification|cf-chl-/i.test(text)
}

export function challengeMessage(status) {
  return `Sakana returned a Cloudflare challenge (${status}). Request blocked; please try again later.`
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "")
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 6) {
      out = out.split(s).join("[REDACTED]")
    }
  }
  out = out.replace(/sakana-chat=[^;\s"']+/gi, "sakana-chat=[REDACTED]")
  out = out.replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
  return out
}
