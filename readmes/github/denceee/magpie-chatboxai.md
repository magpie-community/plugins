# magpie-chatboxai

把 **Chatbox AI** 自带的套餐服务反向代理给 [Magpie](https://usemagpie.ai/docs/zh/plugins) 使用的供应商插件（同时是 OpenCode v1 插件）。

它复用你**自己 Chatbox 账号里已激活套餐的 `licenseKey`**，直接请求 Chatbox 官方客户端使用的 `https://api.chatboxai.app/gateway/*`。插件不读取、不提取、不绕过任何上游模型厂商的 API Key，也不绕过 Chatbox 的套餐与额度限制。

```text
Agent → Magpie 网关（统一模型名 / 账户 / 用量）
          → magpie-chatboxai（鉴权 + 逐字节反向代理）
          → Chatbox 官方 gateway（按模型选择原生协议）
          → Chatbox 套餐内可用的模型
```

## 功能

- **OpenAI 兼容的 Magpie 供应商**：`config` 默认使用 `@ai-sdk/openai-compatible`，在 Magpie 里是名为 **Chatbox AI** 的供应商，模型写作 `chatboxai/<模型>`。
- **Chatbox 官方图标**：插件在 `magpie.icon` 与 `auth.icon` 中内嵌 Chatbox 桌面客户端自带的 `resources/assets/icon.png`（1024×1024 PNG，71410 字节，Data URI），在 Magpie 的插件、供应商与模型选择处显示 Chatbox 的彩色对话气泡 logo；随包附带原图于 `assets/chatbox-icon.png`。真实 Magpie 已读取并缓存完全相同的 PNG（SHA-256 `6c6b490a6a54d46ffb7bcc750eb13b133511a4acef551854f7bcedc926f6ea5c`）。
- **保留 Chatbox 的原生协议**：Chatbox 的模型有四种 `apiStyle`，插件给每个模型声明对应的 AI SDK 包与官方网关路径，由 Magpie 按协议调用：

  | Chatbox `apiStyle` | 上游路径（基于 `https://api.chatboxai.app`） | 使用的 AI SDK 包 | 典型模型 |
  |---|---|---|---|
  | `openai` | `/gateway/openai/v1`（Chat Completions） | `@ai-sdk/openai-compatible` | Chatbox AI 3.5、DeepSeek V4.1、GLM、Qwen、Kimi |
  | `openai-responses` | `/gateway/openai-responses/v1` | `@ai-sdk/openai` | GPT-6 Sol / Astra 系列 |
  | `anthropic` | `/gateway/anthropic/v1`（Messages） | `@ai-sdk/anthropic` | Claude Opus / Sonnet / Haiku |
  | `google` | `/gateway/google-ai-studio/v1beta` | `@ai-sdk/google` | Gemini 4 系列 |

  对 Agent 来说它们都是普通 Magpie 模型；Magpie 负责把它收到的请求转成该模型的原生 API，插件只做鉴权、路由和响应透传。
- **逐字节透传**：请求体不解析、不改写，工具定义、`reasoning_effort`、系统提示词、图片等由 Magpie 按所选协议发来后原样送往 Chatbox；SSE / JSON 响应及状态码原样流式返回，不缓冲、不重写。
- **按账号读取模型目录**：登录后调用 `POST /api/chatbox_ai/model_list`（失败时退回 `/api/model_manifest` 或本机 Chatbox 缓存），只列 `type` 为空或 `chat`、`access.available !== false` 的模型。本机版本实测公开目录共 **69 个聊天模型**。
- **按许可证档位自动筛选**：`provider.models` 读取模型目录里的 `license.plan`、`license.proTrial` 与 `groups`，按 Chatbox 桌面端同一套规则筛选：`advanced` 组仅 `pro` / `pro_plus`，或 `lite` 且当前处于有效 Pro 试用期时开放；`free`、无有效试用的 `lite`、`quota_pack` 只返回 `basic` 组与未分组模型。`access.available: false` 的模型在任何档位都不列出。本机真实 `Chatbox AI Free` 同步后从 69 个降为 **30 个**基础档模型，Pro 专属的 `claude-opus-5-6`、`gpt-6.3-astra`、`gemini-4-neon` 等不会出现在 Magpie。
- **模型能力**：根据 Chatbox 目录里的 `capabilities` 声明 `vision` 图片输入、`tool_use` 工具调用、`reasoning` 推理；`gpt-6.3-astra` 等带 `reasoning` 的 OpenAI Chat/Responses 推理模型额外提供 `low` / `medium` / `high` 显式变体。
- **许可证用量**：`auth.usage` 读 `GET /api/license/detail/realtime`，把套餐名、到期时间、统一 Token 额度映射为 Magpie 额度卡片，并提供“套餐与额度”按钮。
- **登录辅助**：`magpie plugin login chatboxai` 可粘贴 `licenseKey`，插件调用官方 `/api/license/activate` 取得本机 `instanceId`；也可输入 `auto` 直接读取本机 Chatbox 配置里已激活的许可证与设备实例。
- **仅使用官方网关路径**：loader 的 `fetch` 只转发 `/gateway/{openai,openai-responses,anthropic,google-ai-studio}/...`，其它路径（如许可证接口）在本地拒绝，不能把这个插件当任意 URL 代理使用。

## 安装

需要已安装 Magpie（本插件在 `0.1.7747` 上实测）与 Chatbox 桌面版（协议按其 `1.25.3` 客户端核对）。没有 npm 运行时依赖。

```powershell
# 从 GitHub 安装
magpie plugin add github:denceee/magpie-chatboxai

# 或本地文件夹就地加载
magpie plugin add D:\novel\magpie-chatboxai
```

仓库地址：<https://github.com/denceee/magpie-chatboxai>。也可在 Magpie 的 插件 → 添加插件 / 已安装 里填 GitHub 地址或文件夹路径。仓库为公开仓库并带 `magpie-plugin` topic，会被 Magpie「插件 → 发现 → 非官方插件 · GitHub」收录（GitHub 话题索引与 Magpie 自身刷新可能有几分钟延迟）。

## 登录与使用

### 前提

你的 Chatbox 账号需要有**可用的许可证**：打开 Chatbox 桌面版，确认已登录且套餐/免费额度已激活（设置 → Chatbox AI）。若只登录了账号但没有激活任何许可证，网关会以 `license_key_required` / 无效许可证拒绝请求。

### 方式一：自动读取本机已激活的 Chatbox（推荐）

Chatbox 登录并激活后，会把 `licenseKey` 与设备实例 `licenseInstances[licenseKey]` 写进自己的配置文件：Windows 为 `%APPDATA%\xyz.chatboxapp.app\config.json`（macOS 为 `~/Library/Application Support/xyz.chatboxapp.app/config.json`，Linux 为 `~/.config/xyz.chatboxapp.app/config.json`）。

```powershell
magpie plugin login chatboxai
# 在提示符输入 auto
magpie sync
```

插件只读取 `settings.licenseKey`、`settings.licenseInstances[licenseKey]`、语言和缓存模型列表，不读取账号 access/refresh token，不读取浏览器存储，也不修改 Chatbox 配置。

### 方式二：粘贴 licenseKey

```powershell
magpie plugin login chatboxai
# 在提示符粘贴 licenseKey
```

插件会先看本机 Chatbox 是否有同 key 的已激活实例；没有则调用 `POST /api/license/activate`，以 `Magpie ChatboxAI (<主机名>)` 为实例名激活本机实例，然后把 `instanceId` 保存进 Magpie 登录信息的 `metadata`。之后再发请求。不会保存或打印其它令牌。

### 验证

```powershell
magpie sync                         # 刷新模型目录，使账号目录立即生效
magpie plugin --json               # 看 chatboxai 供应商、signedIn 与模型列表
magpie quota chatboxai             # 看套餐与 Token 额度
magpie provider test chatboxai chatboxai-3.5
```

`provider test` 会向 Chatbox 发出一条很小的真实请求，**会消耗你套餐的额度**；模型名可换成当前目录里任一 `chatboxai/<模型>`。`magpie sync` 用于刷新供应商模型列表；CLI 登录后如果看到的仍是内置回退目录，执行一次即可（图形界面会按自身节奏刷新）。

### 在 Agent / 路由组里使用

登录并同步后，模型名是 `chatboxai/<模型 id>`，例如：

```text
chatboxai/chatboxai-3.5
chatboxai/deepseek-v4.1-flash
chatboxai/glm-5.3-flash
chatboxai/gpt-6.3-astra
chatboxai/claude-opus-5-6
chatboxai/claude-sonnet-4.6
chatboxai/gemini-3-flash
```

在 Magpie 的 Agent 页选择模型，或把路由组指向这些模型即可。常用的 `magpie <agent> chatboxai/<model>`、`magpie group ...` 语法与其它供应商一致。

## 插件选项（可选）

通过 Magpie 插件选项传入 JSON：

```json
{ "language": "zh-Hans", "clientVersion": "1.25.3", "agentMode": false, "includeLockedModels": false }
```

- `language`：向 Chatbox 请求模型目录时使用的语言，默认 `zh-Hans`。
- `clientVersion`：向 Chatbox 声明的桌面客户端版本，默认 `1.25.3`（本插件核对的客户端版本）。Chatbox 升级协议时可调整。
- `agentMode`：映射到官方请求头 `chatbox-agent-mode`，默认 `false`；这是 Chatbox 自身是否启用其 Agent 模式的开关，不是 Magpie 的 Agent。一般保持 `false`，由 Magpie 自己驱动工具调用。
- `includeLockedModels`：默认 `false`。设为 `true` 时忽略许可证档位锁定、列出账号目录里所有 `access.available` 的聊天模型（供诊断/提前配置，不改变 Chatbox 服务端的权限或计费）。即使开启，`access.available: false` 与非聊天模型仍不列出。
- `baseUrl`：仅用于测试或你信任的私有兼容部署；默认 `https://api.chatboxai.app`。生产使用时保持默认即可。测试时也可用环境变量 `CHATBOXAI_BASE_URL`；`CHATBOXAI_CONFIG` 可覆盖本机 Chatbox 配置路径（同样主要用于测试）。

## 官方协议摘录（来自本机 Chatbox 1.25.3 客户端）

以下用于说明适配依据，均来自本机安装的 Chatbox 桌面客户端源码映射与真实接口探测：

- 模型 API 基址由 `getChatboxAPIOrigin()` 给出，默认 `https://api.chatboxai.app`；客户端还有备用 origin 池，本插件默认只用主 origin，可用 `baseUrl` 覆盖。
- Chat 请求由 `ChatboxAI.getProvider()` 选择：
  - `google`：`createGoogle({ apiKey: licenseKey, baseURL: <origin>/gateway/google-ai-studio/v1beta, headers: { ...getChatHeaders(), Authorization: "Bearer " + licenseKey } })`
  - `anthropic`：`createAnthropic({ apiKey: licenseKey, baseURL: <origin>/gateway/anthropic/v1, headers: getChatHeaders() })`
  - `openai-responses`：`createOpenAI({ apiKey: licenseKey, baseURL: <origin>/gateway/openai-responses/v1, headers: getChatHeaders() })`
  - 其余（含 DeepSeek 推理模型）：`createOpenAICompatible({ apiKey: licenseKey, baseURL: <origin>/gateway/openai/v1, headers: getChatHeaders() })`
- `getChatHeaders()` 发送：`Instance-Id`、`chatbox-session-id`、`chatbox-agent-mode`。
- 元数据请求另带客户端头：`CHATBOX-PLATFORM`、`CHATBOX-PLATFORM-TYPE: desktop`、`CHATBOX-OS`、`CHATBOX-VERSION`，`User-Agent: Chatbox/<版本>`。
- 目录：`POST /api/chatbox_ai/model_list`，body `{licenseKey, language}`，回包 `data.groups` + `data.models`。插件按 group 顺序列出，并附上未分组的聊天模型。
- 许可证：`POST /api/license/activate` body `{licenseKey, instanceName}` → `data.valid` / `data.instanceId`；`POST /api/license/validate`；`GET /api/license/detail/realtime` 用原始 `Authorization: <licenseKey>` 读取套餐详情。
- 本插件把 Magpie 的会话 id（`chat.headers` 钩子里的 `sessionID`）经私有请求头 `x-chatboxai-session` 传给 loader，再写成官方要求的 `chatbox-session-id`；所有 `x-magpie-*`、客户端占位鉴权头、代理转发头都会在发往 Chatbox 前删除。

## 测试与验证

```powershell
cd D:\novel\magpie-chatboxai
bun test
```

当前 **58 项测试全部通过**，分布：

- `test/protocol.test.mjs`：四种网关映射、模型目录解析与过滤（不可用/非聊天/未分组/缺失字段）、免费/Lite/Pro/Pro Plus/quota_pack 与 Pro 试用时间边界、`includeLockedModels`、公开 manifest 回退、生成的 69 个内置回退模型、OpenCode Model 能力/端点/variants、许可证用量映射、本机 Chatbox 配置读取与路径、不泄露额外字段。
- `test/client.test.mjs`：官方元数据 API 请求头、激活与实例校验、无效 key 401、超时 504、调用方取消保持 AbortError。
- `test/proxy.test.mjs`：对本地伪造 Chatbox 网关的 OpenAI 流式/非流式、Responses、Anthropic Messages、Gemini `streamGenerateContent` 原样透传；正文逐字节相同；鉴权头、会话头、实例头、客户端头正确；私有头不泄漏；非网关路径与缺失许可证本地拒绝；上游 401 透传并带 `X-Magpie-Sign-In: expired`；不可达 502；取消流会取消上游流。
- `test/plugin.integration.test.mjs`：`config` 回退、`chat.headers`、`authorize`（原始 key 激活 / `auto` 读取本机已激活配置 / 无效格式与 key）、`provider.models`（账号目录、免费档过滤、Lite 试用开关、`includeLockedModels`、目录/manifest 瞬时失败保留上次成功列表、无效 key 标记过期）、`usage`（真实字段形状、Token 窗口、动作、无效 key）、`loader.fetch`（懒激活一次并保存 instanceId 元数据、拒绝无法激活、Anthropic 路径带正确许可证头）。
- `test/package.test.mjs`：版本一致性、npm 包包含图标资源、`magpie.icon` 与 `lib/icon.mjs` 均为同一张 1024×1024 官方 PNG 的完整 Data URI、`auth.icon` 与之相同。

### 真实 Magpie 沙箱验证

在隔离的 Magpie `0.1.7747` + Bun 宿主中进行（使用本地 `http://127.0.0.1:3497` 的伪造 Chatbox 上游，不接触你现有的 Magpie 与 Chatbox 账号）：

1. `magpie plugin add D:\novel\magpie-chatboxai` 成功加载并声明供应商 `chatboxai`。
2. `magpie plugin login chatboxai` 的交互提示正常（`password` 输入，不回显），`authorize` 调官方激活结构并返回 `metadata.instanceId`。
3. `magpie sync` 后供应商列出账号目录的 7 个模拟模型，原生 API 字段正确；`magpie quota chatboxai` 正确显示 `Chatbox Pro · pro`、到期日与 `Token 额度 12% (125,000 / 1,000,000 tokens)` 以及升级/套餐按钮。
4. `magpie provider test chatboxai ...` 对五个模型全部成功：OpenAI Chat (`gpt-chat-test`、`free-chat-test`、`plain-chat-test`)、Responses (`gpt-response-test`)、Anthropic Messages (`claude-test`)、Gemini (`gemini-test`)，上游日志确认实际路径分别为 `/gateway/openai/v1/chat/completions`、`/gateway/openai-responses/v1/responses`、`/gateway/anthropic/v1/messages`、`/gateway/google-ai-studio/v1beta/models/gemini-test:streamGenerateContent`，且带着激活的 `Instance-Id` 与许可证鉴权。

### 真实 Chatbox 账号与真实 Magpie 验证

- 最初检查时账号下没有许可证；随后用户激活了 **Chatbox AI Free**（`product_name: "Chatbox AI Free"`，状态 `active`，每日统一 Token 额度 `10,000`）。
- 用真实 `licenseKey` 执行 `magpie plugin login chatboxai`，插件调用 `POST /api/license/activate` 取得设备实例（`instanceId` 已保存到 `plugin-auth.json` 的 `metadata.instanceId`，未在日志或文档输出 key）。
- 在用户实际使用的 Magpie `0.1.7747` 中安装并 `magpie sync`：`chatboxai` 显示 `signedIn=True`、**69 个可用模型**，模型的原生 API 字段正确（例如 `claude-haiku-4.5` → `@ai-sdk/anthropic` / `/gateway/anthropic/v1`；`gpt-6.3-astra` → `@ai-sdk/openai` / `/gateway/openai-responses/v1` / `low,medium,high` 推理变体）。`magpie quota chatboxai` 真实显示 `Chatbox AI Free · free · Token 额度 0% (0 / 10,000 tokens)`、重置时间和“套餐与额度”按钮。
- 真实 `magpie provider test chatboxai <model>` 结果：

  | 模型 | Chatbox `apiStyle` | Magpie 显示 | 延迟 | 结果 |
  |---|---|---|---|---|
  | `chatboxai-3.5` | OpenAI Chat | `chat` | 782 ms | ✓ |
  | `claude-haiku-4.5` | Anthropic Messages | `anthropic` | 2651 ms | ✓ |
  | `gemini-3-flash` | Google Gemini | `codeassist` | 3437 ms | ✓ |
  | `gpt-6-luna` | OpenAI Responses | `responses` | 1787 ms | ✓ |

  四条真实请求均经 Chatbox 官方 gateway 得到返回，`@ai-sdk/openai-compatible`、`@ai-sdk/anthropic`、`@ai-sdk/google`、`@ai-sdk/openai` 四种 SDK 路径全部打通。执行后免费额度变为 **518 / 10,000 tokens（5%）**（四条测试合计 518 tokens，其中第一条单独为 31 tokens）；没有购买付费套餐，也没有测试要求 Pro 会员的模型权限边界。

早期无许可证时只读探测过公共接口：`/api/model_manifest` 与 `/api/chatbox_ai/model_list` 可匿名读取（69 个聊天模型）；未带许可证调用 `/gateway/openai/v1/chat/completions` 返回 `401 license_key_required`。该 401 结构与真实登录后的成功结果相互印证了鉴权映射。

### 档位筛选的真实结果

`v0.2.0` 在真实 Magpie 中执行 `magpie sync` 后，账号目录按 `Chatbox AI Free` 过滤为 **30 个模型**（全部来自 `basic` 组）：基础档包含 `chatboxai-3.5`、`deepseek-v4.1-flash`、`claude-haiku-4.5`、`gemini-3-flash`、`gpt-6-luna` 等；`advanced` 组的 `claude-opus-5-6`、`gpt-6.3-astra`、`gemini-4-neon` 等不再列出。该同步只读取模型目录，不消耗 Token。筛选逻辑对应 Chatbox `1.25.3` 客户端的 `isChatboxAIModelLocked` / `isChatboxAIProCatalogPlan` / `isChatboxAIProTrialActive`。

## 已知限制

- 这是依据 Chatbox 桌面版 `1.25.3` 的**客户端协议**实现的兼容插件，不是 Chatbox 官方公开文档 API；Chatbox 升级后路径、头或字段可能变化，可通过 `clientVersion` / `baseUrl` 调整或更新插件。
- 只代理**聊天**所需网关接口。生图 `/api/ai/paint`、嵌入、重排、语音/转写、联网搜索、知识库上传等其它 Chatbox 能力不在范围内。
- 依赖 Chatbox 套餐授权与额度。它不会把免费账号变成付费权限，也不会提供上游厂商 Key。模型是否可用最终以 Chatbox 返回为准。
- Anthropic / Gemini 模型使用各自原生协议，由 Magpie 的对应 AI SDK 处理；插件没有为它们声明推理强度变体，使用模型默认行为。OpenAI Chat/Responses 推理模型提供 `low`/`medium`/`high`。
- 输出上限在模型声明里写作保守适配值：Anthropic 系 `8192`、其余 `16384`；这是适配层上限而不是 Chatbox 公布的模型输出上限。上下文来自 Chatbox 目录的 `contextWindow`。
- 价格字段填 0，额度由 Chatbox 套餐 Token 窗口管理；Magpie 的美元用量统计不会等于 Chatbox 的计费。
- 上游返回非 2xx 时原样透传状态与正文。401 会让 Magpie 将该账号标记为需重新登录；401 也可能是 Chatbox 许可证被撤销/过期或实例无效。

## 发布

`package.json` 已带 `magpie`、`magpie-plugin`、`opencode-plugin`、`chatbox`、`chatboxai` 关键词，以及 `magpie.name`、`magpie.summary`、`magpie.icon`、`magpie.maxConcurrency: 4`，并指向 GitHub 仓库 `denceee/magpie-chatboxai`。该公开仓库已打 `magpie-plugin` topic，按 Magpie 文档会出现在“插件 → 发现 → 非官方插件 · GitHub”（卡片会标注为插件包自己的说法、未经 Magpie 审阅）。尚未发布到 npm；发布后可按包名 `magpie-chatboxai` 添加。MIT 许可证。

Chatbox AI 是 Chatbox 的产品名称；本插件是独立的第三方适配，与 Chatbox 官方无隶属或背书关系。
