# workbuddy-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>

---

## 简体中文

**[workbuddy.ai](https://www.workbuddy.ai/) 反代插件**：把你的 WorkBuddy 国际版账号变成标准接口接进 **Magpie**，在 OpenCode、Pi 等客户端里直接用里面的 GPT、Gemini、GLM、Kimi、MiniMax、Hy3 等模型。

> ✅ 2026-12-24 用国际版免费账号实测：登录、实时模型列表、积分卡片、对话、流式和工具调用都正常。Pro 模型和 API Key 登录还没有实测。

### 怎么用（3 步）

1. **安装**：运行 `magpie plugin add @yedabin/workbuddy-bridge`。
   npm 上不带 `@yedabin/` 的 `workbuddy-bridge` 是别人的另一个项目，别装错。
2. **登录**：运行 `magpie plugin login workbuddy-bridge`，二选一：
   - **浏览器登录（推荐）**：在网页上登录，完成后自动继续，之后自动续期。
   - **API Key**：粘贴在 [这里](https://www.workbuddy.ai/profile/keys) 创建的 Key。
3. **选模型**：在模型列表里选 `workbuddy-bridge/…`。

### 有什么

- **实时模型列表**：读取你账号自己的最新列表，标出积分倍率；名字后面带「（限免）」的当前 0 积分，带「（Pro）」的只有付费套餐能用。
- **仅限免模型**开关：付费模型的请求在本机就被拦下，不消耗积分。
- **积分卡片**：套餐积分、额外积分、团队积分和重置时间。
- **每日签到**：在 Magpie「用量」页的 WorkBuddy Bridge 账号下点「自动签到」，每天自动领一次签到积分，也可以点「立即签到」。供应商编辑页的「高级 → 路由」里也有同一个开关。默认关闭；WorkBuddy 没有签到活动时不会领取。
- **团队账号**：在登录页选团队即可，和个人账号互不覆盖。

### 限制

- **Claude Code、Codex、DSH 可能用不了**：WorkBuddy 会拒绝它识别出的其他客户端提示词（错误 11128），本插件不改写提示词。
- 只支持国际版 workbuddy.ai，不支持国内版。
- 签到要用浏览器登录的账号，API Key 不行。如果被 WorkBuddy 的安全检查拦下，当天不再重试，请到官方客户端签到。
- API Key 登录看不到积分，请到 [用量页](https://www.workbuddy.ai/profile/usage) 查看。

### 体检 / 排障

```bash
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor          # 查：网络、安装、登录、积分
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor --chat   # 再真实发一条消息（可能耗一点积分）
```

### 提醒

- 登录令牌和 Key 只会发给 `www.workbuddy.ai`，由 Magpie 保存在本机。
- 非官方插件，与腾讯和 WorkBuddy 无关。WorkBuddy 只接受官方客户端格式的请求，所以本插件按国际版桌面端的格式发送请求头（末尾注明本插件）。这可能违反其条款，账号有被限制的风险，也可能随官方更新失效，请自行判断。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

A **reverse proxy plugin for [workbuddy.ai](https://www.workbuddy.ai/)**: use your WorkBuddy AI (international) account in **Magpie** through a standard API, and run its GPT, Gemini, GLM, Kimi, MiniMax and Hy3 models from OpenCode, Pi and other clients.

> ✅ Tested on 2026-12-24 with a free international account: sign-in, live models, credits card, chat, streaming and tool calls all work. Pro models and API-key sign-in haven't been tested.

### Quick Start (3 Steps)

1. **Install**: `magpie plugin add @yedabin/workbuddy-bridge`.
   The unscoped `workbuddy-bridge` on npm is someone else's project.
2. **Sign in**: `magpie plugin login workbuddy-bridge`, then pick one:
   - **Browser sign-in (recommended)**: sign in on the web page; it continues by itself and renews automatically.
   - **API key**: paste a key created [here](https://www.workbuddy.ai/profile/keys).
3. **Pick a model**: choose any `workbuddy-bridge/…` model.

### Features

- **Live model list** from your own account, with credit multipliers. 「（限免）」 after a name means it currently costs 0 credits; 「（Pro）」 means paid plans only.
- **Free models only** switch: requests for paid models are stopped locally, so no credits are spent.
- **Credits card**: plan, extra and team credits, with the reset time.
- **Daily check-in**: click Auto check-in under the WorkBuddy Bridge account on Magpie's Usage page and it claims the daily credits once a day; Check in now does it right away. The same switch is in the provider's editor under Advanced → Routing. Off by default, and it claims nothing when WorkBuddy has no check-in event.
- **Team accounts**: pick the team on the sign-in page; it stays separate from your personal account.

### Limits

- **Claude Code, Codex and DSH may not work**: WorkBuddy rejects prompts it recognizes from other clients (error 11128), and this plugin doesn't reword prompts.
- International workbuddy.ai only, not the China build.
- Check-in needs a browser sign-in, not an API key. If WorkBuddy's security check blocks it, the plugin doesn't retry that day; check in from the official app instead.
- Credits aren't available with an API key; see the [usage page](https://www.workbuddy.ai/profile/usage).

### Diagnostics

```bash
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor          # network, install, sign-in, credits
npx -p @yedabin/workbuddy-bridge workbuddy-bridge-doctor --chat   # also send one real message (may use a few credits)
```

### Notes

- Your tokens and keys are only sent to `www.workbuddy.ai`, and Magpie stores them on your machine.
- Unofficial and not affiliated with Tencent or WorkBuddy. WorkBuddy only accepts requests in its own client's format, so this plugin sends the international desktop app's headers (with this plugin's name at the end). That may break its terms, could get your account restricted, and may stop working when WorkBuddy changes. Use at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah)

---

<details>
<summary>开发者 / Developers</summary>

- 检查与测试 / Check and test: `npm run check && npm test`
- 选项 / Option: `free_only`
- 接口 / Endpoints: `/v2/plugin/auth/*`, `/v2/plugin/login/account`, `/v3/config`, `/v2/chat/completions`, `/billing/meter/*`

</details>

## 致谢 / Credits

- [morning-start/magpie-workbuddy](https://github.com/morning-start/magpie-workbuddy)（MIT）：接口协议的参考 / protocol reference
- [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT）：接口协议和每日签到的参考，`opencode2.mjs` 适配层来自这里 / reference for the protocol and daily check-in, and source of the `opencode2.mjs` adapter
- [sabercomo/magpie-workbuddy-plus](https://github.com/sabercomo/magpie-workbuddy-plus)（MIT）：国际版模型与 Pro 专属标记的参考 / reference for international models and Pro-only marks

WorkBuddy 及其图标归腾讯所有 / WorkBuddy and its logo belong to Tencent.

## Author

**DaBin** — X [@yedabinbinah](https://x.com/yedabinbinah) · GitHub [DaBinBinah](https://github.com/DaBinBinah)

MIT License
