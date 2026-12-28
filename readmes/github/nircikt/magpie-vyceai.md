# Vyce AI magpie provider 插件
把 [Vyce AI](https://vyceai.com) 接入 magpie 的 provider 插件。

## 生态调研与整合点

全网检索到的 Vyce AI 相关生态（2026-12-28）：

| 项目 | 类型 | 状态 / 可借鉴点 |
|---|---|---|
| `SunnyRx/opencode-vyceai-auth` | 唯一公开 magpie/OpenCode 插件 | API key + 控制台 Cookie 登录、余额/签到卡；对接的是改版前 `/user/balance`、`/user/daily-reward` 与 `session` cookie，当前面板已移除 |
| `cheeseonamonkey/pi-vyceai-provider` | Pi 扩展 | 静态模型表 + 人工抄录价格，2026-07 快照，模型已大批 `paused` |
| `susmnavorasem/Vyce-Proxy`、`WormAlien/hub-cc` | 本机代理 / 多 key 轮换 | 多 key 轮换思路 |
| `fffonion/yahu`、`etwicaksono/budgetmate`、`jhopan/PanRouter` | 用量统计 / 通用适配器 | OpenAI 兼容对接 |

本插件把这些经验重新整合、按 **2026-12-25 改版后的真实站点**重写：

1. **不再硬编码过时模型表**：`GET /v1/models` 动态目录 + 10 分钟缓存 / 30 秒失败退避 / 静态兜底，只暴露账号真正可用的模型（当前 `gpt-6-luna`、`deepseek-v4.1-flash-1214`），`paused` 模型自动消失。
2. **接入真实额度接口**：`/api/dashboard` + `vyce_session` Cookie，展示「今日额度 used / daily+extra」「UTC 零点重置」「20 req/min · 4 并发 · 32K 输出」。
3. **移除已不存在的签到**：站点已无美元余额与每日签到，插件显式 `checkin → inactive`，不谎报到账。
4. **双协议实测**：默认 OpenAI `/v1/chat/completions`，Anthropic `/v1/messages` 亦可用，可用 `magpie model api vyceai/<model> anthropic` 按需切换。
5. **精确错误映射**：`invalid_api_key` → 401（账号失效）；`model_disabled` → 404（只搁置该模型）；429 保留 `Retry-After`；非 `vyceai.com` 上游拒绝。
6. **凭据合规**：API key 落顶层 `key`，会话 Cookie 落 `metadata.cookieHeader`（宿主落盘白名单），兼容旧插件的 `metadata.cookie` / `session_cookie` / 顶层 `cookie`，Cookie 过期只 `signIn:"kept"`，不影响对话。

## 安装

```sh
magpie plugin add github:nircikt/magpie-vyceai#<sha>
magpie provider on vyceai
```

或用插件面板添加 `github:nircikt/magpie-vyceai`。

登录默认走「自动读取 Chrome 登录」，需要一次性装本机 bridge（见下节），不装就只能手动填 API key。


## 登录

只有两种，默认就是全自动：

| 方式 | 需要关浏览器 | 需要手动输入 | 说明 |
|---|---|---|---|
| **① 自动：读取 Chrome 登录状态** | 不用 | 不用 | 默认方式。插件经本机 bridge 从 Chrome 扩展取 `vyceai.com` 的登录 Cookie，校验后自动建 Key |
| ② Vyce AI API key | – | 要 | 兜底：手动填一把 key（可选填控制台 Cookie 显示额度） |

打开插件、需要登录时点第一项「自动：读取 Chrome 登录状态」即可，没有任何输入框；命令行等价于：

```sh
magpie plugin login vyceai 1
```

### 自动登录怎么工作

1. 插件找本机 cookie bridge daemon（`%LOCALAPPDATA%\MagpieCookieBridge\daemon\bridge.mjs`，或 `MAGPIE_COOKIE_BRIDGE_DAEMON`），没在跑就自己拉起，不弹窗；
2. 经装在你 Chrome 里的 **Magpie Cookie Bridge** 扩展，用 `chrome.cookies` 读出 `vyceai.com` 的登录 Cookie（`vyce_session` / `vyce_did`）；
3. `GET /api/me` 校验会话；Key 先查本机缓存（`%LOCALAPPDATA%\magpie-vyceai\vyceai-keys.json`），命中且仍有效就直接复用 —— **同一个账号不会重复建 Key**；只有没有缓存或缓存的 Key 已失效（401/403）才 `POST /api/keys` 建一把，并写回缓存。

Chrome 127+ 的 cookie 是 App-Bound Encryption（v20）：从磁盘读 profile 会被加密挡住，但扩展走浏览器内部 API，不受影响 —— 所以**不用关浏览器、不用复制 cookie**。

同一账号再次登录（或先登出再登录）只会更新那一条账号记录、复用同一把 Key，不会在 magpie 里堆账号，也不会在站点上堆 Key。

### 一次性前提：装 bridge

```sh
npm i -D github:nircikt/magpie-cookie-bridge
pwsh -File node_modules/magpie-cookie-bridge/scripts/install.ps1   # 复制扩展 + daemon 运行时
```

然后在 `chrome://extensions` 里「加载已解压的扩展程序」选它提示的目录（Chrome 139+ 不允许程序静默装扩展，这一步必须人工点一次）。之后 Chrome 保持运行、扩展保持启用，插件就一直能自动读。

没装 bridge 时点「自动」会直接报可照做的提示（缺 daemon / 扩展没连上 / Chrome 里没登录）；这时可以先用方式②手填 API key。

Bridge 仓库：<https://github.com/nircikt/magpie-cookie-bridge>。

## 站点实测参数（2026-12-28）

| 项 | 值 |
|---|---|
| 每日额度 | `daily = 1,000,000` tokens，UTC 00:00 重置 |
| 一次性额外额度 | `extra = 1,000,000` tokens（新号首日合计 2M） |
| 速率 | 20 请求/分钟、4 并发、单 reply ≤ 32,000 tokens |
| 可用模型 | `gpt-6-luna`（1.05M）、`deepseek-v4.1-flash-1214`（1M）；`gpt-6.2-sol`、`qwen4-35b` 当前 `paused` |
| 邀请 | 每好友 +1M/日，需 3 天 + 2 万 token 且 14 天内活跃；**当前关闭** |

限额以服务器 `/api/dashboard` 为准，站点随时可能调整。

## 自检

```sh
node scripts/check.mjs
node --test tests/*.test.mjs
```

## 已知限制

- 站点没有 Claude 模型，Anthropic 协议入口会映射到站点实际提供的模型。
- 额度卡片依赖会话 Cookie：默认由自动登录那条路取；只填 API key、没装 bridge 时额度卡会退回「未登录」提示，对话不受影响。
- 20 RPM / 4 并发是站点账号级硬限制，高并发 agent 需自行控制节奏；插件不绕过该限制。
- 站点历史上有整站停服与模型 `paused` 机制，不适合作为唯一上游。

## License

MIT
