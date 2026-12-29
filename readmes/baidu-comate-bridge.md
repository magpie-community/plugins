# baidu-comate-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

把百度文心快码（Baidu Comate）接入 **Magpie / OpenCode** 的插件，也自带一个独立的本地 OpenAI 兼容代理。

> **为什么推荐用 Baidu Comate？**
> 25,000 积分/月大概有 10 亿 Token，与百度搭子 Pro 共用；DuMate 反代速度不稳定，建议用 Baidu Comate，速度稳定，而且模型满血。
>
> *说明：本插件通过 Comate 私有接口直连后端，非官方出品，仅供个人自用自己的账号，风险自负。*

## 能干什么

- **登录超省事（4 种方式任选）**：
  1. **官网一键授权（最推荐）**：点登录会打开 Comate 网页，点一下确认就自动拿到 License，不用抓包也不用折腾 Cookie。
  2. **自动读取本机登录**：电脑上装了 Comate 客户端、VS Code 插件，或者 Magpie 里已经登过百度账号，直接一键复用。
  3. **手动贴 License**：去 [个人中心](https://comate.baidu.com/zh/user) 复制 License 贴进来就行。
  4. **贴百度 Cookie（可选）**：顺便解锁积分余额卡片，随时看剩余积分。
- **自动拉最新模型**：每次自动从官方拉你账号能用的模型（DeepSeek V4、Kimi K3、GLM-5、ERNIE 5.5、MiniMax M3 等），上下文长度和积分倍率自动同步。
- **支持免费的 Auto-Free**：积分用完后，可以选官方免费的轻量模型 Auto-Free 继续用，不支持图片，每小时有限额；也可以在插件设置里打开「积分用完自动切到 Auto-Free」，默认关闭
- **该有的能力都有**：流式输出、深度思考、看图、调工具（支持 XML 和虚拟 MCP 两种模式）、多轮对话自动续接（省流量也更快）。
- **也能脱离 Magpie 单独用**：自带本地 OpenAI 接口代理，想接别的客户端直接起一个就能用。
- **零依赖**：纯 ESM 写法，装上就能跑，支持 Bun 和 Node.js ≥ 18。

## 怎么安装

### 在 Magpie 里用

```bash
magpie plugin add baidu-comate-bridge
```

装好后在 Magpie 供应商里选 **文心快码 Comate**，点「官网一键设备授权」登一下就能开始用。

### 单独起本地 OpenAI 代理

```bash
COMATE_LICENSE=<你的License> PORT=8181 node bin/baidu-comate-api.mjs
# 接口地址：http://127.0.0.1:8181/v1
```

如果本机已经登录过 Comate 客户端，不传 `COMATE_LICENSE` 也能自动读取。想在积分用完时自动切到 Auto-Free，加上 `COMATE_AUTO_FREE=true`。

## 本地测试

```bash
npm run check
npm test
```

---

## English Summary

Unofficial Magpie / OpenCode provider plugin and standalone OpenAI-compatible proxy for **Baidu Comate (文心快码)**.

- **Why Comate**: 25,000 points/month (~1B tokens, shared with Baidu DuMate Pro) with stable speed and full-strength models.
- **Zero runtime dependencies** (pure ESM, Bun & Node.js ≥ 18).
- **4 sign-in options**: official one-click device authorization, local Comate.app / Magpie credential reuse, manual License paste, and optional Baidu Cookie paste (for the points balance card).
- **Auto-Free**: once your points run out, pick Comate's free lightweight Auto-Free model (no images, hourly allowance), or let an opt-in setting (`COMATE_AUTO_FREE=true` for the proxy) switch to it automatically.
- **Capabilities**: live model catalog (with context window and point multiplier), multi-turn session reuse, XML / virtual MCP tool calling, inline image input, and a standalone `baidu-comate-api` OpenAI proxy.
- **Disclaimer**: Uses Comate's private SaaS endpoints for personal use only; account risk is your own.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/baidu-comate-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/baidu-comate-bridge/issues)。

## License

MIT
