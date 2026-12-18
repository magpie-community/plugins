# @magpie-community/tools-gemini-desktop

纯 Magpie `kind: "tools"` MCP 工具包（**零反代**）：让接入 Magpie 的任意 AI Agent 把重体力活、Nano Banana 2K 生图、Lyria 3.5 配乐/TTS、16:9 & 9:16 动效 MP4/GIF、Google 实时搜索与按需开启的 YouTube 总结外包给本机官方 Google Gemini 桌面客户端（`Gemini.app` / `Gemini.exe`）。

## 安全与架构边界

- **只包含 MCP Tools（`kind: "tools"`）**：由 Magpie 统一将工具暴露给已连接的 Agent，**不改写** `~/.claude.json`、`~/.codex/*`、Cursor、OpenCode 等任何外部配置文件。
- **无后台自更新**：不访问远端 `VERSION`，不执行 `git pull` 或 `npm install -g`，所有版本更新统一走 `magpie-community/plugins` 仓库发布。
- **无运行时编译与常驻进程**：不附带 Swift / C# 源码编译逻辑，不启动常驻 daemon；按需单次调用用户预先安装的外部原生辅助程序（macOS `gemini-ax-helper` / Windows `gemini-uia-helper.exe`，或由 `GEMINI_DESKTOP_HELPER_BIN` 指定路径）。
- **零反代**：不抽 Cookie、不碰 OAuth Token、不走 Chrome CDP、无本地 HTTP 代理或公网隧道。

## 10 个 MCP 工具

| 工具 | 作用 |
| :--- | :--- |
| `auto` | 智能口语总入口：按内容自动识别档位并检查 5 项共享开关，内置 35 秒防超时分段盾 |
| `dispatch` | 同步派发（内置 35 秒安全点：快任务一把出结果，慢任务自动返回 `job_id` 防 60 秒 MCP 超时） |
| `dispatch_async` | 立即返回 `job_id` 的 4 槽后台异步派发 |
| `collect` | 收取异步结果（单次 `wait_sec` 封顶 40 秒防客户端超时） |
| `status` | 查看 4 槽并发池状态、已挂载目录与外部辅助程序就绪状态 |
| `stats` | 查看 7 天外包统计、节省 Token 估算与 10 万文件防卡死清理记录 |
| `config` | 查看或切换 5 项路由开关（`image`、`music`、`video_gif`、`google_search` 默认开；`youtube` 默认关防提示词注入） |
| `heal` | 回收失效槽位租约、按时间顺序清理最老纯缓存防止触发 Gemini 10 万文件备份超限 |
| `doctor` | 只读环境体检（检查辅助程序路径、Gemini 桌面端、权限与已挂载目录） |
| `guide` | 只读返回功能概览与 5 条常用口语示例 |

## 前置准备

1. 安装并登录官方 Google Gemini 桌面端（`Gemini.app` / `Gemini.exe`），在桌面端连接你的工作目录。
2. 安装开源外部辅助程序（macOS `~/.local/share/antigravity-turbo/core/gemini-ax-helper` 或 Windows `%LOCALAPPDATA%\antigravity-turbo\core\gemini-uia-helper.exe`），或设置环境变量 `GEMINI_DESKTOP_HELPER_BIN`。
3. 调用 `doctor` 确认 `ok: true` 后即可开始使用。
