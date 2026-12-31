# 大模型插件提供商 for Magpie / OpenCode

**大模型插件提供商**：一个 Magpie / OpenCode 插件包接入多个 AI 厂商账号。当前内置 **29 个 provider**：蚂蚁数科 DTMaaS、腾讯云 TokenHub、智谱开放平台、智谱清言网页版、阿里云百炼、MegaSeek、Sybil、千问办公 QwenWork（国内版/国际版）、商汤 SenseNova、FreeCode、超算互联网 SCNet、WPS 灵犀、Trae（CN / Global，即 trace）、OpenCode Zen Free、七牛云、MiniMax Code（国内版/国际版）、书生·端砚、商汤小浣熊、AutoClaw（国际版/国内版）、WorkBuddy（国内版/国际版）、DevEco Code、PhanthyCode 一体化、华为云 CodeArts 与 BosAgent，并为后续新增厂商预留了统一的目录结构与共享基础设施。

其中十个 provider 支持**拉起系统浏览器登录并自动捕获 Cookie**：`dtmaas`、`tokenhub`、`zhipu-qingyan`、`scnet`、`wps-lingxi` 可用浏览器登录一步完成（`tokenhub` 走 OAuth + Cookie）；`zhipuai`、`bailian`、`sybil`、`sensenova` 因官方不提供可回读的完整 API Key，浏览器登录会同时要求填写已有 API Key，Cookie 自动捕获并保存到账号 metadata；`trae-cn` / `trae-global` 走官方授权页 + 本地回环回调。`megaseek` 为 API Key 直连（无浏览器登录）；`qwenwork`、`qwenwork-intl` 与 `freecode` 采用 Device Flow 浏览器授权，可同时在线。

- 插件显示名：**大模型插件提供商**；npm 包名：`opencode-llm-providers`（当前版本 `0.10.3`（待发布），npm latest 为 `0.10.2`；历史包名 `opencode-dtmaas-auth` 仅保留 `0.1.1`，不再更新。provider id、`plugin-auth.json` 账号数据与模型前缀保持兼容）
- **0.10.0 起解决 Trae（trace）禁止非客户端登录的问题**：Trae CN 主对话改走官方 3.4.44 使用的加密通道 `POST /api/agent/v5/generate`（AES-256-GCM 密封体 + harness 请求头），`4011 access_rejected [U002]` 不再等于账号不可用；详见 [docs/vendors/trae.md](./docs/vendors/trae.md)
- 入口：`opencode.mjs` 只导出插件函数（Magpie / OpenCode 1.x），`opencode2.mjs` 为 OpenCode 2.x 桥接
- 零第三方运行时依赖（Node.js ≥ 20；浏览器登录需要运行时自带 `WebSocket`，即 Node.js ≥ 22 或 Bun）
- 一个包、多个 provider：Magpie 会把每个导出的插件函数注册成独立供应商，账号、模型、额度与网关彼此隔离

> 新会话 / 新成员先读仓库根 [AGENTS.md](../../AGENTS.md)（项目地图、开发约束、常用命令、发布流程）；架构与新增厂商步骤见 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)。

## v0.10.0 更新说明

**本版本解决 Trae（trace）禁止非客户端登录的问题**：

- Trae CN 主对话迁移到官方 3.4.44 的加密通道 `POST /api/agent/v5/generate`（masticate AES-256-GCM 密封体、`x-request-pin` / `x-requested-at`、harness 请求头，SSE 事件 `reasoning_delta` / `output_text_delta` / `tool_call_delta` / `token_usage` / `request_completion`）。
- `4011 access_rejected [U002]` 的真实含义是 **agent 通道权限**（模板默认的 `solo_agent` 普通账号无权），不是账号风控：有工具走 `solo_work_lite`、纯文本走 `chat_v3`，`4011/4023/1005/5900000` 自动换通道，v5 端点缺失（404）才回落 `llm_utils_chat`。
- 真机验证：两个 Trae CN 账号的流式文本、`stream=false` 折叠响应、`read` 工具调用与工具结果续轮全部 200；`deepseek-v4.1-flash`、`glm-5.2`、`kimi-k3`、`qwen3.8-flash`、`doubao-seed-2.2-turbo`、`minimax-m3` 均可对话。
- 同版本还修复：FreeCode 的 `Invalid resumable attempt payload`（不再声明未实现的断点续传，改声明 `cli` 形态并给出「终端版已暂停」的中文提示）、各厂商模型目录解析偏差与轮换型 refresh token 的并发续期问题。

| Provider id | 显示名 | 登录方式 | 额度 / 用量 | 推理接口 | 详细文档 |
| --- | --- | --- | --- | --- | --- |
| `dtmaas` | 蚂蚁数科DTMaaS | 系统浏览器登录自动捕获控制台 Cookie 并发现 API Key；API Key + 浏览器登录；仅 API Key | 控制台会话 Cookie 读取剩余 Credits 与生效套餐 | `https://maas-api.antdigital.com/v1`（OpenAI / Anthropic 兼容） | [docs/vendors/dtmaas.md](./docs/vendors/dtmaas.md) |
| `tokenhub` | 腾讯云TokenHub | 插件拉起系统浏览器 OAuth 登录（自动捕获腾讯云登录 Cookie 并发现 API Key）；浏览器 OAuth + 手动 API Key；仅 API Key | OAuth 临时凭证读取个人版 Token Plan 积分、API Key Token 限额、近 30 天 Token 用量 | `https://tokenhub.tencentmaas.com/v1` 或 Token Plan 的 `/plan/v3` | [docs/vendors/tokenhub.md](./docs/vendors/tokenhub.md) |
| `zhipuai` | 智谱开放平台（API 额度） | 浏览器登录（自动捕获 `bigmodel_token_production` Cookie）+ 手动 API Key；仅智谱开放平台 API Key | 开放平台账户余额 + GLM Coding Plan / Key 配额窗口 | `https://open.bigmodel.cn/api/paas/v4`（OpenAI 兼容） | [docs/vendors/zhipu.md](./docs/vendors/zhipu.md) |
| `zhipu-qingyan` | 智谱清言（网页版 · 积分） | 清言网页版浏览器登录（CDP 捕获非访客 refresh_token）或粘贴 Cookie / refresh_token | 清言账号网页版积分、Token 额度、会员等级、每日签到 | `https://chatglm.cn` 网页版接口（含普通对话与 Agent 任务模型） | [docs/vendors/zhipu.md](./docs/vendors/zhipu.md) |
| `bailian` | 阿里云百炼 | 浏览器登录（自动捕获阿里云控制台 Cookie）+ 手动 API Key；百炼 API Key（按量 `sk-` / Coding Plan 或 Token Plan `sk-sp-`）；可选再加阿里云 AccessKey 读取账户余额 | Coding Plan 套餐限额说明（仅展示）；可选阿里云 BSS 账户余额（`aside`） | `https://dashscope.aliyuncs.com/compatible-mode/v1`、业务空间专属域名或 `https://coding.dashscope.aliyuncs.com/v1` | [docs/vendors/bailian.md](./docs/vendors/bailian.md) |
| `megaseek` | MegaSeek | MegaSeek API Key（`msk-…` / `ms-live-…`，登录时用 `GET /v1/models` 校验；无浏览器登录） | 免费档每天 1 亿 tokens（UTC 00:00 重置），按 `x-quota-*` 响应头记到本地账本；`seed_usage` 默认首次探测一次配额快照 | `https://api.megaseek.dev/v1`（OpenAI 兼容） | [docs/vendors/megaseek.md](./docs/vendors/megaseek.md) |
| `sybil` | Sybil | Sybil API Key（登录时用空请求体 `POST /v1/chat/completions` 零 token 校验）；浏览器登录（自动捕获 sybil.com 会话 Cookie）+ 手动 API Key | Hub 会话 Cookie 读取套餐本月/本周额度、Credits 余额与近 30 天用量；无 Cookie 时显示免费预览提示（推理免费至 2027-01-01） | `https://api.hub.sybil.com/v1`（OpenAI 兼容） | [docs/vendors/sybil.md](./docs/vendors/sybil.md) |
| `qwenwork` | 千问办公（国内版 .cn） | Device Flow 浏览器授权（选账号与团队），token 自动续期 | `account-context` 积分余额与套餐名；企业团队消耗企业积分 | `https://gateway.qwenwork.cn`（COSY 签名，OpenAI 兼容网关） | [docs/vendors/qwenwork.md](./docs/vendors/qwenwork.md) |
| `qwenwork-intl` | QwenWork Global（国际版 .ai） | Device Flow 浏览器授权（邮箱/Google 账号与团队），token 自动续期 | `account-context` + `wallets` 分桶积分余额（每日/每月/长期，支持小数）与套餐名 | `https://gateway.qwenwork.ai`（COSY 签名，OpenAI 兼容网关） | [docs/vendors/qwenwork.md](./docs/vendors/qwenwork.md) |
| `sensenova` | 商汤 SenseNova（日日新 Token Plan） | SenseNova API Key（可附控制台账号密码）；浏览器登录（捕获控制台 Cookie）+ 手动 API Key | 控制台积分池 5 小时/本周窗口与活动积分余额（需控制台凭据；仅 API Key 时提示） | `https://token.sensenova.cn/v1`（OpenAI 兼容） | [docs/vendors/sensenova.md](./docs/vendors/sensenova.md) |
| `freecode` | FreeCode（freecode.sh） | 浏览器设备码 OAuth（Device Flow + DPoP + 按账号设备身份） | `/api/workspace/usage` 今日额度窗口；每日签到领取模型凭证 | `https://api.freecode.sh/api/workspace/inference/v1`（Anthropic Messages 兼容） | [docs/vendors/freecode.md](./docs/vendors/freecode.md) |
| `scnet` | 超算互联网 SCNet | 手机号+短信、账号+密码、网页 Cookie、浏览器登录（自动捕获 Cookie）、模型服务 API Key | 按模型的免费额度包剩余/总量/到期（需网页会话 Cookie）；每日福利自动领取 | `https://api.scnet.cn/api/llm/v1`（OpenAI 兼容） | [docs/vendors/scnet.md](./docs/vendors/scnet.md) |
| `wps-lingxi` | WPS 灵犀 | 浏览器登录（打开 WPS 登录页自动捕获 `wps_sid`）；粘贴 Cookie | 智点余额 + 15 天内到期临时积分；任务中心每日签到与一次性任务领取 | `https://lingxi.wps.cn/api`（OpenAI Chat 经 cowork/agent-runtime 三层转换） | [docs/vendors/wps-lingxi.md](./docs/vendors/wps-lingxi.md) |
| `trae-cn` | Trae CN（trace，trae.cn） | 浏览器登录（官方授权页 + 127.0.0.1 回调）；粘贴 Cloud-IDE-JWT + refresh token | Trae CN 积分（Credits）权益包；每日签到领取积分 | `https://trae-api-cn.mchost.guru`（`/api/agent/v3/llm_utils_chat`） | [docs/vendors/trae.md](./docs/vendors/trae.md) |
| `trae-global` | Trae Global（trace，trae.ai） | 浏览器登录（官方授权页 + 127.0.0.1 回调）；粘贴令牌 | 美元额度权益包（Dollar Usage）；无签到 | `https://coresg-normal.trae.ai`（US 区域 `coreva-normal.trae.ai`） | [docs/vendors/trae.md](./docs/vendors/trae.md) |
| `opencode-zen-free` | OpenCode Zen Free | 公共凭据 `public`（免 Key） | 无剩余额度接口；无签到 | `https://opencode.ai/inference/openai/v1`（OpenCode 客户端头 + 工具策略） | [docs/vendors/zen-free.md](./docs/vendors/zen-free.md) |
| `qiniu` | 七牛云 | API Key（`sk-…`，账单接口校验） | 按 Key 本月预估费用与用量（可选 AK/SK 显式配置后显示账户余额） | `https://api.qnaigc.com/v1`（OpenAI 兼容） | [docs/vendors/qiniu.md](./docs/vendors/qiniu.md) |
| `minimax-code` | MiniMax Code（国内） | 设备码 OAuth（PKCE，client `mcode-public`）；粘贴令牌 | 签名接口读取积分明细（Credits 窗口）；每日签到（状态 + 领取） | `https://agent.minimax.cn/mavis/api/v1/llm/v1`（Anthropic Messages） | [docs/vendors/minimax.md](./docs/vendors/minimax.md) |
| `minimax-code-global` | MiniMax Code（国际） | 同上（`account.minimax.io`） | 同上（国际站签到需付费套餐） | `https://agent.minimax.io/mavis/api/v1/llm/v1` | [docs/vendors/minimax.md](./docs/vendors/minimax.md) |
| `inkstone` | 书生·端砚 | API Key；API Key + 控制台 `uaa-token`；浏览器登录捕获 Cookie | 墨点余额 + 5h/7d 窗口 + 墨点包；每月/每日免费墨点领取 | `https://discovery-api.intern-ai.org.cn/v1`（OpenAI 兼容） | [docs/vendors/inkstone.md](./docs/vendors/inkstone.md) |
| `raccoon` | 商汤小浣熊 | 粘贴令牌；手机号+密码（AES-CFB 加密，不存密码） | 积分余额 + Daily pool；读取 `daily_point_claim`（需验证码时提示手动领取） | `https://www.xiaohuanxiong.com/api/web/llm/v2/chat/completions` | [docs/vendors/raccoon.md](./docs/vendors/raccoon.md) |
| `autoclaw` | AutoClaw（国际版） | 粘贴 accessToken（可带 refresh token） | 积分余额（wallets v2/v1）；连续签到卡片领取 | `https://autoglm-api.autoglm.ai/autoclaw-proxy/proxy/autoclaw/v1/chat/completions` | [docs/vendors/autoclaw.md](./docs/vendors/autoclaw.md) |
| `autoclaw-cn` | AutoClaw（国内版） | 粘贴 accessToken | 同上（identity 网关 `autoglm-acceleration-api.zhipuai.cn`） | `https://autoglm-api.zhipuai.cn/autoclaw-proxy/proxy/autoclaw/chat/completions` | [docs/vendors/autoclaw.md](./docs/vendors/autoclaw.md) |
| `workbuddy` | WorkBuddy（国内版） | API Key（仅模型）；粘贴 access/refresh token（积分与签到） | CreditGroups 额度（Credits / Extra / Total / Prepaid）；每日签到 | `https://copilot.tencent.com/v2` | [docs/vendors/workbuddy.md](./docs/vendors/workbuddy.md) |
| `workbuddy-ai` | WorkBuddy AI（国际版） | 同上 | 同上 | `https://www.workbuddy.ai/v2` | [docs/vendors/workbuddy.md](./docs/vendors/workbuddy.md) |
| `deveco` | 华为 DevEco Code | 粘贴 JWT；华为账号浏览器回环登录（10101/34567-34570） | Credits 或 Hourly/Weekly/Monthly 额度；账号暂停保护 | `https://cn.devecostudio.huawei.com/sse/codeGenie/maas/v2` | [docs/vendors/deveco.md](./docs/vendors/deveco.md) |
| `phanthycode` | PhanthyCode 一体化 | 浏览器 OAuth（PKCE）；粘贴令牌/.credentials.json | `/api/oauth/usage/summary` 积分与临期积分；每日登录签到 | `https://code.phanthy.com/v1/messages`（Anthropic Messages） | [docs/vendors/phanthycode.md](./docs/vendors/phanthycode.md) |
| `codearts` | 华为云 CodeArts（码道） | 华为云 OAuth（PKCE + DPoP）；粘贴临时凭据 JSON | 积分概览；每日免费额度领取（benefit/claim） | `https://snap-access.cn-north-4.myhuaweicloud.com/api/v2`（SDK-HMAC-SHA256 签名） | [docs/vendors/codearts.md](./docs/vendors/codearts.md) |
| `bosagent` | BosAgent（本地 AI 智能体官方通道） | 导入本机桌面端凭据（`meta.db`）；粘贴凭据 JSON（userId + deviceId + privateKey） | Credits 积分余额（`/user/growth/overview`）+ 5 小时 / 7 天 Token 窗口；每日签到（UTC 00:00 重置） | `https://bos-agent-api.bosagent.cn`（BOS-AUTH-V2：P-256 ECDSA，raw r‖s base64url） | [docs/vendors/bosagent.md](./docs/vendors/bosagent.md) |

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
magpie plugin add D:\Agent\插件\packages\opencode-llm-providers
magpie plugin list --json
```

加载后 `magpie plugin list --json` 的 `provides` 会同时列出全部 29 个 provider（`autoclaw`、`autoclaw-cn`、`bailian`、`bosagent`、`codearts`、`deveco`、`dtmaas`、`freecode`、`inkstone`、`megaseek`、`minimax-code`、`minimax-code-global`、`opencode-zen-free`、`phanthycode`、`qiniu`、`qwenwork`、`qwenwork-intl`、`raccoon`、`scnet`、`sensenova`、`sybil`、`tokenhub`、`trae-cn`、`trae-global`、`workbuddy`、`workbuddy-ai`、`wps-lingxi`、`zhipuai`、`zhipu-qingyan`）：

```json
{
  "spec": "D:\\Agent\\插件\\packages\\opencode-llm-providers",
  "provides": ["autoclaw", "autoclaw-cn", "bailian", "bosagent", "codearts", "deveco", "dtmaas", "freecode", "inkstone", "megaseek", "minimax-code", "minimax-code-global", "opencode-zen-free", "phanthycode", "qiniu", "qwenwork", "qwenwork-intl", "raccoon", "scnet", "sensenova", "sybil", "tokenhub", "trae-cn", "trae-global", "workbuddy", "workbuddy-ai", "wps-lingxi", "zhipuai", "zhipu-qingyan"]
}
```

> 升级说明：原有的 `dtmaas`、`zhipuai`、`zhipu-qingyan` provider id、模型前缀（`dtmaas/<model>`、`zhipuai/<model>`、`zhipu-qingyan/<model>`）、`plugin-auth.json` 账号记录与 `opencode.json` 用法保持不变，无需重新登录。`tokenhub`、`bailian` 是新增 provider，模型前缀分别为 `tokenhub/<model>`、`bailian/<model>`；`megaseek` 前缀为 `megaseek/<model>`；`sybil` 前缀为 `sybil/<model>`（模型 id 内部保留 `vendor/model`，例如 `sybil/zai-org/GLM-5.3-Flash`）；`qwenwork` 与 `qwenwork-intl` 前缀分别为 `qwenwork/<model>`、`qwenwork-intl/<model>`，两站凭据独立保存，可同时登录国内账号与国际账号；本次新增 `sensenova/<model>`、`freecode/<model>`、`scnet/<model>`、`wps-lingxi/<model>`、`trae-cn/<model>`、`trae-global/<model>`。
>
> 原独立的 `packages/zhipu` 插件项目已合入本包（代码位于 `src/vendors/zhipu/`）并从工作区删除。如果你的 Magpie 仍加载着旧目录 `packages/zhipu` 或旧包 `opencode-zhipu-auth`，请先禁用它（`magpie plugin off zhipu-qingyan` / `magpie plugin off zhipuai`，或在 Magpie 插件页关闭），避免与统一包里的同名 provider 冲突；两个 provider id 与已登录账号数据不变。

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

1. **浏览器登录（自动发现 API Key）**：插件拉起系统 Chromium 打开腾讯云 OAuth 登录页，登录成功后本机回环回调换取临时凭证，同时通过 CDP 捕获腾讯云登录 Cookie 并保存到 `metadata.consoleCookie`，随后按顺序查找并验证可用 Key：
   - 若账号有生效中的个人版 Token Plan（通用 / Hy），优先使用其共享 API Key（`sk-tp-...`，走 `/plan/v3`）；
   - 否则读取 TokenHub API Key 列表，优先尝试 `magpie` / `opencode` / `thcli` / `default` 命名的 Key，再用 `DescribeApiKey` 取明文并逐个用 `/v1/models` 验证。
   - 插件**不会创建、修改或删除**控制台 API Key；没有可用 Key 时会失败并提示先在控制台创建，或改用方式 2。
2. **浏览器登录 + 手动 API Key**：使用你填写的 Key（`sk-tp-...` 自动走 Token Plan 基础地址，其余走 `/v1`），浏览器 OAuth 仅用于读取额度与补全模型目录。
3. **TokenHub API Key（仅模型与推理）**：不发起网络请求，只做本地格式校验；没有 OAuth 登录态，因此额度卡片只显示配置指引。

TokenHub 的关键设计：

- **两套凭证分工**：推理与 `/v1/models`（或 `/plan/v3/models`）只使用 `Authorization: Bearer <TokenHub API Key>`；`auth.usage` 与模型目录补全只使用 OAuth 换来的腾讯云临时凭证，经 TC3-HMAC-SHA256 签名调用 `tokenhub.tencentcloudapi.com`。两者绝不混用，也不会把临时密钥发往推理地址。
- **浏览器由插件拉起**：TokenHub 的浏览器登录不再由宿主代开链接，而是使用共享的系统 Chromium + 一次性临时 profile + 回环 CDP；登录完成后自动关闭浏览器并删除临时 profile。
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
# 智谱开放平台（方式 1 仅 API Key；方式 2 浏览器登录自动捕获 Cookie + 手动 API Key）
magpie plugin login zhipuai
magpie provider models zhipuai

# 智谱清言网页版（浏览器登录或粘贴 Cookie / refresh_token，消耗账号积分）
magpie plugin login zhipu-qingyan
magpie quota zhipu-qingyan --json
magpie provider test zhipu-qingyan chat
```

- `zhipuai`：19 个内置 GLM 模型，支持思考档位、结构化输出、Coding Plan 配额与余额窗口；模型前缀 `zhipuai/<model>`。浏览器登录会拉起系统 Chromium 打开 `https://bigmodel.cn/usercenter/proj-mgmt/apikeys`，自动捕获 `bigmodel_token_production` 登录 Cookie（保存到 `metadata.consoleCookie`）并关闭窗口；由于开放平台列表只显示打码 Key、不提供可回读的完整 Key，仍需同时填写已有 API Key。
- `zhipu-qingyan`：普通网页对话（`chat` / `glm-5.3-flash` / `glm-5.3` / `deep`）与 Agent 任务模型（`agent-*` / `agentmore-*` / `engine-*`），使用提示词信封模拟工具调用、SSE 转换、自动清理临时会话，支持每日签到与积分额度；模型前缀 `zhipu-qingyan/<model>`。
- 两个 provider 的开关 `use_live_models`、`auto_delete_conversations` 仍通过 Plugin options 控制。

## 阿里云百炼快速开始

完整说明见 [docs/vendors/bailian.md](./docs/vendors/bailian.md)：

```powershell
# 方式 1：百炼 API Key（按量 sk-... / Coding Plan 或 Token Plan sk-sp-...）
# 方式 2：百炼 API Key + 阿里云 AccessKey（额外显示阿里云账户余额）
# 方式 3：浏览器登录（自动获取控制台 Cookie）+ 手动 API Key
magpie plugin login bailian

magpie quota bailian --json          # Coding Plan 限额说明 / 阿里云账户余额
magpie provider models bailian       # 实时模型目录（含上下文、模态、能力）
magpie provider test bailian qwen3.8-max
```

- 模型列表：标准 Key 使用官方 `GET {apiRoot}/api/v1/models`（分页，带 `model_info` 上下文/输出上限、`inference_metadata` 模态、`features` 能力；自动过滤图像/视频/语音/向量模型）；Coding Plan / Token Plan Key 使用 `GET {baseURL}/models`。
- 端点按 `site` / `region` / `workspace_id` 推导：默认北京 `dashscope.aliyuncs.com`，配置 `workspace_id` 后使用 `https://{WorkspaceId}.{region-code}.maas.aliyuncs.com/compatible-mode/v1`；`sk-sp-...` Key 默认走 `https://coding.dashscope.aliyuncs.com/v1`（Token Plan 用 `base_url` 指向套餐网关）。
- 方式 3 会拉起系统 Chromium 打开 `https://bailian.console.aliyun.com`（国际站为 `https://modelstudio.console.alibabacloud.com`），自动捕获 `login_aliyunid_ticket` 等阿里云控制台登录 Cookie（保存到 `metadata.consoleCookie`）并关闭窗口；百炼新版 API Key 只在创建时完整显示一次，控制台无法回读，因此仍需先填写已有 API Key（可在浏览器中创建/确认）。
- 百炼 `sk-` API Key 没有余额/额度接口：Coding Plan 账号显示套餐限额说明窗口（`aside`，实际余量以控制台为准）；普通账号返回配置指引；登录时附带阿里云 AccessKey 后，通过 BSS `QueryAccountBalance` 显示**阿里云账户余额**（`aside`，账户级资金，不参与路由）。
- AccessKey 只需要 `bss:DescribeAcccount`（建议只读 RAM 用户 + `AliyunBSSReadOnlyAccess`），仅保存在本机 `plugin-auth.json` 的账号 metadata，只发往配置的 BSS 地址。

## MegaSeek 快速开始

完整说明见 [docs/vendors/megaseek.md](./docs/vendors/megaseek.md)：

```powershell
magpie plugin login megaseek
magpie quota megaseek --json
magpie provider models megaseek
magpie provider test megaseek deepseek-v4.1-flash
```

- 登录：在 https://megaseek.dev/dashboard 用邮箱注册并创建 API Key（`msk-…` / `ms-live-…`），粘贴保存；登录前用 `GET /v1/models` 校验 Key，网络失败不会阻塞保存。
- 模型：`deepseek-v4.1-flash`（200K 上下文、流式、tool calls、文本输入；限制与能力来自内置规格，`/v1/models` 只返回模型 id）。
- 额度：免费档每天 1 亿 tokens（UTC 00:00 / 北京时间 08:00 重置）、10 RPM、3 并发。MegaSeek 没有远程用量接口，插件把每个响应的 `x-quota-*` 头记到本地账本 `~/.config/magpie/megaseek-usage.json`（按 Key 哈希存储）；新 Key 与每个新 UTC 日首次读取用量时默认发一条 `max_tokens:1` 最小请求取官方配额快照（`seed_usage: false` 可关闭）。
- 网关：OpenAI 兼容透传并支持流式 SSE；429 `insufficient_quota`（当日额度用尽）响应没有 `Retry-After`，插件按 `x-quota-reset` 换算后补齐，让 Magpie 歇到重置并换号；`rate_limit_error`（10 RPM / 并发）保留服务端的短 `Retry-After`。

## Sybil 快速开始

完整说明见 [docs/vendors/sybil.md](./docs/vendors/sybil.md)：

```powershell
# 方式 1：Sybil API Key（https://sybil.com/keys 创建，只在创建时完整显示一次）
# 方式 2：浏览器登录（自动获取 sybil.com 会话 Cookie）+ 手动 API Key
magpie plugin login sybil

magpie quota sybil --json          # 套餐本月/本周额度、Credits 余额、近 30 天用量
magpie provider models sybil       # 公开 GET /v1/models 实时目录（默认过滤图像/视频）
magpie provider test sybil zai-org/GLM-5.3-Flash
```

- 登录：方式 1 保存 API Key，并用空请求体 `POST /v1/chat/completions` 做零 token 校验（无效 Key 返回 401，有效 Key 返回 400 invalid_request）；方式 2 拉起系统 Chromium 打开 `https://sybil.com/keys`，捕获 sybil.com Hub 会话 Cookie（保存到 `metadata.consoleCookie`）后关闭浏览器，仍需填写已有 API Key（Hub 只显示 Key 前缀，无法回读完整 Key）。
- 模型：`GET https://api.hub.sybil.com/v1/models` 为公开接口（2026-12-27 实测 110 个条目，其中 107 个对话模型）；模型 id 形如 `vendor/model`（例如 `zai-org/GLM-5.3-Flash`、`Qwen/Qwen3-8B`），在 Magpie 中以 `sybil/<vendor>/<model>` 暴露；`unbilled: true` 的模型标记 `free` / `tag: "免费"`；图像/视频/`coming_soon` 模型默认过滤，可用 `include_non_chat: true` 列出。
- 额度：使用 Hub 会话 Cookie 并行读取 `/api/account/me`（Credits 余额、`unbilled`）、`/api/account/subscription`（套餐与月/周额度）与 `/api/platform/account/usage?days=30&tz=UTC`（近 30 天用量）；`1 credit = $0.00000001`。无 Cookie 时只显示预览提示窗口（当前推理免费至 2027-01-01）；Cookie 过期不会清除 API Key，提示重新浏览器登录即可。
- 网关：OpenAI 兼容透传（URL 固定、请求头清洗、`sybil/` 前缀剥离、`developer`→`system`、`max_completion_tokens`→`max_tokens`、SSE 原样透传）；错误体为 OpenRouter 形状，401/`invalid_api_key` → `x-magpie-sign-in: expired`，402/403/429 → `kept`，并保留上游 `Retry-After`。

## 千问办公 QwenWork 快速开始

完整说明见 [docs/vendors/qwenwork.md](./docs/vendors/qwenwork.md)：

```powershell
# 国内版与国际版分别登录，两个账号可同时在线
magpie plugin login qwenwork
magpie plugin login qwenwork-intl

magpie quota qwenwork --json
magpie quota qwenwork-intl --json
magpie provider models qwenwork
magpie provider test qwenwork flash
```

- 登录：Device Flow 打开官方授权页，选择账号与团队（企业团队用企业积分）；凭据按 provider 独立保存在 `plugin-auth.json`，国内版与国际版互不覆盖。
- 模型：优先读取桌面端新版目录 `GET /api/desktop/chat-modes`（`schema_version: 2`，Bearer 设备 token + `X-QwenWork-*` 头），并合并旧 `/algo/api/v2/model/list?Encode=1` 作为兼容兜底。国内版当前 16 个（`qwen4-max`、`qwen3.8-max-preview`（Qwen3.8-Max）、`qwen3.8-flash`、`minimax-m4`、`deepseek-flash`、`glm-5.3`、`flash`、`pro` 等），国际版当前 9 个（`qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`minimax-m4`、`deepseek-flash`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3.1-pro`、`minimax-m3.1-flash`）；只保留 `harness: oc` 的系统模型，`gpt-6.1-sol`（Codex harness）与 BYOK 条目不进入 Magpie。
- 网关：OpenAI 兼容 `/v1/chat/completions`，内部映射为 COSY 信封签名 + `Encode=1` 编码的 `agent_chat_generation`，原生透传工具调用与图片，双层 SSE 信封转标准 OpenAI chunks。
- 额度：并行读取 `account-context` 与 `wallets`；国际版 `account-context.quota.remaining` 会被服务端钳到 0 或缺失，插件改用 `daily_credits` / `monthly_credits` / `longterm_credits` 的 `total_balance` 作为真实余额（支持 4 位小数，透支残留按 0 展示），并展示分桶明细；token 过期自动刷新并回写轮换后的 refresh token。

## SenseNova / FreeCode / SCNet / WPS 灵犀 / Trae 快速开始

| Provider | 快速开始 | 文档 |
| --- | --- | --- |
| `sensenova` | `magpie plugin login sensenova`（API Key 可选附控制台账号密码，或用浏览器登录获取控制台 Cookie）→ `magpie quota sensenova --json` → `magpie provider models sensenova` | [sensenova.md](./docs/vendors/sensenova.md) |
| `freecode` | `magpie plugin login freecode`（设备码授权，浏览器确认）→ `magpie quota freecode --json` → `magpie accounts checkin` → `magpie provider models freecode` | [freecode.md](./docs/vendors/freecode.md) |
| `scnet` | `magpie plugin login scnet`（账号密码 / 短信 / 网页 Cookie / 浏览器登录 / API Key）→ `magpie quota scnet --json` → `magpie accounts checkin` → `magpie provider models scnet` | [scnet.md](./docs/vendors/scnet.md) |
| `wps-lingxi` | `magpie plugin login wps-lingxi`（浏览器登录或粘贴 Cookie）→ `magpie quota wps-lingxi --json` → `magpie accounts checkin` → `magpie provider models wps-lingxi` | [wps-lingxi.md](./docs/vendors/wps-lingxi.md) |
| `trae-cn` / `trae-global` | `magpie plugin login trae-cn`（官方授权页浏览器登录，或粘贴 Cloud-IDE-JWT + refresh token）→ `magpie quota trae-cn --json` → `magpie accounts checkin`（仅 CN）→ `magpie provider models trae-cn` | [trae.md](./docs/vendors/trae.md) |

> **trace = Trae**：`trae-cn` 与 `trae-global` 两个 provider 分别对应 trae.cn 与 trae.ai。**v0.10.0 已解决 Trae CN「拒绝非客户端登录/非客户端平台访问」**：旧入口 `llm_utils_chat` 对插件请求稳定返回 `4011 access_rejected [U002]`，现在主对话改走官方客户端同款加密通道 `/api/agent/v5/generate`，并按账号权限自动选择 `chat_v3`（纯文本）/ `solo_work_lite`（工具）通道，仅在 v5 端点缺失时回落旧入口；已用真实账号验证文本、折叠响应与工具续轮。Trae Global 仍走 `llm_utils_chat`，设备指纹按站点保持（CN：15 位设备号 + 64 位十六进制机器码；Global：19 位 + 32 位）。详见 [docs/vendors/trae.md](./docs/vendors/trae.md)。

## 新批次 10 个平台快速开始（v0.10.0）

| Provider | 登录与主要能力 | 文档 |
| --- | --- | --- |
| `opencode-zen-free` | 免 Key（公共凭据 `public`），自动补 OpenCode 头/环境块/工具占位并还原工具名 | [zen-free.md](./docs/vendors/zen-free.md) |
| `qiniu` | API Key；模型市场+网关节点的实时目录；本月费用/用量；可选 `MAGPIE_QINIU_AK/SK` 显示账户余额 | [qiniu.md](./docs/vendors/qiniu.md) |
| `minimax-code` / `minimax-code-global` | 设备码 OAuth（PKCE）或粘贴令牌；积分明细；每日签到（状态+领取）；Anthropic Messages | [minimax.md](./docs/vendors/minimax.md) |
| `inkstone` | API Key / 控制台 `uaa-token` / 浏览器登录；5h/7d 墨点窗口与墨点包；每月免费墨点领取 | [inkstone.md](./docs/vendors/inkstone.md) |
| `raccoon` | 粘贴令牌或手机号+密码登录；积分 + 每日池；`daily_point_claim` 需验证码时给出领取指引 | [raccoon.md](./docs/vendors/raccoon.md) |
| `autoclaw` / `autoclaw-cn` | 粘贴 accessToken；积分余额（wallets v2/v1）；连续签到卡片领取；官方桌面端头 + 系统提示词改写防 406 | [autoclaw.md](./docs/vendors/autoclaw.md) |
| `workbuddy` / `workbuddy-ai` | API Key 或粘贴令牌；CreditGroups 额度窗口；每天签到；CLI 头 + 内容块消息 | [workbuddy.md](./docs/vendors/workbuddy.md) |
| `deveco` | 粘贴 JWT 或华为账号回环登录；Credits/Hourly/Weekly/Monthly 额度；模拟 DevEco Code 0.3.1 头与 30 字符 ses_/msg_ ID、队列退出、暂停保护 | [deveco.md](./docs/vendors/deveco.md) |
| `phanthycode` | 浏览器 OAuth（PKCE）或粘贴令牌；积分/临期积分；每日登录签到；phanthy-codeo 0.2.23 persona 头、封禁与 `request_not_authorized` 分类 | [phanthycode.md](./docs/vendors/phanthycode.md) |
| `codearts` | 华为云 OAuth（PKCE + DPoP）或粘贴临时凭据；积分概览；每日免费额度领取；SDK-HMAC-SHA256 签名 + CodeArts Agent UA/会话头 | [codearts.md](./docs/vendors/codearts.md) |

> **anti-ban 说明（deveco / phanthycode）**：`deveco` 严格模拟官方 DevEco Code 0.3.1 请求头、`deveco/0.3.1-stable` UA、30 字符 `ses_`/`msg_` 会话/任务 ID、no-stream 路径区别、推理参数与 `exitSessionQueue`，并识别账号暂停（403）后按恢复时间停止请求；`phanthycode` 采用官方 `phanthy-codeo/0.2.23` persona（`x-phanthy-product/client/client-source/session/request/cli-device` 12 字段设备头），对 `disabled_account`/`account_frozen` 与 `request_not_authorized` 分别给出 403 语义；`trae` 用 15/64 或 19/32 设备形态与 4011→429 语义，`opencode-zen-free`/`raccoon`/`autoclaw`/`workbuddy`/`codearts`/`bosagent` 也分别模拟各自官方客户端头（`bosagent` 走 BOS-AUTH-V2 签名信封，签名值待原生 SDK 复现）。

## 浏览器登录与 Cookie 捕获（支持浏览器登录的 provider）

共享模块 `src/shared/browser.mjs` 负责系统 Chromium 查找/启动、一次性临时 profile、回环 DevTools 端口、CDP `Storage.getCookies`（含 HttpOnly）、Cookie 过滤/序列化、登录轮询、超时/取消与浏览器/profile 清理。每次登录使用全新的临时 profile（系统临时目录 `magpie-*-login-*`），不读取或修改日常浏览器；登录结束（成功、失败、超时、取消）都会关闭浏览器并删除临时目录。

| Provider | 浏览器登录方式 | 默认登录页 | 自动捕获的 Cookie / 登录态 | 是否还需输入 API Key |
| --- | --- | --- | --- | --- |
| `dtmaas` | 系统浏览器 CDP 捕获控制台会话 | `https://maas.antdigital.com/console/apiKey` | 控制台会话 Cookie（`metadata.consoleCookie`），并自动发现/验证 API Key | 否（方式一）；可用方式二手动 Key |
| `tokenhub` | 插件拉起系统浏览器走 OAuth，回环回调换令牌 | 腾讯云 OAuth 授权页（`cloud.tencent.com/open/authorize`） | 登录页 Cookie（`metadata.consoleCookie`）+ OAuth 令牌 + 临时凭证；自动发现/验证 Key | 否（方式一）；可用方式二手动 Key |
| `zhipuai` | 系统浏览器 CDP 捕获开放平台 Cookie | `https://bigmodel.cn/usercenter/proj-mgmt/apikeys` | `bigmodel_token_production`（Web JWT，`metadata.consoleCookie`） | **是**：开放平台不提供可回读的完整 Key，登录前需填写已有 API Key |
| `zhipu-qingyan` | 系统浏览器 CDP 捕获清言网页版登录态 | `https://chatglm.cn/` | 非访客 `chatglm_refresh_token`（换取 OAuth 令牌，不保存整条 Cookie） | 否 |
| `bailian` | 系统浏览器 CDP 捕获阿里云控制台 Cookie | `https://bailian.console.aliyun.com`（国际站 `https://modelstudio.console.alibabacloud.com`） | `login_aliyunid_ticket` 等控制台 Cookie（`metadata.consoleCookie`） | **是**：百炼新版 Key 只在创建时显示一次，无法回读，登录前需填写已有 API Key |
| `sybil` | 系统浏览器 CDP 捕获 sybil.com Hub 会话 Cookie | `https://sybil.com/keys`（未登录时引导到 `/sign-in?next=/keys`） | sybil.com 会话 Cookie（`metadata.consoleCookie`），并用 `/api/account/me` 校验登录态 | **是**：Sybil API Key 只在创建时完整显示一次，Hub 只列前缀，登录前需填写已有 API Key |
| `sensenova` | 系统浏览器 CDP 捕获控制台会话 Cookie | `https://platform.sensenova.cn/` | 控制台会话 Cookie（换取控制台 OAuth 令牌读取积分池） | **是**：SenseNova API Key 只在创建时显示，登录前需填写已有 API Key |
| `scnet` | 系统浏览器 CDP 捕获 www.scnet.cn Cookie | `https://www.scnet.cn/ui/console/index.html` | `Token` / `jsessionid` Cookie，自动校验并换取活动 API Key | 否 |
| `wps-lingxi` | 系统浏览器 CDP 捕获 WPS 登录态 | `https://lingxi.wps.cn/` | `wps_sid`（与 `uid`、灰度 `copilot_server_branch`），并用 `account/profile` 校验 | 否 |
| `trae-cn` / `trae-global` | 官方授权页 + 本机 127.0.0.1 回调（OAuth） | `https://www.trae.cn/authorization` / `https://www.trae.ai/authorization` | `userJwt`（Cloud-IDE-JWT + refresh token）与 `userInfo`，CN 立即做设备绑定续期 | 否 |

说明：

- 浏览器登录保存的 Cookie 位于账号 `metadata.consoleCookie`（按登录页域名过滤后的 `name=value; ...`）；纯 API Key 登录不会产生该字段。Cookie 属于敏感登录态，仅保存在本机 `plugin-auth.json`（Magpie 维护权限 600），不会发往推理地址。
- 浏览器登录方式均支持 `browser_path` 选项，以及对应环境变量（`DTMAAS_BROWSER_PATH`、`TOKENHUB_BROWSER_PATH`、`ZHIPU_BROWSER_PATH`、`BAILIAN_BROWSER_PATH`、`SYBIL_BROWSER_PATH`、`SENSENOVA_BROWSER_PATH`、`SCNET_BROWSER_PATH`、`MAGPIE_LINGXI_BROWSER`、`MAGPIE_BROWSER_PATH`）指定 Chrome / Edge / Chromium / Brave；未指定时按系统默认浏览器注册表与常见安装路径自动查找。
- 运行时需要自带 `WebSocket`（Node.js ≥ 22 或 Bun）；无图形桌面或找不到 Chromium 时，仍可使用各 provider 的“仅 API Key”登录方式。
- `zhipuai`、`bailian`、`sybil` 与 `sensenova` 的浏览器登录流程会先要求填写 API Key，再拉起浏览器登录并捕获 Cookie；这不是插件省略了自动发现，而是官方安全设计不支持查询/回读完整 API Key（详见对应厂商文档的限制说明）。
- `megaseek` 只提供 API Key 直连，不在此表；其登录与额度机制见 [docs/vendors/megaseek.md](./docs/vendors/megaseek.md)。
- `qwenwork` 与 `qwenwork-intl` 走 Device Flow 浏览器授权（PKCE + 轮询 device token，不捕获 Cookie），也不在此表；详见 [docs/vendors/qwenwork.md](./docs/vendors/qwenwork.md)。

## 目录结构

```text
packages/opencode-llm-providers/                       # 大模型插件提供商（npm 包名 opencode-llm-providers）
├── index.mjs                          # 测试/文档入口：十五个插件函数与 _internal/_tokenhub/_zhipu/_qingyan/_bailian/_megaseek/_sybil/_qwenwork/_sensenova/_freecode/_scnet/_wpsLingxi/_trae
├── opencode.mjs                       # Magpie / OpenCode 1.x 入口（只导出十五个插件函数）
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
│       ├── bailian.md                 # 阿里云百炼用户与开发文档
│       ├── megaseek.md                # MegaSeek 用户与开发文档
│       ├── sybil.md                   # Sybil 用户与开发文档
│       ├── qwenwork.md                # 千问办公 QwenWork（国内版/国际版）用户与开发文档
│       ├── qwenwork-LICENSE           # QwenWork 协议移植上游 MIT 许可
│       ├── sensenova.md               # SenseNova 用户与开发文档
│       ├── freecode.md                # FreeCode 用户与开发文档
│       ├── scnet.md                   # 超算互联网 SCNet 用户与开发文档
│       ├── wps-lingxi.md              # WPS 灵犀用户与开发文档
│       ├── trae.md                    # Trae（CN/Global，即 trace）用户与开发文档
│       ├── zen-free.md                # OpenCode Zen Free 文档
│       ├── qiniu.md                   # 七牛云文档
│       ├── minimax.md                 # MiniMax Code 文档
│       ├── inkstone.md                # 书生·端砚文档
│       ├── raccoon.md                 # 商汤小浣熊文档
│       ├── autoclaw.md                # AutoClaw 文档
│       ├── workbuddy.md               # WorkBuddy 文档
│       ├── deveco.md                  # DevEco Code 文档
│       ├── phanthycode.md             # PhanthyCode 一体化文档
│       ├── codearts.md                # 华为云 CodeArts 文档
│       └── bosagent.md                # BosAgent 文档
├── src/
│   ├── shared/
│   │   ├── util.mjs                   # isObject/toNumber/sanitizeMessage/jsonError/readJsonSafe 等
│   │   ├── url.mjs                    # URL 校验、TokenHub/DTMaaS 通用网关 URL 固定
│   │   ├── options.mjs                # 共享的 Magpie 插件选项读取
│   │   ├── gateway.mjs                # 共享请求头清洗、模型前缀/消息角色/token 字段映射
│   │   ├── browser.mjs                # 共享系统 Chromium/CDP 启动、Cookie 捕获、登录轮询与清理
│   │   └── tencent/
│   │       ├── tc3.mjs                # TC3-HMAC-SHA256 签名、腾讯云 API 调用、CAM 身份查询
│   │       └── oauth.mjs              # 腾讯云 OAuth 回环登录、换/刷新临时凭证、凭证缓存
│   └── vendors/
│       ├── dtmaas/                    # 蚂蚁数科 DTMaaS 实现（constants/auth/config/http/browser/console/models/quota/gateway/index）
│       ├── tokenhub/                  # 腾讯云 TokenHub 实现（constants/auth/config/http/catalog/cloud/models/quota/gateway/index）
│       ├── zhipu/                     # 智谱套件（common.mjs + index.mjs 聚合；zhipu/* 开放平台、qingyan/* 网页版）
│       ├── bailian/                   # 阿里云百炼（constants/auth/config/http/catalog/models/aliyun/quota/gateway/index）
│       ├── megaseek/                  # MegaSeek（constants/auth/config/http/catalog/models/quota/ledger/gateway/index）
│       ├── sybil/                     # Sybil（constants/auth/config/http/catalog/models/quota/gateway/index）
│       ├── qwenwork/                  # 千问办公双站点（sites/cosy/config/auth/body/stream/catalog/quota/gateway/index）
│       ├── sensenova/                 # SenseNova（constants/auth/config/models/quota/gateway/index）
│       ├── freecode/                  # FreeCode（constants/dpop/identity/auth/config/models/quota/gateway/index）
│       ├── scnet/                     # SCNet（constants/http/auth/config/models/quota/benefits/gateway/index）
│       ├── wps-lingxi/                # WPS 灵犀（constants/auth/config/models/quota/gateway/index）
│       ├── trae/                      # Trae CN / Global（constants/device/auth/config/models/quota/gateway/index）
│       ├── zen-free/                  # OpenCode Zen Free
│       ├── qiniu/                     # 七牛云
│       ├── minimax/                   # MiniMax Code 双站点
│       ├── inkstone/                  # 书生·端砚
│       ├── raccoon/                    # 商汤小浣熊
│       ├── autoclaw/                  # AutoClaw 双站点
│       ├── workbuddy/                 # WorkBuddy 双站点
│       ├── deveco/                    # DevEco Code
│       ├── phanthycode/               # PhanthyCode 一体化
│       ├── codearts/                  # 华为云 CodeArts
│       └── bosagent/                  # BosAgent
└── src/shared/icons.mjs               # 新批次平台图标表
└── test/
    ├── dtmaas/                        # DTMaaS 原有 90 项测试（含 1 项真实浏览器测试，按环境变量跳过）
    ├── tokenhub/                      # TokenHub 76 项测试（含本地模拟 OAuth/管控面/数据面端到端测试）
    ├── shared/                        # 共享浏览器/CDP Cookie 登录 6 项测试
    ├── zhipu/                         # 智谱套件 88 项测试（开放平台/浏览器登录、清言核心/Agent/网关/认证与集成）
    ├── bailian/                       # 阿里云百炼 50 项测试（配置/浏览器登录/模型/额度余额/网关/端到端）
    ├── megaseek/                      # MegaSeek 38 项测试（配置/模型/额度账本/网关/本地 HTTP 端到端）
    ├── sybil/                         # Sybil 41 项测试（配置/浏览器登录/模型/额度/网关/本地 HTTP 端到端）
    ├── qwenwork/                      # QwenWork 22 项测试（双站点登录/刷新/COSY 签名/新旧目录/额度与 wallets/双层 SSE/端到端）
    ├── sensenova/                     # SenseNova 14 项测试（API Key/控制台额度/池映射/网关/密码登录）
    ├── freecode/                      # FreeCode 12 项测试（设备流/DPoP/推理信封/用量/签到/错误）
    ├── scnet/                         # SCNet 12 项测试（五种登录/额度/每日福利/签到/模型/网关/续期）
    ├── wps-lingxi/                    # WPS 灵犀 13 项测试（Cookie 登录/模型/智点额度/签到/三层网关/流式转换）
    ├── trae/                          # Trae 14 项测试（设备形态/回环登录/令牌/续期/额度/签到/网关/4011 映射）
    ├── zen-free/                      # Zen Free 5 项测试
    ├── qiniu/                         # 七牛云 4 项测试
    ├── minimax/                       # MiniMax 8 项测试
    ├── inkstone/                      # 端砚 6 项测试
    ├── raccoon/                       # 小浣熊 8 项测试
    ├── autoclaw/                      # AutoClaw 7 项测试
    ├── workbuddy/                     # WorkBuddy 6 项测试
    ├── deveco/                        # DevEco 7 项测试
    ├── phanthycode/                   # PhanthyCode 6 项测试
    ├── codearts/                      # CodeArts 6 项测试
└── bosagent/                      # BosAgent 14 项测试
```

## 新增一个厂商（例如后续的火山方舟等）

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
cd D:\Agent\插件\packages\opencode-llm-providers
npm test                 # 593 项：592 通过、1 项真实浏览器测试按 DTMAAS_BROWSER_TEST=1 运行
npm run test:dtmaas      # 仅 DTMaaS（90 项）
npm run test:tokenhub    # 仅 TokenHub（76 项）
npm run test:zhipu       # 仅智谱套件（88 项）
npm run test:bailian     # 仅阿里云百炼（50 项）
npm run test:megaseek    # 仅 MegaSeek（38 项）
npm run test:sybil       # 仅 Sybil（41 项）
npm run test:qwenwork    # 仅千问办公 QwenWork（22 项）
npm run test:sensenova   # 仅 SenseNova（14 项）
npm run test:freecode    # 仅 FreeCode（12 项）
npm run test:scnet       # 仅 SCNet（12 项）
npm run test:wps-lingxi  # 仅 WPS 灵犀（13 项）
npm run test:trae        # 仅 Trae CN/Global（14 项）
npm run test:zen-free    # 仅 OpenCode Zen Free（5 项）
npm run test:qiniu       # 仅 七牛云（4 项）
npm run test:minimax     # 仅 MiniMax Code（8 项）
npm run test:inkstone    # 仅 书生·端砚（6 项）
npm run test:raccoon     # 仅 商汤小浣熊（8 项）
npm run test:autoclaw    # 仅 AutoClaw（7 项）
npm run test:workbuddy   # 仅 WorkBuddy（6 项）
npm run test:deveco      # 仅 DevEco Code（7 项）
npm run test:phanthycode # 仅 PhanthyCode（6 项）
npm run test:codearts    # 仅 华为云 CodeArts（6 项）
npm run test:bosagent    # 仅 BosAgent（14 项）
npm run check            # 语法检查 + 全量测试
```

- 全部测试使用 Node 内置 `node:test`，不访问真实厂商接口，不需要真实账号。
- 本地真实 Magpie 0.1.7042 隔离沙箱验证（独立临时 `HOME`/XDG 目录 + 本地模拟后端）：
  - `magpie plugin list --json` 中同一包的 `provides` 同时包含全部 28 个 provider（新增 `codearts`、`deveco`、`inkstone`、`minimax-code`、`minimax-code-global`、`opencode-zen-free`、`autoclaw`、`autoclaw-cn`、`phanthycode`、`qiniu`、`raccoon`、`workbuddy`、`workbuddy-ai`）；
  - `magpie plugin options dtmaas` 能同时展示各供应商的 Plugin options 开关（`dtmaas` 3 项、`tokenhub` 4 项、智谱 2 项，`include_non_chat` 共享，`seed_usage` 为 MegaSeek 新增）；
  - `magpie plugin login tokenhub` 选择「浏览器登录（自动发现 API Key）」：插件打开本地模拟 OAuth 授权页 → 回环回调 → 换取临时凭证 → 发现并校验个人版 Token Plan 共享 Key，输出 `✓ signed in to 腾讯云TokenHub`；
  - `plugin-auth.json` 保存 `type: "api"`、`key: sk-pw-...`、`metadata.{loginMethod, site, region, oauth, cloud, uin, appId, apiKeyId, apiKeyName, apiKeyType: "personal_plan", planSeries}`；
  - `magpie quota tokenhub --json` 返回「通用 Token Plan · Standard」积分余额与「近 30 天 Token 用量」窗口；
  - `magpie provider models tokenhub` 刷新出 3 个模型（`glm-5.3`、`tc-code-latest`、`hy4`）；
  - `magpie provider test tokenhub glm-5.3` 与 `hy4` 均通过网关完成对话（`✓ chat`）；
  - 合入智谱后重新加载统一包：`magpie plugin list` 同时列出 `dtmaas`、`tokenhub`、`zhipuai`（19 models）、`zhipu-qingyan`（13 models），`magpie plugin options dtmaas` 展示各 provider 开关（含 `use_live_models`、`auto_delete_conversations`）；智谱原有 83 项测试在统一包内全部通过。
  - 浏览器登录真实 Chrome 沙箱验证（本地模拟控制台页面下发 Cookie）：`zhipuai` 方式 2 启动系统 Chrome 打开模拟控制台，捕获 `bigmodel_token_production` 并写入 `metadata.consoleCookie`；`bailian` 方式 3 启动系统 Chrome 打开模拟控制台，捕获 `login_aliyunid_ticket` 并写入 `metadata.consoleCookie`；`tokenhub` 方式 1 由插件拉起系统 Chrome 完成 OAuth 回环登录，同时捕获 `metadata.consoleCookie`、发现 Plan Key 并完成 `quota`/`provider test`。
  - 合入百炼后重新加载统一包（本地模拟百炼/BSS 后端）：`provides` 增加 `bailian`；`magpie plugin login bailian` 选择「百炼 API Key + 阿里云 AccessKey」登录成功；`magpie quota bailian --json` 返回 `阿里云账户余额`（`aside`，`可用额度 ¥1,234.5 · 现金 ¥1,200`）；`magpie provider models bailian` 刷新出 `bailian/qwen3.8-max` 与 `bailian/kimi-k2.5`（图像模型默认过滤）；`magpie provider test bailian qwen3.8-max` 返回 `✓ chat`。
  - 合入 MegaSeek 后重新加载统一包（本地模拟 MegaSeek `/v1/models` 与 `/v1/chat/completions` 后端，带 `x-quota-*` 响应头）：`provides` 增加 `megaseek`；`magpie plugin login megaseek` 粘贴 API Key 登录成功；`magpie quota megaseek --json` 返回 `今日 Tokens（UTC）`（免费档 1 亿 tokens，`used` 为响应头 `x-quota-used` 加本次 `usage.total_tokens`）；`magpie provider models megaseek` 刷新出 `megaseek/deepseek-v4.1-flash`；`magpie provider test megaseek deepseek-v4.1-flash` 返回 `✓ chat`。
  - 合入 QwenWork 后（本地 HTTP 模拟 `.cn` / `.ai` 双网关）：`test/qwenwork/` 22 项测试通过，覆盖两个 provider 独立 Device Flow 登录与凭据不覆盖、过期 token 刷新与轮换回写、COSY 签名与 `Encode=1` 编码、新旧目录合并（含 `chat-modes` v2 去重/过滤）、积分额度、流式/非流式聊天、工具调用与 401 登录态过期标记。已用真实国际版与国内版凭据验证：国际版目录返回 9 个真实模型（`qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`minimax-m4`、`deepseek-flash`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3.1-pro`、`minimax-m3.1-flash`），国内版返回 16 个；真实推理探测时账号积分已耗尽（上游统一返回 402 `User quota exhausted`），未完成带额度的真实对话验证。
  - 新增 Sybil 后（`test/sybil/` 41 项，本地 HTTP 同时模拟推理 API 与 Hub 账号接口）：验证 API Key 零 token 校验（空请求体 `POST /v1/chat/completions`：无效 Key 401、有效 Key 400）、公开 `/v1/models` 目录与图像/视频过滤、浏览器登录捕获 `metadata.consoleCookie` 并调用 `/api/account/me` 校验、套餐月/周额度与 Credits 余额窗口、近 30 天用量、`unbilled` 免费预览提示、401/402/429 错误标记与流式透传。真实接口只读探测（2026-12-27，无真实账号）：`GET https://api.hub.sybil.com/v1/models` 返回 110 个模型，插件归一化保留 107 个对话模型并过滤 3 个 `coming_soon` 图像/视频模型；无效 Key 登录返回 `401 invalid_api_key` 并被拒绝保存。
- 真实接口探测（2026-12-22，无真实账号）：
  - `tokenhub.tencentmaas.com` 与 `tokenhub.tencentcloudmaas.com` 的 `/v1/models` 未带鉴权返回 `401 / 401001` 标准错误体；Token Plan 的 `/plan/v3/models` 存在且要求 Bearer Key；
  - THCLI OAuth 后端（`thcli-cn.tencentmaas.com`）的 `get_temp_cred` / `refresh_user_token` 对无效令牌返回预期错误；
  - 手写 TC3 签名调用 `tokenhub.tencentcloudapi.com` 能通过签名校验并得到 `AuthFailure.SecretIdNotFound`，且签名与官方 SDK `sign3()` 对同一 payload 的结果一致。

## 许可

本项目整体采用 **MIT + NO CLAUDE License (MITNC-1.0)**（自定义 SPDX 标识 `LicenseRef-MITNC-1.0`，属于 source-available，非 OSI 开源许可），完整条款见 [LICENSE](./LICENSE)；`package.json` 使用 npm 推荐的 `"license": "SEE LICENSE IN LICENSE"`。

- 允许 MIT 式的使用、复制、修改、合并、发布、分发、再许可与商业售卖，同时按 MITNC-1.0 第 2 条排除 Anthropic / Claude 等 Excluded Party；
- `opencode2.mjs` 来自 `magpie-community/plugins` 的 OpenCode 2.x 兼容桥接代码，`src/vendors/zhipu/` 部分来自原 MIT 许可的 `opencode-zhipu-auth`，`src/vendors/qwenwork/` 的协议实现移植自社区 MIT 项目 `lightrabbit/dsh-qwenwork-connect`；这些上游组件的原始版权与 MIT 许可声明保留在仓库中（见 [docs/vendors/zhipu-LICENSE](./docs/vendors/zhipu-LICENSE) 与 [docs/vendors/qwenwork-LICENSE](./docs/vendors/qwenwork-LICENSE)），本项目其余代码与文档按 MITNC-1.0 分发。

## 已知限制（摘要）

- **DTMaaS**：依赖控制台会话 Cookie 与内部接口；Cookie 过期需重新登录，插件不会后台自动弹浏览器；价格不写入 `cost`；浏览器登录需要本机 Chromium 与 `WebSocket` 运行时。详见 [dtmaas.md](./docs/vendors/dtmaas.md)。
- **TokenHub**：默认 OAuth 门户外置自 THCLI 开源仓库，腾讯云侧策略变化时需同步 `oauth_*` 选项或升级；自动发现不会创建 Key；Token Plan 个人版共享 Key 每个账号只有一把；企业版 Token Plan 额度尚未映射；Key 与站点/地域绑定；`/plan/v3/models` 未在官方文档中明确承诺，失败时会回退个人版模型清单接口。详见 [tokenhub.md](./docs/vendors/tokenhub.md)。
- **智谱开放平台 / 清言**：清言网页版属于非公开协议，签名、设备校验、可用模型与风控规则可能变化；网页版没有原生 function calling，工具调用依赖提示词信封；仅支持文本输入；同一账号建议单路并发；访客账号不能使用积分。详见 [zhipu.md](./docs/vendors/zhipu.md)。
- **阿里云百炼**：百炼 `sk-` API Key 没有余额/额度接口；Coding Plan 窗口仅为套餐限额说明，实际余量以控制台为准；阿里云账户余额需要单独的 AccessKey（`bss:DescribeAcccount`），且是账号级资金、不含代金券与储值卡；跨地域 Key 与 Base URL 不匹配会返回 401；Coding Plan 的 `/v1/models` 是公开列表，无法用于校验 Key；Token Plan 需用 `base_url` 指向专属网关；价格未写入 `cost`。详见 [bailian.md](./docs/vendors/bailian.md)。
- **SenseNova**：积分额度来自控制台内部接口，需要控制台令牌/Cookie/账号密码（明文保存在 `plugin-auth.json`）；额度账户级、多 Key 共享；免费档除 Flash-Lite 外模型易 429；平台没有公开每日签到。详见 [sensenova.md](./docs/vendors/sensenova.md)。
- **FreeCode**：设备流 + DPoP + 按账号设备身份；上游客户端版本门槛严格（可 `client_version` / `engine_version` 覆盖）；Anthropic Messages 协议；未复刻完整流式边界与工具修复。详见 [freecode.md](./docs/vendors/freecode.md)。
- **SCNet**：平台接口为站点内部接口；未实现本机客户端导入登录；额度是平台发放的免费额度包统计；纯 API Key 看不到明细；固定券之一需要 BIOS 序列号（`serial` 选项）。详见 [scnet.md](./docs/vendors/scnet.md)。
- **WPS 灵犀**：Cookie 约一年有效，过期需重登录；未实现 cowork_web WebSocket 回退平面与完整提示词裁剪；一次性任务只领取上游已判 claimable 的项。详见 [wps-lingxi.md](./docs/vendors/wps-lingxi.md)。
- **DevEco Code**：严格模拟官方 0.3.1 客户端头与 30 字符会话/任务 ID，并识别账号暂停（403，暂停期内不发请求）；需要中国大陆华为账号 + 实名 + 产品协议，非欧洲时区；未实现浏览器登录的本机协议文件校验与暂停记录落盘。详见 [deveco.md](./docs/vendors/deveco.md)。
- **PhanthyCode 一体化**：使用官方 phanthy-codeo 0.2.23 persona 头（含 12 字段设备头）与封禁/`request_not_authorized` 分类；**未实现** sidecar Ed25519 设备注册与证明链、403 换票、产品事件与本地导入，若上游强制设备证明会提示 `request_not_authorized`。详见 [phanthycode.md](./docs/vendors/phanthycode.md)。
- **华为云 CodeArts**：仅 `codearts` provider；未实现 OfficeAce、IDE/Desktop 本机导入、按批次信用明细；接口为华为云非公开内部接口。详见 [codearts.md](./docs/vendors/codearts.md)。
- **OpenCode Zen Free**：仅 OpenAI Chat Completions 协议分支；未复刻工具描述替换与响应截断处理；无额度与签到。详见 [zen-free.md](./docs/vendors/zen-free.md)。
- **七牛云**：仅 API Key 登录；无签到；账户余额需另行配置 `MAGPIE_QINIU_AK/SK`。详见 [qiniu.md](./docs/vendors/qiniu.md)。
- **MiniMax Code**：国际站需非中国大陆网络；凭证签名接口基于固定签名常量；未实现媒体/工具 MCP 与 M Plan 控制台窗口。详见 [minimax.md](./docs/vendors/minimax.md)。
- **书生·端砚**：积分/控制台接口为非公开内部接口；额度/签到依赖 `uaa-token`。详见 [inkstone.md](./docs/vendors/inkstone.md)。
- **商汤小浣熊**：未实现浏览器 OAuth 回环、回调链接换票与本机客户端导入；每日积分需验证码时只给出指引。详见 [raccoon.md](./docs/vendors/raccoon.md)。
- **AutoClaw**：未实现浏览器 OAuth/滑块与 OTP 登录；未实现本地消耗账本与按模型免费额度窗口。详见 [autoclaw.md](./docs/vendors/autoclaw.md)。
- **WorkBuddy**：未实现浏览器登录、桌面客户端导入、企业/SSO 与语音接口。详见 [workbuddy.md](./docs/vendors/workbuddy.md)。
- **Trae（trace）**：模拟官方客户端头与设备形态以降低 4011 非客户端拒绝；遇到上游风控 `4011 access_rejected` 映射为 429 + 30 分钟暂停（重登/换号通常无效）；未复刻 v5 加密封装、agent 任务接口、企业席位与客户端导入；真实账号全流程需实测。详见 [trae.md](./docs/vendors/trae.md)。
- **MegaSeek**：仅 API Key 登录（无浏览器登录）；没有远程用量接口，每日额度按本地账本 `megaseek-usage.json` 统计，换机器/删账本会丢失当日已用计数，下一次响应头会纠偏；`GET /v1/models` 只返回模型 id，限制与能力来自内置规格，未知模型借用 `deepseek-v4.1-flash` 的形状；不声明 reasoning 参数；免费档 10 RPM / 3 并发，服务与额度政策可能调整；官方条款为一人一号，多账号绕过日额度会被封。详见 [megaseek.md](./docs/vendors/megaseek.md)。
- **Sybil**：推理免费至 2027-01-01（预览期不扣费，价格未写入 `cost`）；账号额度接口是 sybil.com Hub 的前端内部接口（需要浏览器登录捕获的会话 Cookie 与 `Origin`/`Referer`），路径/字段可能随站点更新变化；新版 API Key 只在创建时显示一次，浏览器登录仍需先填写已有 API Key；Cookie 过期后需重新浏览器登录刷新，但不影响 API Key 继续推理；模型名称与视觉/推理/工具能力部分来自内置目录与启发式推断。详见 [sybil.md](./docs/vendors/sybil.md)。
- **千问办公 QwenWork**：桌面端网关是非公开协议，客户端版本、COSY 算法、字段与风控策略可能变化；仅支持公有云 `.cn` / `.ai` 网关，企业 VPC 租户未自动发现；国际版 `account-context` 的 `quota.remaining` 会被钳到 0/缺失，插件以 `wallets` 分桶为准，wallets 不可用时才回退 account-context；签名 `machineId` 必须与登录时一致，否则 403；登录需浏览器交互。详见 [qwenwork.md](./docs/vendors/qwenwork.md)。
- **浏览器登录**：`zhipuai`、`bailian` 与 `sybil` 的浏览器登录需要同时提供已有 API Key（官方不提供可回读的完整 Key）；`tokenhub` 的 OAuth 登录页与 `bailian`、`sybil` 控制台 Cookie 名称/域名可能随各自登录策略调整；找不到系统 Chromium 或缺少 WebSocket 时可改用仅 API Key 登录。
- **包名迁移**：新包名为 `opencode-llm-providers`，旧包 `opencode-dtmaas-auth` 停留在 `0.1.1`。从旧包升级请执行 `magpie plugin rm opencode-dtmaas-auth`（或关闭旧插件）后 `magpie plugin add opencode-llm-providers`；provider id（`dtmaas`、`tokenhub`、`zhipuai`、`zhipu-qingyan`、`bailian`、`megaseek`、`sybil`、`qwenwork`、`qwenwork-intl`）与 `plugin-auth.json` 账号数据不变。
