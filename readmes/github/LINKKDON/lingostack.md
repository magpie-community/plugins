<div align="center">

<img src="./assets/icon.svg" width="96" height="96" alt="译栈 · LingoStack">

# 译栈 · LingoStack

*一栈连接，多语相通。*

**把豆包网页翻译和腾讯 Hy 翻译接入 OpenAI Chat Completions：一个 magpie 插件、一个 Cloudflare Worker，共用同一个内核。**

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![CI](https://github.com/LINKKDON/lingostack/actions/workflows/ci.yml/badge.svg)](https://github.com/LINKKDON/lingostack/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[English](README.en.md) · [Worker 中文说明](worker/README.md) · [Worker English guide](worker/README.en.md)

</div>

---

## 导航

[项目简介](#项目简介) · [快速开始](#快速开始) · [行为要点](#行为要点) · [请求示例](#请求示例) · [限制](#限制) · [并发限流与缓存](#并发限流与缓存) · [配置](#配置) · [排障](#错误与排障) · [开发](#开发与测试) · [免责声明](#免责声明摘要)

完整指南：[API 与配置](docs/API.md) · [部署与运维](docs/OPERATIONS.md) · [架构与开发](docs/DEVELOPMENT.md)。

## 项目简介

译栈把两个翻译上游包装成同一个 **OpenAI Chat Completions** 接口，只做纯文本翻译。仓库根目录是 magpie 插件，`worker/` 是可独立部署的 Cloudflare Worker；两者共用 `src/` 里的协议适配、语言处理、拆分回填和上游内核。

| Provider | 模型 | 登录凭证 |
| --- | --- | --- |
| `doubao-translation` | `doubao-translation`、`volcengine-translate`、`microsoft-translator` | 豆包 Cookie（`sessionid` 或 `sessionid_ss`） |
| `txhy-translate` | `hy-translation` | 插件匿名登录生成的 `deviceId`，无需用户账号 |

- 豆包默认模型是 **Doubao Translation**（`doubao-translation`），旧名 `doubao-ai` 仍可用；Hy 也接受旧名 `hy`。
- Hy 支持 38 个目标语言码；豆包的语言映射用 Read Frog 的 180 个语言标签（去重后 178 个代码）做过离线测试。这只说明映射覆盖，不代表上游模型对每种语言的质量或可用性。
- 显式给出的目标语言或模型无效时返回错误；只是提示里没识别出语言时，回退到默认目标语言。
- 仓库是 `LINKKDON/lingostack`，插件安装源是 `github:LINKKDON/lingostack`；根包为 `lingostack`，Worker 包为 `lingostack-worker`，Wrangler 部署名为 `lingostack`。部署目标与升级切流见 [Worker 部署配置与升级切流](worker/README.md#部署配置与升级切流)。

### 选择部署形态

| 需求 | 选择 | 凭据与运行责任 |
| --- | --- | --- |
| 已在用 magpie，想直接添加翻译供应商 | magpie 插件 | 宿主管理登录与请求；按宿主的插件入口安装，不需要单独部署 HTTP 服务 |
| 想让 OpenAI 兼容客户端访问，或需要自己的 HTTP 入口 | Cloudflare Worker | 自行部署、设置 `API_KEY`、管理上游凭据、访问范围、日志与费用 |

适合纯文本、分行文本和字幕翻译的集成。它不是通用聊天、知识问答、工具调用，也不是官方 API 授权的替代品。两种形态共用内核，但认证、请求上限和超时不同；切换形态时请对照下文的表格，不要把宿主配置原样复制到 Worker。

## 快速开始

### magpie 插件

1. 在 magpie → Settings → Plugins 中添加 `github:LINKKDON/lingostack`。
2. 豆包：选择 **Import Doubao Cookie**，导入本人会话 Cookie。只需要 `sessionid` 或 `sessionid_ss`，可以粘贴值、完整 Cookie Header 或浏览器导出的 Cookie JSON。
3. Hy：登录框留空，直接回车，完成匿名登录，无需任何账号。
4. 选择 `doubao-translation` 或 `hy-translation` 使用。凭据由 magpie 管理，不需要 Worker 的 API Key。

### Cloudflare Worker

```sh
cd worker
npm ci
# 客户端 API Key；仅使用 Hy 时不需要豆包 Cookie
npx wrangler secret put API_KEY
npx wrangler secret put DOUBAO_SESSION_ID  # 使用豆包时需要
npm run build
npm run deploy
```

变量、示例和升级切流见 [Worker 中文说明](worker/README.md) / [Worker English guide](worker/README.en.md)。

## 行为要点

- 只支持 `POST /v1/chat/completions`；Worker 另外提供 `GET /v1/models`、`GET /health` 和 CORS 预检。Responses、Anthropic Messages 等协议不在范围内。
- 只翻译最后一条 `user` 消息里的纯文本，`system` / `developer` 内容只用来推断目标语言。工具、多模态、推理和结构化输出都不支持：插件会校验并拒绝不支持的字段，Worker 外壳的校验较窄。
- 同时支持 JSON 响应和 SSE。`stream: true` 是兼容性 SSE：上游译完整段后一次发出，不是逐字实时翻译；token 用量固定为 0。
- 拆分由 `x-doubao-context-mode` 决定：`default` 按非空行拆分；`subtitle` 把独占一行的 `%%` 当作字幕 cue 边界，cue 内的换行保留；`subtitle-context` 在豆包路径上把属于同一句话的多个 cue 拼回完整句子再翻译，回填是近似处理。Hy 不做 subtitle-context 的句子拼接：Hy 固定按非空行拆分，并忽略这个头。
- 独占行 `%%` 和单元顺序由本地拆分与回填维护，不依赖模型复述分隔符。`default` 模式的空行和行间换行留在本地；豆包字幕模式里 cue 内的换行和空行会随正文发往上游，能否原样保留取决于上游返回。Hy 每次上游调用只接收一个单元。

## 请求示例

请求字段以 `model`、`messages`、`target_lang`、`stream` 为主。建议用字符串 `content`，不要传工具、图片或历史会话。JSON 译文在 `choices[0].message.content`；`stream: true` 返回的兼容 SSE 以 `data: [DONE]` 结束，`stream_options.include_usage: true` 会附带一个值为 0 的用量块，不代表上游真实计费。

目标语言的优先级是：显式的非空 `target_lang` → `x-doubao-target-lang` → user 首行里可识别的翻译指令 → `system` / `developer` 的目标语言提示 → 配置的默认值。显式给出的无效语言会报错，互相冲突的上下文目标也可能报错。这个顺序针对有效的非空值，空值和空白在插件与 Worker 里的处理有差异（见 API 指南），请不要用空字符串去选默认值。建议在集成里明确发送 `target_lang`，例如 `zh`、`en`、`ja`；Hy 的粤语 `yue` 和繁体中文 `zh-TR` 是不同的代码。

默认目标语言：插件的 Hy 先读 `hyTargetLang`，没有再读 `targetLang`；Worker 的 Hy 独立使用 `HY_DEFAULT_TARGET_LANG`，没有就是 `zh`。豆包场景的优先级：插件是正文 `doubao_scene` → `x-doubao-scene` → 插件选项 `scene`；Worker 只认 `x-doubao-scene` 和 `DOUBAO_DEFAULT_SCENE`，不读正文里的场景字段。

下面的命令访问自己部署的 Worker。`WORKER_URL` 是不含 `/v1` 的源地址，`API_KEY` 从本地受保护的环境读取。插件用户直接在 magpie 里选供应商和模型即可，不需要为 `.invalid` 占位地址启动任何网络服务。

```sh
# 把 <subdomain> 换成自己的 Cloudflare 账户子域
export WORKER_URL='https://lingostack.<subdomain>.workers.dev'

# Hy 纯文本翻译；不需要豆包 Cookie
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'

# 豆包字幕 cue + 兼容 SSE；服务端需要豆包 Cookie
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` 必须独占一行。完整的协议、字段和示例见 [API 指南](docs/API.md)。

## 限制

字符数按 JavaScript 字符串长度（UTF-16 code units）计算。插件和 Worker 的请求体字节上限不同；Worker 的 256 KiB 输入上限足够容纳 20,000 字符的正文和 JSON 包装。请求仍须满足对应供应商的字符、单元和批次限制。

| 限制 | magpie 插件 | Cloudflare Worker |
| --- | ---: | ---: |
| HTTP 请求体 | 2 MiB | 256 KiB |
| 豆包正文总长 | 20,000 字符 | 20,000 字符 |
| Hy 正文总长 | 40,000 字符 | 40,000 字符 |
| 单翻译单元 | 10,000 字符 | 10,000 字符 |
| 豆包翻译单元数 | 200 | 200 |
| 豆包批次 | 最多 4 批；每批 ≤ 50 单元且 ≤ 10,000 字符 | 最多 4 批；每批 ≤ 50 单元且 ≤ 10,000 字符 |
| Hy 上游单次原始响应 | 512 KiB | 512 KiB |
| Hy 最终译文（UTF-8） | 256 KiB | 256 KiB |
| 豆包最终译文（UTF-8） | 未设此字节上限 | 256 KiB |

超过请求体、字符、单元或批次限制时返回 `413 request_too_large`；Worker 的译文超过字节上限时，按上游响应错误返回。`subtitle-context` 拼接句子时，一组拼接在 800 字符处收束。Hy 同样最多 4 批、每批最多 50 单元且不超过 10,000 字符；按顺序装批，可能在总字符量用满之前先用完批次。

## 并发限流与缓存

限流和缓存在进程内生效（Worker 里是同一个 isolate 内），所有请求共用。

**Hy**

- 每个请求最多同时发出 `hyMaxConcurrency` 个单元，默认 6。插件选项范围是 1–16，Worker 用 `HY_MAX_CONCURRENCY`（1–8）。
- 整个进程共用一个在途上限 8 和 100 ms 的起步间隔（每秒最多启动 10 次）。几个请求或几个密钥同时在跑时，总数仍不超过 8。
- 上游返回 429 时，按带抖动的指数退避重试，最多 3 次；每次 429 还会把在途上限临时降一档，安静一段时间后逐步恢复。重试用完仍是 429，就返回 429 并带 `Retry-After`。
- 默认 6 和上限 8 来自对同一页文本的少量真实测试，不是对所有页面和时段的保证。遇到 429 时先降低并发，不要调高。

**豆包**

- 批次并发默认 4，上限 4（插件选项 `maxConcurrency`、Worker 变量 `DOUBAO_MAX_CONCURRENCY`）。
- 普通 HTTP 429 退避重试最多 2 次；SSE 风控配额码（`upstream_quota_exceeded`）不重试。

**短文本缓存**

- 不超过 1,000 字符的单元，同一请求里相同的文本只发一次，并在进程内存里缓存 30 分钟，每个引擎最多 1,000 条。不落盘，进程或 isolate 重启后清空。
- 豆包的缓存键包含引擎、目标语言和场景，不含 Cookie；Hy 的缓存键包含目标语言和文本。

**多个 Hy 密钥**

- 插件不再把 Hy 限制为单个密钥：每次匿名登录都会生成新的设备 ID，可以在 magpie 里添加多个，怎样轮换由 magpie 的路由设置决定。
- 所有密钥共用上面的在途上限，所以多个密钥不会增加总并发。多个匿名身份来自同一出口时，上游是按身份还是按出口限流，本项目没有验证过，不要指望它来规避限流。

## 配置

### 插件选项

这些是包级 `rawOptions`，默认值见根目录 `package.json` 的 `magpie.options`。宿主的认证选项选择器只支持布尔开关，所以数字配置走这里；Hy 使用独立的 `hy*` 数值键，不继承豆包的同名键。

| 选项 | 默认值 | 说明 |
| --- | ---: | --- |
| `targetLang` | `zh` | 默认目标语言 |
| `scene` | `2` | 豆包场景，范围 1–6 |
| `maxConcurrency` | `4` | 豆包批次并发，范围 1–4 |
| `requestTimeoutMs` / `totalTimeoutMs` | `45000` / `180000` | 豆包单批 / 整体超时；范围 1000–600000 / 1000–3600000 毫秒 |
| `authTimeoutMs` | `10000` | 豆包登录检查超时；范围 1000–120000 毫秒 |
| `maxRetries` | `1` | 豆包 5xx / 网络错误重试次数；范围 0–10 |
| `hyMaxConcurrency` | `6` | Hy 单元并发，范围 1–16；实际还受进程级在途上限 8 约束（调高到 8 以上不会更快），收到 429 时自动降档 |
| `hyRequestTimeoutMs` / `hyTotalTimeoutMs` | `60000` / `300000` | Hy 单元 / 整体超时；范围 1000–600000 / 1000–3600000 毫秒 |
| `hyTargetLang` | `zh` | Hy 默认目标语言；未设置时也读取 `targetLang` |

插件里的豆包 Cookie 由 magpie 管理。Hy 用匿名 `deviceId` 登录，不需要账号凭证；登录有独立的 10 秒期限，不占用翻译单元的 60 秒超时。

### Worker 环境变量

| 变量 | 必需 | 默认 / 用途 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端 API Key；至少 16 个字符且不含空白；也接受 `x-api-key` 头 |
| `DOUBAO_SESSION_ID` | 豆包必需 | `sessionid` 值、Cookie Header 或 Cookie JSON；旧名 `DOUBAO_COOKIE` 仍兼容 |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh` |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，范围 1–4 |
| `HY_MAX_CONCURRENCY` | 否 | `6`，Hy 单元并发，范围 1–8 |
| `HY_DEFAULT_TARGET_LANG` | 否 | `zh`，Hy 独立的目标语言默认值，不继承豆包的语言变量 |

`API_KEY` 对 `/v1/chat/completions` 和 `/v1/models` 都是必需的。只用 Hy 时可以不设豆包 Cookie，但仍要通过 Worker 的 API Key 认证。默认值写在 `worker/wrangler.jsonc` 和 `worker/.dev.vars.example` 里。变量值无效时返回 `503 configuration_error`，不会被悄悄修正。

## 错误与排障

错误使用 OpenAI 风格的 JSON 信封，带稳定的 `error.code`。常见状态：`400` 请求或能力不支持、目标语言无效；`401` 凭证失效或 Worker API Key 错误；`404` 模型或路径不存在；`413` 超限；`429` 上游限流；`499` 客户端取消；`502` 上游错误；`503` Worker 配置错误；`504` 上游超时。凭证过期时插件会附带 `X-Magpie-Sign-In: expired`，Worker 的错误响应带 `x-request-id`。

重试规则：豆包的 5xx 和网络错误默认重试一次（Worker 固定一次）；Hy 的网络错误和 5xx 重试一次，401/403 时重新匿名登录一次；429 由进程级限流器退避重试（Hy 最多 3 次，豆包普通 429 最多 2 次），仍失败就返回 429。

| 现象 | 优先检查 |
| --- | --- |
| 插件里没有供应商或模型 | 核对安装源，是否重复安装或没有启用，宿主是否已加载插件；确认选中了正确的 provider |
| `400` / `404` | 使用纯文本 Chat Completions 模板、合法的 `target_lang` 和上表里的模型；Worker 的 Base URL 只保留一层 `/v1` |
| `401` | 插件按身份过期提示重新登录；Worker 检查 API Key 与部署的 Secret，不要把豆包 Cookie 当成客户端 Key |
| `413` | 同时检查正文字符数、单行 / cue、单元数、批次和请求字节；拆成多个请求不会绕开单次限制 |
| `429` / `502` / `504` | 降低并发和频率，检查上游服务；不要对 `429` 无限重试 |
| Worker `503`，或健康检查正常但翻译失败 | 核对当前 Worker 名称、Secrets 和 vars；`/health` 不探测上游，需要分别测试选定的模型 |
| `499` / SSE 暂时没有内容 | `499` 表示调用方在响应前断开，不是上游错误；检查调用方（例如浏览器扩展）的超时、并发和取消逻辑。SSE 要等整次翻译完成才发出，不是流式失效 |

排查时只记录脱敏后的状态码、`error.code` 和 Worker 的 `x-request-id`，不要公开 Cookie、API Key 或敏感原文。完整的部署、隐私检查和故障处理见[运维指南](docs/OPERATIONS.md)。

## 部署与隐私检查

- 先用不含敏感信息的短文本验证；正文会发往上游，先确认所选上游的条款和你的权限。
- Worker 用 Secret 保存密钥，本地 `.dev.vars` 不提交；限制使用者，设置访问、额度和预算监控。CORS 允许跨域不等于访问控制。
- 核对宿主、客户端、代理、Cloudflare 和上游的数据处理与日志，按需要设置保留期和脱敏；不要把 API Key 放进 URL。
- 升级前先核对[插件配置](#magpie-插件)和 [Worker 部署配置与升级切流](worker/README.md#部署配置与升级切流)，保留现有服务和回滚配置，测试通过后再切换。

## 开发与测试

需要 Node.js 24 或更新版本。

```sh
# 根目录：插件测试
npm test

# 根目录：构建 Worker，或检查生成文件是否与源码同步
npm run build:worker
npm --prefix worker run check

# Worker 回归测试；完整 build 还会做语法检查和体积检查
npm run test:worker
npm --prefix worker run build
```

`worker/worker.js` 由 `worker/scripts/build.mjs` 根据 Worker 外壳和根目录 `src/` 打包生成，不要手工编辑；改了共享源码就重新构建。`npm --prefix worker run build` 会生成文件、做语法检查、跑 Worker 回归测试并检查体积上限（当前 50,000 字节）。本地开发 Worker 用 `npm --prefix worker run dev`。目录分工和维护检查见[开发指南](docs/DEVELOPMENT.md)。

## 免责声明摘要

译栈是独立开源、非官方的学习、研究与集成工具，与豆包、腾讯 Hy、OpenAI、Cloudflare 或 magpie 等第三方没有官方隶属或授权背书关系，相关商标归各自权利人。兼容接口不替代上游 API 的使用授权。请遵守适用规则、上游条款、访问权限和配额，不要滥用服务。第三方网页接口可能随时变化，本项目没有 SLA。待翻译的正文会发送到上游；请保护 Cookie、匿名 token 和服务密钥，避免提交敏感文本或凭据。自建服务的数据处理、Cloudflare 等处理方与日志配置、费用、账号限流和运营由部署者负责。译文可能有错漏，字幕对齐是近似处理；医疗、法律、财务等重要内容必须人工复核。

软件按 MIT 许可「按现状」提供；担保与责任限制仅在适用法律允许的范围内生效，不排除强制性权利。完整边界见[中文免责声明](DISCLAIMER.md) / [English disclaimer](DISCLAIMER.en.md)，它们不替代 [LICENSE](LICENSE) 或 [NOTICE](NOTICE)。报告安全问题时，请先以不含敏感信息的方式联系维护者，确认私密渠道后再提供脱敏的复现材料，不要公开凭据或敏感文本。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；Worker 形态由本仓库实现。
- 协议与插件生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)，署名见 [NOTICE](NOTICE)。

本项目以 [MIT 许可证](LICENSE) 发布。
