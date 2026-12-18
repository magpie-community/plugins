import { loadRoutingConfig, parseSwitchToggleIntent } from "./routing-config.mjs"

const TASK_ACTION_RE =
  /(?:写|编写|开发|实现|重构|修改|修复|改一下|生成|画|做一张|做个|做一个|制作|设计|调研|研究|对比|比价|审计|扫描|审查|排查|分析|翻译|总结|整理|配乐|配音|朗读|看图|读\s*pdf|解析|搜一下|搜一搜|搜索|查一下|查询|找一下|write|build|create|generate|draw|design|refactor|implement|audit|research|benchmark|compare|analyze|summarize|compose|debug|search|find\s+videos?|fix\s+(?:this|the|my|a)\s+(?:bug|code|error|test|issue))/i

const ASYNC_HINT_RE =
  /(?:后台|异步|并行|先跑着|不用等|丢后台|挂后台|async|background|in\s+parallel|non[- ]?blocking|fire\s+and\s+forget)/i

const SYNC_HINT_RE = /(?:同步|等结果|现在要|马上要|立刻给|sync|wait\s+for\s+result|blocking)/i

const HEAVY_HINT_RE =
  /(?:\[重\]|深度思考|深挖|彻底|全量|全面|架构设计|红队|安全审计|全仓|跨目录|系统性|deep\s+think|comprehensive|full\s+audit|architecture|red[- ]?team|thorough)/i

const JOB_ID_RE = /\b((?:job|mgd)-[a-z0-9_-]{6,})\b/i

const PROFILE_RULES = [
  {
    profile: "youtube",
    capability: "youtube",
    re: /(?:https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/\S+|youtube|油管|yt\s*(?:视频|搜索|总结|字幕))/i,
    reason: "matched YouTube URL or YouTube search/summary keywords (youtube_mcp + load_video)",
  },
  {
    profile: "media",
    capability: "video_gif",
    re: /(?:生成\s*(?:视频|动图|gif)|做一?个?\s*(?:短视频|视频|动图|gif)|动态\s*gif|\bgif\b|\bveo\b|图生视频|文生视频|mp4\s*视频|动效视频|16:9\s*视频|9:16\s*视频|generate\s+(?:a\s+)?(?:video|gif)|image[- ]to[- ]video|animated\s+gif|motion\s+video)/i,
    reason: "matched video/GIF generation keywords (16:9/9:16 motion MP4 & palette GIF; desktop native Veo boundary noted)",
  },
  {
    profile: "image",
    capability: "image",
    re: /(?:画一?[张个只幅份组套]|生图|画图|封面图?|配图|插画|海报|架构图|流程图|信息图|缩略图|头像|壁纸|写真|人像|logo|banner|icon|nano\s*banana|2k图|2048px|draw\s+(?:me\s+)?(?:a|an)|generate\s+(?:an?\s+)?image|illustration|poster|thumbnail|infographic|diagram\s+image)/i,
    reason: "matched image/visual generation keywords (Nano Banana 2K)",
  },
  {
    profile: "media",
    capability: "music",
    re: /(?:音乐|配乐|bgm|lyria|配音|旁白|朗读|语音合成|tts|音频|录屏|看图|审图|读\s*pdf|pdf\s*(?:分析|总结|阅读)|multimodal|music|soundtrack|voiceover|audio|pdf\s+review|inspect\s+(?:image|screenshot|pdf))/i,
    reason: "matched Lyria 3.5 music / TTS / multimodal review keywords",
  },
  {
    profile: "search",
    capability: "google_search",
    re: /(?:google\s*搜索|谷歌搜索|联网搜|上网搜|搜一下|搜一搜|查一下最新|实时搜索|网页搜索|最新新闻|最新价格|最新报价|最新汇率|search\s+(?:google|the\s+web|online)|google\s+search|web\s+search|latest\s+news)/i,
    reason: "matched real-time Google Search keywords (google:search + google:browse)",
  },
  {
    profile: "ui",
    capability: "",
    re: /(?:前端|界面|页面设计|ui\s*设计|ux|动效|视觉风格|配色|原型|落地页|仪表盘|看板|html\s*页面|frontend|landing\s+page|dashboard\s+ui|design\s+system|tailwind|css\s+layout|prototype)/i,
    reason: "matched UI/UX/frontend design keywords",
  },
  {
    profile: "audit",
    capability: "",
    re: /(?:安全审计|代码审计|代码审查|漏洞扫描|红队|挑刺|走查|review\s+(?:code|pr|repo|diff)|security\s+audit|code\s+audit|vulnerability|penetration|red[- ]?team)/i,
    reason: "matched security/code audit keywords",
  },
  {
    profile: "research",
    capability: "",
    re: /(?:调研|竞品|比价|溯源|查资料|对比方案|行业分析|最新动态|论文|github\s*(?:找|搜)|找开源|市场研究|research|competitor|benchmark|literature|investigate|deep\s+dive|compare\s+options)/i,
    reason: "matched research/comparison/investigation keywords",
  },
  {
    profile: "code",
    capability: "",
    re: /(?:重构|单元测试|补单测|写测试|修\s*bug|排查|报错|查日志|503|500|超时|内存泄漏|脚本|实现|写一个|编写|开发|refactor|unit\s+test|write\s+tests?|fix\s+bug|debug|traceback|stack\s*trace|implement|script)/i,
    reason: "matched coding/debugging/refactoring keywords",
  },
]

const META_RULES = [
  {
    action: "guide",
    re: /(?:怎么用|用法|使用(?:方法|说明|例子|示例)|举例|示例|新手引导|不会用|看下例子|弹出指引|how\s+to\s+use|examples?|quickstart|\bguide\b|\bhelp\b)/i,
    reason: "matched quickstart guide / examples request",
  },
  {
    action: "smoke",
    re: /(?:冒烟测试|冒烟|全链路自检|完整自检|smoke\s*test|\bsmoke\b|self[- ]?test)/i,
    reason: "matched smoke test & auto-fix request",
  },
  {
    action: "upgrade",
    re: /(?:检查更新|有没有新版|查更新|自迭代|升级(?:插件|到最新)?|更新(?:插件|到最新)|check[- ]?update|upgrade|self[- ]?update)/i,
    reason: "matched GitHub version check / self-upgrade request",
  },
  {
    action: "wire",
    re: /(?:一键接线|自动接线|接线|探测客户端|配置\s*(?:claude|codex|cursor|opencode)|绑定客户端|写入规则|注入斜杠|wire\s+clients?|detect\s+clients?|auto[- ]?wire)/i,
    reason: "matched client auto-detection & wiring request",
  },
  {
    action: "collect",
    re: /(?:收结果|收取结果|查进度|查看进度|任务好了没|跑完了吗|拿结果|拉取结果|collect\s+(?:job|result)|check\s+job|job\s+status)/i,
    reason: "matched async job collection request",
  },
  {
    action: "heal",
    re: /(?:自愈|清理缓存|清缓存|10\s*万文件|100k|备份超限|弹窗|死锁|卡死|解除暂停|unpause|heal|clean[- ]?cache|prune\s+cache)/i,
    reason: "matched self-heal / cache cleanup request",
  },
  {
    action: "stats",
    re: /(?:战报|省了多少|额度统计|使用统计|7\s*天统计|stats|telemetry|tokens?\s+saved)/i,
    reason: "matched telemetry / stats request",
  },
  {
    action: "setup",
    re: /(?:安装引导|首次配置|初始化向导|打开辅助功能|开启权限|引导配置|onboarding|guided\s+setup|\bsetup\b)/i,
    reason: "matched interactive onboarding setup request",
  },
  {
    action: "doctor",
    re: /(?:环境体检|体检|诊断|环境检查|检查环境|驱动状态|编没编好|doctor|diagnos|health\s*check)/i,
    reason: "matched environment diagnostics request",
  },
  {
    action: "status",
    re: /(?:槽位|池子|队列|状态|在跑什么|几个槽|空闲吗|连接目录|pool\s+status|\bstatus\b)/i,
    reason: "matched live pool status request",
  },
]

/**
 * Infer .ga-brain profile, switch capability key, and heavy-think flag from a task brief.
 * Pure deterministic, zero-latency classifier.
 */
export function inferProfileAndHeavy(text, { profile = "", heavy = undefined } = {}) {
  const raw = String(text || "").trim()
  let resolvedProfile = String(profile || "").trim().toLowerCase()
  let resolvedCapability = ""
  let profileReason = resolvedProfile ? "explicitly specified by caller" : "general task default"

  if (resolvedProfile) {
    if (resolvedProfile === "image") resolvedCapability = "image"
    else if (resolvedProfile === "search") resolvedCapability = "google_search"
    else if (resolvedProfile === "youtube") resolvedCapability = "youtube"
    else if (resolvedProfile === "media") {
      resolvedCapability = /(?:gif|视频|veo|mp4|video)/i.test(raw) ? "video_gif" : "music"
    }
  } else if (raw) {
    for (const rule of PROFILE_RULES) {
      if (rule.re.test(raw)) {
        resolvedProfile = rule.profile
        resolvedCapability = rule.capability
        profileReason = rule.reason
        break
      }
    }
  }

  let resolvedHeavy = typeof heavy === "boolean" ? heavy : false
  let heavyReason = typeof heavy === "boolean" ? "explicitly specified by caller" : "standard speed"
  if (typeof heavy !== "boolean" && raw) {
    if (HEAVY_HINT_RE.test(raw) || raw.length >= 450) {
      resolvedHeavy = true
      heavyReason = raw.length >= 450 ? "long complex brief (>=450 chars)" : "matched deep-think/comprehensive keywords"
    }
  }

  const wantsNativeVeo = /\bveo\b|写实\s*ai\s*视频|原生\s*veo/i.test(raw)

  return {
    profile: resolvedProfile,
    capability: resolvedCapability,
    heavy: resolvedHeavy,
    wants_native_veo: wantsNativeVeo,
    profile_reason: profileReason,
    heavy_reason: heavyReason,
  }
}

/**
 * Route an arbitrary natural-language or slash-command prompt to the best
 * magpie-gemini-desktop action + profile + sync/async mode, respecting the 5 routing switches.
 */
export function routeIntent(
  text,
  { profile = "", heavy = undefined, asyncMode = undefined, switches = null } = {}
) {
  const raw = String(text || "").trim()
  const activeSwitches = switches || loadRoutingConfig().switches

  if (!raw) {
    return {
      action: "overview",
      mode: "sync",
      profile: "",
      capability: "",
      heavy: false,
      job_id: "",
      reason: "empty prompt -> show live status, switches & diagnostics overview",
    }
  }

  // Switch configuration commands (`/ga 开启 YouTube`, `/ga 查看路由开关`, etc.)
  const toggle = parseSwitchToggleIntent(raw)
  if (toggle && raw.length <= 80) {
    return {
      action: toggle.action,
      mode: "sync",
      profile: "",
      capability: "",
      heavy: false,
      job_id: "",
      patch: toggle.patch,
      reason: toggle.action === "config_get" ? "matched routing switches inspection" : "matched routing switch toggle request",
    }
  }

  // Explicit job_id collect shortcut
  const jobMatch = raw.match(JOB_ID_RE)
  if (jobMatch && raw.length <= 120 && !TASK_ACTION_RE.test(raw)) {
    return {
      action: "collect",
      mode: "sync",
      profile: "",
      capability: "",
      heavy: false,
      job_id: jobMatch[1],
      reason: `detected job_id ${jobMatch[1]} -> collect job`,
    }
  }

  const looksLikeWorkTask = TASK_ACTION_RE.test(raw)
  const isShortOperational = raw.length <= 90 && !looksLikeWorkTask
  const explicitCommandPrefix = /^(?:\/?(?:doctor|status|stats|heal|setup|wire|config|collect|guide|smoke|upgrade))\b/i.test(raw)

  if (isShortOperational || explicitCommandPrefix) {
    for (const rule of META_RULES) {
      if (rule.re.test(raw)) {
        const extra = {}
        if (rule.action === "guide") {
          extra.popup = /(?:弹窗|弹一下|popup|dialog)/i.test(raw)
        } else if (rule.action === "smoke") {
          extra.live = /(?:真机|真实|live|端到端|e2e)/i.test(raw)
        } else if (rule.action === "upgrade") {
          extra.check_only = /(?:检查更新|有没有新版|查更新|check[- ]?update)/i.test(raw) && !/(?:升级|更新插件|upgrade|self[- ]?update)/i.test(raw)
        }
        return {
          action: rule.action,
          mode: "sync",
          profile: "",
          capability: "",
          heavy: false,
          job_id: jobMatch ? jobMatch[1] : "",
          ...extra,
          reason: rule.reason,
        }
      }
    }
  }

  const inferred = inferProfileAndHeavy(raw, { profile, heavy })

  // Respect per-capability switch gate
  if (inferred.capability && activeSwitches[inferred.capability] === false) {
    return {
      action: "switch_disabled",
      mode: "sync",
      profile: inferred.profile,
      capability: inferred.capability,
      heavy: inferred.heavy,
      job_id: "",
      reason: `capability '${inferred.capability}' is disabled in routing switches`,
      profile_reason: inferred.profile_reason,
      heavy_reason: inferred.heavy_reason,
    }
  }

  let useAsync = false
  let modeReason = "default synchronous dispatch for direct turn completion"

  if (typeof asyncMode === "boolean") {
    useAsync = asyncMode
    modeReason = asyncMode ? "explicitly requested async_mode=true" : "explicitly requested async_mode=false"
  } else if (SYNC_HINT_RE.test(raw)) {
    useAsync = false
    modeReason = "matched explicit synchronous/wait keywords"
  } else if (ASYNC_HINT_RE.test(raw)) {
    useAsync = true
    modeReason = "matched background/async/parallel keywords"
  }

  return {
    action: useAsync ? "dispatch_async" : "dispatch",
    mode: useAsync ? "async" : "sync",
    profile: inferred.profile,
    capability: inferred.capability,
    heavy: inferred.heavy,
    wants_native_veo: inferred.wants_native_veo,
    job_id: "",
    reason: `${inferred.profile_reason}; ${modeReason}`,
    profile_reason: inferred.profile_reason,
    heavy_reason: inferred.heavy_reason,
  }
}
