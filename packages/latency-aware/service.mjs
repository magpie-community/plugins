// The host part: a read-only page of what this routing decided lately,
// served on 127.0.0.1 for the settings page to open.
//
// Why a service at all. A plugin's page runs in a frame whose policy is
// connect-src 'none', and the reads a page may ask for (magpie.permissions:
// usage:summary, usage:day, providers:list) carry no routing decision. The
// gateway's own records — GET /v1/magpie/trace (which groups route with this
// plugin, and the order it weighed for the last 60 requests) and
// GET /v1/magpie/usage/requests (the day's ledger: the seat that answered,
// how long to the first token, the session) — are reachable over HTTP only,
// so the page can't read them and this part reads them for the page.
//
// What it is not. It parses no log, writes nothing and keeps no state but a
// few seconds' cache: each request reads magpie's records once, keeps the
// requests of the groups this routing serves, and renders them.

import { readFile } from "node:fs/promises"

import { decisions, groups, orders, page, routed, sessions, stats } from "./lib/decisions.mjs"

const DEFAULT_PORT = 3488
const CACHE_MS = 8000
const PAGE = 500
const MAX_PAGES = 40

// gateway is magpie's own address. The host is started with MAGPIE_ADDR
// (internal/plugin/host.go, hostAddr): the gateway's address on this
// computer, the port from Settings. An address listening on every
// interface is reached on loopback, as magpie's own hostAddr does.
function gateway() {
  const addr = String(process.env.MAGPIE_ADDR || "").trim()
  const host = addr.replace(/^(0\.0\.0\.0|\[::\])(:|$)/, "127.0.0.1$2")
  if (/^(\[[0-9a-f:.]+\]|[\w.-]+):\d+$/i.test(host)) return "http://" + host
  return "http://127.0.0.1:3425"
}

async function getJSON(path) {
  const res = await fetch(gateway() + path, { signal: AbortSignal.timeout(6000) })
  if (!res.ok) throw new Error(path.split("?")[0] + ": HTTP " + res.status)
  return await res.json()
}

// todayRows is the whole day's ledger, a page at a time. A busy day is a few
// thousand rows; the cap keeps a runaway one from being read forever.
async function todayRows() {
  const rows = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const out = await getJSON("/v1/magpie/usage/requests?period=today&limit=" + PAGE + "&offset=" + rows.length)
    const got = out.rows || []
    rows.push(...got)
    if (!got.length || rows.length >= Number(out.total || 0)) break
  }
  return rows
}

// refsOf is the refs an agent asks a group by, for a gateway whose trace is
// empty (a restart, no traffic yet): the settings folder's providers.json
// keeps each group and its routing. A found group is asked for as
// auto/<its first member's model>, a made one as group/<id>.
async function refsOf() {
  let file
  try {
    file = await readFile("providers.json", "utf8")
  } catch {
    return []
  }
  let store
  try {
    store = JSON.parse(file)
  } catch {
    return []
  }
  const out = []
  for (const g of (store && store.groups) || []) {
    if (!g || g.routing !== "latency-aware/pace" || !g.id) continue
    const refs = ["group/" + g.id]
    const first = String((g.members || [])[0] || "")
    const slash = first.indexOf("/")
    if (g.id.startsWith("auto-") && slash > 0) refs.unshift("auto/" + first.slice(slash + 1))
    out.push({ ref: refs[0], name: g.name || g.id, refs })
  }
  return out
}

let cache = { at: 0, value: null }

// collect is what the page shows, from the gateway's two records and the
// settings folder.
async function collect(options) {
  const trace = await getJSON("/v1/magpie/trace")
  // the trace knows only the last 60 requests, so a group that routed
  // earlier today isn't in it; providers.json keeps every group and its
  // routing, and the two together miss neither
  const served = groups(trace)
  const refs = served.map((g) => g.ref)
  for (const g of await refsOf()) {
    // a found group is asked for by auto/<model> and by group/<id> alike
    for (const ref of g.refs) if (!refs.includes(ref)) refs.push(ref)
    if (!served.some((s) => s.ref === g.ref)) served.push({ ref: g.ref, name: g.name })
  }
  const rows = routed(await todayRows(), refs)
  return {
    options,
    groups: served,
    sessions: sessions(rows),
    decisions: decisions(rows, orders(trace)),
    stats: stats(rows),
    read: rows.length,
  }
}

// langOf is the page's language: the one asked for, else the reader's
// browser, else English. Only zh and en, as the page itself speaks.
function langOf(url, accept) {
  const asked = url.searchParams.get("lang")
  if (asked) return asked.toLowerCase().startsWith("zh") ? "zh" : "en"
  return String(accept || "").toLowerCase().includes("zh") ? "zh" : "en"
}

let server = null

function start(options) {
  if (server) return server
  const port = Number(options?.port) > 0 ? Number(options.port) : DEFAULT_PORT
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      async fetch(req) {
        const url = new URL(req.url)
        const lang = langOf(url, req.headers.get("accept-language"))
        let body
        try {
          if (!cache.value || Date.now() - cache.at > CACHE_MS) {
            cache = { at: Date.now(), value: await collect(options) }
          }
          body = page({ ...cache.value, options, back: url.searchParams.get("back") || "" }, lang)
        } catch (err) {
          body = page({ options, error: err?.message || String(err), back: url.searchParams.get("back") || "" }, lang)
        }
        return new Response(body, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            // the page this serves is a frame of magpie's window: wails://
            // on macOS and Linux, http:// on Windows
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors * wails:",
            "referrer-policy": "no-referrer",
          },
        })
      },
    })
    console.log("[latency-aware] what it decided: http://127.0.0.1:" + server.port + "/")
  } catch (err) {
    console.error("[latency-aware] could not start:", err?.message || err)
  }
  return server
}

// magpie takes every exported function as a plugin; the v1 form exports the
// host part alone, so importing this file starts nothing.
export default {
  id: "magpie-latency-aware",
  server: async (input, options) => {
    start(options)
    return {}
  },
}
