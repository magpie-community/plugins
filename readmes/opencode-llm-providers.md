# 大模型插件提供商 for Magpie / OpenCode

**大模型插件提供商**：一个 Magpie / OpenCode 插件包接入多个 AI 厂商账号。当前内置 **蚂蚁数科 DTMaaS**、**腾讯云 TokenHub**、**智谱开放平台**、**智谱清言网页版** 与 **阿里云百炼**（五个 provider），并为后续新增厂商预留了统一的目录结构与共享基础设施。

- 插件显示名：**大模型插件提供商**；npm 包名：`opencode-llm-providers`（已发布 `0.4.0`；历史包名 `opencode-dtmaas-auth` 仅保留 `0.1.1`，不再更新。provider id、`plugin-auth.json` 账号数据与模型前缀保持兼容）
- 入口：`opencode.mjs` 只导出插件函数（Magpie / OpenCode 1.x），`opencode2.mjs` 为 OpenCode 2.x 桥接
- 零第三方运行时依赖（Node.js ≥ 20；浏览器登录需要运行时自带 `WebSocket`，即 Node.js ≥ 22 或 Bun）
- 一个包、多个 provider：Magpie 会把每个导出的插件函数注册成独立供应商，账号、模型、额度与网关彼此隔离

| Provider id | 显示名 | 登录方式 | 额度 / 用量 | 推理接口 | 详细文档 |
| --- | --- | --- | --- | --- | --- |
| `dtmaas` | 蚂蚁数科DTMaaS | 系统浏览器登录自动捕获控制台 Cookie 并发现 API Key；API Key + 浏览器登录；仅 API Key | 控制台会话 Cookie 读取剩余 Credits 与生效套餐 | `https://maas-api.antdigital.com/v1`（OpenAI / Anthropic 兼容） | [docs/vendors/dtmaas.md](./docs/vendors/dtmaas.md) |
| `tokenhub` | 腾讯云TokenHub | 浏览器 OAuth 登录并自动发现 API Key；浏览器 OAuth + 手动 API Key；仅 API Key | OAuth 临时凭证读取个人版 Token Plan 积分、API Key Token 限额、近 30 天 Token 用量 | `https://tokenhub.tencentmaas.com/v1` 或 Token Plan 的 `/plan/v3` | [docs/vendors/tokenhub.md](./docs/vendors/tokenhub.md) |
| `zhipuai` | 智谱开放平台（API 额度） | 智谱开放平台 API Key（登录时轻量校验） | 开放平台账户余额 + GLM Coding Plan / Key 配额窗口 | `https://open.bigmodel.cn/api/paas/v4`（OpenAI 兼容） | [docs/vendors/zhipu.md](./docs/vendors/zhipu.md) |
| `zhipu-qingyan` | 智谱清言（网页版 · 积分） | 清言网页版浏览器登录（CDP 捕获非访客 refresh_token）或粘贴 Cookie / refresh_token | 清言账号网页版积分、Token 额度、会员等级、每日签到 | `https://chatglm.cn` 网页版接口（含普通对话与 Agent 任务模型） | [docs/vendors/zhipu.md](./docs/vendors/zhipu.md) |
| `bailian` | 阿里云百炼 | 百炼 API Key（按量 `sk-` / Coding Plan 或 Token Plan `sk-sp-`）；可选再加阿里云 AccessKey 读取账户余额 | Coding Plan 套餐限额说明（仅展示）；可选阿里云 BSS 账户余额（`aside`） | `https://dashscope.aliyuncs.com/compatible-mode/v1`、业务空间专属域名或 `https://coding.dashscope.aliyuncs.com/v1` | [docs/vendors/bailian.md](./docs/vendors/bailian.md) |

## 安装与加载

从 npm / Magpie 插件市场安装：

```powershell
magpie plugin add opencode-llm-providers
magpie plugin list --json
```

OpenCode（`opencode.json`）：

```json
{
  "plugin": ["opencode-llm-providers"]
}
```

本地目录加载（当前工作区）：

```powershell
magpie plugin add D:\Agent\插件\packages\dtmaas
magpie plugin list --json
```

加载后 `magpie plugin list --json` 的 `provides` 会同时列出 `dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`、`bailian`：

```json
{
  "spec": "D:\\Agent\\插件\\packages\\dtmaas",
  "provides": ["bailian", "dtmaas", "tokenhub", "zhipuai", "zhipu-qingyan"]
}
```

> 升级说明：原有的 `dtmaas`、`zhipuai`、`zhipu-qingyan` provider id、模型前缀（`dtmaas/<model>`、`zhipuai/<model>`、`zhipu-qingyan/<model>`）、`plugin-auth.json` 账号记录与 `opencode.json` 用法保持不变，无需重新登录。`tokenhub`、`bailian` 是新增 provider，模型前缀分别为 `tokenhub/<model>`、`bailian/<model>`。
>
> 如果你之前同时启用了独立的 `packages/zhipu` 插件，请先禁用它（例如 `magpie plugin off zhipu-qingyan` 或 `magpie plugin off zhipuai`，也可在 Magpie 插件页关闭旧 `D://Agent//插件//packages//zhipu`），避免与统一包里的同名 provider 冲突；两个 provider id 与已登录账号数据不变。

## 腾讯云 TokenHub 快速开始

```powershell
# 1. 登录（三种方式，交互选择 1 / 2 / 3）
magpie plugin login tokenhub

# 2. 查看额度（Token Plan 积分 / API Key 限额 / 近 30 天 Token 用量）
magpie quota tokenhub --json

# 3. 刷新并查看模型
magpie provider models tokenhub
magpie provider tokenhub

# 4. 通过 Magpie 网关测试对话
magpie provider test tokenhub glm-5.3
```

三种登录方式：

1. **浏览器登录（自动发现 API Key）**：Magpie 打开腾讯云 OAuth 登录页，本机回环回调换取临时凭证，随后按顺序查找并验证可用 Key：
   - 若账号有生效中的个人版 Token Plan（通用 / Hy），优先使用其共享 API Key（`sk-tp-...`，走 `/plan/v3`）；
   - 否则读取 TokenHub API Key 列表，优先尝试 `magpie` / `opencode` / `thcli` / `default` 命名的 Key，再用 `DescribeApiKey` 取明文并逐个用 `/v1/models` 验证。
   - 插件**不会创建、修改或删除**控制台 API Key；没有可用 Key 时会失败并提示先在控制台创建，或改用方式 2。
2. **浏览器登录 + 手动 API Key**：使用你填写的 Key（`sk-tp-...` 自动走 Token Plan 基础地址，其余走 `/v1`），浏览器 OAuth 仅用于读取额度与补全模型目录。
3. **TokenHub API Key（仅模型与推理）**：不发起网络请求，只做本地格式校验；没有 OAuth 登录态，因此额度卡片只显示配置指引。

TokenHub 的关键设计：

- **两套凭证分工**：推理与 `/v1/models`（或 `/plan/v3/models`）只使用 `Authorization: Bearer <TokenHub API Key>`；`auth.usage` 与模型目录补全只使用 OAuth 换来的腾讯云临时凭证，经 TC3-HMAC-SHA256 签名调用 `tokenhub.tencentcloudapi.com`。两者绝不混用，也不会把临时密钥发往推理地址。
- **OAuth 门户外置可配**：默认复用 TokenHub 官方开源 CLI（`TencentCloud/THCLI`）的公开 OAuth 应用与回环回调中转；可用 `oauth_app_id` / `oauth_auth_url` / `oauth_backend` / `oauth_callback_path` / `oauth_token_prefix` 指向你自己的 OAuth 应用。
- **临时凭证自动续期**：临时 CAM 凭证剩余不足 20 分钟时自动调用 `get_temp_cred`；OAuth access token 剩余不足 5 分钟才调用 `refresh_user_token`；刷新结果通过 `client.auth.set` 写回账号 metadata，并在插件进程内缓存。
- **登录失效判定**：`401` 或 TokenHub 业务码 `401001`–`401005`、`403003` 标记 `signIn: "expired"`；`402`（无免费包 / 免费额度耗尽 / 欠费隔离）、`403001`/`403002`/`403005`/`403006`、`429` 保持 `kept`；`400`/`451`/`5xx` 不标记登录失效。
- **零第三方依赖**：TC3 签名使用 Node 内置 `crypto` 实现，并用 `tencentcloud-sdk-nodejs-common` 的 `sign3()` 固定向量校验。

完整说明、字段映射、错误矩阵与限制见 [docs/vendors/tokenhub.md](./docs/vendors/tokenhub.md)。

## 蚂蚁数科 DTMaaS 快速开始

行为与 `0.1.1` 相同，完整说明见 [docs/vendors/dtmaas.md](./docs/vendors/dtmaas.md)：

```powershell
magpie plugin login dtmaas
magpie quota dtmaas --json
magpie provider test dtmaas qwen4-max
```

- `dtmaas` 通过系统 Chromium（Chrome / Edge / Chromium / Brave）+ 一次性临时 profile + 回环 CDP 捕获控制台会话 Cookie（含 HttpOnly），并在登录成功后自动发现、验证 API Key；每次登录结束都会关闭浏览器并删除临时 profile。
- 额度读取控制台 `credit/plan/overview`，把剩余 Credits 作为预付余额窗口参与路由；套餐与本月消费为 `aside` 展示窗口。
- 控制台 Cookie 失效时返回 `signIn: "expired"`，后台轮询不会自行弹出浏览器，需要用户重新触发登录。

## 智谱开放平台 / 智谱清言快速开始

完整说明见 [docs/vendors/zhipu.md](./docs/vendors/zhipu.md)：

```powershell
# 智谱开放平台（API Key + 账户余额 / Coding Plan 配额）
magpie plugin login zhipuai
magpie provider models zhipuai

# 智谱清言网页版（浏览器登录或粘贴 Cookie / refresh_token，消耗账号积分）
magpie plugin login zhipu-qingyan
magpie quota zhipu-qingyan --json
magpie provider test zhipu-qingyan chat
```

- `zhipuai`：19 个内置 GLM 模型，支持思考档位、结构化输出、Coding Plan 配额与余额窗口；模型前缀 `zhipuai/<model>`。
- `zhipu-qingyan`：普通网页对话（`chat` / `glm-5.3-flash` / `glm-5.3` / `deep`）与 Agent 任务模型（`agent-*` / `agentmore-*` / `engine-*`），使用提示词信封模拟工具调用、SSE 转换、自动清理临时会话，支持每日签到与积分额度；模型前缀 `zhipu-qingyan/<model>`。
- 两个 provider 的开关 `use_live_models`、`auto_delete_conversations` 仍通过 Plugin options 控制。

## 阿里云百炼快速开始

完整说明见 [docs/vendors/bailian.md](./docs/vendors/bailian.md)：

```powershell
# 方式 1：百炼 API Key（按量 sk-... / Coding Plan 或 Token Plan sk-sp-...）
magpie plugin login bailian

# 方式 2：百炼 API Key + 阿里云 AccessKey（额外显示阿里云账户余额）
# 交互选择 2 后依次粘贴 API Key、AccessKey ID、AccessKey Secret

magpie quota bailian --json          # Coding Plan 限额说明 / 阿里云账户余额
magpie provider models bailian       # 实时模型目录（含上下文、模态、能力）
magpie provider test bailian qwen3.8-max
```

- 模型列表：标准 Key 使用官方 `GET {apiRoot}/api/v1/models`（分页，带 `model_info` 上下文/输出上限、`inference_metadata` 模态、`features` 能力；自动过滤图像/视频/语音/向量模型）；Coding Plan / Token Plan Key 使用 `GET {baseURL}/models`。
- 端点按 `site` / `region` / `workspace_id` 推导：默认北京 `dashscope.aliyuncs.com`，配置 `workspace_id` 后使用 `https://{WorkspaceId}.{region-code}.maas.aliyuncs.com/compatible-mode/v1`；`sk-sp-...` Key 默认走 `https://coding.dashscope.aliyuncs.com/v1`（Token Plan 用 `base_url` 指向套餐网关）。
- 百炼 `sk-` API Key 没有余额/额度接口：Coding Plan 账号显示套餐限额说明窗口（`aside`，实际余量以控制台为准）；普通账号返回配置指引；登录时附带阿里云 AccessKey 后，通过 BSS `QueryAccountBalance` 显示**阿里云账户余额**（`aside`，账户级资金，不参与路由）。
- AccessKey 只需要 `bss:DescribeAcccount`（建议只读 RAM 用户 + `AliyunBSSReadOnlyAccess`），仅保存在本机 `plugin-auth.json` 的账号 metadata，只发往配置的 BSS 地址。

## 目录结构

```text
packages/dtmaas/                       # 大模型插件提供商（npm 包名 opencode-llm-providers）
├── index.mjs                          # 测试/文档入口：DtmaasPlugin、TokenhubPlugin、_internal、_tokenhub
├── opencode.mjs                       # Magpie / OpenCode 1.x 入口（只导出插件函数）
├── opencode2.mjs                      # OpenCode 2.x 桥接（与社区脚本字节一致）
├── package.json                       # 包元数据、magpie 元数据、多厂商默认开关、脚本
├── README.md
├── docs/
│   ├── DEVELOPMENT.md                 # 多厂商架构、共享模块、新增厂商指南、发布清单
│   └── vendors/
│       ├── dtmaas.md                  # DTMaaS 用户文档
│       ├── dtmaas-development.md      # DTMaaS 历史开发/验证记录
│       ├── tokenhub.md                # TokenHub 用户与开发文档
│       ├── zhipu.md                   # 智谱开放平台 / 智谱清言用户文档
│       ├── zhipu-development.md       # 智谱套件历史协议/验证记录
│       ├── zhipu-LICENSE              # 智谱套件上游 MIT 许可
│       └── bailian.md                 # 阿里云百炼用户与开发文档
├── src/
│   ├── shared/
│   │   ├── util.mjs                   # isObject/toNumber/sanitizeMessage/jsonError/readJsonSafe 等
│   │   ├── url.mjs                    # URL 校验、TokenHub/DTMaaS 通用网关 URL 固定
│   │   ├── options.mjs                # 共享的 Magpie 插件选项读取
│   │   ├── gateway.mjs                # 共享请求头清洗、模型前缀/消息角色/token 字段映射
│   │   └── tencent/
│   │       ├── tc3.mjs                # TC3-HMAC-SHA256 签名、腾讯云 API 调用、CAM 身份查询
│   │       └── oauth.mjs              # 腾讯云 OAuth 回环登录、换/刷新临时凭证、凭证缓存
│   └── vendors/
│       ├── dtmaas/                    # 蚂蚁数科 DTMaaS 实现（constants/auth/config/http/browser/console/models/quota/gateway/index）
│       ├── tokenhub/                  # 腾讯云 TokenHub 实现（constants/auth/config/http/catalog/cloud/models/quota/gateway/index）
│       ├── zhipu/                     # 智谱套件（common.mjs + index.mjs 聚合；zhipu/* 开放平台、qingyan/* 网页版）
│       └── bailian/                   # 阿里云百炼（constants/auth/config/http/catalog/models/aliyun/quota/gateway/index）
└── test/
    ├── dtmaas/                        # DTMaaS 原有 90 项测试（含 1 项真实浏览器测试，按环境变量跳过）
    ├── tokenhub/                      # TokenHub 76 项测试（含本地模拟 OAuth/管控面/数据面端到端测试）
    ├── zhipu/                         # 智谱套件 83 项测试（开放平台、清言核心/Agent/网关/认证与集成）
    └── bailian/                       # 阿里云百炼 45 项测试（配置/模型/额度余额/网关/端到端）
```

## 新增一个厂商（例如后续的阿里云百炼、火山方舟等）

1. 在 `src/vendors/<id>/` 新建厂商目录，建议按需实现：
   - `constants.mjs`：provider id、显示名、端点、图标、默认开关 `AUTH_OPTION_SPECS`；
   - `config.mjs`：选项归一化，复用 `src/shared/options.mjs` 与 `src/shared/url.mjs`；
   - `auth.mjs` / `http.mjs`：凭证结构、错误分类、脱敏；
   - `gateway.mjs`：URL 固定、鉴权注入、请求体最小映射、流式透传与 `X-Magpie-Sign-In`；请求头清洗与 `developer` / `max_completion_tokens` 映射直接用 `src/shared/gateway.mjs`；
   - `models.mjs` / `quota.mjs`：实时模型目录与额度窗口；
   - `index.mjs`：导出工厂函数 `export async function <Name>Plugin(input = {}, explicitOptions = {}) { ... }` 与 `export const _<id> = { ... }`。
2. 在根入口注册（Magpie 只把导出函数当成插件）：

```js
// opencode.mjs
export { DtmaasPlugin, TokenhubPlugin, NewVendorPlugin } from "./index.mjs";

// index.mjs
export { NewVendorPlugin, _newvendor } from "./src/vendors/newvendor/index.mjs";
```

3. 插件函数返回的标准钩子：

```js
return {
  async config(cfg) {
    cfg.provider ??= {};
    cfg.provider[ID] ??= { name: NAME, npm: "@ai-sdk/openai-compatible", api: BASE, website, keysUrl, models: {} };
  },
  auth: {
    provider: ID,
    icon,
    keysUrl,
    maxConcurrency: 4,
    options: AUTH_OPTION_SPECS,          // Magpie Providers 编辑器的 Plugin options 开关
    methods: [/* oauth / api 登录方式 */],
    async loader(getAuth) { /* -> { baseURL, apiKey, fetch } */ },
    async usage(getAuth, provider, { signal }) { /* -> { plan, user, windows, signIn } */ },
  },
  provider: {
    id: ID,
    async models(provider, { auth, signal }) { /* -> { [modelId]: Model } */ },
  },
};
```

4. 在 `package.json` 的 `keywords` / `magpie.summary` 中补充厂商描述；如厂商有自己的开关，加入 `magpie.options` 默认值（与 `auth.options` 保持一致）。
5. 在 `test/<id>/` 增加单元测试与本地 HTTP 端到端测试；在 `package.json` 的 `test` / `check` 脚本里登记。
6. 在 `docs/vendors/<id>.md` 写清登录方式、接口来源、额度口径、错误矩阵与已知限制。

新增厂商不必改动已有厂商代码；共享代码只在多个厂商都需要同一能力时才下沉到 `src/shared/`。

## 测试与验证

```powershell
cd D:\Agent\插件\packages\dtmaas
npm test                 # 294 项：293 通过、1 项真实浏览器测试按 DTMAAS_BROWSER_TEST=1 运行
npm run test:dtmaas      # 仅 DTMaaS（90 项）
npm run test:tokenhub    # 仅 TokenHub（76 项）
npm run test:zhipu       # 仅智谱套件（83 项）
npm run test:bailian     # 仅阿里云百炼（45 项）
npm run check            # 语法检查 + 全量测试
```

- 全部测试使用 Node 内置 `node:test`，不访问真实厂商接口，不需要真实账号。
- 本地真实 Magpie 0.1.7042 隔离沙箱验证（独立临时 `HOME`/XDG 目录 + 本地模拟后端）：
  - `magpie plugin list --json` 中同一包的 `provides` 同时为 `bailian`、`dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`；
  - `magpie plugin options dtmaas` 能同时展示各供应商的 Plugin options 开关（`dtmaas` 3 项、`tokenhub` 4 项、智谱 2 项，`include_non_chat` 共享）；
  - `magpie plugin login tokenhub` 选择「浏览器登录（自动发现 API Key）」：插件打开本地模拟 OAuth 授权页 → 回环回调 → 换取临时凭证 → 发现并校验个人版 Token Plan 共享 Key，输出 `✓ signed in to 腾讯云TokenHub`；
  - `plugin-auth.json` 保存 `type: "api"`、`key: sk-pw-...`、`metadata.{loginMethod, site, region, oauth, cloud, uin, appId, apiKeyId, apiKeyName, apiKeyType: "personal_plan", planSeries}`；
  - `magpie quota tokenhub --json` 返回「通用 Token Plan · Standard」积分余额与「近 30 天 Token 用量」窗口；
  - `magpie provider models tokenhub` 刷新出 3 个模型（`glm-5.3`、`tc-code-latest`、`hy4`）；
  - `magpie provider test tokenhub glm-5.3` 与 `hy4` 均通过网关完成对话（`✓ chat`）；
  - 合入智谱后重新加载统一包：`magpie plugin list` 同时列出 `dtmaas`、`tokenhub`、`zhipuai`（19 models）、`zhipu-qingyan`（13 models），`magpie plugin options dtmaas` 展示各 provider 开关（含 `use_live_models`、`auto_delete_conversations`）；智谱原有 83 项测试在统一包内全部通过。
  - 合入百炼后重新加载统一包（本地模拟百炼/BSS 后端）：`provides` 增加 `bailian`；`magpie plugin login bailian` 选择「百炼 API Key + 阿里云 AccessKey」登录成功；`magpie quota bailian --json` 返回 `阿里云账户余额`（`aside`，`可用额度 ¥1,234.5 · 现金 ¥1,200`）；`magpie provider models bailian` 刷新出 `bailian/qwen3.8-max` 与 `bailian/kimi-k2.5`（图像模型默认过滤）；`magpie provider test bailian qwen3.8-max` 返回 `✓ chat`。
- 真实接口探测（2026-12-22，无真实账号）：
  - `tokenhub.tencentmaas.com` 与 `tokenhub.tencentcloudmaas.com` 的 `/v1/models` 未带鉴权返回 `401 / 401001` 标准错误体；Token Plan 的 `/plan/v3/models` 存在且要求 Bearer Key；
  - THCLI OAuth 后端（`thcli-cn.tencentmaas.com`）的 `get_temp_cred` / `refresh_user_token` 对无效令牌返回预期错误；
  - 手写 TC3 签名调用 `tokenhub.tencentcloudapi.com` 能通过签名校验并得到 `AuthFailure.SecretIdNotFound`，且签名与官方 SDK `sign3()` 对同一 payload 的结果一致。

## 许可

本项目整体采用 **MIT + NO CLAUDE License (MITNC-1.0)**（自定义 SPDX 标识 `LicenseRef-MITNC-1.0`，属于 source-available，非 OSI 开源许可），完整条款见 [LICENSE](./LICENSE)；`package.json` 使用 npm 推荐的 `"license": "SEE LICENSE IN LICENSE"`。

- 允许 MIT 式的使用、复制、修改、合并、发布、分发、再许可与商业售卖，同时按 MITNC-1.0 第 2 条排除 Anthropic / Claude 等 Excluded Party；
- `opencode2.mjs` 来自 `magpie-community/plugins` 的 OpenCode 2.x 兼容桥接代码，`src/vendors/zhipu/` 部分来自原 MIT 许可的 `opencode-zhipu-auth`；这些上游组件的原始版权与 MIT 许可声明保留在仓库中（见 [docs/vendors/zhipu-LICENSE](./docs/vendors/zhipu-LICENSE)），本项目其余代码与文档按 MITNC-1.0 分发。

## 已知限制（摘要）

- **DTMaaS**：依赖控制台会话 Cookie 与内部接口；Cookie 过期需重新登录，插件不会后台自动弹浏览器；价格不写入 `cost`；浏览器登录需要本机 Chromium 与 `WebSocket` 运行时。详见 [dtmaas.md](./docs/vendors/dtmaas.md)。
- **TokenHub**：默认 OAuth 门户外置自 THCLI 开源仓库，腾讯云侧策略变化时需同步 `oauth_*` 选项或升级；自动发现不会创建 Key；Token Plan 个人版共享 Key 每个账号只有一把；企业版 Token Plan 额度尚未映射；Key 与站点/地域绑定；`/plan/v3/models` 未在官方文档中明确承诺，失败时会回退个人版模型清单接口。详见 [tokenhub.md](./docs/vendors/tokenhub.md)。
- **智谱开放平台 / 清言**：清言网页版属于非公开协议，签名、设备校验、可用模型与风控规则可能变化；网页版没有原生 function calling，工具调用依赖提示词信封；仅支持文本输入；同一账号建议单路并发；访客账号不能使用积分。详见 [zhipu.md](./docs/vendors/zhipu.md)。
- **阿里云百炼**：百炼 `sk-` API Key 没有余额/额度接口；Coding Plan 窗口仅为套餐限额说明，实际余量以控制台为准；阿里云账户余额需要单独的 AccessKey（`bss:DescribeAcccount`），且是账号级资金、不含代金券与储值卡；跨地域 Key 与 Base URL 不匹配会返回 401；Coding Plan 的 `/v1/models` 是公开列表，无法用于校验 Key；Token Plan 需用 `base_url` 指向专属网关；价格未写入 `cost`。详见 [bailian.md](./docs/vendors/bailian.md)。
- **包名迁移**：新包名为 `opencode-llm-providers`，旧包 `opencode-dtmaas-auth` 停留在 `0.1.1`。从旧包升级请执行 `magpie plugin rm opencode-dtmaas-auth`（或关闭旧插件）后 `magpie plugin add opencode-llm-providers`；provider id（`dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`、`bailian`）与 `plugin-auth.json` 账号数据不变。
