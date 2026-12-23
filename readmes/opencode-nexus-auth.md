# Fireworks Nexus — 订阅接入插件（opencode-nexus-auth）

把 [Fireworks Nexus](https://nexus.fireworks.ai/) 的订阅账号接入 [magpie](https://usemagpie.ai/)（也兼容 OpenCode 的供应商插件形式）。它仿照官方 **Command Code** 插件 `@magpie-community/opencode-commandcode-auth` 的结构编写，使用 Fireworks 官方 Nexus CLI 的登录协议和公开的 Nexus 账户接口。

- 供应商 id：`nexus-plan`
- 模型写法：`nexus-plan/auto`、`nexus-plan/accounts/fireworks/models/...`、`nexus-plan/accounts/fireworks/routers/...`
- 不是 Fireworks 官方发布的插件；账号风险与使用条款由你自行承担。
- 本插件是社区非官方插件，不在 `magpie-community/plugins` 官方仓库中；通过 npm 和 GitHub `magpie-plugin` topic 分发。

## 功能

- **两种登录方式**
  - **Nexus 账号（浏览器）**：使用 Nexus CLI 同款的 PKCE 授权流程（`app.fireworks.ai/nexus/cli/authorize`），本机 `127.0.0.1` 回环回调，不接触密码或会话 Cookie。
  - **Nexus API key**：粘贴 `nexus.fireworks.ai/settings/api-keys` 创建的 `fw_...` key；登录时通过 `GET /verifyApiKey` 校验并保存账号信息。
- **账号级实时模型目录**
  - 始终提供 `auto`（Nexus Auto，1,048,575 上下文 / 131,072 输出 / 图片输入）。
  - 读取 `GET /v1/serverless/models?use_cases=coding` 的编程目录：标准模型、`fast`、`ultrafast`、`flex` 路由；`priority` 合并为标准模型的 `serviceTiers: ["priority"]`，`spot`/US 重复项不作为独立模型。
  - 按套餐过滤：Pro / Teams 且没有 `allowModelChoice` 时只提供 `auto`；当前这种带 `allowModelChoice: true` 的 Pro/Pass 计划会显示完整编程目录。
- **三种协议原生转发**
  - 每个模型同时声明 Chat Completions、Responses、Anthropic Messages（`npm: @ai-sdk/openai-compatible` + `also: ["@ai-sdk/anthropic", "@ai-sdk/openai"]`），统一发往 `https://api.fireworks.ai/inference/v1` 对应的 `/chat/completions`、`/responses`、`/messages`。
  - Claude Code 的 Messages、Codex 的 Responses 会原样走各自协议，其他 Agent 走 Chat Completions。
- **用量卡片**
  - **This Pass**：当前账期（例如 Pro 的免费周/月）已用百分比和结束时间。
  - **Current session**：Nexus 的滚动 5 小时会话窗口。
  - **Ultra-fast**：账户的 Ultra-fast 奖励窗口进行中时显示剩余时间；这是赠送时段，不是额度，标为 `aside`，不参与路由。
  - 显示套餐、到期时间、是否自动续费，以及 **Billing** / **API keys** 卡片按钮（打开 Nexus 设置页）。
- **模型价格**：把目录里的 `pricing[]` 转成 Magpie 的每百万 token 美元价格，供用量/花费统计使用。
- **上下文/输出上限**：上下文取目录的 `context_length`；输出上限按 Nexus CLI 的静态表（DeepSeek V4.1 Flash 系 384,000，MiniMax M3 512,000，其余 131,072，Auto 131,072）。
- **仅转发到 Fireworks**：API key 只发给 `api.fireworks.ai`；登录只访问 `app.fireworks.ai`；回环回调校验 `state`，超时/取消会关闭监听。
- **兼容性归一化**：Chat Completions 请求同时带 `thinking` 与 `reasoning_effort`（或 `reasoning.effort`）时，转发层会去掉冲突的 `thinking`、保留 reasoning 档位并移除过期的 `Content-Length`，避免 Fireworks 返回 400 `invalid_request`；Anthropic Messages 的 `thinking` 块与 Responses 请求不受影响。

## 官方文档与参考

- [magpie 插件开发文档（中文）](https://usemagpie.ai/docs/zh/plugins)：插件钩子、`auth`、`provider.models`、`usage`、`action`、`also`、`serviceTiers`、测试与发布。
- [官方 Command Code 插件](https://github.com/magpie-community/plugins/tree/main/packages/commandcode)：`@magpie-community/opencode-commandcode-auth`，本插件的主要结构参考。
- [Nexus CLI Reference](https://docs.fireworks.ai/nexus/cli-reference)：`nexus login` 的浏览器登录、key 存储与 7 天有效期。
- [Nexus APIs and SDKs](https://docs.fireworks.ai/nexus/apis-and-sdks)：Chat / Responses / Messages 的 `/inference` 路径和鉴权头。
- [Nexus Open Models](https://docs.fireworks.ai/nexus/open-models)：`use_cases=coding` 目录、`auto`、`allowModelChoice` 与 Pro/Teams 的直接模型限制。
- [Nexus Plans and Accounts](https://docs.fireworks.ai/nexus/plans)：Pro / Team / Enterprise 与独立 Nexus 账号。
- [Nexus CLI 源码 `fw-ai/fireconnect`](https://github.com/fw-ai/fireconnect)：`lib/fireworks/account-plan.mjs`、`credit-standing.mjs`、`reasoning.mjs`、`auth/web-authorize.mjs` 等接口事实来源。

## 安装

### 方式 A：从 npm 安装（推荐）

```powershell
magpie plugin add opencode-nexus-auth
```

npm 包：[opencode-nexus-auth](https://www.npmjs.com/package/opencode-nexus-auth)（当前版本 0.1.5）

### 方式 B：从 GitHub 或本地文件夹安装

克隆仓库后，在仓库根目录执行：

```powershell
git clone https://github.com/Nova42x/opencode-nexus-auth.git
magpie plugin add .\opencode-nexus-auth
```

或者打开 magpie 的 **插件 → 已安装 → 添加插件**，填入 `opencode-nexus-auth` 文件夹的绝对路径。

GitHub 仓库：[Nova42x/opencode-nexus-auth](https://github.com/Nova42x/opencode-nexus-auth)

> **命名说明**：插件在 magpie 里的显示名是 **Fireworks Nexus**（原名 Nexus Plan，0.1.5 起改名），provider id 仍为 `nexus-plan`（模型写法不变）。包名 `opencode-nexus-auth` 沿用 OpenCode 供应商插件和 magpie 社区包的 `opencode-<vendor>-auth` 命名习惯（如 `@magpie-community/opencode-commandcode-auth`）。`opencode-` 前缀表示插件格式，不表示它是 OpenCode 官方或 Fireworks 官方发布的插件。

安装后，在 magpie 中打开 **供应商 → Fireworks Nexus**（插件）登录；或使用命令行：

```powershell
magpie plugin login nexus-plan
```

按提示选择登录方式：

1. `Nexus account (browser)`：浏览器中完成 Nexus 授权，批准后自动回到 magpie。
2. `Nexus API key`：粘贴 `fw_...` key（可在 <https://nexus.fireworks.ai/settings/api-keys> 创建）。

## 使用

```powershell
magpie plugin --json                 # 查看插件、账号、模型
magpie quota                         # 查看 Fireworks Nexus 的 Pass / Current session / Ultra-fast 用量
magpie provider test nexus-plan      # 用 Chat / Responses / Anthropic 三种协议各发一个真实测试请求
magpie models                        # 查看各 Agent 可选的模型
```

给 DeepSeek Harness、Claude Code、Codex 等 Agent 使用时，在 magpie 的 Agent 页为它选择 `nexus-plan/...` 模型即可；也可以直接切换 DSH 的默认模型：

```powershell
magpie deepseek nexus-plan/auto
```

### 让 Nexus Auto 使用 Claude / GPT

Nexus Auto（`auto`）在只有 Fireworks key 时会走 Fireworks 托管的开源模型。若要让它在部分回合使用 Claude 或 GPT：

- 在 Nexus 网页的 **Provider Keys** 里连接 Anthropic / OpenAI 账号；或
- 在 magpie 的 **Fireworks Nexus 供应商编辑器 → Headers** 添加 `x-anthropic-api-key` 和/或 `x-openai-api-key`（值是你自己的供应商 key）。

插件会保留这些请求头，只覆盖 `Authorization` 和 `x-api-key` 为当前 Nexus key。

### 模型 ID 说明

| 类型 | 例子 | 说明 |
| --- | --- | --- |
| Nexus Auto | `nexus-plan/auto` | 始终提供；由 Nexus 按回合选模型 |
| 标准模型 | `nexus-plan/accounts/fireworks/models/deepseek-v4p1-flash-1214` | 目录里的 `serverless_mode: standard` |
| 快速/超快/低优路由 | `nexus-plan/accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast`、`...-flex` | 使用目录里的 `usage_identifier` 作为 API 模型 id |
| 优先级 | 标准模型上的 `serviceTiers: ["priority"]` | 不单独重复列出 `priority` 行；Codex 可选 Fast，Chat 可传 `service_tier: "priority"` |

`accounts/fireworks/routers/...-spot` 等 Spot 模式不在默认目录里；`...-us` 重复项也跳过。目录里的 `aliases` 不单独列出，统一使用规范模型/路由 id。

## 登录与凭据

- 浏览器登录按 [Nexus CLI 的协议](https://github.com/fw-ai/fireconnect/blob/main/packages/setup-cli/lib/auth/web-authorize.mjs)：
  - `GET https://app.fireworks.ai/nexus/cli/authorize`，参数 `response_type=code`、`code_challenge`（S256）、`state`、`redirect_uri=http://127.0.0.1:<port>/callback`、`client=nexus-cli`、`host=<机器名>`。
  - 授权后浏览器回跳到本机监听端口；插件用 `POST https://app.fireworks.ai/api/v2/nexus/cli/token` 以 PKCE `code_verifier` 换取 `api_key`。
  - 浏览器签发的 key 默认 **7 天过期**，没有 refresh token；过期后重新登录即可。仅支持 SSO 的企业账号若浏览器授权失败，请改用 API key。
- 凭据由 magpie 存在 `plugin-auth.json`（`~/.config/magpie/`，权限 0600），不写入本插件目录，也不打印到日志或终端。`metadata` 里保存 `email`、`accountId`、`userId`、`keyId`、`expiresAt`、`plan`、`tier`、`state` 等展示信息，不包含 key。
- API key 登录使用 `GET /verifyApiKey` 校验；401/403 标记为需要重新登录，其他网络错误不会误标。
- 用量来自：
  - `GET /v1/accounts/{account}/nexusPlans`
  - `GET /v1/accounts/{account}/users?filter=email="..."&pageSize=2`
  - `GET /v1/accounts/{account}/users/{user}/nexusPlanUsage`
  - `GET /v1/accounts/{account}/nexusUltrafastStatus`

## 测试

```powershell
# 仓库里的单元测试（需要 Bun；magpie 自带 Bun 在 ~/.cache/magpie/bun/）
& "$env:USERPROFILE\.cache\magpie\bun\1.5.0\magpie-bun.exe" test
```

当前测试覆盖（31 个用例）：真实 Nexus 编程目录的模型映射（23 个模型）、价格/推理档位、上下文/输出上限、Pro/Teams 自动限制、`allowModelChoice`、Pass/Current session/Ultra-fast 窗口、`PENDING_PAYMENT` 计划、PKCE/授权 URL/token 错误文案、Magpie 模型形状、401/403 错误语义（403 不误标退出登录；403 HTML 网络拦截页不算掉登录）、Chat Completions `thinking` + `reasoning_effort` 冲突归一化（不触碰 Anthropic Messages 的 `thinking`），以及 `auth.action`、按套餐过滤模型目录与目录失败回退。

真实联调已验证（2026-12-22，本机 magpie 网关与当前 Nexus Pro 账号）：

- `magpie plugin add`、API key 登录、`magpie plugin --json`、`magpie quota`。
- `magpie provider test nexus-plan`：Chat / Responses / Anthropic 三种协议均 200。
- 网关 `/v1/chat/completions`、`/v1/responses`、`/v1/messages` 对 `nexus-plan/auto` 及直接 DeepSeek 模型均返回 200；流式 SSE 正常。
- `reasoning_effort`、`service_tier: "priority"` 透传通过；用量在请求后从 3% 更新到 4%。
- 浏览器登录：PKCE/URL 与回环回调均有测试（错误 `state` 返回 403、伪造 code 返回 400 并显示可操作错误）。真实浏览器审批已于 2026-12-23 实测成功：登录后 `plugin-auth.json` 的 `metadata` 记录了 `authMethod: "browser"`、`keyId` 和 7 天后的 `expiresAt`。

## 常见问题

### 明明 key 没过期，却提示“重新登录” / 账号显示 lapsed / 请求 403？

2026-12-23 实测：这台机器**直连** `https://api.fireworks.ai/verifyApiKey` 会被 Cloudflare 拦成 `403 text/html`（页面标题就是 `403 Forbidden`），走本机代理 `http://127.0.0.1:7890` 则返回 `200`。这不是 Nexus 账号掉登录，也不是 key 过期。

- **确认方法**：`curl.exe --noproxy '*' -i https://api.fireworks.ai/verifyApiKey` 若返回 `403` + HTML，就是网络路径被拦；走代理再试应为 `200`。
- **解决**：先启动代理（如 Clash），确保 magpie 能走系统代理，或在 magpie 的 **供应商 → Fireworks Nexus → 代理** 里设为 `http://127.0.0.1:7890`。magpie 检测到代理变化后会自动重启插件宿主并恢复；如果仍不行，重启 magpie。
- **0.1.1 起**：`403` HTML 拦截页不再被当作“key 被拒绝 / 登录过期”，不会再把正常账号标成 lapsed；错误信息会提示检查代理/网络。
- magpie 启动时如果代理还没起来，插件宿主可能以“无代理”启动，等代理出现后 magpie 会重新拉起宿主。

## 已知限制

- 本插件只支持 magpie 的供应商能力；OpenCode 里的完整使用需要 OpenCode 自己加载该插件（插件本身是标准 OpenCode v1 供应商形式，但本仓库只在 magpie 中测试）。
- 不提供自动续期/刷新：Nexus 浏览器 key 没有 refresh token；到期或 401 后重新登录。
- 不处理付费超额（overage）的计费状态；用量百分比以 Nexus 返回的 `nexusPlanUsage` 为准。
- 套餐目录过滤依赖 `nexusPlans` 的 `allowModelChoice` 字段；如果计划接口失败，首次没有缓存时会回退到完整编程目录（可能显示当前套餐实际会 403 的直接模型），之后沿用本进程上次读到的计划。
- Ultra-fast 只显示活动窗口；没有 Ultra-fast 时不会显示该项。
- 图标使用 Fireworks Nexus 官方站点提供的图标：`https://nexus.fireworks.ai/images/fireworks-logos/icon.svg`（已内嵌到 `package.json` 的 `magpie.icon` 与 `index.mjs` 的 `ICON`，并保存为 `icon.svg`）。Fireworks、Nexus 及相关标识归 Fireworks AI 所有。
- 在直连被 Cloudflare 拦截的网络环境中，必须通过代理访问 `api.fireworks.ai`（见“常见问题”）。

## 文件

- `index.mjs`：插件实现（auth、models、usage、action、config、loader）。
- `package.json`：magpie / npm 清单。
- `icon.svg`：Fireworks Nexus 官方站点图标（来源见上）。
- `test/plugin.test.mjs`、`test/fixtures/`：单元测试与真实目录快照。
- `README.md`、`LICENSE`。

## License

MIT
