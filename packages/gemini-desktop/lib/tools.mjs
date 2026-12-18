import {
  collectJobs,
  dispatchAsync,
  dispatchSync,
  ensureReadyOrBootstrap,
  getPoolStatus,
  getStats,
  runAutoHeal,
  runDoctor,
} from "./runtime.mjs"
import { runGuidedOnboarding } from "./onboarding.mjs"
import { inferProfileAndHeavy, routeIntent } from "./router.mjs"
import { detectInstalledClients, wireClients } from "./client-wire.mjs"
import { loadRoutingConfig, SWITCH_META, updateRoutingConfig } from "./routing-config.mjs"
import { buildGuidePayload, showQuickstartPopup } from "./quickstart.mjs"
import { runSmokeTest } from "./smoke.mjs"
import { checkForUpdates, getCachedUpdateNotice, readLocalPluginVersion, runSelfUpgrade } from "./updater.mjs"

const fmt = (obj) => JSON.stringify(obj, null, 2)

const PROFILE_ENUM = ["", "image", "media", "search", "youtube", "ui", "research", "audit", "code"]

function attachUpdateNotice(payload) {
  const upd = getCachedUpdateNotice({ markNotified: true })
  if (upd?.has_update && upd?.should_notify) {
    return { ...payload, update_notice: upd }
  }
  return payload
}

export function buildTools(pluginInput = {}) {
  const defaultDir = pluginInput?.directory || pluginInput?.worktree || process.cwd()

  return {
    auto: {
      description:
        "Smart single-entry auto-router for natural speech or slash invocation (`/magpie-gemini-desktop <anything>`, `/ga <anything>`). Respects the 5 tool-routing switches (image, music, video_gif, google_search, youtube), auto-bootstraps missing setup, and routes by content to image/media/MP4/GIF/search/youtube/ui/audit/research/code OR guide (5 examples)/smoke/upgrade/config/wire/status/stats/heal/doctor/collect.",
      args: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "Verbatim user request in Chinese or English (omit or empty string to show live status, quickstart examples, switches & doctor overview)",
          },
          dir: {
            type: "string",
            description: "Absolute workspace directory path (defaults to current project directory)",
          },
          async_mode: {
            type: "boolean",
            description: "Force async non-blocking dispatch (true) or sync blocking dispatch (false); omit for auto-detection",
          },
          profile: {
            type: "string",
            enum: PROFILE_ENUM,
            description: "Optional profile override; omit to infer automatically from text",
          },
          heavy: {
            type: "boolean",
            description: "Optional deep-think override; omit to infer automatically from text",
          },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Timeout in minutes (default 15, max 60)" },
          label: { type: "string", description: "Optional short label for telemetry" },
          dry_run: {
            type: "boolean",
            description: "Only return the routing decision without executing the action (default false)",
          },
        },
      },
      async execute(args = {}) {
        const text = String(args?.text ?? "").trim()
        const targetDir = args?.dir || defaultDir
        const routing = routeIntent(text, {
          profile: args?.profile || "",
          heavy: typeof args?.heavy === "boolean" ? args.heavy : undefined,
          asyncMode: typeof args?.async_mode === "boolean" ? args.async_mode : undefined,
        })

        if (args?.dry_run) {
          return fmt({ ok: true, dry_run: true, dir: targetDir, routing, switches: loadRoutingConfig().switches })
        }

        let result
        if (routing.action === "overview") {
          const [status, doctor] = await Promise.all([
            getPoolStatus(),
            runDoctor({ compile: false }),
          ])
          const clients = detectInstalledClients()
          const routingConfig = loadRoutingConfig()
          result = {
            ok: doctor.ok,
            status,
            doctor,
            routing_switches: routingConfig.switches,
            clients,
            quickstart: buildGuidePayload({ version: readLocalPluginVersion(), doctor, switches: routingConfig.switches, clients }),
          }
        } else if (routing.action === "guide") {
          const [doctor, routingConfig, clients] = [await runDoctor({ compile: false }), loadRoutingConfig(), detectInstalledClients()]
          const pop = routing.popup ? showQuickstartPopup({ triggeredBy: "mcp_auto_guide" }) : null
          result = {
            ...buildGuidePayload({ version: readLocalPluginVersion(), doctor, switches: routingConfig.switches, clients }),
            ...(pop ? { popup: pop } : {}),
          }
        } else if (routing.action === "smoke") {
          result = await runSmokeTest({ dir: targetDir, fix: true, live: Boolean(routing.live) })
        } else if (routing.action === "upgrade") {
          result = routing.check_only
            ? await checkForUpdates({ force: true })
            : await runSelfUpgrade({
                dryRun: false,
                runDoctorFn: runDoctor,
                wireClientsFn: wireClients,
                runSmokeFn: (opts) => runSmokeTest({ ...opts, dir: targetDir }),
              })
        } else if (routing.action === "config_get") {
          result = loadRoutingConfig()
        } else if (routing.action === "config_set") {
          result = updateRoutingConfig(routing.patch || {})
        } else if (routing.action === "switch_disabled") {
          const meta = SWITCH_META[routing.capability] || {}
          result = {
            ok: false,
            blocked_by_switch: true,
            capability: routing.capability,
            switches: loadRoutingConfig().switches,
            message_zh: `工具路由开关「${meta.zh || routing.capability}」当前为关闭状态，已回退客户端内置工具。如需通过 Gemini 桌面端处理，请说「开启 ${routing.capability} 开关」或调用 config({ ${routing.capability}: true })。`,
            message_en: `Routing switch '${routing.capability}' is currently OFF; fall back to your client's built-in tool or enable it via config({ ${routing.capability}: true }).`,
          }
        } else if (routing.action === "status") {
          result = await getPoolStatus()
        } else if (routing.action === "stats") {
          result = await getStats(7)
        } else if (routing.action === "doctor") {
          result = await runDoctor({ compile: true })
        } else if (routing.action === "heal") {
          result = await runAutoHeal({ dir: targetDir, forceCache: true, unpause: true })
        } else if (routing.action === "setup") {
          result = await runGuidedOnboarding({ dryRun: false, force: false, wireLocalClients: true, showGuide: true, triggeredBy: "mcp_auto_tool" })
        } else if (routing.action === "wire") {
          result = wireClients({ dryRun: false })
        } else if (routing.action === "collect") {
          result = await collectJobs({ job_id: routing.job_id || "", wait_sec: 0, include_full_result: true })
        } else if (routing.action === "dispatch_async") {
          const boot = await ensureReadyOrBootstrap({ dir: targetDir, launchIfStopped: true, interactivePrompt: true })
          if (!boot.ok) {
            result = boot
          } else {
            result = dispatchAsync({
              dir: targetDir,
              brief_text: text,
              profile: routing.profile,
              heavy: routing.heavy,
              conv_id: args?.conv_id || "",
              timeout: args?.timeout,
              label: args?.label || `auto:${routing.profile || "general"}`,
            })
          }
        } else {
          const boot = await ensureReadyOrBootstrap({ dir: targetDir, launchIfStopped: true, interactivePrompt: true })
          if (!boot.ok) {
            result = boot
          } else {
            const job = dispatchAsync({
              dir: targetDir,
              brief_text: text,
              profile: routing.profile,
              heavy: routing.heavy,
              conv_id: args?.conv_id || "",
              timeout: args?.timeout,
              label: args?.label || `auto:${routing.profile || "general"}`,
            })
            if (!job?.ok || !job?.job_id) {
              result = job
            } else {
              const collected = await collectJobs({ job_id: job.job_id, wait_sec: 35, include_full_result: true })
              if (collected?.status === "running") {
                result = {
                  ...collected,
                  ok: true,
                  still_running: true,
                  next_action: `Call collect({ job_id: "${job.job_id}", wait_sec: 35 }) to continue waiting safely under the 60s MCP timeout.`,
                  message_zh: `Gemini 桌面端正在后台生成中（${routing.profile || "general"} 档通常需 40–90 秒），已提前返回 job_id 防止客户端 60 秒 MCP 超时；请立刻调用 collect(job_id="${job.job_id}", wait_sec=35) 取回最终成品。`,
                }
              } else {
                result = collected
              }
            }
          }
        }

        return fmt(attachUpdateNotice({ routing, result }))
      },
    },

    guide: {
      description:
        "Show the bilingual feature overview and 5 copy-paste natural-speech / `/ga` usage examples (Nano Banana 2K image, 16:9 GIF & Lyria BGM, Google Search / YouTube summary, 4-slot async coding/audit, smoke/wiring/switches). Pass popup=true to re-open the native dismissible quickstart dialog anytime.",
      args: {
        type: "object",
        properties: {
          popup: { type: "boolean", description: "Launch the native dismissible OS quickstart dialog with the 5 examples (default false)" },
        },
      },
      async execute(args = {}) {
        const [doctor, routingConfig, clients, update] = [
          await runDoctor({ compile: false }),
          loadRoutingConfig(),
          detectInstalledClients(),
          getCachedUpdateNotice({ markNotified: false }),
        ]
        const pop = args?.popup ? showQuickstartPopup({ triggeredBy: "mcp_guide_tool" }) : null
        return fmt({
          ...buildGuidePayload({
            version: readLocalPluginVersion(),
            doctor,
            switches: routingConfig.switches,
            clients,
            update,
          }),
          ...(pop ? { popup: pop } : {}),
        })
      },
    },

    smoke: {
      description:
        "Run the full 5/6-step smoke test & self-heal check across Node zero-Python runtime, native helper + resident daemon ping, Gemini Desktop app + permissions, workspace + 100k file guard, AI client wiring (Claude Code/Claude Desktop/DeepSeek Harness/Codex/Cursor/OpenCode/Antigravity), and optional live roundtrip dispatch (`live=true`).",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Optional workspace path to verify mount & 100k cache guard" },
          fix: { type: "boolean", description: "Auto-compile helper, start daemon, heal locks/caches, and wire missing clients (default true)" },
          live: { type: "boolean", description: "Also run a real tiny Gemini Desktop roundtrip writing SMOKE_TEST_LIVE_OK (default false)" },
        },
      },
      async execute(args = {}) {
        return fmt(
          attachUpdateNotice(
            await runSmokeTest({
              dir: args?.dir || defaultDir,
              fix: args?.fix !== false,
              live: Boolean(args?.live),
            })
          )
        )
      },
    },

    upgrade: {
      description:
        "Check GitHub for newer `magpie-gemini-desktop` releases or execute a 1-click self-upgrade (pulls latest, recompiles native helper if changed, re-wires AI clients, and runs the smoke test automatically). Pass check_only=true to check without modifying files.",
      args: {
        type: "object",
        properties: {
          check_only: { type: "boolean", description: "Only check remote GitHub VERSION without installing updates (default false)" },
          dry_run: { type: "boolean", description: "Preview upgrade steps without modifying files (default false)" },
        },
      },
      async execute(args = {}) {
        if (args?.check_only) {
          return fmt(await checkForUpdates({ force: true }))
        }
        return fmt(
          await runSelfUpgrade({
            dryRun: Boolean(args?.dry_run),
            runDoctorFn: runDoctor,
            wireClientsFn: wireClients,
            runSmokeFn: (opts) => runSmokeTest({ ...opts, dir: defaultDir }),
          })
        )
      },
    },

    config: {
      description:
        "View or toggle the 5 shared tool-routing switches (image, music, video_gif, google_search, youtube). Shared across Magpie (Claude Code / Claude Desktop / DeepSeek Harness / Codex / Cursor / OpenCode) and Antigravity. Omit all arguments to inspect current switch states.",
      args: {
        type: "object",
        properties: {
          image: { type: "boolean", description: "Route image generation/editing to Gemini Desktop Nano Banana 2K (default true)" },
          music: { type: "boolean", description: "Route BGM/TTS narration to Gemini Desktop Lyria 3.5 / TTS (default true)" },
          video_gif: { type: "boolean", description: "Route 16:9/9:16 motion MP4 & animated GIF generation to Gemini Desktop (default true)" },
          google_search: { type: "boolean", description: "Route real-time web lookup with citations to Gemini Desktop google:search (default true)" },
          youtube: { type: "boolean", description: "Opt-in YouTube search/transcript/video summary via youtube_mcp + load_video (default false for prompt-injection safety)" },
        },
      },
      async execute(args = {}) {
        const patch = {}
        for (const k of ["image", "music", "video_gif", "google_search", "youtube"]) {
          if (typeof args?.[k] === "boolean") patch[k] = args[k]
        }
        if (Object.keys(patch).length === 0) {
          return fmt({ ok: true, ...loadRoutingConfig() })
        }
        return fmt(updateRoutingConfig(patch))
      },
    },

    wire: {
      description:
        "Auto-detect installed local AI coding clients (Claude Code, Claude Desktop / 3p, DeepSeek Harness DSH, Codex, Cursor, OpenCode, Antigravity) on macOS/Windows and one-click wire MCP (Magpie HTTP or zero-port standalone stdio) + natural-language auto-routing rules + `/magpie-gemini-desktop` & `/ga` slash commands/skills. Pass dry_run=true to preview, or unwire=true to cleanly remove.",
      args: {
        type: "object",
        properties: {
          dry_run: { type: "boolean", description: "Preview detected clients and planned edits without touching files (default false)" },
          unwire: { type: "boolean", description: "Cleanly remove MCP + rules + managed slash commands (default false)" },
          transport: { type: "string", enum: ["auto", "http", "stdio"], description: "MCP transport mode (auto picks Magpie HTTP when installed, else stdio)" },
          clients: {
            type: "array",
            items: { type: "string" },
            description: "Optional subset of client IDs: claude-code, codex, cursor, opencode",
          },
        },
      },
      async execute(args = {}) {
        return fmt(
          wireClients({
            dryRun: Boolean(args?.dry_run),
            unwire: Boolean(args?.unwire),
            transport: args?.transport || "auto",
            clients: Array.isArray(args?.clients) ? args.clients : [],
          })
        )
      },
    },

    dispatch: {
      description:
        "Synchronously offload a heavy coding, codebase audit, research, Nano Banana 2K image generation (profile='image'), Lyria 3.5 BGM/TTS/motion MP4/GIF (profile='media'), Google Live Search (profile='search'), YouTube search/summary (profile='youtube'), or UI task to your local official Google Gemini Desktop App (auto-bootstraps missing prerequisites).",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Absolute workspace directory path (defaults to current project directory)" },
          brief_text: { type: "string", description: "Clear task brief including target output file paths" },
          profile: {
            type: "string",
            enum: PROFILE_ENUM,
            description: "Optional .ga-brain shared taste/protocol profile (omit to auto-infer from brief_text)",
          },
          heavy: { type: "boolean", description: "Enable Gemini App deep thinking mode (prepends [重]; omit to auto-infer)" },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Timeout in minutes (default 15, max 60)" },
          label: { type: "string", description: "Short human-readable task label for telemetry" },
        },
        required: ["brief_text"],
      },
      async execute(args = {}) {
        const targetDir = args.dir || defaultDir
        const inferred = inferProfileAndHeavy(args?.brief_text, {
          profile: args?.profile || "",
          heavy: typeof args?.heavy === "boolean" ? args.heavy : undefined,
        })
        const boot = await ensureReadyOrBootstrap({ dir: targetDir, launchIfStopped: true, interactivePrompt: true })
        if (!boot.ok) {
          return fmt(attachUpdateNotice({ ...boot, auto_inferred: inferred }))
        }
        const job = dispatchAsync({
          ...args,
          dir: targetDir,
          profile: inferred.profile,
          heavy: inferred.heavy,
        })
        if (!job?.ok || !job?.job_id) {
          return fmt(attachUpdateNotice({ ...job, auto_inferred: inferred }))
        }
        const collected = await collectJobs({ job_id: job.job_id, wait_sec: 35, include_full_result: true })
        if (collected?.status === "running") {
          return fmt(
            attachUpdateNotice({
              ...collected,
              ok: true,
              still_running: true,
              auto_inferred: inferred,
              next_action: `Call collect({ job_id: "${job.job_id}", wait_sec: 35 }) to retrieve the completed deliverable without hitting the 60s MCP client timeout.`,
              message_zh: `Gemini 桌面端正在生成中，已自动在 35 秒安全点返回 job_id 防止 MCP 客户端 60 秒超时；请立刻调用 collect(job_id="${job.job_id}", wait_sec=35) 续等取回成品。`,
            })
          )
        }
        return fmt(attachUpdateNotice({ ...collected, auto_inferred: inferred }))
      },
    },

    dispatch_async: {
      description:
        "Non-blocking async dispatch to the 4-slot local official Google Gemini Desktop App pool. Returns a job_id immediately (<50ms) so the calling agent can keep working in parallel; auto-bootstraps missing setup & infers profile/heavy when omitted; call collect later to retrieve deliverables.",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Absolute workspace directory path (defaults to current project directory)" },
          brief_text: { type: "string", description: "Task brief including target output file paths" },
          profile: {
            type: "string",
            enum: PROFILE_ENUM,
            description: "Optional .ga-brain shared taste/protocol profile (omit to auto-infer from brief_text)",
          },
          heavy: { type: "boolean", description: "Enable deep thinking mode (omit to auto-infer)" },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Timeout in minutes (default 15)" },
          label: { type: "string", description: "Short human-readable task label" },
        },
        required: ["brief_text"],
      },
      async execute(args = {}) {
        const targetDir = args.dir || defaultDir
        const boot = await ensureReadyOrBootstrap({ dir: targetDir, launchIfStopped: true, interactivePrompt: true })
        if (!boot.ok) {
          return fmt(boot)
        }
        const inferred = inferProfileAndHeavy(args?.brief_text, {
          profile: args?.profile || "",
          heavy: typeof args?.heavy === "boolean" ? args.heavy : undefined,
        })
        return fmt(
          attachUpdateNotice({
            ...dispatchAsync({
              ...args,
              dir: targetDir,
              profile: inferred.profile,
              heavy: inferred.heavy,
            }),
            auto_inferred: inferred,
          })
        )
      },
    },

    collect: {
      description:
        "Check progress or collect results of async Gemini Desktop App jobs. Omit job_id to list recent jobs; pass wait_sec (0-40, auto-capped at 40s to prevent 60s MCP client timeouts) to wait safely in slices.",
      args: {
        type: "object",
        properties: {
          job_id: { type: "string", description: "job_id returned by dispatch_async / auto / dispatch (optional)" },
          wait_sec: { type: "number", description: "Seconds to wait per call (0-40, default 25, capped at 40s to avoid 60s MCP client timeout)" },
          include_full_result: { type: "boolean", description: "Include full result.md text when done (default true)" },
        },
      },
      async execute(args = {}) {
        const requestedWait = args?.wait_sec === undefined ? (args?.job_id ? 25 : 0) : Number(args.wait_sec)
        const safeWait = Math.max(0, Math.min(40, Number.isFinite(requestedWait) ? requestedWait : 25))
        const res = await collectJobs({ ...args, wait_sec: safeWait })
        if (res?.status === "running" && args?.job_id) {
          return fmt({
            ...res,
            ok: true,
            still_running: true,
            next_action: `Still running in Gemini Desktop App; call collect({ job_id: "${args.job_id}", wait_sec: 30 }) again.`,
            message_zh: `任务仍在 Gemini 桌面端执行中，已在安全阈值内返回防超时；请再次调用 collect(job_id="${args.job_id}", wait_sec=30) 取回结果。`,
          })
        }
        return fmt(res)
      },
    },

    status: {
      description:
        "Inspect live 4-slot local Gemini Desktop App pool occupancy, connected folders, native AX/UIA helper readiness, and available updates.",
      args: {
        type: "object",
        properties: {},
      },
      async execute() {
        return fmt(attachUpdateNotice(await getPoolStatus()))
      },
    },

    stats: {
      description:
        "Show 7-day offload telemetry: completed jobs, success rate, total offload time, estimated tokens saved from your primary coding agent, and 100k-file cache guard status.",
      args: {
        type: "object",
        properties: {
          days: { type: "number", description: "Lookback window in days (default 7)" },
        },
      },
      async execute(args = {}) {
        return fmt(await getStats(args?.days ?? 7))
      },
    },

    heal: {
      description:
        "Self-heal local Gemini Desktop App state: reap dead-PID slot locks, auto-dismiss the 100,000-file backup limit dialog, clear stale circuit breakers, and prune oldest inactive regenerable caches (node_modules/.next/__pycache__/target) when over 85k files while strictly protecting source code, .git, .venv, and active processes.",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Optional directory scope for cache check" },
          force_cache: { type: "boolean", description: "Force age-ordered regenerable cache check even if cached count is fresh" },
          unpause: { type: "boolean", description: "Clear stale gemini-app-paused circuit breaker" },
        },
      },
      async execute(args = {}) {
        return fmt(
          await runAutoHeal({
            dir: args?.dir || "",
            forceCache: Boolean(args?.force_cache),
            unpause: Boolean(args?.unpause),
          })
        )
      },
    },

    doctor: {
      description:
        "Run zero-quota, zero-Python environment diagnostics for local Gemini Desktop App automation (shared resident micro-kernel daemon, native macOS AX / Windows UIA helper compilation, app installation, connected folders, and 100k file count guard).",
      args: {
        type: "object",
        properties: {
          compile: { type: "boolean", description: "Compile the native macOS Swift or Windows C# helper automatically if missing (default true)" },
        },
      },
      async execute(args = {}) {
        return fmt(attachUpdateNotice(await runDoctor({ compile: args?.compile !== false })))
      },
    },

    setup: {
      description:
        "Interactive cross-platform (macOS + Windows 10/11) guided onboarding launcher: checks prerequisites, detects installed AI clients (Claude Code / Claude Desktop / DeepSeek Harness DSH / Codex / Cursor / OpenCode / Antigravity), opens any required OS permission/download page, optionally wires clients (`wire_clients=true`), and displays the 5 quickstart examples (`show_guide=true`).",
      args: {
        type: "object",
        properties: {
          dry_run: { type: "boolean", description: "Preview planned OS onboarding actions without launching dialogs (default false)" },
          force: { type: "boolean", description: "Bypass 24h prompt cooldown and re-open onboarding prompts (default false)" },
          wire_clients: { type: "boolean", description: "Also one-click wire detected local AI clients with MCP + auto-routing + slash commands (default false)" },
          show_guide: { type: "boolean", description: "Pop open the 5 quickstart examples dialog (default false)" },
        },
      },
      async execute(args = {}) {
        return fmt(
          await runGuidedOnboarding({
            dryRun: Boolean(args?.dry_run),
            force: Boolean(args?.force),
            wireLocalClients: Boolean(args?.wire_clients),
            showGuide: Boolean(args?.show_guide),
            triggeredBy: "mcp_setup_tool",
          })
        )
      },
    },
  }
}
