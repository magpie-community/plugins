// agy-cli-relay: a local proxy between agy and a relay.
//
// agy's own internal calls (the conversation title generator and the
// sir_flash_lite safety pre-check) ask for gemini-3.1-flash-lite-preview with
// thinkingLevel MINIMAL. A Gemini API relay may not serve either: the model
// may not exist (404, retried) and MINIMAL may be refused (400; the lowest
// level a relay Gemini model accepts is low). AGY_RELAY_LITE_MODEL names the
// relay's nearest model; when set, those two calls are rewritten to it with
// AGY_RELAY_LITE_LEVEL (default low). The main conversation's model and level
// pass through untouched.
//
// agy is started with GOOGLE_GEMINI_BASE_URL pointing here, addressed by the
// relay's slug; the proxy forwards to the relay unchanged except for the
// calls named in REWRITES.

import http from "node:http"
import https from "node:https"
import { createHash } from "node:crypto"

// The model id agy asks for, and what is sent in its place, when
// AGY_RELAY_LITE_MODEL names a substitute (unset: no rewrite).
const liteModel = String(process.env.AGY_RELAY_LITE_MODEL || "").trim()
const liteLevel = String(process.env.AGY_RELAY_LITE_LEVEL || "").trim() || "low"
const REWRITES = new Map(
  liteModel ? [["gemini-3.1-flash-lite-preview", { model: liteModel, thinkingLevel: liteLevel }]] : [],
)

const HOP_BY_HOP = /^(?:connection|keep-alive|proxy-authenticate|proxy-authorization|te|trailer|transfer-encoding|upgrade)$/i
const MAX_BUFFERED_BODY = 64 * 1024 * 1024

// Relay slug -> its { key, base }, one map for the proxy's life.
const targets = new Map()
let listening = null

function slugOf(relay) {
  const slug = createHash("sha256").update(`${relay.base}\n${relay.key}`).digest("hex").slice(0, 12)
  targets.set(slug, relay)
  return slug
}

// relayProxyBase is the base URL an agy of this relay is started with: this
// proxy, addressed by the relay's slug, or the relay itself when the proxy
// couldn't listen. Called on every spawn; the relay is filed once.
export function relayProxyBase(relay) {
  return listening ? `http://127.0.0.1:${listening}/${slugOf(relay)}` : relay.base
}

function refuse(res, status, message) {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const body = JSON.stringify({ error: { code: status, message } })
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
  res.end(body)
}

// generationRewrite says what to change about a request path
// (/v1beta/models/<model>:<action>?query), null when it isn't one of
// REWRITES' generation calls.
function generationRewrite(pathAndQuery) {
  const match = /^(\/v1beta\/models\/)([^/:?]+)(:streamGenerateContent|:generateContent)(\?.*)?$/.exec(pathAndQuery)
  if (!match) return null
  const rule = REWRITES.get(match[2])
  if (!rule) return null
  return { prefix: match[1], model: rule.model, action: match[3], query: match[4] || "", level: rule.thinkingLevel }
}

// withLevel rewrites the body's thinkingConfig to level, keeping the rest
// (includeThoughts and anything else agy sent); a body that isn't JSON is
// sent unchanged.
function withLevel(body, level) {
  if (!level) return body
  let json
  try {
    json = JSON.parse(body.toString("utf8"))
  } catch {
    return body
  }
  if (!json || typeof json !== "object") return body
  const generation = json.generationConfig && typeof json.generationConfig === "object"
    ? json.generationConfig
    : (json.generationConfig = {})
  const thinking = generation.thinkingConfig && typeof generation.thinkingConfig === "object"
    ? { ...generation.thinkingConfig }
    : {}
  thinking.thinkingLevel = level
  delete thinking.thinkingBudget
  generation.thinkingConfig = thinking
  return Buffer.from(JSON.stringify(json), "utf8")
}

async function readBody(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > MAX_BUFFERED_BODY) throw new Error("request body too large")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function onRequest(req, res) {
  const match = /^\/([0-9a-f]{12})(\/.*)$/.exec(req.url || "")
  const relay = match ? targets.get(match[1]) : null
  if (!relay) {
    refuse(res, 404, "agy-cli-relay proxy: unknown relay")
    return
  }
  let rest = match[2]
  let body = null
  if (req.method === "POST") {
    const rewrite = generationRewrite(rest)
    if (rewrite) {
      try {
        body = await readBody(req)
      } catch (error) {
        refuse(res, 413, `agy-cli-relay proxy: ${error.message}`)
        return
      }
      body = withLevel(body, rewrite.level)
      rest = rewrite.prefix + rewrite.model + rewrite.action + rewrite.query
    }
  }
  const target = new URL(relay.base + rest)
  const headers = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.test(name) || /^host$/i.test(name)) continue
    headers[name] = value
  }
  if (body) headers["content-length"] = String(body.length)
  const transport = target.protocol === "https:" ? https : http
  const upstream = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || undefined,
    method: req.method,
    path: target.pathname + target.search,
    headers,
  }, (answer) => {
    const outHeaders = {}
    for (const [name, value] of Object.entries(answer.headers)) {
      if (!HOP_BY_HOP.test(name)) outHeaders[name] = value
    }
    res.writeHead(answer.statusCode || 502, outHeaders)
    answer.pipe(res)
    answer.on("error", () => res.destroy())
  })
  upstream.on("error", (error) => refuse(res, 502, `agy-cli-relay proxy: ${error.message}`))
  res.on("close", () => {
    if (!res.writableEnded) upstream.destroy()
  })
  if (body) upstream.end(body)
  else req.pipe(upstream)
}

// Start once, at import: childEnv needs the base URL synchronously. A
// failure only means the rewrite is off and agy talks to the relay itself.
try {
  const server = http.createServer((req, res) => {
    onRequest(req, res).catch((error) => refuse(res, 502, `agy-cli-relay proxy: ${error.message}`))
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  listening = server.address().port
  server.unref?.()
  if (process.env.AGY_RELAY_PROXY_LOG) {
    process.stderr.write(`agy-cli-relay proxy: 127.0.0.1:${listening}\n`)
  }
} catch {
  listening = null
}
