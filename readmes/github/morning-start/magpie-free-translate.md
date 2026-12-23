# Free Translate · 免费翻译模型集合

[magpie](https://usemagpie.ai) 供应商插件包：**一个插件包、多个分组（供应商）**，把各种免费翻译模型聚合在一起。

v0.2.0 已接入两个引擎、共 10 个模型。每个引擎是一个独立供应商，所以在模型选择器和供应商页面里天然分成两组（magpie 按供应商分组展示）：

| 分组（供应商） | 模型（`<供应商>/<模型>`） | 能力 |
| --- | --- | --- |
| **Index-Translate**（`free-index-translate`） | `Index-Translate-35B-A3B` | 文本 + 图片翻译，24K 上下文 |
| | `Index-Translate-9B` / `Index-Translate-2B` | 通用文本翻译；2B 更轻更快 |
| | `Index-Homura-9B` / `Index-Homura-2B` | 按音节控制译文长度（字幕/配音） |
| | `Index-Nailong-9B` / `Index-Nailong-2B` | 超长文档、术语一致（229K / 262K 上下文） |
| **Hunyuan Translate**（`free-hunyuan`） | `hunyuan-mt` | 混元 MT 机翻，快 |
| | `hunyuan-translate-pro` | 混元 LLM 翻译，长句/复杂句质量更好 |
| | `hunyuan-chat` | 免费通用对话模型（有每日提问上限） |

> 状态：Index-Translate 与 Hunyuan Translate 两个引擎已实现并有离线单测；豆包 / 火山 / 微软翻译引擎（参考
> [magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)）尚未接入，届时会成为第三组 Doubao Translate，见[路线图](#路线图)。

## 为什么这样分组

magpie 的模型选择器按**供应商**分组（就像 OpenAI、DeepSeek、Qwen、月之暗面 各占一组）。一个供应商只能有一个组名，所以想让每种引擎像厂牌一样各占一组，就必须让每种引擎成为一个独立供应商。本包的做法：

- **仍然是一个插件包**：一次安装、一份引擎代码，`lib/catalog.mjs` 一处登记分组/模型/引擎；
- 入口导出多个插件函数，每个函数对应一个供应商 id（magpie 支持一个包提供多个供应商）；
- 模型选择器里显示为 `Index-Translate`、`Hunyuan Translate` 两个分组，各自带「免费」标记；
- 统一 OpenAI Chat Completions 协议，任何能接 magpie 的 agent / 翻译客户端都能直接用；
- 无需真实 API Key（混元匿名身份自动注册；bilibili 公共接口无需鉴权），不按 token 计费；
- 新引擎只需要加一个分组 + 一个 `chat()` 处理器 + 一个导出函数，不用改其它分组。

> ⚠️ **从 v0.1.0 升级**：v0.1.0 把全部模型放在单个供应商 `free-translate` 下；v0.2.0 按引擎拆成 `free-index-translate` 与 `free-hunyuan`。升级后需分别登录两个新供应商（旧的 `free-translate` 登录不再使用），模型引用也换成新前缀。

## 安装

从 GitHub 安装（源码直装，无需构建）：

```sh
magpie plugin add github:morning-start/magpie-free-translate
magpie plugin login free-index-translate     # Key 随便填一个非空字符串，例如 free
magpie plugin login free-hunyuan             # 同样随便填，例如 free
magpie provider test free-index-translate
magpie provider test free-hunyuan
```

或者装本地目录：

```sh
magpie plugin add ./magpie-free-translater
magpie plugin login free-index-translate
magpie plugin login free-hunyuan
```

在 magpie 窗口里：**插件 → 添加插件**，填 `github:morning-start/magpie-free-translate`（或本地目录）；然后在 **供应商** 里分别对 `Index-Translate` 和 `Hunyuan Translate` 登录，Key 都填任意非空字符串。

> 正在开发时不要直接装进你自己的 magpie，用沙箱验证（见[开发](#开发)）。

## 使用

```sh
magpie claude free-index-translate/Index-Translate-9B
magpie claude free-hunyuan/hunyuan-translate-pro
magpie claude free-hunyuan/hunyuan-chat
```

- **Index-Translate**：就是普通的 chat completions，给 system/user 提示词即可。插件会关闭 thinking、默认 `temperature: 0`、剥离 `tools` / `tool_choice` / `response_format` 等上游不支持的字段；响应（含 SSE）原样透传。仅 `Index-Translate-35B-A3B` 支持图片。
- **混元翻译（`hunyuan-mt` / `hunyuan-translate-pro`）**：从最后一条 user 消息里解析目标语言，支持 `Translate to English:`、`翻译成英语：`、`翻译为 ja`、直接语言码 `fr-FR` 等写法；也兼容 `<translate_input>` 包裹正文的页面格式。识别不出时按文本是否含 CJK 启发式选择 `en` / `zh`。可用短码：`zh en ja ko fr de es ru pt it ar th vi`（繁体统一映射到 `zh`）；纯文本接口，图片输入显式返回 400。
- **混元对话（`hunyuan-chat`）**：把 system 拼到 userPrompt 前缀、历史轮次映射为 `history`，适合通用问答。上游无工具/推理能力，均已在模型能力里关闭。

## 架构

```text
index.mjs                     插件入口：每个导出的插件函数 = 一个供应商分组
lib/catalog.mjs               PROVIDERS：分组 → { 显示名, 引擎, 模型表 }
lib/http.mjs                  OpenAI 风格 JSON / 错误响应
lib/engines/index-translate.mjs   bilibili 引擎：请求整形 + 透传
lib/engines/hunyuan.mjs           混元引擎：OpenAI ⇄ 混元协议适配（MT / LLM / chat 三车道）
lib/hunyuan/protocol.mjs          混元私有协议（匿名注册、翻译、对话）
lib/hunyuan/openai.mjs            目标语言解析 + OpenAI 响应包装
```

当前分组：

| 供应商 id | 显示名（分组标题） | 引擎 | 模型 |
| --- | --- | --- | --- |
| `free-index-translate` | Index-Translate | `index-translate` | 7 个 Index 系列模型 |
| `free-hunyuan` | Hunyuan Translate | `hunyuan` | `hunyuan-mt`、`hunyuan-translate-pro`、`hunyuan-chat` |
| `free-doubao-translate`（规划） | Doubao Translate | `doubao` | 豆包 AI / 火山 / 微软翻译 |

请求流向（每个供应商的 loader 各自返回自己的 `dispatch`）：

```text
agent ──▶ magpie 网关（@ai-sdk/openai-compatible，base = https://free-translate.invalid/v1）
             │  loader.fetch = 该供应商的 dispatch（虚拟域名，不真实联网）
             ▼
     读 body.model ──▶ 查该供应商的模型表 ──▶ provider.engine 对应的 chat()
             ├─ index-translate ──▶ https://index-translate.bilibili.com/v1/chat/completions
             └─ hunyuan ──▶ 匿名注册 + translate.hunyuan.tencent.com 协议 ──▶ 包装回 OpenAI 响应
```

### 新增一个分组 / 引擎

1. 在 `lib/catalog.mjs` 的 `PROVIDERS` 里加一个供应商：`id → { name, engine, models }`；
2. 在 `lib/engines/` 写处理器：`chat({ rawBody, body, init, model, entry }) => Promise<Response>`；
3. 在 `index.mjs` 的 `engines` 表里挂上引擎名；
4. 在 `index.mjs` 末尾导出新分组：`export const FreeXxxPlugin = createProviderPlugin('新供应商 id')`。

每个分组的 `provider.models`、`config` 模型表、`/models` 列表都从目录自动生成，无需另改。

## 各引擎的已知限制

**通用**

- 这些是免费公开 / 匿名接口，不保证 SLA、额度与协议长期稳定；上游限流（429）原样返回，由 magpie 故障转移。
- 登录 Key 只是占位符，不会发给任何上游。
- 免费接口无额度窗口，`auth.usage` 只展示免费引擎状态，不虚构用量。

**Index-Translate（bilibili）**

- 上游模型不支持 function calling；插件会剥离工具相关字段。
- 插件强制 `chat_template_kwargs.enable_thinking = false`、默认 `temperature: 0`、带 `User-Agent: Index-Translate-Client/1.0`、不发 `Origin`。
- v0.2.0 使用内置静态模型表，不拉取上游 `/models`；也暂不支持自定义 Base URL / API key（自建 vLLM 端点）。

**混元**

- 匿名凭据持久化在 magpie 配置目录的 `free-translate-hunyuan-auth.json`（`deviceId` 复用、token 失效自动重登）；删除后下次请求自动重新注册。
- 翻译车道输入上限约 5000 字符，`hunyuan-chat` 约 4000 字；输出约 16K token。
- `hunyuan-chat` 有每日提问上限，超限返回 429（按匿名账号计，次日重置）。
- 流式请求在完整翻译成功后才按 OpenAI SSE 格式一次性输出，不是逐 token 实时翻译。
- 上游不回传 token usage；本包用字符数粗估（约 4 字符 ≈ 1 token）填充，仅供仪表盘参考，**不是真实计量**。
- 上游 401/403 内部自动重登一次并重试，不会透传给 magpie 把占位账号误标失效。

## 路线图

- [x] 按引擎拆成多个供应商分组（v0.2.0：Index-Translate、Hunyuan Translate）
- [ ] **豆包分组**：接入豆包网页翻译（`doubao-ai`、`volcengine-translate`、`microsoft-translator`），新分组 `Doubao Translate` 需要独立的 Cookie 登录方式、长文本分段与还原。参考 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)（MIT）。
- [ ] 混元用量改为可选词表精确计数（当前为粗估）。
- [ ] Index-Translate 动态刷新模型表、可选自定义 Base URL / API key。
- [ ] 跨引擎故障转移（同一请求在当前引擎 429/失败时按偏好换引擎重试）。
- [ ] 发布到 npm / 社区仓库：`repository` 与 `magpie-plugin` topic 已就绪；icon、npm 发布与 registry 条目待做。

## 开发

```sh
bun test                    # 19 个离线单测，上游全 mock，不需要网络
```

检查与沙箱验证走 magpie 自带工具：

```text
magpie_plugin_check(dir)
magpie_plugin_accept(dir)
magpie_sandbox({ action: 'create' | 'install' | 'list' | 'login' | 'test', ... })
```

真实上游冒烟（可选，发一条短句）：

```sh
bun -e "import { FreeIndexTranslatePlugin, FreeHunyuanPlugin } from './index.mjs'; const idx = await FreeIndexTranslatePlugin({ directory: null }), hy = await FreeHunyuanPlugin({ directory: null }); for (const [hooks, model, content] of [[idx,'Index-Translate-2B','请将以下文本翻译为英语，只输出译文：\n你好，世界。'],[hy,'hunyuan-mt','翻译成英语：你好，世界。'],[hy,'hunyuan-translate-pro','翻译成英语：你好，世界。'],[hy,'hunyuan-chat','用一句话回答：1+1 等于几？']]) { const l = await hooks.auth.loader(async () => ({ type:'api', key:'free' })); const r = await l.fetch('https://free-translate.invalid/v1/chat/completions', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ model, messages:[{ role:'user', content }] }) }); console.log(model, r.status, (await r.text()).slice(0, 200)); }"
```

## 致谢与许可

- 参考/改编：[Kleistr/magpie-bilibili-translate](https://github.com/Kleistr/magpie-bilibili-translate)（MIT）、[aqiu817/magpie-hunyuan-translate](https://github.com/aqiu817/magpie-hunyuan-translate)（Apache-2.0）、[mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)（MIT，尚未入包）。
- 本项目 MIT；混元适配层保留 Apache-2.0。详见 [NOTICE.md](./NOTICE.md) 与 `LICENSES/`。
- 非官方实现，与 bilibili、腾讯、豆包、火山、微软、magpie 均无隶属或授权关系。原文会发送到对应上游服务，请自行评估隐私与合规要求，不要高频滥用。
