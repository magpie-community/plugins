// agy-cli-relay: a local proxy between agy and a relay.
//
// agy's own internal calls (the conversation title generator and the
// sir_flash_lite safety pre-check) ask for gemini-3.1-flash-lite-preview with
// thinkingLevel MINIMAL. A Gemini API relay may not serve the model at all
// (404, retried), and MINIMAL may be refused even when it does (400; the
// lowest level a relay Gemini model accepts is low). The proxy reads the
// relay's model list once and remembers whether the lite model is in it:
// when it is, those two calls pass through exactly as agy sent them, model
// and level included; when it isn't, they are rewritten to the model and
// level AGY_RELAY_LITE_MODEL / AGY_RELAY_LITE_LEVEL name (default
// gemini-3.8-flash at low). The main conversation's model and level always
// pass through untouched.
//
// agy is started with GOOGLE_GEMINI_BASE_URL pointing here, addressed by the
// relay's slug; the proxy forwards to the relay unchanged except for the
// lite calls when the relay doesn't list the lite model.

import http from "node:http"
import https from "node:https"
import { createHash } from "node:crypto"

const LITE_MODEL = "gemini-3.1-flash-lite-preview"
// What the two lite calls are sent as when the relay doesn't list the lite
// model: gemini-3.8-flash at low by default (that model refuses MINIMAL; its
// lowest level is low), or what the environment names for a relay that
// spells its nearest model differently.
const liteModel = String(process.env.AGY_RELAY_LITE_MODEL || "").trim() || "gemini-3.8-flash"
const liteLevel = String(process.env.AGY_RELAY_LITE_LEVEL || "").trim() || "low"
const MODELS_TIMEOUT_MS = 5_000

const HOP_BY_HOP = /^(?:connection|keep-alive|proxy-authenticate|proxy-authorization|te|trailer|transfer-encoding|upgrade)$/i
const MAX_BUFFERED_BODY = 64 * 1024 * 1024

// Relay slug -> its { key, base }, one map for the proxy's life.
const targets = new Map()
// Relay slug -> whether its model list has LITE_MODEL (true/false), or the
// pending probe's promise while that is being read.
const liteSupport = new Map()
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
// (/v1beta/models/<model>:<action>?query), null when it isn't one of the
// lite generation calls.
function generationRewrite(pathAndQuery) {
  const match = /^(\/v1beta\/models\/)([^/:?]+)(:streamGenerateContent|:generateContent)(\?.*)?$/.exec(pathAndQuery)
  if (!match || match[2] !== LITE_MODEL) return null
  return { prefix: match[1], model: liteModel, action: match[3], query: match[4] || "", level: liteLevel }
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

// relayServesLite asks the relay's model list whether it has LITE_MODEL.
// Gemini paginates the list, so every page is read; a listing that fails or
// doesn't answer within MODELS_TIMEOUT_MS throws.
async function relayServesLite(relay) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), MODELS_TIMEOUT_MS)
  try {
    let pageToken = ""
    for (let page = 0; page < 20; page++) {
      const url = new URL(`${relay.base}/v1beta/models`)
      url.searchParams.set("pageSize", "1000")
      if (pageToken) url.searchParams.set("pageToken", pageToken)
      const res = await fetch(url, {
        headers: { accept: "application/json", "x-goog-api-key": relay.key },
        signal: ctl.signal,
      })
      if (!res.ok) throw new Error(`the model list answered HTTP ${res.status}`)
      const json = await res.json()
      const listed = (Array.isArray(json?.models) ? json.models : []).some((entry) => {
        const name = typeof entry?.name === "string" ? entry.name
          : typeof entry?.id === "string" ? entry.id : ""
        return name.replace(/^models\//, "") === LITE_MODEL
      })
      if (listed) return true
      pageToken = typeof json?.nextPageToken === "string" ? json.nextPageToken : ""
      if (!pageToken) return false
    }
    return false
  } finally {
    clearTimeout(timer)
  }
}

// liteServed is relayServesLite with the answer remembered for the proxy's
// life. A listing that can't be read counts as "not served" (the configured
// rewrite is then used) and is remembered too: the lite calls happen in
// every conversation, and each probe that failed would delay the next one by
// MODELS_TIMEOUT_MS.
function liteServed(slug, relay) {
  const known = liteSupport.get(slug)
  if (known === true || known === false) return Promise.resolve(known)
  if (known) return known
  const probe = relayServesLite(relay).catch(() => false).then((served) => {
    liteSupport.set(slug, served)
    return served
  })
  liteSupport.set(slug, probe)
  return probe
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
      // A relay that lists the lite model gets the call exactly as agy sent
      // it, model and level included; one that doesn't gets the rewrite.
      if (!(await liteServed(match[1], relay))) {
        body = withLevel(body, rewrite.level)
        rest = rewrite.prefix + rewrite.model + rewrite.action + rewrite.query
      }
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
