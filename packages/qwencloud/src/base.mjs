// One place for the plan's host and the error shape the gateway answers with,
// so an endpoint or environment change is a single edit.
export const HOST = "https://token-plan.maas.qwencloudapi.com"
export const MAAS = `${HOST}/compatible-mode/v1`

export function errorType(status) {
  if (status === 401) return "authentication_error"
  if (status === 403) return "permission_error"
  if (status === 429) return "rate_limit_error"
  if (status < 500) return "invalid_request_error"
  return "upstream_error"
}

export const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

export const errorResponse = (status, message) =>
  jsonResponse({ error: { message, type: errorType(status) } }, status)

// only an http(s) address is fetched: a reply can't point the plugin at a file
// or something else it would happily read
export function isHttpUrl(value) {
  try {
    const u = new URL(String(value))
    return u.protocol === "http:" || u.protocol === "https:"
  } catch {
    return false
  }
}
