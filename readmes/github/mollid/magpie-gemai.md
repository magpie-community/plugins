# 哈基米 API (GemAI) Magpie 插件

为 `https://api.gemai.cc` 编写的 Magpie / OpenCode 供应商插件。

## 站点确认

经检查，`https://api.gemai.cc` 运行的是 **New API `v1.0.0-rc.19.3520`**：

- 响应头 `X-New-Api-Version: v1.0.0-rc.19.3520`
- 首页 `<meta name="build-version" content="v1.0.0-rc.19.3520">`
- `/api/status` 返回同一版本，站点名为「哈基米API站」
- `/api/pricing` 当前约 286 个模型，包含聊天、图像生成、Embedding 和 Rerank 模型

镜像地址 `https://api2.gemai.cc`、`https://api3.gemai.cc`、`https://gemai.huchan.cn` 为同一站点；站点公告中的国内直连 `https://api.gemai.cn`（仅 API 接口）经检查也是同一版本，可在登录时填写。

## 功能

- 使用中转 API 密钥（`sk-...`）登录，支持多账号
- 自动读取 `/v1/models`，完整保留原始模型 ID（包括 `[特价C]`、`[满血A]` 等前缀）
- 用方括号前缀生成模型标签，例如 `[特价C]` → 标签 `特价C`
- 使用 `models.dev` 补全上下文长度、输出长度、模态、推理与推理档位；网络不可用时不影响模型列表
- Claude 模型在站点声明 `anthropic` 端点时走 `/v1/messages`，其余聊天模型走 OpenAI 兼容的 `/v1/chat/completions`
- 当前站点没有模型声明 `openai-response`，因此 GPT 模型也走 Chat Completions；未来站点为 GPT / o 系列模型声明 `openai-response` 时会自动切换到 Responses API
- 支持生图：`gpt-image-*`、`dall-e`、`flux`、`seedream` 等走图片接口的模型声明为"只输出图片"，Magpie 会把它们列进供应商的图片模型，画图时发往站点的 `/v1/images/generations`、`/v1/images/edits`
- `gemini-*-image` 这类"聊天出图"模型保留为聊天模型并声明同时输出文本和图片（New API 的 Gemini 渠道在图片接口只支持 `imagen`）
- `bge-m3`、`qwen3.7-text-embedding` 等标记为 `embedding`，Rerank 模型标记为 `rerank`，视频模型（`sora`、`veo`、`seedance` 等）不列出
- 可选填写控制台访问令牌与用户 ID，展示钱包余额、订阅用量
- 支持 New API 每日签到；遇到 Turnstile 人机验证时返回 `captcha` 提示，由用户到网页手动完成

## 安装与登录

在 Magpie 插件页添加本文件夹，或运行：

```powershell
magpie plugin add D:\Work\magpie-pught
magpie plugin login gemai
```

登录时会询问：

1. **站点地址**：直接回车使用 `https://api.gemai.cc`，也可以填镜像地址
2. **API 密钥**：在 `https://api.gemai.cc/console/token` 创建，格式通常为 `sk-...`
3. **控制台访问令牌（可选）**：在站点「个人设置」页的「访问令牌」处点击生成/复制；留空时只能使用模型，无法读取余额、订阅和自动签到
4. **用户 ID（填写访问令牌时必填）**：个人设置页显示的纯数字用户 ID

控制台接口需要同时提供访问令牌和 `New-Api-User` 用户 ID，二者缺一不可。中转 API 密钥不能调用控制台接口。

## 使用

登录后，在 Agent 中使用 `gemai/<模型ID>`，例如：

```text
gemai/[特价C]claude-opus-4-6-thinking
```

查看登录与模型：

```powershell
magpie plugin --json
magpie provider test gemai
```

查看余额、订阅和签到：

```powershell
magpie quota
magpie quota --json
```

### 自动签到

插件实现了 Magpie 的 `auth.checkin` 钩子，但 Magpie 默认**不会**开启第三方插件的每日签到，需要手动打开：

1. 打开 Magpie → **设置** → **用量** → **Plugins（插件）**。
2. 找到 **哈基米 API (GemAI)**，打开「每日签到」开关。
3. 确认账号处于启用状态，并且登录时同时填写了控制台访问令牌和纯数字用户 ID。
4. 保持 Magpie（或 `magpie serve` 网关）运行。Magpie 启动约 2 分钟后首次检查，之后约每 30 分钟检查一次；每个账号每个北京日最多自动签到一次。

可以先在插件页点「立即签到」，或运行 `magpie accounts checkin` 手动验证。自动签到返回 `ineligible` 表示缺少访问令牌或用户 ID，需要重新执行 `magpie plugin login gemai` 补填；返回 `captcha` 表示站点要求 Turnstile 人机验证，需要到网页手动签到；返回 `inactive` 表示站点未启用签到（当前站点已启用）。

如果 Magpie 中已经存在同名的自定义供应商 `gemai`，Magpie 0.1.8073 会把插件运行时 ID 改成 `gemai-plugin`，但签到列表仍按原始 ID `gemai` 匹配，导致供应商编辑页不显示「每日签到」。此时可将旧的自定义供应商改名，例如运行 `magpie provider set gemai id=gemai-custom`，然后重新加载插件；无需删除旧配置或重新登录。

插件遵循 New API 的货币配置：

- `quota_per_unit`、`quota_display_type`、`usd_exchange_rate`
- 支持 `CNY`、`USD`、`CUSTOM`、`TOKENS`
- 当前站点配置下 `500000 quota = ¥1.00`

## 模型与协议说明

- API 请求中的 `model` 字段会原样发送站点返回的完整 ID，不能去掉中文前缀
- 站点目前所有模型至少支持 `openai` 端点；部分模型同时支持 `anthropic`、`gemini`
- `@ai-sdk/openai` 在 Magpie 中代表 Responses API，而当前站点不声明 `openai-response`，所以不会用它发普通 GPT 模型
- Embedding / Rerank 通过 `@ai-sdk/openai-compatible` 发往 `/v1/embeddings` / `/v1/rerank`
- 图片模型同样走 `@ai-sdk/openai-compatible`：Magpie 只会把用这个包的插件模型当作可画图模型，并在插件给出的 `/v1` 基址下请求 `/v1/images/generations`；`gemini-*-image` 不走该接口，所以声明为文本 + 图片输出的聊天模型，而不是"只输出图片"
- 余额和订阅以 New API quota 换算显示；订阅额度用尽且允许钱包溢出时，会保留账号继续使用钱包余额的能力

## 开发与测试

无需安装依赖，使用 Node.js 内置测试运行器：

```powershell
node --check index.mjs
npm test
```

本地模拟站点用于验证 Magpie 登录、模型、用量和签到流程：

```powershell
node test/mock-server.mjs 3499
```

模拟站点的假凭据：API 密钥 `sk-test-key`，控制台访问令牌 `console-token`，用户 ID `42`；用户 ID `43`–`48` 分别模拟未启用签到、人机验证、签到失败、今日已签到、零余额、禁止钱包溢出。

所有凭据只保存在 Magpie 的 `plugin-auth.json` 中，插件不会主动打印或上传它们。
