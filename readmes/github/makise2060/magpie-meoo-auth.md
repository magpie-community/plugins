# 秒悟Meoo (`magpie-meoo-auth`)

OpenCode 与 [Magpie](https://usemagpie.ai/docs/zh/start) 的 **秒悟Meoo**（`meoo.com`）供应商插件。支持通过系统默认浏览器完成 OAuth (PKCE) 授权、多账号切换时自动/一键清除上一个账号的网页及阿里云 SSO 登录态、多项目交互选择、实时模型目录探测、1 MiB 请求体自动瘦身与积分额度展示。

## 特性亮点

- **系统默认浏览器授权（零浏览器内核依赖）**：OAuth 登录由 Magpie / OpenCode 调用**系统默认浏览器**打开，不再强行拉起 Chrome 或依赖 `playwright-core`。
- **多账号登录自动清除上一账号会话**：
  - 检测到本地已有 Meoo 账号时，主登录入口会自动打开回环引导页（也可直接选择「切换 / 登录新 Meoo 账号」入口），一键清除 `meoo.com` 与阿里云 SSO（`account.aliyun.com`）网页会话后再跳转授权，彻底解决「永远登录成第一个账号」的问题。
  - 返回 `uid`（`user_id` / `openid`）与唯一 `accountId`，同名账号或多个项目服务 AK 之间不会互相覆盖。
- **多项目交互式选择**：账号下存在多个项目且未设默认项目时，授权回调页会停下来列出全部项目供单选（或粘贴项目 ID），选完直接在同一回环流程里取得项目服务 AK；取不到 AK 会留在页面说明原因并允许改选其他项目，无需重走 OAuth。
- **轮换 Token 与失效保护**：声明 `rotating: true`（Meoo 每次续期都会轮换并作废旧 refresh token），先行持久化再更新内存缓存；遇到 `invalid_grant` 时标记 `signIn: "expired"`，停止无意义重试并提示重新登录。
- **网关 1 MiB 请求体自动瘦身**：Meoo OpenAI 兼容网关对单请求体硬限 1 MiB。插件在请求发出前按 UTF-8 字节预算逐级裁剪（剥离历史图片 → 单条超长文本掐头去尾 → 成对清理最旧对话与工具调用 → 兜底缩减），遇 HTTP 413 自动减半再压重试一次。
- **积分与每日登录额度卡片**：按 `activeGrants[].sourceTypeName` 拆分进度条并附 `runsOutAt` / `runsOut`（供 Magpie 智能路由优先消耗即将过期的积分），同时上报套餐版本 `plan` 与只读「每日登录」状态。

## 名字与包信息

在 Magpie 的插件与供应商界面中，名称分为两层：

- **Magpie 显示名称**：`秒悟Meoo`（出现在「插件 → 已安装」、「发现 → 非官方插件 · GitHub」卡片以及供应商列表中，由 `package.json` 的 `magpie.name` 与插件 `config` 中的 `provider.meoo.name` 提供）。
- **包名与 Git 仓库名**：`magpie-meoo-auth`（npm 包名及 GitHub 独立仓库名）。

`magpie.name` 限单行且不超过 80 字节（当前 `"秒悟Meoo"` 为 10 字节），`magpie.summary` 每种语言不超过 300 字节。

## 模型与上下文

网关 `/models` 仅返回裸 ID，不带上下文与输出上限，插件内置规格表（取自各家官方文档）：

| 模型 | 传参值 | 上下文 | 最大输出 | 图片 |
| --- | --- | --- | --- | --- |
| Qwen3.8-Flash | `qwen3.8-flash` | 1M | 131,072 | ✓ |
| Qwen3.8-Max | `qwen3.8-max` | 1M | 131,072 | ✓ |
| Qwen3.7-Max | `qwen3.7-max` | 1M | 131,072 | |
| Qwen3.7-Plus | `qwen3.7-plus` | 1M | 131,072 | ✓ |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash-1017` | 1M | 384K | ✓ |
| DeepSeek V4 Pro | `deepseek-v4-pro-0813` | 1M | 384K | |
| DeepSeek V4 Flash | `deepseek-v4-flash-0731` | 1M | 384K | |
| GLM-5.2-Fast | `glm-5.2-fast-preview` | 1M | 128K | |
| GLM-5.2 | `glm-5.2` | 1M | 128K | |
| Qwen VL（视觉理解） | `qwen3-vl-plus` | 262,144 | 32,768 | ✓ |

补充说明：

- **`qwen3-vl-plus` 候选探测**：部分模型未出现在 `/models` 中但网关实际可调。插件拉取目录时会以 4 并发、1 token 探针测试候选列表（缓存 10 分钟），网关放开即自动纳入目录。
- **表外新模型**：目录出现未知 ID 时按保守默认值（200K 上下文 / 64K 输出、纯文本）接入。
- **思考强度**：默认暴露 `low` / `medium` / `high` 三档 `reasoningEffort`（对应 UI 的快速 / 适中 / 极致）。

### 为什么 Kimi K3 / GLM-5.3 / MiniMax 没出现

Meoo 文档中的部分模型运行在 **Agent 产品线**（`/open/v1/projects/<id>/agent/runs` SSE 协议），而项目 OpenAI 兼容网关（`/meoo-ai/compatible-mode/v1`）仅开放上述文本及视觉模型。如需调用 Agent 产品线模型，可同时安装 [`magpie-plugin-meoo-agent`](https://github.com/RexVane/magpie-plugin-meoo-agent)（provider ID 为 `meoo-agent`，与 `meoo` 互不冲突）。

### 自定义追加模型

可通过环境变量补充网关新开放的 ID（仍需通过 1-token 探针验证才会进入目录）：

```bash
MEOO_EXTRA_MODELS=my-model-a,my-model-b
```

## 余额与每日登录

通过 OAuth 登录的账号会展示完整的积分用量卡（来自 `/open/v1/cli-compat/account/points` 与 `/open/v1/cli-compat/account/entitlement`）：

- **分来源额度条**：按 `activeGrants[].sourceTypeName`（订阅赠送、邀请奖励、登录赠送等）显示 `已消耗 / 总发放` 进度条，并标出该批次最早到期时间 `runsOutAt` 与即将作废额 `runsOut`。
- **智能路由兼容**：Meoo 积分到期作废而不重置，因此不填 `resetsAt`，仅报告 `runsOutAt` / `runsOut` 以便 Magpie 优先使用最快到期的账号。
- **套餐版本分组**：读取 `identity.edition` 上报为 `个人版` / `团队版` / `企业版`。
- **每日登录积分**：`usage` 卡片附带只读的「每日登录」信息；`auth.checkin` 按以下顺序自动处理每日 2,000 积分领取：
  1. 账号已保存 `webCookie` 时，直接携带 Cookie 调 `/api/mc/entitlement/init` 完成签到（遇初始化等待按前端同款 `[500, 1000, 2000]ms` 退避重查）；
  2. 未保存 `webCookie`（或旧 Cookie 过期）时，尝试从本机可解密的浏览器/Meoo Cookie 库自动找回**严格校验 `user_id === uid`** 的会话并写回当前账号（绝不把 A 账号 Cookie 错配到 B 账号）；
  3. 再查询控制面 `entitlement` 与 `points.activeGrants` 中的 `DAILY_LOGIN` 账本日历，若当日（北京时间）已入账直接返回 `done`；
  4. 仍无网页 Cookie（例如 Windows 下 Edge/Chrome 启用了 App-Bound v20 加密且使用默认浏览器 OAuth）时，明确引导通过「本机浏览器同步授权」或「绑定网页 Cookie」补充网页会话。

## 登录方式（六选一）

| 方式 | 适用场景 | 说明 |
| --- | --- | --- |
| **Meoo 账号（默认浏览器授权，自动取项目 AK）** | 首次登录或常规添加账号 | 调用系统默认浏览器完成 PKCE 授权；若检测到 Magpie 中已有 Meoo 账号，会自动先打开清除旧会话引导页 |
| **切换 / 登录新 Meoo 账号（先清除浏览器旧登录态）** | 强制切换另一个账号 | 无论是否检测到旧账号，均先引导清除 `meoo.com` 及阿里云 SSO（`account.aliyun.com`）网页登录态后再授权 |
| **Meoo 账号（本机浏览器同步授权，支持自动每日签到）** | 默认浏览器登录拿不到 Cookie、希望一步启用自动签到 | **零 Playwright 依赖**：优先用系统默认内核（Edge/Chrome/Chromium）在**临时隔离目录**发起 PKCE 登录（每次全新隔离、关闭即删，多账号不串号），通过原生 CDP 同步采集 `webCookie` |
| **绑定网页 Cookie（为默认浏览器账号开启自动签到）** | 已用默认浏览器登录，只想补齐自动签到 Cookie | 粘贴 `meoo.com` 请求头 Cookie（含 `oneday_sid`、`login_oneday_ticket`），按 `/api/v1/user/me` 返回的 `uid` 精准合并到对应已登录账号，保留原有 OAuth 凭据与 AK |
| **复用本机登录态** | 已使用 `dsh-meoo-connect` 或 `meoo-proxy` | 严格只读 `$DSH_HOME/meoo/state.json` 或 `~/.meoo-proxy/config.json`，不会回写这两个文件 |
| **项目服务 AK（`meoo_project_service_v1.…`）** | 不走 OAuth、精确指定某项目 | 校验 `/models` 后保存，按 AK 指纹生成独立 `uid`；支持多 AK 共存（无法读取积分账户） |

### 多账号切换说明

Meoo 的网页 OAuth 授权依赖浏览器里 `meoo.com` 的登录态（`login_oneday_ticket`、`oneday_sid`）及阿里云 SSO 会话：
- 若使用前两种**系统默认浏览器**方式：添加第二个账号时，引导页（`http://127.0.0.1:<port>/oauth/start`）会通过顶层窗口依次访问 `/api/auth/logout` 与阿里云 SSO 退出地址清除旧登录态后再授权（弹窗被拦截可展开手动链接）。
- 若使用第三种**本机浏览器同步授权**方式：每次登录都会在系统临时目录创建一个全新隔离浏览器实例（退出即销毁），与日常浏览器及上一账号完全隔离，且在授权回调完成的瞬间通过原生 CDP 读取 `oneday_sid` / `login_oneday_ticket`，一次完成多账号切换与每日自动签到配置。

## 架构概览

插件不做破坏流式输出的中间代理，只负责准备凭证、模型目录与请求前瘦身，转发交由宿主的 `@ai-sdk/openai-compatible` 直连 Meoo 网关：

```text
magpie-meoo-auth
  ├─ 系统默认浏览器 + 回环服务          → /oauth/start 清旧会话 → /oauth/authorize → /oauth/callback（含多项目选择器）
  ├─ 零依赖 CDP 同步授权（临时隔离）     → 一次完成 PKCE + 采集 webCookie（oneday_sid + login_oneday_ticket）
  ├─ OAuth(PKCE) 换票与轮换续期       → access/refresh token + webCookie 存宿主账号记录（rotating: true）
  ├─ /open/v1/cli-compat/...          → 身份、edition、项目列表、项目服务 AK（自动开通云服务）
  ├─ GET {gateway}/models             → 实时目录 + 候选探针（10 分钟缓存）
  ├─ loader (gatewayFetch)            → baseURL + 项目服务 AK + 1 MiB 请求体自动瘦身
  └─ usage / checkin                  → 积分进度条、过期时间、/api/mc/entitlement/init 自动每日签到
                                          ↓
                       Magpie 模型选择器 / OpenCode Provider 列表
```

## 安装

### Magpie

推荐直接通过 Git 仓库添加（或命令行执行 `magpie plugin add github:makise2060/magpie-meoo-auth`），也可以编辑 Magpie 数据目录下的 `plugins.json`：

```json
{
  "plugins": [
    { "spec": "github:makise2060/magpie-meoo-auth" }
  ]
}
```

或使用本地目录开发调试（不参与版本更新检查）：

```json
{
  "plugins": [
    { "spec": "/path/to/magpie-meoo-auth" }
  ]
}
```

保存后重启 Magpie（或在「插件」页重开插件开关），即可在「插件 → 已安装」与「供应商」列表中看到 **秒悟Meoo**。

### OpenCode

在 `opencode.json` 的 `plugin` 中加入 Git 地址或本地路径：

```json
{
  "plugin": ["github:makise2060/magpie-meoo-auth"]
}
```

然后执行：

```bash
opencode auth login   # 选择 秒悟Meoo
```

## 配置（可选）

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MEOO_MAIN_SITE_URL` | `https://meoo.com` | OAuth 与控制面站点（测试环境可覆盖） |
| `MEOO_GATEWAY_BASE_URL` | `https://api.meoo.host/meoo-ai/compatible-mode/v1` | OpenAI 兼容网关地址 |
| `MEOO_PROXY_HOME` | `~/.meoo-proxy` | `meoo-proxy` 登录态目录（只读复用） |
| `MEOO_EXTRA_MODELS` | 空 | 逗号分隔的额外候选模型 ID（需通过探针） |

## 排错

| 现象 | 处理 |
| --- | --- |
| 添加第二个账号仍自动跳回第一个账号 | 选择「切换 / 登录新 Meoo 账号（先清除浏览器旧登录态）」，点击页面上的清除按钮；若弹窗被拦截请点击展开的手动退出链接 |
| `账号下有多个项目…` | 在浏览器回调页勾选一个项目或粘贴 `proj-...` 提交；若出现在运行期报错，重新登录一次并在回调页选定即可 |
| `项目 xxx 还没开通 Meoo AI 服务` | 在 `meoo.com` 打开对应项目，向对话框发送「帮我开启云服务」让平台开通并签发 AK；若报 `QUOTA_EXCEEDED` 请先释放闲置实例或升级套餐 |
| `AK 被网关拒绝 (401/403)` | 检查是否误填了 `meoo_ak_` 开头的用户 Key；必须是 `meoo_project_service_v1.` 开头的项目服务 AK |
| 登录态失效 / `invalid_grant` | Meoo 的 refresh token 每次续期即轮换失效，如在其他端或缓存丢失导致失效，重新授权登录一次即可 |
| 签到提示无 Cookie（`ineligible`） | 默认浏览器 PKCE 拿不到 `HttpOnly` 网页 Cookie（且 Windows Edge/Chrome 启用 v20 加密）；可使用「本机浏览器同步授权」重登一次（隔离弹窗自动采集 Cookie），或使用「绑定网页 Cookie」直接贴入请求头 Cookie |

## 状态与凭证

- 所有 OAuth Token 与项目服务 AK 仅存储在宿主的账号记录中（Magpie 的 `plugin-auth.json`、OpenCode 的 `auth.json`），插件本身不落地任何凭据文件。
- 插件无任何第三方运行时依赖（`dependencies` 为空），不安装或启动浏览器内核。
- 「复用本机登录态」为严格只读操作，不会修改 `$DSH_HOME/meoo/state.json` 或 `~/.meoo-proxy/config.json`。
- 请求消耗 Meoo 账号自身额度，插件不绕过任何计费或权限控制，与 Meoo 官方无隶属关系。

## 开发与测试

```bash
node --check index.mjs && node --check opencode.mjs && node --check opencode2.mjs
node --test test/offline.test.mjs
```

Windows 沙箱环境下需关闭测试隔离（避免命名管道 `spawn EPERM`）：

```powershell
node --test --test-isolation=none test/offline.test.mjs
```

## 致谢与声明

- [makise2060](https://github.com/makise2060)：当前独立仓库维护，重构系统默认浏览器 PKCE 流程、多账号清会话切换与 `uid` 隔离、对齐 Magpie 宿主契约与上游最新能力。
- [Fish-under-sea](https://github.com/Fish-under-sea)：上游 [`opencode-meoo-auth`](https://github.com/Fish-under-sea/opencode-meoo-auth) 维护者，模型规格表、候选探针、1 MiB 请求体瘦身、轮换保护与积分窗口设计。
- [Chensy（elysia395）](https://github.com/elysia395)：[FISH-DOCK-Plugins PR #35](https://github.com/Fish-under-sea/FISH-DOCK-Plugins/pull/35) 原始 Magpie 供应商插件实现。
- [q1094](https://github.com/q1094)：[`magpie-meoo-auth`](https://github.com/q1094/magpie-meoo-auth) 的交互式多项目选择回调页实现。
- [2239058652/dsh-meoo-connect](https://github.com/2239058652/dsh-meoo-connect) & [sangonomiya249/dsh-meoo](https://github.com/sangonomiya249/dsh-meoo)：Meoo OAuth(PKCE) 与控制面 AK 链路原始实现。
- [magpie-community/plugins](https://github.com/magpie-community/plugins)：`opencode2.mjs`（OpenCode 2.x 适配层）原样引入。
- [yetone/magpie](https://github.com/yetone/magpie)：Magpie 宿主与插件规范（`usemagpie.ai`）。

第三方许可详情见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

## License

MIT
