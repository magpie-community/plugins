// Localhost-only checks for the Colab inference tunnel. A public bind or a
// non-loopback URL is refused: Colab's terms are a poor fit for a long-lived
// public API, and Magpie should fail closed rather than expose the engine.

const V4 = /^127(?:\.(?:\d{1,3})){3}$/

export function loopbackHost(host) {
  const value = String(host ?? "").replace(/^\[|\]$/g, "").toLowerCase()
  if (!value) return false
  if (value === "localhost" || value === "::1") return true
  if (V4.test(value)) return true
  if (value.startsWith("::ffff:") && V4.test(value.slice(7))) return true
  return false
}

export function loopbackUrl(value, { what = "endpoint" } = {}) {
  let url
  try {
    url = new URL(String(value ?? "").trim())
  } catch {
    throw Object.assign(new Error(`The Colab ${what} is not a URL`), { status: 400, code: "bad_url" })
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw Object.assign(new Error(`The Colab ${what} must be http(s) on 127.0.0.1`), { status: 400, code: "bad_url" })
  }
  if (!loopbackHost(url.hostname)) {
    throw Object.assign(new Error(`The Colab ${what} must stay on 127.0.0.1 / localhost; refusing ${url.hostname}`), { status: 403, code: "not_loopback" })
  }
  if (url.port === "0") {
    throw Object.assign(new Error(`The Colab ${what} has no port`), { status: 400, code: "bad_url" })
  }
  return url
}

// OpenAI-compatible clients want a base that already ends at /v1.
export function openaiBase(value) {
  const url = loopbackUrl(value, { what: "base URL" })
  url.hash = ""
  url.search = ""
  let path = url.pathname.replace(/\/+$/, "")
  if (!path.endsWith("/v1")) path = `${path}/v1`
  url.pathname = path
  return url.toString().replace(/\/$/, "")
}

export function sameLoopbackOrigin(requestUrl, allowedBase) {
  const asked = new URL(requestUrl)
  const allowed = new URL(allowedBase)
  return asked.protocol === allowed.protocol && loopbackHost(asked.hostname) && asked.port === allowed.port
}
