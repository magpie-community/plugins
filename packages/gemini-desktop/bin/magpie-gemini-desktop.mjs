#!/usr/bin/env node
import {
  connectFolder,
  dispatchAsync,
  dispatchSync,
  getPoolStatus,
  getStats,
  PKG_ROOT,
  runAutoHeal,
  runCacheCleaner,
  runDoctor,
} from "../lib/runtime.mjs"
import { runGuidedOnboarding } from "../lib/onboarding.mjs"
import { detectInstalledClients, wireClients } from "../lib/client-wire.mjs"
import { routeIntent } from "../lib/router.mjs"
import { DEFAULT_ROUTING_SWITCHES, loadRoutingConfig, updateRoutingConfig } from "../lib/routing-config.mjs"
import { buildGuidePayload, formatCliQuickstartBanner, showQuickstartPopup } from "../lib/quickstart.mjs"
import { runSmokeTest } from "../lib/smoke.mjs"
import { checkForUpdates, readLocalPluginVersion, runSelfUpgrade, saveInstallMeta } from "../lib/updater.mjs"
import { runStdioMcpServer } from "../lib/stdio-mcp.mjs"

const [, , cmd = "help", ...rest] = process.argv

function flag(name) {
  return rest.includes(name)
}
function flagVal(name, fallback = "") {
  const prefix = `${name}=`
  const eq = rest.find((a) => a.startsWith(prefix))
  if (eq) return eq.slice(prefix.length) || fallback
  const i = rest.indexOf(name)
  return i >= 0 && rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[i + 1] : fallback
}
function positionalText() {
  const out = []
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]
    if (a.startsWith("--")) {
      if (!a.includes("=") && ["--dir", "--clients", "--profile", "--days", "--timeout", "--enable", "--disable", "--transport", "--mode"].includes(a)) {
        i += 1
      }
      continue
    }
    out.push(a)
  }
  return out.join(" ").trim()
}

function usage() {
  console.log(`magpie-gemini-desktop v${readLocalPluginVersion()} — Official Gemini Desktop App tools (zero reverse proxy)

Usage:
  magpie-gemini-desktop install [--mode magpie|github]  Complete one-click setup, wire clients, smoke test & print 5 examples
  magpie-gemini-desktop guide [--popup] [--json]       Show overview + 5 everyday speech & /ga examples (optional native popup)
  magpie-gemini-desktop smoke [--fix] [--live] [--json]  Run end-to-end smoke test & auto-fix
  magpie-gemini-desktop upgrade [--check-only] [--dry-run]  Check GitHub updates or 1-click upgrade + re-wire + smoke test
  magpie-gemini-desktop check-update [--quiet]         Check remote GitHub VERSION silently
  magpie-gemini-desktop config [--enable k] [--disable k]   View/toggle 5 switches (image,music,video_gif,google_search,youtube)
  magpie-gemini-desktop wire [--dry-run] [--unwire] [--transport auto|http|stdio]
                                                       Detect AI clients & wire MCP (Magpie HTTP or standalone stdio) + rules + /ga
  magpie-gemini-desktop mcp                            Run zero-port stdio MCP server (for Claude Desktop / DSH / Claude Code / Codex / Cursor / Antigravity)
  magpie-gemini-desktop auto <text> [--dir <path>] [--async] [--dry-run]
                                                       Smart content-based router for any natural-language request
  magpie-gemini-desktop doctor [--compile]             Check environment & compile native macOS/Windows helper
  magpie-gemini-desktop setup [--dry-run] [--force] [--wire] [--guide]
                                                       Auto-launch macOS/Windows OS onboarding prompts (+ client wiring + 5 examples)
  magpie-gemini-desktop status | stats | heal | clean-cache | connect
`)
}

if (cmd === "help" || cmd === "-h" || cmd === "--help") {
  usage()
  process.exit(0)
}

if (cmd === "mcp") {
  await runStdioMcpServer({ directory: flagVal("--dir", process.cwd()) })
  process.exit(0)
}

if (cmd === "guide") {
  const doc = await runDoctor({ compile: false }).catch(() => null)
  const cfg = loadRoutingConfig()
  const clients = detectInstalledClients()
  const pop = flag("--popup") ? showQuickstartPopup({ triggeredBy: "cli_guide" }) : null
  const payload = buildGuidePayload({
    version: readLocalPluginVersion(),
    doctor: doc,
    switches: cfg.switches,
    clients,
  })
  if (flag("--json")) {
    console.log(JSON.stringify({ ...payload, ...(pop ? { popup: pop } : {}) }, null, 2))
  } else {
    console.log(
      formatCliQuickstartBanner({
        installMode: clients.magpie_installed ? "magpie" : "github",
        version: payload.version,
        wiredClients: clients.clients.filter((c) => c.fully_wired && !c.native_skip).map((c) => c.id),
        transport: clients.magpie_installed ? "Magpie HTTP MCP" : "Standalone Stdio MCP",
        smokeOk: doc ? doc.ok : null,
      })
    )
  }
  process.exit(0)
}

if (cmd === "install") {
  const mode = flagVal("--mode", detectInstalledClients().magpie_installed ? "magpie" : "github")
  saveInstallMeta({ repoDir: PKG_ROOT, installMode: mode })
  const doc = await runDoctor({ compile: true })
  const wireRes = wireClients({ dryRun: false, transport: mode === "github" ? "auto" : "auto" })
  const smokeRes = await runSmokeTest({ fix: true, live: flag("--live"), skipUpdateCheck: false })
  if (flag("--json")) {
    console.log(JSON.stringify({ ok: smokeRes.ok, doctor: doc, wire: wireRes, smoke: smokeRes }, null, 2))
  } else {
    console.log(JSON.stringify(smokeRes, null, 2))
    console.log(
      formatCliQuickstartBanner({
        installMode: mode,
        version: readLocalPluginVersion(),
        wiredClients: wireRes.wired_clients || [],
        transport: wireRes.transport === "http" ? "Magpie HTTP MCP" : "Standalone Stdio MCP",
        smokeOk: smokeRes.ok,
      })
    )
  }
  process.exit(smokeRes.ok ? 0 : 1)
}

if (cmd === "smoke") {
  const res = await runSmokeTest({
    dir: flagVal("--dir", ""),
    fix: flag("--fix") || !flag("--no-fix"),
    live: flag("--live"),
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}

if (cmd === "check-update") {
  const res = await checkForUpdates({ force: !flag("--cached") })
  if (!flag("--quiet")) {
    console.log(JSON.stringify(res, null, 2))
  }
  process.exit(0)
}

if (cmd === "upgrade") {
  if (flag("--check-only")) {
    const res = await checkForUpdates({ force: true })
    console.log(JSON.stringify(res, null, 2))
    process.exit(0)
  }
  const res = await runSelfUpgrade({
    dryRun: flag("--dry-run"),
    runDoctorFn: runDoctor,
    wireClientsFn: wireClients,
    runSmokeFn: (opts) => runSmokeTest({ ...opts, live: flag("--live") }),
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}

if (cmd === "config") {
  const enableRaw = flagVal("--enable", "")
  const disableRaw = flagVal("--disable", "")
  const patch = {}
  for (const k of enableRaw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (k === "all") {
      for (const dk of Object.keys(DEFAULT_ROUTING_SWITCHES)) patch[dk] = true
    } else if (k in DEFAULT_ROUTING_SWITCHES) {
      patch[k] = true
    } else {
      console.error(`Unknown switch key: ${k}. Valid: ${Object.keys(DEFAULT_ROUTING_SWITCHES).join(", ")}`)
      process.exit(2)
    }
  }
  for (const k of disableRaw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (k === "all") {
      for (const dk of Object.keys(DEFAULT_ROUTING_SWITCHES)) patch[dk] = false
    } else if (k in DEFAULT_ROUTING_SWITCHES) {
      patch[k] = false
    } else {
      console.error(`Unknown switch key: ${k}. Valid: ${Object.keys(DEFAULT_ROUTING_SWITCHES).join(", ")}`)
      process.exit(2)
    }
  }
  const out = Object.keys(patch).length ? updateRoutingConfig(patch) : { ok: true, ...loadRoutingConfig() }
  console.log(JSON.stringify(out, null, 2))
  process.exit(0)
}

if (cmd === "wire") {
  const clientsArg = flagVal("--clients", "")
  const res = wireClients({
    dryRun: flag("--dry-run"),
    unwire: flag("--unwire"),
    transport: flagVal("--transport", "auto"),
    clients: clientsArg ? clientsArg.split(",") : [],
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}

if (cmd === "detect-clients") {
  console.log(JSON.stringify(detectInstalledClients(), null, 2))
  process.exit(0)
}

if (cmd === "auto") {
  const text = positionalText()
  const targetDir = flagVal("--dir", process.cwd())
  const routing = routeIntent(text, {
    profile: flagVal("--profile", ""),
    asyncMode: flag("--async") ? true : flag("--sync") ? false : undefined,
  })
  if (flag("--dry-run")) {
    console.log(JSON.stringify({ ok: true, dry_run: true, dir: targetDir, routing, switches: loadRoutingConfig().switches }, null, 2))
    process.exit(0)
  }
  let result
  if (routing.action === "overview") {
    const [status, doctor] = await Promise.all([getPoolStatus(), runDoctor({ compile: false })])
    const clients = detectInstalledClients()
    result = {
      status,
      doctor,
      routing_switches: loadRoutingConfig().switches,
      clients,
      quickstart: buildGuidePayload({ version: readLocalPluginVersion(), doctor, clients }),
    }
  } else if (routing.action === "guide") {
    result = buildGuidePayload({ version: readLocalPluginVersion(), switches: loadRoutingConfig().switches, clients: detectInstalledClients() })
  } else if (routing.action === "smoke") {
    result = await runSmokeTest({ dir: targetDir, fix: true, live: Boolean(routing.live) })
  } else if (routing.action === "upgrade") {
    result = routing.check_only
      ? await checkForUpdates({ force: true })
      : await runSelfUpgrade({ runDoctorFn: runDoctor, wireClientsFn: wireClients, runSmokeFn: runSmokeTest })
  } else if (routing.action === "config_get") {
    result = loadRoutingConfig()
  } else if (routing.action === "config_set") {
    result = updateRoutingConfig(routing.patch || {})
  } else if (routing.action === "switch_disabled") {
    result = { ok: false, blocked_by_switch: true, capability: routing.capability, switches: loadRoutingConfig().switches }
  } else if (routing.action === "status") {
    result = await getPoolStatus()
  } else if (routing.action === "stats") {
    result = await getStats(7)
  } else if (routing.action === "doctor") {
    result = await runDoctor({ compile: true })
  } else if (routing.action === "heal") {
    result = await runAutoHeal({ dir: targetDir, forceCache: true, unpause: true })
  } else if (routing.action === "setup") {
    result = await runGuidedOnboarding({ dryRun: false, force: false, wireLocalClients: true, showGuide: true, triggeredBy: "cli_auto" })
  } else if (routing.action === "wire") {
    result = wireClients({ dryRun: false })
  } else if (routing.action === "dispatch_async") {
    result = dispatchAsync({ dir: targetDir, brief_text: text, profile: routing.profile, heavy: routing.heavy })
  } else {
    result = await dispatchSync({ dir: targetDir, brief_text: text, profile: routing.profile, heavy: routing.heavy })
  }
  console.log(JSON.stringify({ routing, result }, null, 2))
  process.exit(result?.ok === false ? 1 : 0)
}

if (cmd === "doctor") {
  const res = await runDoctor({ compile: flag("--compile") })
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}

if (cmd === "setup") {
  const res = await runGuidedOnboarding({
    dryRun: flag("--dry-run"),
    force: flag("--force"),
    wireLocalClients: flag("--wire"),
    showGuide: flag("--guide"),
    triggeredBy: "cli_setup",
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ready ? 0 : 1)
}

if (cmd === "status") {
  console.log(JSON.stringify(await getPoolStatus(), null, 2))
  process.exit(0)
}

if (cmd === "stats") {
  const days = Number(flagVal("--days", "7")) || 7
  console.log(JSON.stringify(await getStats(days), null, 2))
  process.exit(0)
}

if (cmd === "heal") {
  const res = await runAutoHeal({
    dir: flagVal("--dir", ""),
    forceCache: flag("--force-cache"),
    unpause: flag("--unpause"),
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(0)
}

if (cmd === "clean-cache") {
  const res = await runCacheCleaner({
    dir: flagVal("--dir", ""),
    dryRun: flag("--dry-run"),
    force: flag("--force"),
  })
  console.log(JSON.stringify(res, null, 2))
  process.exit(0)
}

if (cmd === "connect") {
  const targetDir = flagVal("--dir", "")
  if (!targetDir) {
    console.error("Missing --dir <path>")
    process.exit(2)
  }
  const r = await connectFolder({ dir: targetDir })
  console.log(JSON.stringify(r, null, 2))
  process.exit(r.ok ? 0 : r.code || 1)
}

console.error(`Unknown command: ${cmd}`)
usage()
process.exit(2)
