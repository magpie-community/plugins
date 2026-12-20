# magpie-dtmaas-auth

面向[蚂蚁数科 DTMaaS](https://maas.antdigital.com)（`maas-api.antdigital.com/v1`）的轻量 [Magpie](https://usemagpie.ai) 供应商插件（供应商 ID：`dtmaas`）。

[在 Magpie 中打开](https://usemagpie.ai/p/magpie-dtmaas-auth) · [npm](https://www.npmjs.com/package/magpie-dtmaas-auth) · [获取 DTMaaS API Key](https://maas.antdigital.com/console/api-key) · [Feedback](https://github.com/ikashana/magpie-dtmaas-auth/issues)

## 功能介绍

- **零额外后台助手**：不监听本地中转端口，不需要额外常驻 helper 进程或反向代理，直接在本机 Magpie 插件宿主内运行。
- **三种登录方式**：
  1. `DTMaaS API Key（仅对话与模型列表）`：填入 `sk-...` 即可调用模型与拉取列表。
  2. `API Key + 粘贴控制台 Cookie（含剩余积分）`：填入 API Key、`tenantId` 与控制台请求头 Cookie（建议在无痕窗口登录获取，取完直接关窗、不要点退出登录），保存前会调用余额接口校验。
  3. `API Key + 本机无痕浏览器自动登录（含剩余积分）`：启动独立临时 `--incognito` Chrome/Edge 窗口（不共用日常浏览器会话），通过 CDP 自动读取 `localStorage['dtmaas_user_info']` 与 Cookie，校验成功后自动关窗并清理临时配置目录。
- **实时模型目录 + 对话过滤 + 限时免费标记**：
  - 优先游标分页拉取 `GET /v1/models?limit=100`（`after_id`），失败自动回退 `GET /compatible-mode/v1/models`；`401` 直接标记 `signIn: "expired"`。
  - 并行拉取公开模型目录 `GET /api/v1/model-service/public/page-list`（含 `?free=true`），过滤视频/生图/音频/决策/护栏等非对话模型，补齐视觉与推理能力元数据，并为限时免费模型标注 `free: true` 和 `tag: "限时免费"`。
  - 上游列表全部失败时通过 `magpie.fellBack` 保留上一次的模型列表并说明原因。
- **Ling 流式收尾兼容**：`auth.loader.fetch` 通过轻量 `TransformStream`，仅在流正常结束（有 `finish_reason`、无错误）且缺少 `data: [DONE]` 时补齐结束事件。
- **剩余积分查询与落盘缓存**：调用控制台 `GET /api/v1/tenants/{tenantId}/credit/plan/overview` 显示剩余 Credits、本月已消费与生效套餐明细，并在 `<magpie data>/dtmaas-usage-cache.json` 做 60 秒缓存（不含 Cookie 与 API Key）。控制台 Cookie 失效时回落旧数据并提示重绑，**不会**把 API Key 标为过期。

## 如何使用

### 安装

- **方式一（Magpie 界面搜索，推荐）**：打开 Magpie「插件 → 发现 → npm 上的插件」，搜索 `magpie-dtmaas-auth` 或 `dtmaas` 一键安装。
- **方式二（分享链接）**：在浏览器打开 [usemagpie.ai/p/magpie-dtmaas-auth](https://usemagpie.ai/p/magpie-dtmaas-auth)。
- **方式三（命令行）**：

```powershell
# 从 npm 安装（推荐）
magpie plugin add magpie-dtmaas-auth

# 或从 GitHub 安装
magpie plugin add github:ikashana/magpie-dtmaas-auth

# 登录（按提示选择方式 1 / 2 / 3）
magpie plugin login dtmaas

# 查看状态与积分
magpie plugin list
magpie quota refresh dtmaas
```

### 卸载

```powershell
magpie plugin rm magpie-dtmaas-auth
```

如需一并清理残留凭据与本地缓存，可手动删除 Magpie 数据目录下的 `plugin-auth.json` 中 `dtmaas` 条目及 `dtmaas-usage-cache.json`。

## 隐私说明（What leaves the machine）

- 插件**没有任何第三方遥测或自建中转服务器**。
- DTMaaS API Key 仅保存在本机 Magpie 的 `plugin-auth.json` 中，仅发往 `https://maas-api.antdigital.com`。
- 控制台 Cookie 与 `tenantId` 仅保存在本机 `plugin-auth.json` 中，仅发往 `https://maas.antdigital.com/api/v1/tenants/{tenantId}/credit/plan/overview` 查询剩余积分。
- `dtmaas-usage-cache.json` 仅缓存 `plan`、`user` 与额度 `windows`，不写入任何 API Key 或 Cookie。

## 开发与测试

```powershell
node --check index.mjs
node --test test.mjs
```

> 说明：环境变量 `MAGPIE_MAAS_BROWSER` 可用于自定义 Chrome/Edge 可执行文件路径。

---

# English

A lightweight [Magpie](https://usemagpie.ai) provider plugin for [Ant Digital DTMaaS](https://maas.antdigital.com) (`maas-api.antdigital.com/v1`), exposed under provider ID `dtmaas`.

[Open in Magpie](https://usemagpie.ai/p/magpie-dtmaas-auth) · [npm](https://www.npmjs.com/package/magpie-dtmaas-auth) · [Get API Key](https://maas.antdigital.com/console/api-key) · [Issues](https://github.com/ikashana/magpie-dtmaas-auth/issues)

## Features

- **No extra helper daemon**: runs purely inside Magpie's plugin host without listening on local helper/relay ports or requiring a reverse proxy.
- **Three sign-in methods**:
  1. `DTMaaS API Key`: instant chat and live model catalog with your `sk-...` key.
  2. `API Key + pasted console Cookie`: validates `tenantId` + session cookie against `credit/plan/overview` before saving (use an incognito window and close it directly without logging out).
  3. `API Key + local incognito browser login`: opens an isolated temporary `--incognito` Chrome/Edge window, reads `localStorage['dtmaas_user_info']` and cookies via CDP, verifies credits, and cleans up the temporary profile automatically.
- **Smart live model catalog**: paginates `GET /v1/models?limit=100` (with `compatible-mode/v1/models` fallback), cross-checks the public catalog (`model-service/public/page-list`, including `?free=true`) to filter out non-chat modalities (video/image/audio/decision/guardrail), fills vision/reasoning metadata, and tags limited-time free models (`free: true`, `tag: "限时免费"`).
- **Ling SSE `[DONE]` fix**: `auth.loader.fetch` appends `data: [DONE]` only when an event stream ends cleanly with `finish_reason` and no error frame.
- **Credits balance & disk cache**: reads `GET /api/v1/tenants/{tenantId}/credit/plan/overview` with a 60s disk cache (`dtmaas-usage-cache.json`, no secrets stored). Expired console cookies degrade gracefully without marking the API key expired.

## Installation & Removal

```powershell
# Install from npm (recommended)
magpie plugin add magpie-dtmaas-auth

# Or install from GitHub
magpie plugin add github:ikashana/magpie-dtmaas-auth

# Or search "magpie-dtmaas-auth" / "dtmaas" in Magpie -> Plugins -> Discover -> npm
magpie plugin login dtmaas
magpie plugin list
magpie quota refresh dtmaas

# Uninstall
magpie plugin rm magpie-dtmaas-auth
```

## Privacy

- No third-party telemetry or relay servers.
- API keys are sent only to `https://maas-api.antdigital.com`.
- Console cookies and `tenantId` are sent only to `https://maas.antdigital.com` to query remaining Credits.
- Both credentials stay in Magpie's local `plugin-auth.json`; `dtmaas-usage-cache.json` stores only sanitized quota fields (`plan`, `user`, `windows`).

## Development

```powershell
node --check index.mjs
node --test test.mjs
```

Set `MAGPIE_MAAS_BROWSER` if Chrome or Edge is installed in a non-standard location.

## License

MIT
