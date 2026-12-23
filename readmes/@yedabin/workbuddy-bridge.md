# workbuddy-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>

---

## 简体中文

**[workbuddy.ai](https://www.workbuddy.ai/) 反代插件**：把你的 WorkBuddy 国际版账号变成标准接口接进 **Magpie**，在 OpenCode、Pi 等客户端里直接用里面的 GPT、Gemini、GLM、Kimi、MiniMax、Hy3 等模型。

> ⚠️ 早期版本：登录页和接口连通性已实测，登录后的对话、模型列表和积分卡片只通过了模拟测试，**还没有用真实账号验证**。遇到问题欢迎提 [Issue](https://github.com/DaBinBinah/workbuddy-bridge/issues)。

### 怎么用（3 步）

1. **安装**：运行 `magpie plugin add @yedabin/workbuddy-bridge`。
   npm 上不带 `@yedabin/` 的 `workbuddy-bridge` 是别人的另一个项目，别装错。
2. **登录**：运行 `magpie plugin login workbuddy-bridge`，二选一：
   - **浏览器登录（推荐）**：在网页上登录，完成后自动继续，之后自动续期。
   - **API Key**：粘贴在 [这里](https://www.workbuddy.ai/profile/keys) 创建的 Key。
3. **选模型**：在模型列表里选 `workbuddy-bridge/…`。

### 有什么

- **实时模型列表**：读取你账号自己的列表，标出积分倍率和 0 积分模型。
- **仅免费模型**开关：付费模型的请求在本机就被拦下，不消耗积分。
- **积分卡片**：套餐积分、额外积分、团队积分和重置时间。
- **团队账号**：在登录页选团队即可，和个人账号互不覆盖。

### 限制

- **Claude Code、Codex、DSH 可能用不了**：WorkBuddy 会拒绝它识别出的其他客户端提示词（错误 11128）。本插件如实标识自己，不改写提示词，也不伪造官方客户端的上报数据来绕过。
- 只支持国际版 workbuddy.ai，不支持国内版。
- 没有自动签到。
- API Key 登录看不到积分，请到 [用量页](https://www.workbuddy.ai/profile/usage) 查看。

### 体检 / 排障

```bash
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor          # 查：网络、安装、登录、积分
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor --chat   # 再真实发一条消息（可能耗一点积分）
```

### 提醒

- 登录令牌和 Key 只会发给 `www.workbuddy.ai`，由 Magpie 保存在本机。
- 非官方插件，与腾讯和 WorkBuddy 无关。在官方客户端之外使用账号可能违反其条款，账号有被限制的风险，请自行判断。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

A **reverse proxy plugin for [workbuddy.ai](https://www.workbuddy.ai/)**: use your WorkBuddy AI (international) account in **Magpie** through a standard API, and run its GPT, Gemini, GLM, Kimi, MiniMax and Hy3 models from OpenCode, Pi and other clients.

> ⚠️ Early release: the sign-in page and connectivity were checked against the live service. Chat, the model list and the credits card have only passed mock tests and are **not yet verified with a real account**. Please report problems in [Issues](https://github.com/DaBinBinah/workbuddy-bridge/issues).

### Quick Start (3 Steps)

1. **Install**: `magpie plugin add @yedabin/workbuddy-bridge`.
   The unscoped `workbuddy-bridge` on npm is someone else's project.
2. **Sign in**: `magpie plugin login workbuddy-bridge`, then pick one:
   - **Browser sign-in (recommended)**: sign in on the web page; it continues by itself and renews automatically.
   - **API key**: paste a key created [here](https://www.workbuddy.ai/profile/keys).
3. **Pick a model**: choose any `workbuddy-bridge/…` model.

### Features

- **Live model list** from your own account, with credit multipliers and 0-credit models marked.
- **Free models only** switch: requests for paid models are stopped locally, so no credits are spent.
- **Credits card**: plan, extra and team credits, with the reset time.
- **Team accounts**: pick the team on the sign-in page; it stays separate from your personal account.

### Limits

- **Claude Code, Codex and DSH may not work**: WorkBuddy rejects prompts it recognizes from other clients (error 11128). This plugin identifies itself honestly. It doesn't reword prompts or fake the official client's activity reports to get around that.
- International workbuddy.ai only, not the China build.
- No automatic check-in.
- Credits aren't available with an API key; see the [usage page](https://www.workbuddy.ai/profile/usage).

### Diagnostics

```bash
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor          # network, install, sign-in, credits
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor --chat   # also send one real message (may use a few credits)
```

### Notes

- Your tokens and keys are only sent to `www.workbuddy.ai`, and Magpie stores them on your machine.
- Unofficial and not affiliated with Tencent or WorkBuddy. Using an account outside the official client may break its terms and could get the account restricted. Use at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah)

---

<details>
<summary>开发者 / Developers</summary>

- 检查与测试 / Check and test: `npm run check && npm test`
- 选项 / Option: `free_only`
- 接口 / Endpoints: `/v2/plugin/auth/*`, `/v2/plugin/login/account`, `/v3/config`, `/v2/chat/completions`, `/billing/meter/*`

</details>

## 致谢 / Credits

- [morning-start/magpie-workbuddy](https://github.com/morning-start/magpie-workbuddy) 与 / and [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT）：接口协议的参考来源，`opencode2.mjs` 适配层来自后者 / reference for the protocol; the `opencode2.mjs` adapter comes from the latter

WorkBuddy 及其图标归腾讯所有 / WorkBuddy and its logo belong to Tencent.

## Author

**DaBin** — X [@yedabinbinah](https://x.com/yedabinbinah) · GitHub [DaBinBinah](https://github.com/DaBinBinah)

MIT License
