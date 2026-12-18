import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const DEFAULT_ROUTING_SWITCHES = Object.freeze({
  image: true,
  music: true,
  video_gif: true,
  google_search: true,
  youtube: false,
})

export const SWITCH_META = Object.freeze({
  image: {
    zh: "图像生成（Nano Banana 2K · image_gen）",
    en: "Image Generation (Nano Banana 2K · image_gen)",
    note_zh: "使用 Gemini 桌面端原生 image_gen 替代内置生图工具进行 2K 生成与编辑",
    note_en: "Route image generation/editing to local Gemini Desktop image_gen",
  },
  music: {
    zh: "音乐与配音（Lyria 3.5 · music_gen / TTS）",
    en: "Music & Voiceover (Lyria 3.5 · music_gen / TTS)",
    note_zh: "使用 Gemini 桌面端原生 Lyria 3.5 生成完整 BGM 与多语种 TTS 旁白",
    note_en: "Route BGM and TTS narration to local Gemini Desktop Lyria 3.5 / TTS",
  },
  video_gif: {
    zh: "视频与 GIF 生成（16:9 / 9:16 动效 MP4 & 调色板 GIF）",
    en: "Video & GIF Generation (16:9 / 9:16 Motion MP4 & Palette GIF)",
    note_zh: "使用桌面端 image_gen + Lyria + ffmpeg 合成带音频 MP4 或动态 GIF（注：官方桌面端暂未开放原生 Veo 扩散视频）",
    note_en: "Compose 16:9/9:16 audio MP4 or palette-optimized GIF via image_gen + Lyria + ffmpeg (official desktop app does not yet expose native Veo)",
  },
  google_search: {
    zh: "Google 实时搜索（google:search + google:browse）",
    en: "Google Live Search (google:search + google:browse)",
    note_zh: "使用 Gemini 桌面端原生 Google 搜索获取实时结果与来源引用，节省主额度",
    note_en: "Route real-time web lookup with citations to Gemini Desktop google:search",
  },
  youtube: {
    zh: "YouTube 搜索与视频总结（youtube_mcp + load_video）",
    en: "YouTube Search & Summary (youtube_mcp + load_video)",
    note_zh: "按需开启：支持搜索视频、抓详情/字幕与看画面总结；默认关闭以隔离不受信任视频字幕中的提示词注入风险",
    note_en: "Opt-in: search videos, fetch details/transcripts, and watch via load_video; disabled by default to mitigate prompt injection from untrusted captions",
  },
})

export function getRoutingConfigPath(env = process.env) {
  if (env.MAGPIE_GEMINI_ROUTING_CONFIG) return env.MAGPIE_GEMINI_ROUTING_CONFIG
  const dir =
    process.platform === "win32"
      ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "gemini-desktop")
      : path.join(os.homedir(), ".local", "state", "gemini-desktop")
  return path.join(dir, "routing_config.json")
}

export function loadRoutingConfig({ configPath = "" } = {}) {
  const p = configPath || getRoutingConfigPath()
  const switches = { ...DEFAULT_ROUTING_SWITCHES }
  if (existsSync(p)) {
    try {
      const raw = JSON.parse(readFileSync(p, "utf8"))
      const src = raw && typeof raw.switches === "object" ? raw.switches : raw
      if (src && typeof src === "object") {
        for (const key of Object.keys(DEFAULT_ROUTING_SWITCHES)) {
          if (typeof src[key] === "boolean") switches[key] = src[key]
        }
      }
    } catch {}
  }
  return {
    config_path: p,
    switches,
    meta: SWITCH_META,
  }
}

export function updateRoutingConfig(patch = {}, { configPath = "" } = {}) {
  const current = loadRoutingConfig({ configPath })
  const next = { ...current.switches }
  const changed = {}

  for (const key of Object.keys(DEFAULT_ROUTING_SWITCHES)) {
    if (typeof patch[key] === "boolean" && next[key] !== patch[key]) {
      next[key] = patch[key]
      changed[key] = patch[key]
    }
  }

  mkdirSync(path.dirname(current.config_path), { recursive: true })
  writeFileSync(
    current.config_path,
    `${JSON.stringify({ updated_at: new Date().toISOString(), switches: next }, null, 2)}\n`,
    "utf8"
  )

  return {
    ok: true,
    config_path: current.config_path,
    changed,
    switches: next,
    meta: SWITCH_META,
  }
}

export function parseSwitchToggleIntent(text) {
  const raw = String(text || "").trim()
  if (!raw) return null

  const wantsView = /(?:查看|看看|列出|显示)?(?:工具)?(?:路由)?开关|(?:show|list|get)\s+(?:routing\s+)?switches|routing\s+config/i.test(raw)
  const wantsEnable = /(?:开启|打开|启用|开一下|enable|turn\s+on)/i.test(raw)
  const wantsDisable = /(?:关闭|关掉|禁用|停用|关一下|disable|turn\s+off)/i.test(raw)

  if (!wantsEnable && !wantsDisable) {
    if (wantsView && raw.length <= 60) {
      return { action: "config_get", patch: {} }
    }
    return null
  }

  const targetVal = wantsEnable && !wantsDisable
  const patch = {}
  if (/(?:全部|所有|all)/i.test(raw)) {
    for (const k of Object.keys(DEFAULT_ROUTING_SWITCHES)) patch[k] = targetVal
  } else {
    if (/(?:youtube|油管|yt)/i.test(raw)) patch.youtube = targetVal
    if (/(?:google\s*搜索|谷歌搜索|网页搜索|搜索|search)/i.test(raw)) patch.google_search = targetVal
    if (/(?:视频|动图|gif|veo|video)/i.test(raw)) patch.video_gif = targetVal
    if (/(?:音乐|配乐|bgm|lyria|配音|tts|music)/i.test(raw)) patch.music = targetVal
    if (/(?:图像|生图|画图|nano\s*banana|image)/i.test(raw)) patch.image = targetVal
  }

  if (Object.keys(patch).length === 0) return null
  return { action: "config_set", patch }
}
