# xiaohuanxiong-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**GitHub：[https://github.com/DaBinBinah/xiaohuanxiong-bridge](https://github.com/DaBinBinah/xiaohuanxiong-bridge)**

把商汤小浣熊（`xiaohuanxiong.com`）直接接进 Magpie / OpenCode，不用开官方客户端，macOS / Windows / Linux 都能直接用，Cherry Studio、DSH、Claude Code、Codex 等客户端都能连；同时也自带一个独立的 OpenAI 兼容本地代理（零第三方运行时依赖，支持 Node.js >= 18 和 Bun）。

> 非官方项目，与商汤科技（SenseTime）无任何关系。仅供个人学习与自用，请遵守上游服务条款，账号风险自负。

## 功能特性

- **三种登录方式**
  1. **浏览器 OAuth 自动回调**：打开小浣熊授权页，确认授权后自动回跳本地 `127.0.0.1` 回调地址，无需安装客户端或手动复制链接。
  2. **只读复用本机桌面端登录态**：自动发现 macOS `~/Library/Application Support/office-raccoon/agent/config/auth.json`、Windows `%USERPROFILE%\.office-raccoon\agent\config\auth.json` 或旧版 `~/.box-agent/config/auth.json`，严格只读、不消耗客户端 `refresh_token`。
  3. **手动粘贴回调链接 / Token**：支持 `office-raccoon://auth/callback?code=...`、裸 JWT `access_token` 或 JSON `{ access_token, refresh_token }`。
- **动态模型目录与思考档位映射**
  - 实时同步 `/api/web/llm/v2/model_catalog`（上下文、最大输出、视觉/思考标签、积分倍率、限免标记）。
  - 自动把标准 OpenAI `reasoning_effort`（`minimal` / `low` / `medium` / `high` / `max` / `off`）映射为小浣熊私有字段 `raccoon_thinking_level`（`level_1`..`level_5`）并移除原始 `reasoning_effort`。
- **完整协议与风控适配**
  - 单飞 Token 刷新 + `auth.refresh` + `client.auth.set` 持久化写回，重启不掉登录。
  - 自动注入会话与轮次头（`X-RACCOON-Call-Kind`、`X-RACCOON-Session-ID`、`X-RACCOON-Turn-ID`）。
  - 流式 SSE 与非流式 JSON 响应自动将上游内部模型名重写为下游请求的 `model`。
  - 识别错误码 `200109` 临时限制，返回标准 `429` + `Retry-After: 10800`（3 小时冷却）。
- **积分卡片与每日积分状态**
  - 查询 `/api/web/points/v1/balance`（403 自动回退 `/api/web/office/v3/setting_info`）与 `/api/web/points/v2/bills`，展示每日池与总积分余额。
  - 支持 Magpie 自动签到检查。小浣熊仍自动发放积分的账号，按当天实际到账记录显示结果；需要验证的账号可从用量卡片打开官网领取。
- **独立 OpenAI 兼容本地代理（无需 Magpie 也可单独运行）**
  - 提供 `GET /healthz`、`GET /v1/models`、`POST /v1/chat/completions`、`GET /v1/usage`。

## 在 Magpie 中使用

```bash
magpie plugin add xiaohuanxiong-bridge
magpie plugin login xiaohuanxiong
```

### 每日积分怎么领？

1. 在 Magpie 的小浣熊账号卡片开启「自动签到」。同一账号同时发起的检查只执行一次。账单还没显示入账时，插件会请求 Magpie 在 30 分钟后再查。
2. 如果提示需要验证，打开「用量 → 概览」，刷新对应账号的卡片，点「领取每日积分」。按钮只打开[小浣熊官网](https://xiaohuanxiong.com/work)，不传登录凭证。请确认浏览器里是同一账号，在北京时间当天 24:00 前完成验证。旧版 Magpie 或插件重启后看不到按钮时，可直接到官网「资源用量 › 积分明细 › 每日积分领取」。
3. 领完后刷新用量卡片，查到当天入账记录后按钮就会消失。Magpie 可能仍显示上次签到的「需要验证码」，这不是实时状态。以官网积分明细为准，已到账就不用再领。

## 独立本地代理模式

```bash
# 1. 浏览器 OAuth 登录（凭证保存至 ~/.config/xiaohuanxiong-bridge/credentials.json，权限 0600）
npm run login

# 2. 启动本地 OpenAI 兼容代理（默认 http://127.0.0.1:28191）
npm run api

# 或直接只读复用本机官方桌面端登录态
node bin/xiaohuanxiong-bridge-api.mjs --use-desktop --port 28191
```

验证：

```bash
curl -s http://127.0.0.1:28191/v1/models
curl -sN -H 'Content-Type: application/json' \
  -d '{"model":"sn-glm-5-3-flash","messages":[{"role":"user","content":"你好"}],"stream":true}' \
  http://127.0.0.1:28191/v1/chat/completions
```

## 测试

```bash
npm test
```

---

## English

Unofficial **Magpie / OpenCode provider plugin** and **standalone OpenAI-compatible local proxy** for SenseTime Raccoon (`xiaohuanxiong.com`). Zero runtime dependencies, compatible with Node.js >= 18 and Bun.

- **Auth**: Browser loopback OAuth, read-only desktop `auth.json` reuse, or manual callback URL / JWT / JSON import, with single-flight refresh and Magpie `client.auth.set` persistence.
- **Daily credits**: Enable automatic check-in on the Magpie account card. Automatic grants are verified against today's bills (Beijing time). If verification is required, go to **Usage → Overview**, refresh the card and click **Claim daily credits**, or visit [Raccoon](https://xiaohuanxiong.com/work) with the same account. The button opens the website without passing credentials. Complete verification yourself, then refresh Usage. The last check-in message may remain after the button disappears. If today's grant is in your Raccoon credit history, you're done.
- **Protocol**: Dynamic `/api/web/llm/v2/model_catalog`, `reasoning_effort` → `raccoon_thinking_level` mapping, session/turn headers, SSE model rewriting, and `200109` 3-hour `429` cooldown handling.
- **Standalone Proxy**: `xiaohuanxiong-bridge-api` exposes `/healthz`, `/v1/models`, `/v1/chat/completions`, and `/v1/usage`.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/xiaohuanxiong-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/xiaohuanxiong-bridge/issues)。
