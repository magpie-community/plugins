# magpie-tokenplus

[OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) 供应商插件：把 [TokenPlus](https://www.tokenplus.cn/)（一站式 Token 智能调度平台）接入为 `tokenplus` 供应商，用一个 API Key 调用 DeepSeek、Qwen、GLM、Kimi、MiniMax、MiMo、混元、文心等主流模型。

## 能力

- **API Key 登录**：粘贴 TokenPlus 项目空间创建的 `sk-…` 密钥；密钥只保存在 magpie 自己的 `plugin-auth.json`。
- **端点发现**：运行时向 `GET https://www.tokenplus.cn/portal/api/v1/gateway/endpoints` 解析推理 Base URL（只接受 TokenPlus 认可域名 `*.tokenplus.cn` / `*.tokenplus.ai`），失败回退 `https://api.tokenplus.cn/v1`，结果缓存 6 小时。
- **实时模型目录**：登录后按 Key 调 `GET /v1/models` 拉取该账号可用的模型，并用模型广场公开目录（随包快照 `catalog.json`）补全上下文/最大输出、输入模态、推理/工具能力、价格与免费标记；上游不可达时回退到随包快照并标明原因。
- **人民币价格换算**：TokenPlus 价格单位是「人民币 / 百万 token」，插件按 `cnyPerUsd`（默认 7.1）换算成美元写入 magpie 的 `cost`，Usage 页可以看到花费估算。
- **三种协议可选**：Chat Completions（默认）、Anthropic Messages、OpenAI Responses，可全局切换或按模型覆盖。
- **可选请求扩展**：服务商路由偏好（`provider.sort` / `provider.only` 等）、备选模型 `models`、联网搜索 `web_search_options`。不配置时插件**不改写请求体**，原样透传。
- **多账号 / 故障转移 / 重试 / 用量统计**：由 magpie 网关统一负责。

## 安装与登录

```sh
magpie plugin add ./                # 在插件文件夹里；或 magpie plugin add d:\peng\01code\magpie-tokenplus
magpie plugin login tokenplus       # 粘贴 sk-… API Key
magpie plugin --json                # 查看实时模型列表与加载错误
magpie provider test tokenplus      # 发一个最小请求验证
```

在 magpie 桌面端：**Plugins → Add a plugin** 给文件夹路径，然后在 `TokenPlus` 那一行登录。

## TokenPlus 支持的协议

| 协议 | 端点 | 鉴权 | 插件内的协议名 |
| --- | --- | --- | --- |
| OpenAI Chat Completions | `POST https://api.tokenplus.cn/v1/chat/completions` | `Authorization: Bearer` | `chat`（默认） |
| Anthropic Messages | `POST https://api.tokenplus.cn/v1/messages` | `x-api-key` + `anthropic-version` | `messages` |
| OpenAI Responses | `POST https://api.tokenplus.cn/v1/responses` | `Authorization: Bearer` | `responses` |
| 模型列表 | `GET https://api.tokenplus.cn/v1/models` | `Authorization: Bearer` | — |
| 向量 / 重排序 | `POST /v1/embeddings`、`POST /v1/rerank` | Bearer | 不支持（magpie 网关只路由对话模型） |

magpie 会把 Claude Code（Messages）、Codex（Responses）、Gemini CLI 等 agent 的请求翻译成模型声明的协议，所以默认的 Chat Completions 对任何 agent 都可用。

## 插件选项

用 `magpie plugin options tokenplus '<json>'` 或在 **Plugins → Installed → Options** 里设置（`off` 清空）。

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `protocol` | `"chat"` | 全局协议：`chat` \| `messages` \| `responses` |
| `modelProtocols` | — | 按模型覆盖协议，如 `{ "deepseek/deepseek-v4.1-flash-1214": "messages" }` |
| `cnyPerUsd` | `7.1` | 人民币→美元汇率；`0` 表示不写 `cost` |
| `sort` | — | 写入请求体 `provider.sort`：`price` \| `throughput` \| `latency` |
| `provider` | — | 合并进请求体 `provider` 的白名单字段：`only` / `order` / `ignore` / `allow_fallbacks` / `require_parameters` / `zdr` / `data_collection` |
| `webSearch` | `false` | 为 Chat / Messages 请求加 `web_search_options: { enable: true }`（Responses 用 `tools` 里的 `web_search`，不注入） |
| `fallbacks` | — | 备选模型：`{ "<model id>": ["<backup id>", …] }`，写入请求体 `models` |
| `baseURL` | 自动发现 | 显式指定推理 Base URL（如镜像/代理），设置后跳过发现 |

示例：

```json
{
  "protocol": "chat",
  "cnyPerUsd": 7.1,
  "sort": "latency",
  "provider": { "only": ["siliconflow"], "allow_fallbacks": false },
  "fallbacks": {
    "deepseek/deepseek-v4.1-flash-1214": ["deepseek/deepseek-v4-flash"]
  }
}
```

## 模型与价格说明

- **模型 ID**：TokenPlus 的调用 ID 形如 `deepseek/deepseek-v4.1-flash-1214`（带斜杠）。在 agent 里选择时 magpie 的完整写法是 `tokenplus/deepseek/deepseek-v4.1-flash-1214`。
- **实时目录优先**：模型列表以 `GET /v1/models` 为准（决定该 Key 能调哪些模型）；快照只负责补全元数据，不替代权限判断。
- **价格误差**：TokenPlus 价格分时段（如工作日高峰）且有平台折扣，`catalog.json` 记录的是同步时刻的**折后实价**；magpie 的 `cost` 只是估算，实际扣费以 TokenPlus 账单为准。价格有变动时可运行 `npm run sync-catalog` 重新生成快照。
- **免费模型**：TokenPlus 用 `:free` 后缀或 $0 标价标出的模型会带 `free: true` 与 `free` 标签。
- **能力字段**：`reasoning` / `tool_call` 取自 TokenPlus 模型广场的 `capabilities` 与 `supported_parameters`；供应商没标的就按不支持处理。

## 限制

- **没有余额 / 用量卡片**：TokenPlus 目前没有 API Key 可读的余额或用量接口（`/v1/dashboard/billing/*`、`/v1/credits`、`/v1/usage` 等均不存在），所以 v1 不提供 `auth.usage`。花费统计仍会按模型 `cost` 在 magpie Usage 页估算。
- **不支持 Embeddings / Rerank**：magpie 的模型列表只用于对话路由。
- 错误按 TokenPlus 原样返回：`401` 会标记账号需要重新登录；`402 insufficient_funds`、`429` 等由 magpie 正常处理失败转移。

## 开发与测试

```sh
node --check index.mjs
node --test                 # 46 项单测，本地假上游，不触网
npm run sync-catalog        # 重新抓取模型广场快照 catalog.json
```

沙箱冒烟（隔离本机 magpie）：

```sh
# macOS / Linux
sb=$(mktemp -d)
HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie plugin add ./
HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie plugin --json
```

```powershell
# Windows PowerShell
$sb = Join-Path $env:TEMP ("magpie-tp-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $sb | Out-Null
$env:HOME = $sb; $env:USERPROFILE = $sb
$env:XDG_CONFIG_HOME = Join-Path $sb ".config"; $env:XDG_CACHE_HOME = Join-Path $sb ".cache"
$env:MAGPIE_ADDR = "127.0.0.1:3499"
magpie plugin add d:\peng\01code\magpie-tokenplus
magpie plugin --json
```

## 目录结构

```
index.mjs              插件入口：config / auth / provider.models
lib/platform.mjs       常量、端点发现（域名白名单）、fetchJSON
lib/protocols.mjs      协议 → AI SDK 包名与路径判断
lib/options.mjs        插件选项归一化
lib/pricing.mjs        CNY→USD 价格换算、免费判断
lib/catalog.mjs        live 目录 + 快照补全 → magpie 模型
lib/request.mjs        可选请求体扩展改写
catalog.json           模型广场快照（由 scripts/sync-catalog.mjs 生成）
test/                  单测与假上游
```

## 许可

MIT
