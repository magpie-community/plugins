// bridge.mjs — from the file magpie writes to UOS AI's model list.
//
// magpie's agent contract writes three keys into one JSON file:
//
//   {"model": "deepseek/deepseek-flash",
//    "base_url": "http://127.0.0.1:3425/v1",
//    "api_key": "…", "source": "magpie"}
//
// and takes them out again on Disconnect. Nothing tells UOS AI about it, so
// this watcher is what closes the gap: it runs in magpie's plugin host (a Bun
// process that is up whenever magpie is), sees the file change, and writes
// UOS AI's SQLite model list to match.
//
// The file is the truth for "is UOS AI connected to magpie, and where is the
// gateway". Everything else — which models, their names and sizes — is read
// from the gateway's own catalogue, so a model added in magpie shows up
// without touching this plugin.
//
// Deleting a model in UOS AI removes its rows. The watcher writes only when
// the file changes and, once, when the plugin host starts; there is no
// periodic resync. A deletion therefore stays deleted until magpie next
// writes the file (a model picked in the row, a Disconnect, a reconnect) or
// magpie restarts, which is the same lifetime any other agent's config has.

import { existsSync, readFileSync, mkdirSync, watch, writeFileSync, statSync } from "node:fs"
import path from "node:path"
import { homedir } from "node:os"
import { apply, revert, inspect, planRows, uosAiDbPath } from "./uosai.mjs"
import { fetchCatalog, hello } from "./gateway.mjs"

/**
 * The file magpie writes, as uos-ai.agent.js names it (with `~` expanded
 * under the home directory). XDG_DATA_HOME is deliberately not consulted:
 * the agent module cannot read the environment, so a home-based path is the
 * one both sides agree on. UOS AI's own database path (uosAiDbPath) still
 * follows the data home, as UOS AI does.
 */
export function bridgePath(_env = process.env, home = homedir()) {
  return path.join(home, ".local", "share", "deepin", "uos-ai-assistant", "external-models", "magpie-bridge.json")
}

/**
 * What the bridge file says now.
 *
 * `connected` is what magpie means by a wired agent: the model key and the
 * gateway keys are both there. A file magpie has just disconnected keeps the
 * user's own keys, so its mere existence says nothing.
 */
export function readBridge(file) {
  if (!existsSync(file)) return { exists: false, connected: false, file }
  let body
  try {
    body = JSON.parse(readFileSync(file, "utf8"))
  } catch (e) {
    return { exists: true, connected: false, file, error: String(e?.message ?? e) }
  }
  const baseURL = String(body?.base_url ?? "").trim().replace(/\/+$/, "")
  const model = String(body?.model ?? "").trim()
  return {
    exists: true,
    connected: Boolean(baseURL && model),
    baseURL,
    apiKey: String(body?.api_key ?? "").trim(),
    model,
    file,
  }
}

/**
 * Make UOS AI match the bridge file: write magpie's catalogue when the file
 * says connected, take our rows out when it doesn't. Answers what it did, or
 * throws with the reason it did nothing.
 */
export async function reconcile(bridge, opts = {}) {
  const dbFile = opts.dbFile ?? uosAiDbPath()
  if (!bridge.connected) {
    const seen = await inspect({ dbFile })
    if (!seen.ourProvider) return { action: "none", reason: "not connected" }
    await revert({ dbFile })
    return { action: "removed", count: 0 }
  }
  // Say it really is magpie before writing rows that point there: a stale
  // file from an uninstalled magpie should not leave a broken provider.
  await hello(bridge.baseURL)
  const models = await fetchCatalog(bridge.baseURL, { apiKey: bridge.apiKey || undefined })
  if (!models.length) throw new Error("magpie 现在没有可用模型")
  const rows = planRows(models)
  // The key magpie put in the file is the one it hands this agent, so UOS AI
  // calls the gateway with it rather than a made-up one.
  const { count, backup } = await apply(rows, { dbFile, host: bridge.baseURL, apiKey: bridge.apiKey || undefined })
  return { action: "wrote", count, backup, gateway: bridge.baseURL }
}

/**
 * The parts of the bridge file that decide whether UOS AI must be updated.
 * The API key is included: rotating it has to reach UOS AI even when the
 * gateway address, model and connected state are unchanged.
 */
export function bridgeSignature(bridge) {
  return JSON.stringify([bridge.connected, bridge.baseURL, bridge.model, bridge.apiKey])
}

/**
 * Watch the bridge file and keep UOS AI in step. Runs for as long as the
 * plugin host does; watchers that fail are retried rather than left dead.
 */
export function startBridge(opts = {}) {
  const file = opts.file ?? bridgePath()
  const dir = path.dirname(file)
  // No UOS AI on this computer, nothing to keep in step: leave its folders
  // alone. magpie loads a plugin's modules when it starts, which is what a
  // reviewer's check does too, and a plugin that made folders under a home
  // with no UOS AI in it would be making them for nobody.
  const db = opts.dbFile ?? uosAiDbPath()
  if (!existsSync(db)) {
    log(`UOS AI isn't installed here (no ${db}); nothing to sync`)
    return { file, installed: false, stop() {} }
  }
  // magpie makes the file, not the folder: create the folder (and an empty
  // object, so a reader never finds half a file) before it tries.
  try {
    mkdirSync(dir, { recursive: true })
    if (!existsSync(file)) writeFileSync(file, "{}\n", { mode: 0o644 })
  } catch (e) {
    log(`couldn't prepare ${dir}: ${e?.message ?? e}`)
  }

  let last = ""
  let timer
  let busy = false
  // A change made while a reconcile is reading the gateway would otherwise
  // be swallowed by the busy check; remember it and run once more afterwards.
  let pending = ""
  let stopped = false
  // The bridge file can be right before magpie's gateway starts listening, or
  // the database can be locked for a moment. Retry a bounded number of times
  // rather than waiting for a file change that may never come; once the first
  // reconcile succeeds, no periodic sync runs, so a model deleted in UOS AI
  // stays deleted.
  const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 60_000, 60_000]
  let retryCount = 0
  let retryTimer
  function scheduleRetry() {
    if (stopped) return
    if (retryCount >= RETRY_DELAYS_MS.length) {
      log("reconcile failed again; giving up until the bridge file changes")
      return
    }
    const delay = RETRY_DELAYS_MS[retryCount++]
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => run("retry"), delay)
    if (retryTimer.unref) retryTimer.unref()
  }
  const run = async (why) => {
    if (stopped) return
    if (busy) {
      pending = why
      return
    }
    busy = true
    try {
      const bridge = readBridge(file)
      // The same file twice in a row is the watcher firing for its own
      // read, or a write that changed nothing: no reason to rewrite rows.
      const sig = bridgeSignature(bridge)
      if (sig === last) return
      last = sig
      const out = await reconcile(bridge, opts)
      if (out.action !== "none") {
        log(`${out.action} ${out.count} models (${why}); gateway ${out.gateway ?? "—"}`)
      }
      retryCount = 0
    } catch (e) {
      // A failure is not a reason to give up: retry for a while, and the next
      // file change always tries again.
      last = ""
      log(`reconcile failed (${why}): ${e?.message ?? e}`)
      scheduleRetry()
    } finally {
      busy = false
      if (pending && !stopped) {
        const next = pending
        pending = ""
        kick(next)
      }
    }
  }

  const kick = (why) => {
    if (stopped) return
    clearTimeout(timer)
    clearTimeout(retryTimer)
    retryCount = 0
    timer = setTimeout(() => run(why), 400)
    if (timer.unref) timer.unref()
  }

  let watcher = null
  let armTimer
  function armLater(ms) {
    if (stopped) return
    clearTimeout(armTimer)
    armTimer = setTimeout(() => {
      armTimer = null
      arm()
    }, ms)
    if (armTimer.unref) armTimer.unref()
  }
  function arm() {
    if (stopped) return
    clearTimeout(armTimer)
    armTimer = null
    try {
      watcher?.close()
    } catch {}
    try {
      watcher = watch(dir, { persistent: false }, (_event, name) => {
        if (!name || path.basename(String(name)) === path.basename(file)) kick("file changed")
      })
      watcher.on("error", () => {
        if (stopped) return
        log("watcher failed; retrying in 5s")
        armLater(5000)
      })
    } catch (e) {
      log(`couldn't watch ${dir}: ${e?.message ?? e}; retrying in 5s`)
      armLater(5000)
    }
  }
  // The folder may be replaced (an uninstall and reinstall of UOS AI, a
  // data move): a directory watch dies with it, so it is remade on a slow
  // clock as well.
  const rearm = setInterval(() => {
    try {
      if (!existsSync(dir)) return
      arm()
    } catch {}
  }, 60_000)
  if (rearm.unref) rearm.unref()

  arm()
  // Once now, so a magpie that restarts with the file already written ends
  // up matching it without waiting for a change.
  void run("startup")
  return {
    file,
    stop() {
      stopped = true
      clearTimeout(timer)
      clearTimeout(retryTimer)
      clearTimeout(armTimer)
      clearInterval(rearm)
      try {
        watcher?.close()
      } catch {}
    },
  }
}

function log(message) {
  // magpie shows a plugin's log in its Plugins page; stdout is that stream.
  try {
    process.stdout.write(`[uosai] ${message}\n`)
  } catch {}
}

// Kept for the tests: a quick look without starting anything.
export { inspect, uosAiDbPath, statSync }
