<div align="center">

<img src="./assets/icon.svg" width="96" height="96" alt="magpie-translate">

# magpie-translate

**豆包网页版 + 腾讯混元 Hy 翻译，一套内核，两种形态。**

装进 [magpie](https://github.com/yetone/magpie) 即用，或部署成 Cloudflare Worker 上的 OpenAI 兼容端点。

[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-223%20passing-2EA44F?style=flat-square)](#开发与测试)
[![CI](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml/badge.svg)](https://github.com/LINKKDON/magpie-translate/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[English](README.en.md) · [简体中文](README.md) · [快速开始](#快速开始) · [供应商](#供应商) · [工作原理](#工作原理) · [常见问题](#常见问题) · [致谢](#致谢与许可)

</div>

---

## 这是什么

把两个**网页端内部翻译接口**包装成同一个 OpenAI 兼容的 `POST /v1/chat/completions`：

| 供应商 | provider | 模型 | 凭证 |
| --- | --- | --- | --- |
| **豆包** | `doubao-translation` | `doubao-ai-translation` 等三个 | 本人账号的 Cookie |
| **腾讯混元 Hy** | `txhy-translate` | `hy-translation` | 匿名 `deviceId`，**无需账号** |

同一份 `src/` 内核产出两种形态：仓库根目录是 **magpie 插件**（无需部署），`worker/` 是 **Cloudflare Worker**（一个公网端点）。协议解析、拆包回填、语言归一化、错误语义全部共用，只在鉴权与部署边界处分叉。

### 设计取舍

| 原则 | 含义 |
| --- | --- |
| 一套内核 | 两种形态共用协议层与拆包逻辑，行为差异有文档、有测试 |
| 零运行时依赖 | `src/` 只 import 相对路径模块与 `node:` 内置模块 |
| 不猜、不兜底 | 语言认不出就 400 并列出可用项，模型写错就 404，不静默替换 |
| 可解释的失败 | 每个错误都有稳定的 `code`，宿主能据此决定重试还是提示登录 |

> **不是通用 LLM 网关。** 只做纯文本翻译：提示词、术语表、工具调用、结构化输出一律不生效。也不是官方项目，与豆包、字节跳动、腾讯无隶属或授权关系。

---

## 特性

- **两个供应商，一个包** —— `default` 导出豆包，具名导出 `HyTranslatePlugin`；magpie 按函数引用分别注册，模型列表里是两条独立条目。
- **无需账号的翻译** —— Hy 匿名登录，`deviceId → userId + token`，令牌提前 60 秒自动续期。
- **字幕缝合** —— `subtitle-context` 模式把被切碎的 cue 按句末标点重新拼成整句再译，译完按原 cue 边界摊回去。
- **保真回填** —— 空行、`%%`、CRLF、首尾空白、单元顺序全部保留；并发完成顺序不影响结果位置。
- **一个协议，做到位** —— 只实现 OpenAI Chat Completions；magpie、Read Frog、Cherry Studio 与 Worker 都用它，请求与响应双向适配，流式与非流式一致。
- **两种部署** —— 插件零部署；Worker 一条 `wrangler deploy`，带 `API_KEY` 鉴权与 CORS。
- **可观测的错误** —— 统一错误信封、稳定 `code`、`X-Magpie-Sign-In` 登录态提示。

---

## 快速开始

### 插件形态

前置：magpie 已安装；豆包需要一个已登录 <https://www.doubao.com> 的账号，Hy 不需要。

**① 安装** — magpie → Settings → Plugins → 添加插件：

```text
github:LINKKDON/magpie-translate
```

想锁定版本就加 `#` + commit SHA 或 tag（`#` 后是 git ref，不是子目录）：

```text
github:LINKKDON/magpie-translate#v0.8.0
```

**② 登录** — 豆包选 **Import Doubao Cookie** 粘贴 `sessionid`；Hy 弹框直接回车。

**③ 选模型** — 在模型选择里挑 `doubao-ai-translation` 或 `hy-translation`，即可划词、整页或字幕翻译。

> 本地开发想即时生效：`git clone` 后用 `file://` 指向仓库根目录，例如 `file:///home/you/magpie-translate`。

### Worker 形态

```bash
cd worker
npm install
npx wrangler secret put API_KEY            # 客户端用的 Bearer token，自设
npx wrangler secret put DOUBAO_SESSION_ID  # 可选：只跑 Hy 时不用设
node scripts/build.mjs
npx wrangler deploy
```

部署后 `/v1/chat/completions` 按 `model` 分派，`/v1/models` 列出全部模型。变量、路由与限制见 [worker/README.md](./worker/README.md)。

---

## 工作原理

```text
宿主 / 客户端
   │  POST /v1/chat/completions   { model, messages, stream }
   ▼
协议适配  src/protocols.mjs
   │  取最后一条 user 消息 → 剥离“翻译成 X”指令 → 目标语言
   ▼
拆包  src/units.mjs
   │  按模式切单元 → 分批（≤50 条且 ≤10,000 字符，最多 4 批）
   ▼
上游分派
   ├─ 豆包  src/doubao.mjs        Cookie → 扩展协议请求 → SSE 累积
   └─ Hy    src/hy/plugin.mjs     匿名 token → 逐单元并发 → SSE 累积
   ▼
回填 src/units.mjs  →  渲染 src/protocols.mjs  →  宿主
```

三个关键约束：

1. **只翻纯文本** —— `tools`、`response_format`、`n>1` 等字段直接 400，不做“尽力而为”。
2. **只翻最后一条 user 消息** —— 历史消息只用来推断目标语言。
3. **流式是协议兼容的假流式** —— 上游返回完整译文后一次性下发，`usage` 恒为 0。

---

## 供应商

同一个包导出两个插件函数，magpie 按函数引用分别注册：

| provider | 模型 | 凭证 | 说明 |
| --- | --- | --- | --- |
| `doubao-translation` | `doubao-ai-translation` 等三个 | 豆包 Cookie | 质量最好，支持字幕缝合与全套参数 |
| `txhy-translate` | `hy-translation` | 匿名 `deviceId` | 混元翻译，**无需账号**，单段上限 10,000 字符 |

两个 provider 是独立条目，注册与运行时状态各自独立；但它们同在一个模块，共享**同一个失败域**——任何一方在注册期抛错，整个包都会被记为加载失败。所以两边都不在构造期抛错，非法配置一律推迟到请求期报错。

若同时装了 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)，两个 provider id 相同：magpie 的 `prefer` 机制决定哪个生效，GUI 会让你二选一。

### 模型

| 模型 | 供应商 | 说明 |
| --- | --- | --- |
| `doubao-ai-translation` | 豆包 | 默认，豆包 AI 翻译，质量最好 |
| `volcengine-translate` | 豆包 | 火山引擎机翻 |
| `microsoft-translator` | 豆包 | 微软翻译 |
| `hy-translation` | 腾讯 Hy | 匿名混元翻译，单段上限 10,000 字符 |

- 豆包三个 id 大小写不敏感，旧 id `doubao-ai`、旧写法 `Doubao-AI-Translation` 仍可用。
- Hy 接受带供应商前缀的写法（`txhy-translate/hy-translation`），旧 id `hy` 仍可用，避免宿主缓存旧模型列表时 404。
- 写错返回 `404 model_not_found` 并列出可用项；响应里的 `model` 原样回显请求 id，宿主不会误判“换了模型”。

---

## 登录

### 豆包

登录方式为 **Import Doubao Cookie**，不弹浏览器、不要 API Key。

1. 浏览器登录 <https://www.doubao.com>，`F12` → Application → Cookies → `https://www.doubao.com`；
2. 复制 `sessionid` 那一行**后面的值**（不带 `sessionid=`；也接受整条 Cookie header 或浏览器导出的 Cookie JSON）；
3. magpie → Settings → Plugins → 豆包翻译 → 登录 → 粘贴。

只需 `sessionid`（或 `sessionid_ss`），其余 Cookie 可选。插件会去空白、按需补 `sessionid=`，调用账号信息接口校验会话并**自动读取账号名**。Cookie 只由 magpie 宿主保管，插件经 `getAuth()` 读取，绝不写进 `Authorization` 头；过期时响应带 `X-Magpie-Sign-In: expired`。

### 腾讯 Hy

点登录后弹出的输入框**直接回车**即可。插件向 `login/anon` 申请匿名身份（`deviceId → userId + token`），令牌提前 60 秒失效并自动重登；不需要手机号、邮箱或任何账号。插件按实例缓存身份，401/403 时重登一次。

---

## 字幕翻译

字幕的每一行（cue）是**显示**单位，不是语言单位。一个句子常被切成几条 cue：

```text
I told him that
%%
we should leave before
%%
the storm hits.
```

逐条送上游时每段都会丢掉主语或宾语，回来就是「我告诉他」/「我们应该在」/「暴风雨来袭时。」这种接不上的碎片——这是上游接口本身的限制：它只接受待译文本数组，没有上下文或提示词通道。

插件用请求头 `x-doubao-context-mode` 选择切分方式：

| 模式 | 行为 |
| --- | --- |
| `default`（默认） | 每个非空行单独一条，适合网页整页 / 划词 |
| `subtitle` | 只有**独立一行的** `%%` 是边界，cue 内部换行原样保留，逐 cue 翻译 |
| `subtitle-context` | 在上面的基础上，把被切碎的句子按句末标点**重新缝合**，整句送上游，再把译文按原 cue 边界摊回去 |

缝合有两点取舍：

- 译文必须能按 cue 数摊回：先按换行对齐，对不上就按源 cue 长度比例切分，切口尽量落在空白处，个别 cue 的断句可能与原文略有出入。
- `maxChars`（默认 800）会在累计字符数达到上限时强制断句，避免没有句号的长 cue 把整篇吞成一句。

最好的效果仍是**让一个 cue 就是一个完整句子**——那样缝合层无事可做，天然对齐。

> Hy 供应商没有缝合层：上游一次只收一段文本，插件按单元并发（默认 4）逐段翻译，`%%` 只作为本地分隔符。

---

## 插件选项

magpie → Plugins 页 → 已安装插件那一行的 Options JSON 编辑器。

### 豆包

```json
{
  "targetLang": "zh",
  "scene": 2,
  "maxConcurrency": 4,
  "requestTimeoutMs": 45000,
  "totalTimeoutMs": 180000,
  "authTimeoutMs": 10000,
  "maxRetries": 1
}
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `targetLang` | `"zh"` | 识别不到目标语言时的兜底 |
| `scene` | `2` | 上游 `scene`（1–6） |
| `maxConcurrency` | `4` | 并发上限，取值 1–4；上限由「最多 4 批」决定，填更大也会回落到 4 |
| `requestTimeoutMs` | `45000` | 单批上游超时 |
| `totalTimeoutMs` | `180000` | 整个请求超时 |
| `authTimeoutMs` | `10000` | 登录校验超时 |
| `maxRetries` | `1` | 5xx / 网络异常重试次数 |

### 腾讯 Hy

两个供应商共用一个包级选项对象（magpie 只把布尔开关按供应商隔离），所以 Hy 的数值选项带 `hy` 前缀，互不干扰：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `hyMaxConcurrency` | `4` | Hy 单元级并发，取值 1–16；上游无批量接口，并发是唯一的提速杠杆 |
| `hyRequestTimeoutMs` | `60000` | Hy 单段上游超时 |
| `hyTotalTimeoutMs` | `300000` | Hy 整个请求超时 |
| `hyTargetLang` | `"zh"` | Hy 兜底语言；也可直接写 `targetLang`，两家默认值相同 |

未写 `hy*` 键时 Hy 用自己的默认值（并发同为 4），不继承豆包的其他数值。网络异常或上游 5xx 自动重试一次；401/403 换新匿名身份重试一次；429 与 400 不重试。

---

## Worker 形态

`worker/` 是一个独立的 Cloudflare Worker 包：

- `/v1/chat/completions` 按 `model` 分派：`hy-translation` 走 Hy，其余三个走豆包；
- `/v1/models` 一次列出四个模型；
- 鉴权统一用自设的 `API_KEY`（`Authorization: Bearer`）；
- 豆包另需 `DOUBAO_SESSION_ID` 环境变量；Hy 同样匿名登录，按 isolate 复用身份。

| 项 | Worker | 插件 |
| --- | --- | --- |
| HTTP 请求体 | 256 KiB | 2 MiB |
| 一次请求正文 | 40,000 字符（Hy）/ 20,000 字符（豆包） | 20,000 字符（豆包）/ 40,000 字符（Hy） |
| 单个翻译单元 | 10,000 字符 | 10,000 字符 |
| 并发 | 4 | 4（可配） |
| 重试 | 1 次 | 1 次（可配） |

`worker/worker.js` 由 `src/` 打包生成，**不要手改**；改完源码要重新 `node scripts/build.mjs`。部署与变量说明见 [worker/README.md](./worker/README.md)。

---

## 限制

| 项 | 上限 |
| --- | --- |
| HTTP 请求体 | 2 MiB |
| 一次请求正文总量 | 20,000 字符 |
| 单个翻译单元 | 10,000 字符 |
| 一次请求翻译单元数 | 200 |
| 每批 | 50 条且 ≤ 10,000 字符 |

超限返回 `413 request_too_large`。

Hy 按上游限制执行：单个翻译单元 ≤ 10,000 字符，超过直接 413（上游不会替你切分，硬切可能切断句子），建议按段落拆分；一次请求最多 40,000 字符、4 批。

---

## 错误码

| 状态 | `code` | 含义 |
| --- | --- | --- |
| 400 | `invalid_request` | 请求不合法（未知路径、JSON 错、header 非法） |
| 400 | `unsupported_input` | 输入不是纯文本 |
| 400 | `empty_translation_input` | 待翻译正文为空 |
| 400 | `unsupported_feature` | 用了不支持的字段（tools / reasoning / n>1 / response_format） |
| 400 | `unsupported_target_language` | 语言码不认识 |
| 401 | `cookie_missing` | 还没登录（带 `X-Magpie-Sign-In: expired`） |
| 401 | `cookie_invalid` | Cookie 格式不对（缺 `sessionid` / `sessionid_ss`） |
| 401 | `upstream_auth_error` | 豆包登录已过期 |
| 404 | `model_not_found` | 模型名不在可选范围 |
| 413 | `request_too_large` | 超过限制 |
| 429 | `upstream_rate_limit` | 豆包限流，透传 `Retry-After` |
| 429 | `upstream_quota_exceeded` | 账号或匿名会话触发豆包风控配额 |
| 499 | `request_cancelled` | 客户端断开（`error.type` 同样是 `request_cancelled`） |
| 502 | `upstream_http_error` / `upstream_network_error` / `upstream_incomplete_result` / `upstream_stream_error` | 上游异常 |
| 503 | `configuration_error` | 插件配置错误 |
| 504 | `upstream_timeout` | 上游超时 |

<details>
<summary><b>腾讯 Hy 另有一套（两种形态一致）</b></summary>

| 状态 | `code` | 含义 |
| --- | --- | --- |
| 400 | `target_lang` | 目标语言未指定或不在 Hy 的 38 个码里（消息里列出全部可用码） |
| 400 | `upstream_rejected` | Hy 判定请求不合法 |
| 400 | `content_filtered` | Hy 拒绝翻译该内容 |
| 401 | `sign_in_expired` | 匿名令牌失效且重登后仍被拒（带 `X-Magpie-Sign-In: expired`） |
| 502 | `sign_in_failed` | 匿名登录失败（网络或上游 5xx） |
| 502 | `empty_translation` | 上游返回空译文 |
| 502 | `upstream_error` | 流里出现错误帧 |
| 502 | `upstream_bad_response` | 响应无法解析 |
| 429 | `upstream_rate_limited` | Hy 限流 |
| 504 | `upstream_timeout` | Hy 上游超时 |

</details>

---

## 伪装与稳定性

豆包这套接口是其**官方浏览器扩展**（v1.38.0）使用的内部翻译接口，并非公开 API。为降低被风控拦截的概率，插件在传输层对齐了扩展客户端：

- 每个上游请求都带扩展的固定查询参数（`aid=586864`、`device_platform=web`、`version=1.38.0`、`version_code=20800`、`tea_uuid`、`web_tab_id` 等，其中 `tea_uuid` / `web_tab_id` **每个请求重新生成**）和一套浏览器请求头（Chrome UA、`Origin`、`Referer: https://www.doubao.com/`、`Accept: text/event-stream`、`sec-fetch-*`、`agw-js-conv: str`），不会以 `User-Agent: node` 裸发。
- 上游按 `maxConcurrency`（默认 `4`）并发以保吞吐；频率过高时请自行调低。

Hy 侧固定 `x-source: pc_plugin` 与桌面浏览器 UA，身份是匿名 `deviceId`。

频率过高、账号异常或出口 IP 被标记时仍可能被要求人工验证，请控制使用频率。

---

## 已知限制

- 只翻纯文本；自定义提示词、术语表、多轮对话、工具调用、结构化输出均不生效。
- 不支持图片 / 音频输入。
- 只翻最后一条 user 消息，历史消息仅用于推断目标语言。
- 流式为协议兼容的假流式（等完整译文后一次性下发）。
- `usage` 恒为 0（翻译接口不返回 token 用量）。
- 两种形态的请求体上限与字段校验宽度不同，差异表见 [Worker 形态](#worker-形态)。

---

## 项目结构

```text
magpie-translate/
├── src/                     # 共享内核（插件与 Worker 共用）
│   ├── index.mjs            # 豆包供应商：config / auth / provider hook
│   ├── doubao.mjs           # 豆包上游：扩展协议、三引擎、Cookie、重试
│   ├── protocols.mjs        # OpenAI Chat Completions 适配
│   ├── units.mjs            # 拆包、回填、缝合、分批
│   ├── lang.mjs             # 语言归一化、指令解析
│   ├── errors.mjs           # 错误类型与状态码
│   ├── limits.mjs           # 全部数值上限与模型表的唯一事实源
│   ├── plugin-kit.mjs       # 两供应商共用的插件骨架
│   └── hy/                  # 腾讯 Hy 供应商
│       ├── plugin.mjs       # config / auth / provider hook
│       ├── upstream.mjs     # 匿名登录、SSE、单段翻译
│       └── langs.mjs        # 语言标签 → Hy 38 码
├── worker/                  # Cloudflare Worker（独立包）
│   ├── src/worker-entry.mjs # 鉴权、分派、CORS、/v1/models
│   ├── worker.js            # esbuild 产物，勿手改
│   ├── scripts/             # 构建与体积检查
│   └── test-hardening.mjs   # Worker 端回归
├── test/                    # 插件测试（node:test）
├── docs/ANALYSIS.md         # 评审：优化项 / 可简化点 / 可维护性
├── CONTRACT.md              # 模块接口契约
└── NOTICE                   # 第三方署名
```

| 模块 | 职责 |
| --- | --- |
| `src/index.mjs` | 插件入口：豆包 config / auth / provider hook 与请求分发 |
| `src/lang.mjs` | 语言归一化、指令解析、目标语言兜底 |
| `src/units.mjs` | `%%` 拆包与回填、三上下文模式、句子缝合、分批 |
| `src/doubao.mjs` | 豆包上游请求（扩展协议伪装）、三引擎、Cookie 校验、账号信息、重试与错误语义 |
| `src/hy/upstream.mjs` | Hy 匿名登录、SSE 解析、单段翻译与错误映射 |
| `src/hy/langs.mjs` | 插件语言标签 → Hy 38 个上游代码 |
| `src/hy/plugin.mjs` | Hy 供应商：config / auth / provider hook |
| `src/protocols.mjs` | OpenAI Chat Completions 单协议适配与渲染 |
| `src/limits.mjs` | 请求体、字符、单元、批次、并发等数值上限的唯一事实源 |
| `src/plugin-kit.mjs` | 两个供应商共用的选项解析、loader 闸门、失败响应、客户端缓存 |
| `src/errors.mjs` | 统一错误类型与状态码映射 |
| `worker/src/worker-entry.mjs` | Worker 外壳：鉴权、按 model 分派、CORS、`/v1/models` |

---

## 开发与测试

```bash
# 语法检查（--check 一次只收一个文件，需覆盖 src/hy/）
find src -name '*.mjs' -print0 | xargs -0 -n1 node --check

# 插件测试（必须用 glob，node 24 下传目录会 MODULE_NOT_FOUND）
node --test test/*.test.mjs

# Worker：构建、回归、体积
cd worker && node scripts/build.mjs && node test-hardening.mjs && node check-size.mjs
```

- 零运行时依赖：`src/` 只 import `./xxx.mjs` 与 `node:` 内置模块。
- 180 语言扫掠测试使用仓库内 `test/fixtures/rf_langs.json`，离线运行。这 180 条是陪读蛙发来的**语言标签**（`englishName` / ISO 码），去重后落在 `KNOWN_LANGS` 的 178 个代码上（如 `zh-TW` 与 `zh-Hant` 同码），所以「180/180」指标签全覆盖，不是 180 个独立语言代码。
- CI（`.github/workflows/ci.yml`）在每次 push / PR 上跑插件测试，并校验 `worker.js` 与 `src/` 同步。
- 模块接口见 [CONTRACT.md](./CONTRACT.md)。

---

## 常见问题

<details>
<summary><b>为什么 Hy 不用登录？</b></summary>

上游提供匿名登录接口，插件用随机 `deviceId` 换取短期 `token`，令牌过期自动续期。它仍然是匿名会话，额度与频率由上游控制。

</details>

<details>
<summary><b>为什么 <code>hy-translation</code> 有时会 404？</b></summary>

宿主缓存了旧的模型列表（改名前的 `hy`）。插件已兼容旧 id；如仍报错，在供应商设置里「重新获取模型」即可。

</details>

<details>
<summary><b>能翻译整本书吗？</b></summary>

不能。单次请求正文上限 20,000 字符（豆包）/ 40,000 字符（Hy），最多 200 个单元；长文本请分批，并注意上游频率限制。

</details>

<details>
<summary><b>流式是真的逐字吗？</b></summary>

不是。上游返回完整译文后，插件按协议格式一次性下发，客户端看到的是标准 SSE 结构。

</details>

<details>
<summary><b>两种形态可以同时用吗？</b></summary>

可以，它们互不依赖。插件读 magpie 的 `getAuth()`，Worker 读自己的环境变量。

</details>

---

## 致谢与许可

本项目站在前人的肩上：

- **豆包翻译内核**源自 [mu-zi-lee/magpie-doubao-translate](https://github.com/mu-zi-lee/magpie-doubao-translate)，本仓库在其基础上重构、扩充并维护；
- **协议适配与插件契约**参考 [yetone/magpie](https://github.com/yetone/magpie)；
- **Hy 实现**参考 [cdredfox/magpie-hy-translate](https://github.com/cdredfox/magpie-hy-translate)（MIT），署名见 [NOTICE](./NOTICE)。

本项目以 [MIT](./LICENSE) 发布。

---

## 免责声明

- 第三方**非官方**项目，与豆包、字节跳动、腾讯及其关联公司无隶属或授权关系。
- 仅供个人学习、研究与自用；不得用于违反平台服务条款或法律法规的用途。
- 登录依赖你本人账号的 Cookie（`sessionid` 属敏感凭证），请勿公开、提交或分享；账号风险自负。
- **账号授权 ≠ 接口授权**：能登录网页版，不代表获准批量调用翻译接口；商业或对外服务请自行完成合规评估。
- 按 MIT 协议「现状」提供，不对可用性、准确性或任何直接、间接损失担保。

<div align="center">
<sub>只用本人账号，别把 Cookie 交给任何人</sub>
</div>
