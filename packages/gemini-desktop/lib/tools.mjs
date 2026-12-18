import path from "node:path"
import { buildGuidePayload } from "./quickstart.mjs"
import { inferProfileAndHeavy, routeIntent } from "./router.mjs"
import { loadRoutingConfig, SWITCH_META, updateRoutingConfig } from "./routing-config.mjs"
import {
  collectJobs,
  dispatchAsync,
  getPoolStatus,
  getStats,
  runAutoHeal,
  runDoctor,
} from "./runtime.mjs"

const PROFILE_ENUM = ["image", "media", "search", "youtube", "ui", "xpost", "research", "audit", "code", ""]

function fmt(obj) {
  return JSON.stringify(obj, null, 2)
}

function makeTool(def) {
  return {
    description: def.description,
    args: def.args,
    execute: def.execute,
  }
}

/**
 * Build the pure Magpie `kind: "tools"` MCP tool set (10 tools).
 * Zero self-updater, zero agent-config rewriting, zero runtime compilation,
 * zero resident daemons, zero OS dialog popups.
 */
export function buildTools(pluginInput = {}) {
  const defaultDir =
    (typeof pluginInput?.directory === "string" && pluginInput.directory) ||
    (typeof pluginInput?.worktree === "string" && pluginInput.worktree) ||
    process.cwd()

  return {
    auto: makeTool({
      description:
        "Smart natural-language entry point for local official Google Gemini Desktop App (zero reverse proxy). Inspects the 5 shared capability switches (image/music/video_gif/google_search/youtube) and routes any request to dispatch (35s MCP timeout shield), dispatch_async, collect, status, stats, config, heal, doctor, or guide.",
      args: {
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "User's verbatim natural-language request. Leave empty for live status, switches, and 5 quickstart examples.",
          },
          dir: {
            type: "string",
            description: "Absolute workspace directory path (defaults to current project directory)",
          },
          profile: {
            type: "string",
            enum: PROFILE_ENUM,
            description: "Optional explicit .ga-brain profile override (omit to auto-infer from text)",
          },
          heavy: { type: "boolean", description: "Optional deep thinking mode override (omit to auto-infer)" },
          async_mode: { type: "boolean", description: "Optional async override (true = immediate dispatch_async)" },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Task timeout in minutes (default 15, max 60)" },
          label: { type: "string", description: "Optional short label for telemetry" },
          dry_run: { type: "boolean", description: "Preview routing classification without dispatching" },
        },
      },
      async execute(args = {}) {
        const targetDir = args?.dir ? path.resolve(args.dir) : defaultDir
        const text = String(args?.text ?? args?.brief_text ?? "").trim()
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
          const [status, doctor] = await Promise.all([getPoolStatus(), runDoctor()])
          const routingConfig = loadRoutingConfig()
          result = {
            ok: doctor.ok,
            status,
            doctor,
            routing_switches: routingConfig.switches,
            quickstart: buildGuidePayload({ doctor, switches: routingConfig.switches }),
          }
        } else if (routing.action === "guide") {
          const [doctor, routingConfig] = [await runDoctor(), loadRoutingConfig()]
          result = buildGuidePayload({ doctor, switches: routingConfig.switches })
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
            message_zh: `工具路由开关「${meta.zh || routing.capability}」当前为关闭状态，请回退客户端内置工具或调用 config({ ${routing.capability}: true }) 开启。`,
            message_en: `Routing switch '${routing.capability}' is currently OFF; fall back to your client's built-in tool or enable it via config({ ${routing.capability}: true }).`,
          }
        } else if (routing.action === "status") {
          result = await getPoolStatus()
        } else if (routing.action === "stats") {
          result = await getStats(7)
        } else if (routing.action === "doctor") {
          result = await runDoctor()
        } else if (routing.action === "heal") {
          result = await runAutoHeal({ dir: targetDir, forceCache: true, unpause: true })
        } else if (routing.action === "collect") {
          result = await collectJobs({ job_id: routing.job_id || "", wait_sec: 0, include_full_result: true })
        } else if (routing.action === "dispatch_async") {
          result = dispatchAsync({
            dir: targetDir,
            brief_text: text,
            profile: routing.profile,
            heavy: routing.heavy,
            conv_id: args?.conv_id || "",
            timeout: args?.timeout,
            label: args?.label || `auto:${routing.profile || "general"}`,
          })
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
                next_action: `Call collect({ job_id: "${job.job_id}", wait_sec: 35 }) to continue waiting safely under the 60s MCP client timeout.`,
                message_zh: `Gemini 桌面端正在生成中，已提前在 35 秒安全点返回 job_id 防止 MCP 60 秒超时；请调用 collect(job_id="${job.job_id}", wait_sec=35) 续等取回成品。`,
              }
            } else {
              result = collected
            }
          }
        }

        return fmt({ ...result, routing })
      },
    }),

    guide: makeTool({
      description:
        "Show the quickstart overview, 5 everyday natural-language examples, and current routing switch / helper readiness state (read-only).",
      args: {
        type: "object",
        properties: {},
      },
      async execute() {
        const [doctor, routingConfig] = [await runDoctor(), loadRoutingConfig()]
        return fmt(buildGuidePayload({ doctor, switches: routingConfig.switches }))
      },
    }),

    config: makeTool({
      description:
        "View or toggle the 5 shared tool-routing switches (image, music, video_gif, google_search, youtube). Omit all arguments to inspect current states.",
      args: {
        type: "object",
        properties: {
          image: { type: "boolean", description: "Toggle Nano Banana 2K image generation routing (default true)" },
          music: { type: "boolean", description: "Toggle Lyria 3.5 music & TTS routing (default true)" },
          video_gif: { type: "boolean", description: "Toggle 16:9 / 9:16 motion MP4 & GIF routing (default true)" },
          google_search: { type: "boolean", description: "Toggle Google Live Search routing (default true)" },
          youtube: { type: "boolean", description: "Toggle YouTube search & summary routing (default false for prompt-injection safety)" },
        },
      },
      async execute(args = {}) {
        const patch = {}
        for (const k of ["image", "music", "video_gif", "google_search", "youtube"]) {
          if (typeof args[k] === "boolean") patch[k] = args[k]
        }
        if (Object.keys(patch).length === 0) return fmt(loadRoutingConfig())
        return fmt(updateRoutingConfig(patch))
      },
    }),

    dispatch: makeTool({
      description:
        "Offload a task to the local official Google Gemini Desktop App with a 35s MCP timeout shield (fast tasks return in 1 call; slow tasks safely return job_id for collect).",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Absolute workspace directory path (defaults to current project directory)" },
          brief_text: { type: "string", description: "Clear task brief including target output file paths" },
          profile: { type: "string", enum: PROFILE_ENUM, description: "Optional .ga-brain taste profile" },
          heavy: { type: "boolean", description: "Enable Gemini App deep thinking mode (prepends [重])" },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Timeout in minutes (default 15, max 60)" },
          label: { type: "string", description: "Short human-readable task label" },
        },
        required: ["brief_text"],
      },
      async execute(args = {}) {
        const targetDir = args.dir || defaultDir
        const inferred = inferProfileAndHeavy(args?.brief_text, {
          profile: args?.profile || "",
          heavy: typeof args?.heavy === "boolean" ? args.heavy : undefined,
        })
        const job = dispatchAsync({
          ...args,
          dir: targetDir,
          profile: inferred.profile,
          heavy: inferred.heavy,
        })
        if (!job?.ok || !job?.job_id) {
          return fmt({ ...job, auto_inferred: inferred })
        }
        const collected = await collectJobs({ job_id: job.job_id, wait_sec: 35, include_full_result: true })
        if (collected?.status === "running") {
          return fmt({
            ...collected,
            ok: true,
            still_running: true,
            auto_inferred: inferred,
            next_action: `Call collect({ job_id: "${job.job_id}", wait_sec: 35 }) to retrieve the completed deliverable safely under the 60s MCP timeout.`,
          })
        }
        return fmt({ ...collected, auto_inferred: inferred })
      },
    }),

    dispatch_async: makeTool({
      description:
        "Non-blocking async dispatch to the 4-slot local official Google Gemini Desktop App pool. Returns a job_id immediately; call collect later to retrieve deliverables.",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Absolute workspace directory path (defaults to current project directory)" },
          brief_text: { type: "string", description: "Task brief including target output file paths" },
          profile: { type: "string", enum: PROFILE_ENUM, description: "Optional .ga-brain taste profile" },
          heavy: { type: "boolean", description: "Enable deep thinking mode" },
          conv_id: { type: "string", description: "Optional existing conversation slot ID for follow-up" },
          timeout: { type: "number", description: "Timeout in minutes (default 15)" },
          label: { type: "string", description: "Short human-readable task label" },
        },
        required: ["brief_text"],
      },
      async execute(args = {}) {
        const targetDir = args.dir || defaultDir
        const inferred = inferProfileAndHeavy(args?.brief_text, {
          profile: args?.profile || "",
          heavy: typeof args?.heavy === "boolean" ? args.heavy : undefined,
        })
        return fmt({
          ...dispatchAsync({
            ...args,
            dir: targetDir,
            profile: inferred.profile,
            heavy: inferred.heavy,
          }),
          auto_inferred: inferred,
        })
      },
    }),

    collect: makeTool({
      description:
        "Check progress or collect results of async Gemini Desktop App jobs. Omit job_id to list recent jobs; wait_sec is capped at 40s per call to avoid 60s MCP client timeouts.",
      args: {
        type: "object",
        properties: {
          job_id: { type: "string", description: "job_id returned by dispatch_async / auto / dispatch (optional)" },
          wait_sec: { type: "number", description: "Seconds to wait per call (0-40, default 25 when job_id is given)" },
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
            next_action: `Still running; call collect({ job_id: "${args.job_id}", wait_sec: 30 }) again.`,
          })
        }
        return fmt(res)
      },
    }),

    status: makeTool({
      description:
        "Inspect live 4-slot local Gemini Desktop App pool occupancy, connected folders, and pre-installed external helper readiness.",
      args: {
        type: "object",
        properties: {},
      },
      async execute() {
        return fmt(await getPoolStatus())
      },
    }),

    stats: makeTool({
      description:
        "Show 7-day offload telemetry: completed jobs, success rate, total offload time, estimated tokens saved, and 100k-file cache guard status.",
      args: {
        type: "object",
        properties: {
          days: { type: "number", description: "Lookback window in days (default 7)" },
        },
      },
      async execute(args = {}) {
        return fmt(await getStats(args?.days ?? 7))
      },
    }),

    heal: makeTool({
      description:
        "Self-heal local Gemini Desktop App state: reap dead-PID pool leases, dismiss stuck 100,000-file backup warnings, and prune oldest inactive pure caches.",
      args: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Target workspace directory to check against the 100k file backup limit" },
          force_cache: { type: "boolean", description: "Force recount & age-ordered cache cleanup even within TTL" },
          unpause: { type: "boolean", description: "Dismiss stuck backup dialog and resume paused tasks" },
        },
      },
      async execute(args = {}) {
        return fmt(
          await runAutoHeal({
            dir: args?.dir || defaultDir,
            forceCache: Boolean(args?.force_cache),
            unpause: Boolean(args?.unpause),
            reason: "mcp-heal-tool",
          })
        )
      },
    }),

    doctor: makeTool({
      description:
        "Read-only environment diagnostics: checks external native helper binary path, official Gemini Desktop App installation/running state, permissions, and connected folders.",
      args: {
        type: "object",
        properties: {},
      },
      async execute() {
        return fmt(await runDoctor())
      },
    }),
  }
}
