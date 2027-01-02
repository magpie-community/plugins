# river-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

---

## 简体中文

**[River Pilot](https://www.river.ai/pilot) 反代插件**：把你 River 账号里的模型变成标准接口接进 **Magpie（喜鹊）**，在 **DSH、Claude Code、Codex、OpenCode、Cherry Studio** 等任何支持 OpenAI / Anthropic 接口的客户端里直接用 Kimi、DeepSeek、GPT、Claude。

> 这是我做的非官方插件，走 River Pilot 的公开 OAuth 路由（`services.river.ai/river-pilot/v1`），用你自己的 River 账号，**账号风险自负**。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `river-bridge` 安装，或运行 `magpie plugin add river-bridge`。
2. **登录**：运行 `magpie plugin login river-bridge`，二选一：
   - **浏览器登录（推荐）**：会自动打开 River 登录页，用 Google 登录后自动完成。
   - **粘贴授权码（SSH / 远程主机）**：在任意设备的浏览器打开链接并登录，把页面显示的授权码（`code#state`）整串粘贴回来。
3. **选模型**：模型 ID 形如 `river-bridge/moonshotai/Kimi-K3.1-Pro`。在 DSH 里把 provider 指向本机 Magpie 网关（默认 `http://127.0.0.1:3425/v1`，密钥 `magpie`）即可使用。

### 能干什么

- **两种登录方式**：浏览器授权（本机回调）+ 粘贴授权码（官方 `code#state` 格式，或完整回调地址）。
- **自动续期**：刷新令牌轮换，并发请求只刷新一次；新令牌立即写回 Magpie。
- **实时模型列表**：登录后读 River 账号的 `/models`；读不到时回退内置列表。
- **三种协议**：Responses（Kimi、DeepSeek、GPT）、Anthropic Messages（Claude），以及 Magpie 自动把 Chat Completions 翻译成这两种协议。
- **额度卡片**：读取 `/account/limits`，显示 5 小时、每周、每月用量百分比和重置时间。
- **错误可读**：账号被停用、要求官方客户端、要求开数据共享、限流、额度用完，都有中文说明。

### 模型与协议

| 模型 | 上游协议 | 默认列出 |
| --- | --- | --- |
| `moonshotai/Kimi-K3.1-Pro` | Responses | ✅ |
| `deepseek-ai/DeepSeek-V4.1-Flash-1214` | Responses | ✅ |
| `gpt-6.3-astra` | Responses | ✅ |
| `claude-opus-5-6` | Messages | 开关 `include_claude` |
| `gemini-4-neon` | Interactions | 仅展示（Magpie 插件无法转发） |

### 插件选项

- `include_claude`：列出 Claude 模型并按 Messages 协议转发，默认关闭。
- `include_gemini`：列出 Gemini 模型，仅展示、不可调用，默认关闭。

### 常见问题

- **提示 `account_blocked`**：River 停用了这个账号。插件无法绕过，请到 [申诉页](https://services.river.ai/river-pilot/appeal) 申诉或换账号。
- **提示 `client_required`**：River 要求使用官方客户端，拒绝了这次请求。这是上游的限制，不是登录问题。
- **提示 `sharing_required`**：这个模型要求账号开启数据共享，请到官方 River Pilot 里打开。
- **看不到 Claude / Gemini**：默认不列出，用 `magpie plugin options river-bridge '{"include_claude":true}'` 打开。

### 体检

```bash
npx -p river-bridge river-bridge-doctor          # 网络、安装、登录、额度
npx -p river-bridge river-bridge-doctor --chat   # 再真实发一条消息（消耗少量额度）
```

### 说明

- 登录令牌只发给 `services.river.ai`，不会发往其他地址。
- 本插件只转发 Responses 与 Anthropic Messages 两种上游协议；Gemini 的 Interactions 接口不在转发范围内。
- 这是我个人维护的非官方项目，与 River AI 无关联。使用前请阅读 River 的服务条款。

---

## English

**Unofficial [River Pilot](https://www.river.ai/pilot) reverse proxy plugin for Magpie**: sign in with your River account and use its models through standard OpenAI / Anthropic APIs in DSH, Claude Code, Codex, OpenCode, Cherry Studio or any compatible client — Kimi, DeepSeek, GPT and Claude.

> This is my unofficial plugin. It uses River Pilot's public OAuth route (`services.river.ai/river-pilot/v1`) with your own account; **use at your own risk**.

### Quick start

1. **Install**: search `river-bridge` in Magpie, or run `magpie plugin add river-bridge`.
2. **Sign in**: run `magpie plugin login river-bridge` and pick one:
   - **Browser sign-in (recommended)**: opens River's login page; continue with Google and it finishes automatically.
   - **Paste code (SSH / remote)**: open the link on any device, sign in, then paste the code shown (`code#state`).
3. **Pick a model**: ids look like `river-bridge/moonshotai/Kimi-K3.1-Pro`. Point DSH at the local Magpie gateway (`http://127.0.0.1:3425/v1`, key `magpie`).

### Features

- Two sign-in methods: browser loopback and paste-code (`code#state` or full callback URL).
- Automatic token rotation with single-flight refresh and in-flight persistence.
- Live model list from `/models`, falling back to a built-in snapshot.
- Three wire protocols: Responses (Kimi, DeepSeek, GPT), Anthropic Messages (Claude), and Chat Completions translated by Magpie.
- Usage card from `/account/limits` (5-hour, weekly, monthly windows).
- Readable errors for `account_blocked`, `client_required`, `sharing_required`, rate limits and quota exhaustion.

### Options

- `include_claude`: list Claude models and relay them over Messages (off by default).
- `include_gemini`: list Gemini models for reference only; calls cannot be relayed by a Magpie plugin (off by default).

### Notes

- Tokens are only ever sent to `services.river.ai`.
- Only Responses and Anthropic Messages upstream protocols are forwarded; Gemini's Interactions API is out of scope.
- This is my personal unofficial project, not affiliated with River AI. Read River's terms before use.

---

## 开发者 / Developers

- 检查与测试 / Check and test: `npm run check && npm test`
- 选项 / Options: `include_claude`, `include_gemini`
- 上游接口 / Upstream endpoints:
  - `GET /.well-known/oauth-authorization-server/river-pilot`
  - `POST /river-pilot/oauth/token`
  - `GET /river-pilot/v1/models`
  - `POST /river-pilot/v1/responses`
  - `POST /river-pilot/v1/messages`
  - `GET /river-pilot/v1/account/limits`

River、River Pilot 及其图标归 River AI 所有。

## Author

我是 **DaBin**，这个插件是我自己写的。有问题、想报 bug 或有新想法，欢迎在 [X](https://x.com/yedabinbinah) 找我，或直接 [提 issue](https://github.com/DaBinBinah/river-bridge/issues)。

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

MIT License
