# momo-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>

---

## 简体中文

把你在 [Hey Momo](https://hey-momo.com/) 的私人助手 **Momo** 接进 **Magpie**，当普通模型用。

支持流式输出，接好后 **Cherry Studio、DSH、OpenCode** 等任何支持 OpenAI 接口的客户端都能直接和 Momo 聊。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `momo-bridge` 安装，或运行 `magpie plugin add momo-bridge`。
2. **登录**：运行 `magpie plugin login momo`，选 **邮箱验证码登录（推荐）**：填邮箱 → 收邮件 → 填 6 位验证码，完事。
   - 用 Google / Apple 登录 Momo 的，选「浏览器登录」，会弹一个独立窗口让你登录，登好自动关。
   - 没有桌面的服务器，选「粘贴 Cookie」。
3. **开聊**：选 `momo/momo` 就能聊。想调 Momo 的「主动性」，选 `momo/momo-low`（低）、`momo/momo-medium`（中）、`momo/momo-high`（高）。

每个新对话会在 Momo 里开一个侧聊（标题 `Magpie · 第一句话`），上下文 Momo 自己记着，在 Momo App 里也能接着聊。

### 体检 / 排障

```bash
npx -p momo-bridge momo-bridge-doctor          # 查：插件装没装、登没登录、额度还剩多少
npx -p momo-bridge momo-bridge-doctor --chat   # 再真实发一条消息测通不通（耗一点额度）
```

### 提醒

- 需要你自己的 Momo 账号（目前内测邀请制）；每次聊天消耗账号的**每周 Token 额度**，Magpie 里能看到剩多少。
- **主动性是账号级设置**：选了低/中/高，Momo App 里也会跟着变，也影响 Momo 每天主动找你的提醒；选 `momo/momo` 则不改。
- Momo 是私人助手不是裸模型：**不执行客户端的工具 / MCP / Skill**，暂不支持图片和文件；它自己连好的 Gmail、日历等照常能用。
- 发邮件、打电话这类要你点同意的操作，插件不会替你同意，回复里会给 App 链接让你去点。
- 走 Momo 网页端接口的非官方插件，请仅个人自用、风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

Use your personal **Momo** assistant from [Hey Momo](https://hey-momo.com/) inside **Magpie** like any regular model.

Streaming supported — once set up, **Cherry Studio, DSH, OpenCode** and any OpenAI-compatible client can chat with Momo.

### Quick Start (3 Steps)

1. **Install**: search `momo-bridge` in Magpie, or run `magpie plugin add momo-bridge`.
2. **Sign in**: run `magpie plugin login momo` and pick **Email code sign-in (recommended)**: enter your email → get the mail → type the 6-digit code. Done.
   - Signed up with Google / Apple? Pick "Browser sign-in": a separate window opens and closes itself after you sign in.
   - Headless server? Pick "Paste cookie".
3. **Chat**: pick `momo/momo`. To set Momo's initiative, pick `momo/momo-low`, `momo/momo-medium` or `momo/momo-high`.

Each new conversation becomes a Momo side chat (titled `Magpie · <first message>`); Momo keeps the context, and you can continue it in the Momo app.

### Diagnostics

```bash
npx -p momo-bridge momo-bridge-doctor          # installed? signed in? how much quota is left?
npx -p momo-bridge momo-bridge-doctor --chat   # also send one real message (uses a little quota)
```

### Notes

- You need your own Momo account (invite-only beta). Chats use your account's **weekly token allowance**, shown in Magpie.
- **Initiative is an account-wide setting**: picking low/medium/high also changes it in the Momo app and affects Momo's daily check-ins; `momo/momo` leaves it alone.
- Momo is a personal assistant, not a raw model: it **does not run client tools / MCP / skills**, and images and files are not supported yet. Its own connections (Gmail, Calendar…) still work.
- Actions that need your approval (sending email, calls…) are never approved by the plugin; the reply links to the app instead.
- Unofficial plugin using Momo's web APIs — personal use only, at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah)

---

<details>
<summary>开发者 / Developers</summary>

- 独立本地服务 / Standalone server: `MOMO_COOKIE='name=value; …' npx -p momo-bridge momo-bridge-api` → `http://127.0.0.1:3499/v1/chat/completions`（env: `MOMO_BRIDGE_API_KEY`, `PORT`, `MOMO_SIDE_CHATS=0`, `MOMO_FAST=1`, `MOMO_SHOW_ACTIVITY=0`, `MOMO_INCLUDE_SYSTEM=1`）
- 插件选项 / Options: `side_chats`（默认开）, `fast`, `show_activity`（默认开）, `include_system`
- 请求体可写 / Request field: `"proactivity": "low" | "medium" | "high"`
- 接口 / Endpoints: `POST /api/auth/code/start|verify`, `POST /api/threads/{id}/messages`, SSE `GET /api/threads/{id}/events`, `GET|POST /api/settings/levels`, `GET /api/tokens`
- `npm run check && npm test`

</details>

## Author

**DaBin** — X [@yedabinbinah](https://x.com/yedabinbinah) · GitHub [DaBinBinah](https://github.com/DaBinBinah)

MIT License
