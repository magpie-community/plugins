# Free Translate · 免费翻译模型集合

<img src="./icon.svg" width="72" alt="Free Translate icon">

[magpie](https://usemagpie.ai) 供应商插件：**一个供应商 id（`free-translate`）、无需登录，聚合多种免费翻译模型**。

当前 v0.2.1 已接入两个引擎、共 10 个模型：

| 引擎 | 模型（`free-translate/<模型>`） | 能力 |
| --- | --- | --- |
| bilibili Index-Translate | `Index-Translate-35B-A3B` | 文本 + 图片翻译，24K 上下文 |
| | `Index-Translate-9B` / `Index-Translate-2B` | 通用文本翻译；2B 更轻更快 |
| | `Index-Homura-9B` / `Index-Homura-2B` | 按音节控制译文长度（字幕/配音） |
| | `Index-Nailong-9B` / `Index-Nailong-2B` | 超长文档、术语一致（229K / 262K 上下文） |
| 腾讯混元线上翻译 | `hunyuan-mt` | MT 机翻，快 |
| | `hunyuan-translate-pro` | LLM 翻译，长句/复杂句质量更好 |
| | `hunyuan-chat` | 免费通用对话模型（有每日提问上限） |

> 状态：**v0.2.1**。两个匿名免费引擎已实现、符合 magpie 插件规范并有离线单测；豆包 / 火山 / 微软翻译引擎（参考
> [magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)）尚未接入，见[路线图](#路线图)。

## 为什么合成一个插件

三个参考项目都各自是一个独立供应商插件，装三个就要登录三次、在三个供应商之间切换。本包把它们收进同一个供应商：

- 模型选择器里一处看到全部免费翻译模型，按模型 id 自动路由到对应引擎；
- 统一成 OpenAI Chat Completions 协议，任何能接 magpie 的 agent / 翻译客户端都能直接用；
- 无需真实 API Key（混元匿名身份自动注册；bilibili 公共接口无需鉴权），不按 token 计费；
- **零登录**：插件首次加载就自动写入占位账号，不需要打开登录页或填写 Key；占位 Key 由 magpie 存在自己的插件登录文件（`plugin-auth.json`）里，不发给任何上游；账号被手动移除后，登录入口也是 keyless 的一键启用；混元匿名凭据另存于配置目录的 `free-translate-hunyuan-auth.json`；
- 新引擎只要在目录登记模型 + 写一个 `chat()` 处理器，不用改入口。

> **关于分组**：magpie 的供应商页面与模型选择器只按「供应商」分组（agent 模型列表另可按 maker 分组，但 maker 只识别 magpie 内置的厂商）。为了保持**一个供应商面板、无需登录**，本包不拆供应商：7 个 `Index-*` 模型在前、3 个混元模型在后，按名称前缀区分引擎，不会出现自定义小标题。若需要真正的两个标题，只能拆成两个供应商（会变成两个面板、两次登录）。

## 安装

从 GitHub 安装（源码直装，无需构建）：

```sh
magpie plugin add github:morning-start/magpie-free-translate
magpie provider test free-translate
```

或者装本地目录：

```sh
magpie plugin add ./magpie-free-translater
magpie provider test free-translate
```

安装后插件首次加载会自动写入占位账号，直接可用，**不需要运行 `magpie plugin login`**。如果手动移除了账号，运行 `magpie plugin login free-translate` 即可，过程中不会要求输入 Key。

在 magpie 窗口里：**插件 → 添加插件**，填 `github:morning-start/magpie-free-translate`（或本地目录）；插件加载后 **供应商 → Free Translate** 会自动处于已启用状态。如果显示未登录，点一下登录即可（没有 Key 输入框，不提问）。

> 正在开发时不要直接装进你自己的 magpie，用沙箱验证（见[开发](#开发)）。

## 使用

```sh
magpie claude free-translate/Index-Translate-9B
magpie claude free-translate/hunyuan-translate-pro
magpie claude free-translate/hunyuan-chat
```

- **Index-Translate**：就是普通的 chat completions，给 system/user 提示词即可。插件会关闭 thinking、默认 `temperature: 0`、剥离 `tools` / `tool_choice` / `response_format` 等上游不支持的字段；响应（含 SSE）原样透传。仅 `Index-Translate-35B-A3B` 支持图片。
- **混元翻译（`hunyuan-mt` / `hunyuan-translate-pro`）**：从最后一条 user 消息里解析目标语言，支持 `Translate to English:`、`翻译成英语：`、`翻译为 ja`、直接语言码 `fr-FR` 等写法；也兼容 `<translate_input>` 包裹正文的页面格式。识别不出时按文本是否含 CJK 启发式选择 `en` / `zh`。可用短码：`zh en ja ko fr de es ru pt it ar th vi`（繁体统一映射到 `zh`）；纯文本接口，图片输入显式返回 400。
- **混元对话（`hunyuan-chat`）**：把 system 拼到 userPrompt 前缀、历史轮次映射为 `history`，适合通用问答。上游无工具/推理能力，均已在模型能力里关闭。

### 协议与标准兼容

插件对外是一个标准的 OpenAI Chat Completions 端点（`@ai-sdk/openai-compatible`），对内按 magpie 供应商插件规范接入：

- 只提供 `GET /v1/models` 与 `POST /v1/chat/completions`（流式 / 非流式）。缺 `messages`、非字符串 `model`、非布尔 `stream` 返回 400；未知模型返回 404，不会用 401 表达「模型不可用」。错误体是 OpenAI 的 `{ error: { message, type, param, code } }` 形状，四个字段始终存在（未知模型为 `param: "model"`、`code: "model_not_found"`）。
- 非流式响应是标准 `chat.completion`；流式响应是共享同一 `id` / `created` 的标准 `chat.completion.chunk`（role 段 → content 段 → 可选 usage 段 → `data: [DONE]`）。只有请求带 `stream_options.include_usage: true` 才会追加 usage chunk。
- 请求的 `init.signal`（agent 放弃）会传到混元上游（与超时合并），abort 原样向上抛，不会变成一条假的 502。
- 首次加载自动写入占位账号（keyless），用户无需输入任何 Key；账号被移除时，登录页的「免费使用（无需填写 Key）」是一键启用。上游 Index-Translate 返回 401/403 时保留状态码并加 `X-Magpie-Sign-In: kept`，不会把占位账号误标为登录失效。混元匿名会话被拒后自动重登一次，仍失败时返回可读的 502，绝不把 401 透传给 magpie。
- `auth.usage` 只报告聚合状态，不编造额度窗口或已用量。

## 架构

```text
index.mjs                     插件入口：config / auth / provider.models + 请求分发
lib/catalog.mjs               统一模型目录（模型 id → 引擎、名称、limit、模态）
lib/http.mjs                  OpenAI 风格 JSON / 错误响应
lib/engines/index-translate.mjs   bilibili 引擎：请求整形 + 透传
lib/engines/hunyuan.mjs           混元引擎：OpenAI ⇄ 混元协议适配（MT / LLM / chat 三车道）
lib/hunyuan/protocol.mjs          混元私有协议（匿名注册、翻译、对话）
lib/hunyuan/openai.mjs            目标语言解析 + OpenAI 响应包装
```

请求流向：

```text
agent ──▶ magpie 网关（@ai-sdk/openai-compatible，base = https://free-translate.invalid/v1）
             │  loader.fetch = dispatch（虚拟域名，不真实联网）
             ▼
     读 body.model ──▶ 查 CATALOG ──▶ entry.engine.chat()
             ├─ index-translate ──▶ https://index-translate.bilibili.com/v1/chat/completions
             └─ hunyuan ──▶ 匿名注册 + translate.hunyuan.tencent.com 协议 ──▶ 包装回 OpenAI 响应
```

### 新增一个引擎

1. 在 `lib/catalog.mjs` 的 `CATALOG` 里登记模型，`engine` 写新引擎名；
2. 在 `lib/engines/` 写处理器：`chat({ rawBody, body, init, model, entry }) => Promise<Response>`；
3. 在 `index.mjs` 的 `engines` 表里挂上。

`provider.models` 与 `config` 的模型表都由目录生成，无需另改。

## 各引擎的已知限制

**通用**

- 这些是免费公开 / 匿名接口，不保证 SLA、额度与协议长期稳定；上游限流（429）原样返回，由 magpie 故障转移。
- 占位 Key 只是启用开关，不会发给任何上游；首次加载自动写入，无需用户输入。
- 免费接口无额度窗口，`auth.usage` 只展示聚合状态，不虚构用量。

**Index-Translate（bilibili）**

- 上游模型不支持 function calling；插件会剥离工具相关字段。
- 插件强制 `chat_template_kwargs.enable_thinking = false`、默认 `temperature: 0`、带 `User-Agent: Index-Translate-Client/1.0`、不发 `Origin`。
- 当前版本使用内置静态模型表，不拉取上游 `/models`；也暂不支持自定义 Base URL / API key（自建 vLLM 端点）。

**混元**

- 匿名凭据持久化在 magpie 配置目录的 `free-translate-hunyuan-auth.json`（`deviceId` 复用、token 失效自动重登；Unix 上按 0600 创建）；删除后下次请求自动重新注册。
- 翻译车道输入上限约 5000 字符，`hunyuan-chat` 约 4000 字；输出约 16K token。
- `hunyuan-chat` 有每日提问上限，超限返回 429（按匿名账号计，次日重置）。
- 流式请求在完整翻译成功后才按 OpenAI SSE 格式一次性输出（role → content → 可选的 usage → `[DONE]`）；usage chunk 仅在 `stream_options.include_usage` 为真时下发，不是逐 token 实时翻译。
- 上游不回传 token usage；本包用字符数粗估（约 4 字符 ≈ 1 token）填充，仅供仪表盘参考，**不是真实计量**。
- 上游 401/403 内部自动重登一次并重试，不会透传给 magpie 把占位账号误标失效。

## 路线图

- [ ] **豆包引擎**：接入豆包网页翻译（`doubao-ai`、`volcengine-translate`、`microsoft-translator`），需要独立的 Cookie 登录方式（第二个 `auth.methods` 条目或单独账号类型），长文本分段与还原。参考 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)（MIT）。
- [ ] 混元用量改为可选词表精确计数（当前为粗估）。
- [ ] Index-Translate 动态刷新模型表、可选自定义 Base URL / API key。
- [ ] 跨引擎故障转移（同一请求在当前引擎 429/失败时按偏好换引擎重试）。
- [ ] 发布到 npm / 社区仓库：补齐 GitHub `magpie-plugin` topic 与 registry 条目（`repository` 与 icon 已就绪）。

## 开发

```sh
bun test                    # 25 个离线单测，上游全 mock，不需要网络
```

图标源文件是 `icon.svg`；`package.json` 的 `magpie.icon` 必须保持为它的 base64 data URI（单测会校验；改图标后需同步更新）。

检查与沙箱验证走 magpie 自带工具：

```text
magpie_plugin_check(dir)
magpie_plugin_accept(dir)
magpie_sandbox({ action: 'create' | 'install' | 'list' | 'login' | 'test', ... })
```

真实上游冒烟（可选，发一条短句）：

```sh
bun -e "import { FreeTranslatePlugin } from './index.mjs'; const h = await FreeTranslatePlugin({ directory: null }); const l = await h.auth.loader(async () => ({ type:'api', key:'free' })); for (const model of ['Index-Translate-2B','hunyuan-mt']) { const r = await l.fetch('https://free-translate.invalid/v1/chat/completions', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ model, messages:[{ role:'user', content: model.startsWith('hunyuan') ? '翻译成英语：你好，世界。' : '请将以下文本翻译为英语，只输出译文：\\n你好，世界。' }] }) }); console.log(model, r.status, (await r.text()).slice(0, 300)); }"
```

## 致谢与许可

- 参考/改编：[Kleistr/magpie-bilibili-translate](https://github.com/Kleistr/magpie-bilibili-translate)（MIT）、[aqiu817/magpie-hunyuan-translate](https://github.com/aqiu817/magpie-hunyuan-translate)（Apache-2.0）、[mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)（MIT，尚未入包）。
- 本项目 MIT；混元适配层保留 Apache-2.0。详见 [NOTICE.md](./NOTICE.md) 与 `LICENSES/`。
- 非官方实现，与 bilibili、腾讯、豆包、火山、微软、magpie 均无隶属或授权关系。原文会发送到对应上游服务，请自行评估隐私与合规要求，不要高频滥用。
