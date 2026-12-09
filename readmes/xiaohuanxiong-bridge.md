# xiaohuanxiong-bridge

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
  - 适配 2026-12-09 起的每日积分人机验证策略，检测 `daily_point_claim` 状态并提示手动领取。
- **独立 OpenAI 兼容本地代理（无需 Magpie 也可单独运行）**
  - 提供 `GET /healthz`、`GET /v1/models`、`POST /v1/chat/completions`、`GET /v1/usage`。

## 在 Magpie 中使用

```bash
# 从 npm 安装（发布后）或直接指向本地目录联调
magpie plugin add ./xiaohuanxiong-bridge
magpie plugin login xiaohuanxiong
```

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
- **Protocol**: Dynamic `/api/web/llm/v2/model_catalog`, `reasoning_effort` → `raccoon_thinking_level` mapping, session/turn headers, SSE model rewriting, and `200109` 3-hour `429` cooldown handling.
- **Standalone Proxy**: `xiaohuanxiong-bridge-api` exposes `/healthz`, `/v1/models`, `/v1/chat/completions`, and `/v1/usage`.
