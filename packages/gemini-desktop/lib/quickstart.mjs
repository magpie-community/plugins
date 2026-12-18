export const QUICKSTART_OVERVIEW = Object.freeze({
  zh: "纯 MCP 工具包（kind: tools，零反代）：将重体力活、Nano Banana 2K 生图、Lyria 3.5 配乐/TTS、16:9 & 9:16 动效 MP4/GIF、Google 实时搜索与按需开启的 YouTube 总结外包给本机官方 Google Gemini 桌面客户端（Gemini.app / Gemini.exe），不抽 Cookie、不改写其他 Agent 配置、不在运行时编译常驻进程。",
  en: "Pure Magpie MCP tools package (kind: tools, zero reverse proxy): offloads Nano Banana 2K images, Lyria 3.5 music/TTS, 16:9 & 9:16 motion MP4/GIF, Google live search, opt-in YouTube summaries, and 4-slot async repo work to your local official Google Gemini Desktop App via a pre-installed external helper binary.",
})

export const QUICKSTART_EXAMPLES = Object.freeze([
  {
    id: "image",
    icon: "🎨",
    title_zh: "画 2K 配图 / 架构图（Nano Banana）",
    title_en: "Nano Banana 2K Image / Cover / Diagram",
    speech_zh: "帮我画一张 2K 暖纸贴纸风封面图，保存到 ./cover.png",
    speech_en: "Draw a 2K warm paper-sticker cover image and save it to ./cover.png",
  },
  {
    id: "video_gif_music",
    icon: "🎬",
    title_zh: "做 16:9 动效 GIF / MP4 & 原创 BGM（Lyria + ffmpeg）",
    title_en: "16:9 Animated GIF / Audio MP4 & Lyria 3.5 BGM",
    speech_zh: "帮我做一个 16:9 的产品演示动图 GIF，配一段赛博摇滚 BGM 保存到 ./demo/",
    speech_en: "Create a 16:9 animated GIF showcase with a custom indie-rock Lyria BGM under ./demo/",
  },
  {
    id: "search_youtube",
    icon: "🔍",
    title_zh: "Google 实时搜索 & YouTube 视频总结（默认关·防注入）",
    title_en: "Google Live Search & Opt-in YouTube Summary",
    speech_zh: "用 Google 搜索最新 Node.js 24 发布特性并附官方来源链接",
    speech_en: "Search Google for the latest Node.js 24 release highlights with official source citations",
  },
  {
    id: "async_pool",
    icon: "⚡",
    title_zh: "4 槽后台并发干重活（审计 / 写代码 / 长 PDF，不卡主窗口）",
    title_en: "4-Slot Async Repo Audit / Refactor / Tests",
    speech_zh: "后台异步帮我全仓做一次安全审计并补单元测试，你前台继续改 UI",
    speech_en: "Run a full codebase security audit and add unit tests in background async mode while we work here",
  },
  {
    id: "ops",
    icon: "🛠️",
    title_zh: "查看 5 项路由开关 / 10 万文件防卡死自愈 / 环境体检",
    title_en: "5 Routing Switches · 100k Cache Self-Heal · Doctor",
    speech_zh: "查看 Gemini 桌面端当前路由开关与槽位状态",
    speech_en: "Inspect current Gemini Desktop routing switches, pool slots, and helper readiness",
  },
])

export function buildGuidePayload({
  version = "1.1.0",
  doctor = null,
  switches = null,
} = {}) {
  return {
    ok: true,
    version,
    overview_zh: QUICKSTART_OVERVIEW.zh,
    overview_en: QUICKSTART_OVERVIEW.en,
    examples: QUICKSTART_EXAMPLES,
    switches: switches || undefined,
    doctor_ok: doctor ? Boolean(doctor.ok) : undefined,
    helper_hint:
      "Install the open-source native helper binary (gemini-ax-helper on macOS / gemini-uia-helper.exe on Windows) or set GEMINI_DESKTOP_HELPER_BIN before dispatching tasks.",
  }
}
