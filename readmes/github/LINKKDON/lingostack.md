<div align="center">

<img src="./assets/icon.svg" width="96" height="96" alt="译栈 · LingoStack">

# 译栈 · LingoStack

*一栈连接，多语相通。*

**豆包网页翻译与腾讯 Hy 翻译：共享内核，提供 magpie 插件和 Cloudflare Worker。**

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![CI](https://github.com/LINKKDON/lingostack/actions/workflows/ci.yml/badge.svg)](https://github.com/LINKKDON/lingostack/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[English](README.en.md) · [Worker 中文说明](worker/README.md) · [Worker English guide](worker/README.en.md)

</div>

---

## 导航

[项目与选型](#项目简介) · [快速开始](#快速开始) · [请求示例](#请求与目标语言) · [限制](#限制) · [配置](#认证与配置) · [排障](#错误处理与排障) · [开发](#开发与测试) · [免责声明](#免责声明摘要)

完整指南：[API 与配置](docs/API.md) · [部署与运维](docs/OPERATIONS.md) · [架构与开发](docs/DEVELOPMENT.md)。

## 项目简介

「译栈 · LingoStack」的仓库为 `LINKKDON/lingostack`，插件安装源为 `github:LINKKDON/lingostack`；根包为 `lingostack`，Worker 包为 `lingostack-worker`，Wrangler 部署名为 `lingostack`。部署目标、配置与升级切流步骤见 [Worker 部署配置与升级切流](worker/README.md#部署配置与升级切流)。

本项目把豆包与腾讯 Hy 的翻译服务接入 **OpenAI Chat Completions**，只提供纯文本翻译。根目录是 magpie 插件；`worker/` 是可独立部署的 Cloudflare Worker。两种形态共用 `src/` 中的协议适配、语言处理、拆分回填和上游内核。

| Provider | 模型 | 登录凭证 |
| --- | --- | --- |
| `doubao-translation` | `doubao-translation`、`volcengine-translate`、`microsoft-translator` | 豆包 Cookie（`sessionid` 或 `sessionid_ss`） |
| `txhy-translate` | `hy-translation` | 插件匿名登录生成的 `deviceId`；无需用户账号 |

豆包默认模型为 **Doubao Translation**（`doubao-translation`），旧模型名 `doubao-ai` 仍可用。Hy 也接受旧名 `hy`。Hy 映射支持 38 个目标语言码；豆包语言映射通过 Read Frog 的 180 个语言标签（去重为 178 个代码）离线测试，这不代表各上游模型对所有语言的质量或可用性保证。显式语言与模型无效时返回错误；提示中未识别出的语言可回退到默认目标语言。

### 选择部署形态

| 需求 | 选择 | 凭据与运行责任 |
| --- | --- | --- |
| 已使用 magpie，希望直接添加翻译供应商 | magpie 插件 | 宿主管理登录与请求；按宿主插件入口安装，无需单独部署 HTTP 服务 |
| 希望通过 OpenAI 兼容客户端访问或自行提供 HTTP 入口 | Cloudflare Worker | 自行部署、设置 `API_KEY`、管理上游凭据、访问范围、日志与费用 |

适合纯文本、分行文本与字幕翻译集成；不是通用聊天、知识问答、工具调用或官方 API 授权替代品。两种形态共享内核，但认证、请求上限和超时不同；切换形态时请核对下方表格，不直接复制宿主配置到 Worker。

## 支持范围与行为

- 仅支持 `POST /v1/chat/completions`；Worker 另提供 `GET /v1/models`、`GET /health` 和 CORS 预检。Responses、Anthropic Messages 等其他协议不是本项目接口。
- 只翻译最后一条 `user` 消息中的纯文本。`system` / `developer` 内容仅用于推断目标语言；工具、多模态输入、推理和结构化输出等能力不由翻译服务实现。插件会对不支持的 Chat Completions 字段作校验；Worker 外壳执行较窄的字段校验。
- 支持 JSON 和 SSE 格式响应；`stream: true` 是兼容性 SSE：上游完成整段翻译后再发送，不是逐字实时翻译。token 用量报告为 0。
- `default` 按非空行拆分；`subtitle` 把独立一行的 `%%` 作为字幕边界并保留 cue 内换行。`subtitle-context` 的句子拼接仅由豆包路径实现；Hy 固定按非空行拆分，忽略 context-mode 头，不做这项上下文拼接。
- 独占行 `%%` 和单元顺序由本地拆分与回填维护，不依赖模型复述分隔符。`default` 模式的空白行和行间换行留在本地；Doubao 字幕模式的 cue 内换行、空行会随正文发往上游，保真取决于上游返回，不能保证逐行原样保留。Hy 固定按非空行翻译，每次上游调用只接收一个单元。

## 快速开始

### magpie 插件

1. 在 magpie → Settings → Plugins 中添加 `github:LINKKDON/lingostack`。
2. 豆包选择 **Import Doubao Cookie** 并导入本人会话 Cookie；Hy 登录框留空后直接回车，完成匿名登录。
3. 选择 `doubao-translation` 或 `hy-translation` 使用。插件由宿主提供凭证管理，不需要 Worker API Key。

### Cloudflare Worker

```sh
cd worker
npm ci
# 按部署配置设置 API_KEY；仅使用 Hy 时不需要豆包 Cookie
npx wrangler secret put API_KEY
npx wrangler secret put DOUBAO_SESSION_ID  # 使用豆包时需要
npm run build
npm run deploy
```

Worker 部署与变量说明见 [Worker 中文说明](worker/README.md) / [Worker English guide](worker/README.en.md)。

## 请求与目标语言

请求字段以 `model`、`messages`、`target_lang`、`stream` 为主。只翻译最后一条 `user` 的正文；建议使用字符串 `content`，不要传工具、图片或历史会话来获得聊天能力。JSON 译文位于 `choices[0].message.content`；`stream: true` 返回兼容 SSE，直到整次翻译完成才发送，最终以 `data: [DONE]` 结束。`stream_options.include_usage: true` 可附带值为 0 的兼容用量块，不代表真实上游计费。

目标语言优先级：显式非空 `target_lang` → `x-doubao-target-lang` → user 首行中可识别的翻译指令 → `system` / `developer` 目标语言提示 → 配置默认值。非空显式无效语言返回错误；相互冲突的上下文目标也可能报错。此顺序针对有效非空值，空值/空白处理在插件与 Worker 间有差异，详见 API 指南；不要用空字符串选择默认值。建议在集成中明确发送 `target_lang`，例如 `zh`、`en`、`ja`；Hy 的粤语 `yue` 和繁体 `zh-TR` 是不同代码。插件 Hy 默认先读 `hyTargetLang`，未设置时读 `targetLang`；Worker Hy 独立使用 `HY_DEFAULT_TARGET_LANG` 或 `zh`。

以下命令访问自行部署的 Worker；`WORKER_URL` 是不含 `/v1` 的服务源地址，`API_KEY` 从本地受保护环境读取。插件用户通过 magpie 选择供应商与模型即可，无需为 `.invalid` 占位地址启动网络服务。

```sh
# 示例地址：将 <subdomain> 替换为自己的 Cloudflare 账户子域
export WORKER_URL='https://lingostack.<subdomain>.workers.dev'

# Hy 纯文本翻译；无需豆包 Cookie
curl "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"hy-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello world."}],"stream":false}'

# Doubao 字幕 cue + 兼容 SSE；服务端需要豆包 Cookie
curl -N "$WORKER_URL/v1/chat/completions" \
  -H "Authorization: Bearer $API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'x-doubao-context-mode: subtitle' \
  -d '{"model":"doubao-translation","target_lang":"zh","messages":[{"role":"user","content":"Hello.\n%%\nHow are you?"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`%%` 必须独占一行；需上下文拼接时使用 `subtitle-context`，仅 Doubao 实现，字幕回填为近似处理。豆包插件场景优先级为正文 `doubao_scene` → `x-doubao-scene` → 插件 `scene`；Worker 仅识别该头与 `DOUBAO_DEFAULT_SCENE`，不读正文场景字段。完整协议、字段与示例见 [API 指南](docs/API.md)。

## 限制

字符数按 JavaScript 字符串长度（UTF-16 code units）计算。插件和 Worker 的请求体字节上限不同；Worker 的 256 KiB 输入上限可容纳 20,000 字符正文及 JSON 包装。请求仍须满足对应供应商的字符、单元与批次限制。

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

超过请求正文、字符、单元或批次限制时返回 `413 request_too_large`。超出 Worker 的译文字节上限时返回上游响应错误。字幕句子拼接收束阈值为 800 字符，达到阈值时结束当前拼接组。Hy 同样限制为最多 4 批、每批最多 50 单元且不超过 10,000 字符；顺序装箱可能在总字符量达到上限前用完批次。

## 认证与配置

### 插件选项

以下是包级 `rawOptions` 配置，默认值见根 `package.json` 的 `magpie.options`。这些数字配置不是宿主认证选项选择器（该选择器只支持布尔开关）；Hy 使用独立的 `hy*` 数值键。

| 选项 | 默认值 | 说明 |
| --- | ---: | --- |
| `targetLang` | `zh` | 默认目标语言 |
| `scene` | `2` | 豆包场景，范围 1–6 |
| `maxConcurrency` | `4` | 豆包批次并发，范围 1–4 |
| `requestTimeoutMs` / `totalTimeoutMs` | `45000` / `180000` | 豆包单批 / 整体超时；范围 1000–600000 / 1000–3600000 毫秒 |
| `authTimeoutMs` | `10000` | 豆包登录检查超时；范围 1000–120000 毫秒 |
| `maxRetries` | `1` | 豆包 5xx / 网络错误重试次数；范围 0–10 |
| `hyMaxConcurrency` | `4` | Hy 单元并发，范围 1–16 |
| `hyRequestTimeoutMs` / `hyTotalTimeoutMs` | `60000` / `300000` | Hy 单元 / 整体超时；范围 1000–600000 / 1000–3600000 毫秒 |
| `hyTargetLang` | `zh` | Hy 默认目标语言；未设置时也读取 `targetLang` |

插件中的豆包 Cookie 由 magpie 管理。只需 `sessionid` 或 `sessionid_ss`；可导入 Cookie 值、完整 Cookie Header 或浏览器导出的 Cookie JSON。Hy 使用匿名 `deviceId` 登录，无需账号凭证；登录有独立的 10 秒期限，不使用翻译单元的 60 秒超时。

### Worker 环境变量

| 变量 | 必需 | 默认 / 用途 |
| --- | --- | --- |
| `API_KEY` | 是 | 客户端 Bearer Key；至少 16 个字符且不含空白；也接受 `x-api-key` |
| `DOUBAO_SESSION_ID` | 豆包必需 | `sessionid` 值、Cookie Header 或 Cookie JSON；旧名 `DOUBAO_COOKIE` 仍兼容 |
| `DOUBAO_DEFAULT_TARGET_LANG` | 否 | `zh` |
| `DOUBAO_DEFAULT_SCENE` | 否 | `2`，范围 1–6 |
| `DOUBAO_MAX_CONCURRENCY` | 否 | `4`，范围 1–4 |
| `HY_DEFAULT_TARGET_LANG` | 否 | `zh`，Hy 的独立目标语言默认值，不继承 Doubao 语言变量 |

`API_KEY` 对 `/v1/chat/completions` 和 `/v1/models` 都必需。只使用 Hy 时可不设置豆包 Cookie；Hy 仍须通过 Worker API Key 认证。默认环境变量见 `worker/wrangler.jsonc` 与 `worker/.dev.vars.example`。

## 错误处理与排障

错误使用 OpenAI 风格 JSON 信封，包含稳定的 `error.code`。常见状态：`400` 请求或能力不支持、目标语言无效；`401` 凭证失效或 Worker API Key 错误；`404` 模型或路径不存在；`413` 超限；`429` 上游限流；`499` 客户端取消；`502` 上游错误；`503` Worker 配置错误；`504` 上游超时。插件会在凭证过期时附带 `X-Magpie-Sign-In: expired`。豆包 5xx / 网络错误默认重试一次，Worker 固定一次；Hy 网络错误 / 5xx 重试一次，401/403 时重新匿名登录一次，429 不重试。Worker 错误响应带 `x-request-id`。

| 现象 | 优先检查 |
| --- | --- |
| 插件没有供应商或模型 | 核对安装源、是否重复安装或启用插件、宿主是否完成插件加载；确认选中正确 provider |
| `400` / `404` | 使用纯文本 Chat Completions 模板、合法 `target_lang` 和表中模型；Worker Base URL 只保留一层 `/v1` |
| `401` | 插件按身份过期提示重新登录；Worker 检查 Bearer Key 与部署 Secret，勿把豆包 Cookie 当客户端 Key |
| `413` | 同时检查正文字符、单行/cue、单元数、批次及请求字节；分段请求并不自动绕开单次限制 |
| `429` / `502` / `504` | 降低并发与频率，检查上游服务；不要对 `429` 无上限重试 |
| Worker `503` / 健康正常但翻译失败 | 核对当前 Worker 名称、Secrets/vars；`/health` 不探测上游，需分别测试选定模型 |
| `499` / SSE 暂时无内容 | `499` 表示客户端取消；SSE 等整次翻译就绪才发出，检查客户端超时而非假定流式失效 |

排查时记录脱敏的状态码、`error.code` 与 Worker `x-request-id`，不要发布 Cookie、API Key 或敏感原文。完整部署、隐私检查与故障处理见[运维指南](docs/OPERATIONS.md)。

## 部署与隐私检查

- 先用无敏感信息的短文本验证；确认所选上游的处理条款与权限，正文会发往上游。
- Worker 通过 Secret 保存密钥，本地 `.dev.vars` 不提交；限制使用者，设置访问、额度与预算监控。CORS 允许跨域不等于访问控制。
- 核查宿主、客户端、代理、Cloudflare 和上游的数据处理及日志，按实际需求设置保留与脱敏；不要把 API Key 放进 URL。
- 升级前核对[插件配置](#magpie-插件)和 [Worker 部署配置与升级切流](worker/README.md#部署配置与升级切流)，保留现有服务与回滚配置，测试后切换。

## 开发与测试

需要 Node.js 24 或更新版本。

```sh
# 根目录：插件测试
npm test

# 根目录：构建 Worker，或检查生成文件是否与源码同步
npm run build:worker
npm --prefix worker run check

# Worker 回归测试；完整 build 还包括语法检查与体积检查
npm run test:worker
npm --prefix worker run build
```

`worker/worker.js` 是由 `worker/scripts/build.mjs` 根据 Worker 外壳和根目录 `src/` 打包生成的文件，不要手工编辑。在根目录执行 `npm --prefix worker run build` 会生成它、进行语法检查、运行 Worker 回归测试并检查文件大小；修改共享源码后重新构建。Worker 本地开发：`npm --prefix worker run dev`。目录分工、维护与回归检查见[开发指南](docs/DEVELOPMENT.md)。

## 免责声明摘要

译栈是独立开源、非官方的学习、研究与集成工具，与豆包、腾讯 Hy、OpenAI、Cloudflare 或 magpie 等第三方不存在官方隶属、授权背书关系；相关商标归各自权利人。兼容接口不替代上游 API 使用授权。请遵守适用规则、上游条款、访问权限与配额，勿滥用服务。第三方网页接口可能随时变化，无项目 SLA。待翻译正文会发送至上游；请保护 Cookie、匿名 token 与服务密钥，避免提交敏感文本或凭据。自建服务的数据处理、Cloudflare 等处理方与日志配置、费用、账号限流及运营由部署者负责。译文可能错漏，字幕对齐为近似处理；医疗、法律、财务等重要内容须人工复核。

软件按 MIT 许可“按现状”提供；担保与责任限制仅在适用法律允许范围内生效，不排除强制性权利。完整边界见[中文免责声明](DISCLAIMER.md) / [English disclaimer](DISCLAIMER.en.md)，不替代 [LICENSE](LICENSE) 或 [NOTICE](NOTICE)。报告安全问题时，请先以不含敏感信息的方式联系维护者，确认私密渠道后再提供脱敏复现材料，勿公开凭据或敏感文本。

## 致谢与许可

- 豆包翻译内核源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)；Worker 形态由本仓库实现。
- 协议与插件生态参考 [yetone/magpie](https://github.com/yetone/magpie)。
- Hy 实现参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)，署名见 [NOTICE](NOTICE)。

本项目以 [MIT 许可证](LICENSE) 发布。
