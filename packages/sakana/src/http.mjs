import http from "node:http"
import https from "node:https"

export function hasProxyEnv(env = process.env) {
  return Boolean(
    env.HTTPS_PROXY ||
      env.https_proxy ||
      env.HTTP_PROXY ||
      env.http_proxy ||
      env.ALL_PROXY ||
      env.all_proxy,
  )
}

export function isCloudflareChallenge(status, contentType = "", bodySnippet = "") {
  if (status !== 403 && status !== 503) return false
  const ct = String(contentType || "").toLowerCase()
  const text = String(bodySnippet || "").toLowerCase()
  if (ct.includes("application/json")) return false
  return (
    ct.includes("text/html") &&
    (text.includes("cloudflare") ||
      text.includes("just a moment") ||
      text.includes("attention required") ||
      text.includes("cf-error") ||
      text.includes("cf-browser-verification"))
  )
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? "")
  for (const s of secrets) {
    if (typeof s === "string" && s.length >= 6) {
      out = out.split(s).join("[REDACTED]")
    }
  }
  out = out.replace(/sakana-chat=[0-9a-f-]{8,}/gi, "sakana-chat=[REDACTED]")
  out = out.replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
  return out
}

export function fetchViaNodeHttp(url, { method = "GET", headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const mod = parsed.protocol === "http:" ? http : https
    const reqHeaders = { ...headers }

    let payload = null
    if (body !== undefined && body !== null) {
      if (typeof body === "string" || Buffer.isBuffer(body)) {
        payload = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8")
      } else if (body instanceof Uint8Array) {
        payload = Buffer.from(body)
      } else {
        payload = Buffer.from(String(body), "utf8")
      }
      if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === "content-length")) {
        reqHeaders["Content-Length"] = String(payload.byteLength)
      }
    }

    const req = mod.request(
      parsed,
      {
        method,
        headers: reqHeaders,
      },
      (res) => {
        const resHeaders = new Headers()
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue
          if (Array.isArray(v)) {
            for (const item of v) resHeaders.append(k, item)
          } else {
            resHeaders.set(k, v)
          }
        }

        const stream = new ReadableStream({
          start(controller) {
            res.on("data", (chunk) => {
              try {
                controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
              } catch {
                // stream already closed
              }
            })
            res.on("end", () => {
              try {
                controller.close()
              } catch {
                // ignore
              }
            })
            res.on("error", (err) => {
              try {
                controller.error(err)
              } catch {
                // ignore
              }
            })
          },
          cancel() {
            res.destroy()
            req.destroy()
          },
        })

        resolve(
          new Response(stream, {
            status: res.statusCode || 502,
            statusText: res.statusMessage || "",
            headers: resHeaders,
          }),
        )
      },
    )

    const onAbort = () => {
      req.destroy(signal?.reason || new DOMException("The operation was aborted.", "AbortError"))
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        reject(signal.reason || new DOMException("The operation was aborted.", "AbortError"))
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }

    req.on("error", (err) => {
      if (signal) signal.removeEventListener("abort", onAbort)
      reject(err)
    })
    req.on("close", () => {
      if (signal) signal.removeEventListener("abort", onAbort)
    })

    if (payload) req.write(payload)
    req.end()
  })
}

export async function fetchWithCloudflareFallback(
  url,
  init = {},
  { fetchImpl = globalThis.fetch, nodeHttpImpl = fetchViaNodeHttp } = {},
) {
  const response = await fetchImpl(url, init)
  const canFallback = fetchImpl === globalThis.fetch && !hasProxyEnv()
  if (!canFallback || (response.status !== 403 && response.status !== 503)) {
    return response
  }

  const ct = response.headers.get("content-type") || ""
  if (ct.toLowerCase().includes("application/json")) {
    return response
  }

  const text = await response.text().catch(() => "")
  if (!isCloudflareChallenge(response.status, ct, text)) {
    return new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }

  return nodeHttpImpl(url, {
    method: init.method || "GET",
    headers: init.headers || {},
    body: init.body,
    signal: init.signal,
  })
}
