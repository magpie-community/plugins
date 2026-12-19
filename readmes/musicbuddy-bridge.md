# Musicbuddy-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

[MusicBuddy](https://www.musicbuddy.cn/)（腾讯音乐人 AI 音乐创作平台）的 **Magpie / OpenCode Provider 插件**，将 MusicBuddy 网页端 **AG-UI** 协议反代为标准 OpenAI 兼容接口（`/v1/chat/completions` 与 `/v1/audio/speech`）。

> 非官方社区插件，走 MusicBuddy 网页端私有协议，使用需自备已开通内测资格的 MusicBuddy 账号，账号风险自负。

## 核心能力

- **三种登录方式**：
  1. **微信扫码登录**：内置纯 HTTP 本地二维码页，微信扫码确认即完成，无需额外浏览器二进制。
  2. **浏览器登录（QQ / 微信 / 手机号）**：拉起隔离临时 Chromium 窗口自动读取 `localStorage.musicBuddyHeaderToken`，登录后自动关闭窗口。
  3. **手动粘贴 Token**：适合无桌面 Linux 服务器，直接粘贴 `musicBuddyHeaderToken`。
- **10 个实时同步模型**（`GET /api/agui/models`，60 秒缓存 + 内置兜底）：
  - **对话 / 作词（7 个）**：`ds-v4.1-flash-official`、`tokenhub-glm-5.3-flash-conversation`、`glm-5.3`、`kimi-k2.8-preview`、`tokenhub-kimi-k3.1-pro`、`versea`（词海）、`wenqu`（文曲），支持 `reasoning_content` 流式输出。
  - **AI 作曲（3 个）**：`tme-standard`（未音）、`mureka_9.5`、`mureka_8`，通过 `POST /v1/audio/speech` 生成并流式返回 MP3。**注意：每首歌曲都会消耗账号积分，插件会自动向 MusicBuddy 确认费用卡片；为防止 Agent 误刷积分，需手动开启默认关闭的 `audio_auto_confirm` 选项后才会允许调用 `/v1/audio/speech`。**
- **多轮会话与稳定性**：按对话前缀哈希复用 AG-UI `threadId`，遇到 `409 run_in_progress` 或 `unknown_session` 自动新建会话重试，内置 SSE 空闲看门狗。
- **积分额度卡与每日 1000 积分**：实时展示可用积分、冻结积分、即将过期积分与套餐名；按上海业务日每账号自动触发一次 `POST /api/session/bootstrap` 领取每日登录奖励。
- **可选工具桥接（`tool_bridge`）**：在 Magpie 选项中开启后，通过 `<client_tools>` / `<client_tool_call>` 协议桥接 OpenAI `tools`，兼容 Claude Code / OpenCode / DSH 等编码 Agent。
- **零运行时依赖**：纯 ESM，兼容 Bun（Magpie 宿主）与 Node.js >= 18。

## 安装与使用

### 在 Magpie 中使用

```bash
# 从本地目录安装测试
magpie plugin add ./Musicbuddy-bridge

# 或从 npm 安装（发布后）
magpie plugin add musicbuddy-bridge

# 登录并启用
magpie plugin login musicbuddy
magpie provider on musicbuddy
magpie provider test musicbuddy
```

### 独立本地代理（无需 Magpie）

> 提示：MusicBuddy 网关对 TLS 指纹敏感，建议使用 `bun` 运行独立代理。为防止本地网页跨站或 DNS 重绑定盗刷积分，代理默认校验 `Host`、`Origin` 与 `Content-Type: application/json`，并在配置 `MUSICBUDDY_TOKEN` 时强制要求 `Authorization: Bearer <MUSICBUDDY_API_KEY>`（未设置时启动会自动生成随机密钥）。

```bash
# 基础对话代理
MUSICBUDDY_TOKEN="<your_token>" MUSICBUDDY_API_KEY="<local_secret>" bun bin/musicbuddy-bridge-api.mjs

# 如需允许 /v1/audio/speech 自动确认作曲报价并扣分，额外设置：
MUSICBUDDY_AUDIO_AUTO_CONFIRM=1 MUSICBUDDY_TOKEN="<your_token>" MUSICBUDDY_API_KEY="<local_secret>" bun bin/musicbuddy-bridge-api.mjs
```

## 开发与测试

```bash
npm run check
npm test
```

---

## English Summary

**Musicbuddy-bridge** is an unofficial, zero-dependency ESM Magpie / OpenCode provider plugin that proxies Tencent Music's [MusicBuddy](https://www.musicbuddy.cn/) AG-UI web protocol into OpenAI-compatible `/v1/chat/completions` (7 text/lyrics models with `reasoning_content` and optional prompt `tool_bridge`) and `/v1/audio/speech` (3 music generation models returning MP3).

- **Music generation points notice**: Each `/v1/audio/speech` request spends MusicBuddy account points and automatically confirms the upstream price card. To prevent accidental point spend, automatic confirmation is **off by default** and must be enabled explicitly via the `audio_auto_confirm` plugin option (or `MUSICBUDDY_AUDIO_AUTO_CONFIRM=1` in the standalone proxy).
- **Standalone proxy security**: `bin/musicbuddy-bridge-api.mjs` enforces `Host` allowlisting, rejects browser `Origin` headers, requires `Content-Type: application/json` on `POST`, and requires a `Bearer` API key (`MUSICBUDDY_API_KEY`, or auto-generated per run) whenever `MUSICBUDDY_TOKEN` is configured.

- **Sign-in methods**: WeChat QR (local HTTP page), isolated Chromium browser sign-in (QQ/WeChat/Phone), or manual token paste.
- **Usage & daily points**: Displays available/frozen/expiring points and automatically triggers daily login bootstrap once per Asia/Shanghai business day.
- **Disclaimer**: Unofficial private-protocol integration; use at your own account risk.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/Musicbuddy-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/Musicbuddy-bridge/issues)。

## License

MIT
