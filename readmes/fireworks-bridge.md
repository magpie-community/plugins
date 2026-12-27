# fireworks-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

---

## 简体中文

**[nexus.fireworks.ai](https://nexus.fireworks.ai/) 反代插件**：把你的 Fireworks Nexus 账号变成标准接口接进 **Magpie**，在 Claude Code、Codex、DSH、OpenCode 等客户端里直接用 DeepSeek、GLM、Kimi、MiniMax 等模型。**Nexus 订阅**和**按量付费**账号都能用。

🎁 免费试用 Nexus Pro 订阅 7 天链接：https://nexus.fireworks.ai/pass?code=ref_xcj44vu54g （邀请链接，需绑卡；7 天后 $8/月，可随时取消）

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `fireworks-bridge` 安装，或运行 `magpie plugin add fireworks-bridge`。国内网络装不上时，先打开 Magpie 插件页的「国内镜像」开关再装。
2. **登录**：运行 `magpie plugin login fireworks-bridge`，三选一：
   - **浏览器登录（推荐）**：网页上点同意，自动登录。
   - **粘贴授权码**：SSH 或没有桌面的机器用，任意设备打开链接，把页面显示的授权码贴回来。
   - **API Key**：粘贴在 [这里](https://nexus.fireworks.ai/settings/api-keys) 创建的 `fw_…`。企业 SSO 账号请用这个。
3. **选模型**：选 `fireworks-bridge/auto`（Fireworks 自动挑模型），或直接选列表里的具体模型。

### 有什么

- **模型列表实时读取**：标准、Fast、Ultra-fast、Flex 线路都有，Priority 是标准模型上的服务档位。
- **三种协议直连**：Chat Completions、Responses、Anthropic Messages，由 Fireworks 原生支持。
- **用量卡片**：本期额度、5 小时窗口、Ultra-fast 加速剩余时间、余额状态、登录到期提醒。
- **三个开关**：显示 Flex 低价线路（默认开）、显示美国区线路、显示全部文本模型。

### 体检 / 排障

```bash
npx -p fireworks-bridge fireworks-bridge-doctor          # 查：网络、安装、登录、额度
npx -p fireworks-bridge fireworks-bridge-doctor --chat   # 再真实发一条消息（耗一点额度）
```

### 提醒

- 只看到 `auto` 一个模型？Pro / Team 套餐默认只能用 Auto，这是 Fireworks 的套餐限制。
- 浏览器和授权码登录拿到的 Key **7 天过期**，不能自动续期，到期前卡片会提醒；想长期用请选 API Key。
- 提示「拒绝了当前网络的访问」？这是 Fireworks 不接受你所在的网络或地区，与登录和 Key 无关，重新登录没有用。
- 余额只显示「可用 / 已用完」，具体金额请点卡片上的「账单」查看。
- Key 只会发给 `api.fireworks.ai`，由 Magpie 保存在本机。
- 非官方插件，与 Fireworks AI 无关，使用时请遵守 Fireworks 的条款，风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

A **reverse proxy plugin for [nexus.fireworks.ai](https://nexus.fireworks.ai/)**: use your Fireworks Nexus account in **Magpie** through standard APIs, and run DeepSeek, GLM, Kimi, MiniMax and more from Claude Code, Codex, DSH, OpenCode and other clients. Works with **Nexus plans** and **pay-as-you-go** accounts.

🎁 Try a Nexus Pro subscription free for 7 days: https://nexus.fireworks.ai/pass?code=ref_xcj44vu54g (referral link; card required, then $8/month, cancel anytime)

### Quick Start (3 Steps)

1. **Install**: search `fireworks-bridge` in Magpie, or run `magpie plugin add fireworks-bridge`. If it won't install from mainland China, turn on the China mirror switch (国内镜像) on Magpie's Plugins page first.
2. **Sign in**: run `magpie plugin login fireworks-bridge` and pick one:
   - **Browser sign-in (recommended)**: approve on the web page and you're done.
   - **Paste a code**: for SSH or headless machines. Open the link on any device and paste back the code it shows.
   - **API key**: paste an `fw_…` key created [here](https://nexus.fireworks.ai/settings/api-keys). Use this for enterprise SSO accounts.
3. **Pick a model**: `fireworks-bridge/auto` lets Fireworks choose, or pick a specific model from the list.

### Features

- **Live model list**: standard, Fast, Ultra-fast and Flex routes; Priority is a service tier on the standard model.
- **Three native APIs**: Chat Completions, Responses and Anthropic Messages.
- **Usage card**: plan allowance, 5-hour window, Ultra-fast time left, credit status and a sign-in expiry reminder.
- **Three switches**: show Flex routes (on by default), show US-only routes, show all text models.

### Diagnostics

```bash
npx -p fireworks-bridge fireworks-bridge-doctor          # network, install, sign-in, quota
npx -p fireworks-bridge fireworks-bridge-doctor --chat   # also send one real message (uses a little quota)
```

### Notes

- Only see `auto`? Fireworks limits Pro and Team plans to Auto by default.
- Keys from the browser and paste-a-code sign-ins **expire after 7 days** and can't be renewed automatically. The card reminds you beforehand; use an API key for long-term use.
- Told that Fireworks refused your network (HTTP 403)? Fireworks isn't accepting your network or region. Your sign-in and key are fine, so signing in again won't help.
- Credit status shows only available or used up. Click Billing on the card for the amount.
- Your key is only sent to `api.fireworks.ai`, and Magpie stores it on your machine.
- Unofficial and not affiliated with Fireworks AI. Follow Fireworks' terms; use at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah)

---

<details>
<summary>开发者 / Developers</summary>

- 检查与测试 / Check and test: `npm run check && npm test`
- 选项 / Options: `show_flex`, `show_us`, `all_models`
- 接口 / Endpoints: `/verifyApiKey`, `/v1/serverless/models`, `/v1/accounts/{account}/nexusPlans`, `…/users/{user}/nexusPlanUsage`, `…/nexusUltrafastStatus`, `/inference/v1/*`

</details>

## 致谢 / Credits

- [Nova42x/opencode-nexus-auth](https://github.com/Nova42x/opencode-nexus-auth)（MIT）：本插件参考并改写自它 / this plugin is based on it
- [magpie-community/plugins](https://github.com/magpie-community/plugins)（MIT）：`opencode2.mjs`，OpenCode 2.x 适配层 / OpenCode 2.x adapter
- [fw-ai/fireconnect](https://github.com/fw-ai/fireconnect)：Fireworks 官方 CLI，登录协议与接口的依据 / the official CLI, reference for the sign-in protocol and APIs

Fireworks、Nexus 及其图标归 Fireworks AI 所有 / Fireworks, Nexus and their logo belong to Fireworks AI.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/fireworks-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/fireworks-bridge/issues)。如果这个项目帮到了你，欢迎点个 ⭐。

MIT License
