import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { applyFix, defaultCodexHome, inspectConfig, resolveCodexHome, revertLatest } from "./lib/fix.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const packageFile = path.join(here, "package.json")

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

function ownPackage() {
  return readJson(packageFile, { name: "", magpie: { options: {} } })
}

function matches(spec) {
  const own = ownPackage()
  const raw = String(spec || "").trim()
  if (!raw) return false
  const clean = raw.replace(/^github:/, "").split("#")[0].replace(/\/+$/, "")
  const base = clean.split("/").filter(Boolean).pop() || ""
  const short = own.name.split("/").pop()
  const names = new Set([
    own.name,
    short,
    short.replace(/^(gateway|tools|page|middleware|agent|opencode)-/, ""),
    short.replace(/^magpie-/, ""),
  ])
  return raw.includes(own.name) || names.has(base)
}

function readOptions() {
  const env = process.env.MAGPIE_CODEX_FIX_OPTIONS
  if (env) {
    try {
      return JSON.parse(env)
    } catch {}
  }
  const defaults = ownPackage().magpie?.options || {}
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  for (const file of [path.join(process.cwd(), "plugins.json"), path.join(cfg, "magpie", "plugins.json")]) {
    const list = readJson(file)
    const entry = list?.plugins?.find((item) => matches(item?.spec))
    if (entry) return { ...defaults, ...(entry.options || {}) }
  }
  return defaults
}

function stateFile(codexHome) {
  return path.join(codexHome, ".magpie-codex-history-fix-state.json")
}

function writeState(codexHome, state) {
  try {
    fs.mkdirSync(codexHome, { recursive: true })
    fs.writeFileSync(stateFile(codexHome), JSON.stringify(state))
  } catch {}
}

async function run() {
  const options = readOptions()
  const codexHome = resolveCodexHome(options.codexHome || defaultCodexHome())
  const state = readJson(stateFile(codexHome), { lastRestoreOnce: false, suppressAuto: false })

  try {
    const restore = options.restoreOnce === true && state.lastRestoreOnce !== true
    if (restore) {
      const restored = revertLatest({ codexHome })
      state.lastRestoreOnce = true
      state.suppressAuto = true
      writeState(codexHome, state)
      console.log(`codex-history-fix: restored ${restored.restoredFrom}`)
      return
    }

    if (options.restoreOnce !== true && state.lastRestoreOnce === true) {
      state.lastRestoreOnce = false
      writeState(codexHome, state)
    }
    if (options.autoFix === false) {
      state.suppressAuto = false
      writeState(codexHome, state)
    }

    if (options.autoFix !== false && state.suppressAuto !== true) {
      const inspected = inspectConfig({ codexHome })
      if (inspected.applicable && inspected.needsFix) {
        const applied = applyFix({ codexHome })
        console.log(`codex-history-fix: applied ${applied.changes.length} change(s)`)
      }
    }
  } catch (error) {
    console.error(`codex-history-fix: ${error?.message || error}`)
  }
}

if (!process.env.MAGPIE_CODEX_FIX_NO_AUTORUN) await run()

// A gateway hooks module must export onRequest. This plugin never changes a
// model request; it only applies the Codex config action when the host loads.
export async function onRequest(body, ctx) {
  ctx?.report?.("skipped")
  return undefined
}
