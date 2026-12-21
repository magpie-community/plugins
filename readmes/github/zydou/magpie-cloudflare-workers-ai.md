# magpie-cloudflare-workers-ai

[![License: MIT](https://img.shields.io/badge/License-MIT-FBBC05.svg)](https://opensource.org/licenses/MIT)

一个 [magpie](https://usemagpie.ai) provider 插件，把 **Cloudflare Workers AI** 的 `@cf/openai/whisper-large-v3-turbo` 接成语音转写 provider：magpie 的 `/v1/audio/transcriptions`（转写）和 `/v1/audio/translations`（翻成英文）由它回答。在 magpie 的 Providers 页显示为 **Cloudflare Workers AI · Whisper**；Provider id：`cloudflare-whisper`，模型名：`cloudflare-whisper/@cf/openai/whisper-large-v3-turbo`。

> 与 Cloudflare 无隶属关系，也未获其背书。

## 需要准备什么

| 项目                  | 去哪里找 |
| --------------------- | -------- |
| Cloudflare Account ID | 32 位十六进制，控制台 **Account home** 右侧栏 |
| Cloudflare API token  | Workers AI 页面 → **Use REST API** → **Create a Workers AI API Token**（默认 Workers AI Read + Edit）；或在 avatar → **My Profile** → API Tokens 里自建一个带 Workers AI 权限的令牌 |
| magpie                | 支持插件 provider 与 `/v1/audio/transcriptions` 的版本 |

Workers AI 对该模型按 **$0.000513 / 音频分钟**计费，与其他 Workers AI 模型共享每天 **10,000 Neurons** 的免费额度（UTC 00:00 重置）。

## 安装

```sh
magpie plugin add github:zydou/magpie-cloudflare-workers-ai   # 从 GitHub 仓库
magpie plugin add /path/to/folder                               # 本地副本
```

然后登录：

```sh
magpie plugin login cloudflare-whisper
```

| 提示               | 填什么 |
| ------------------ | ------ |
| API Token          | 上面表格里的 Cloudflare API token |
| Account ID（可选） | 32 位十六进制；留空则用插件的 `accountId` 选项 |

- 每次登录是一个 Cloudflare 账号；再登录一次可以添加第二个（比如另一个 Account ID），magpie 会在账号间自动故障转移。
- 用同一个 Account ID 再登录会替换该账号，例如轮换 token。登录信息只存放在 magpie 的账号存储里，不写其他文件。
- Cloudflare 拒绝 token 时，magpie 会标记账号并要求重新登录。

## 常用命令

```sh
magpie providers                                    # provider 是否已登录
magpie plugin login cloudflare-whisper              # 加账号 / 轮换 token
magpie plugin logout cloudflare-whisper             # 移除登录
```

## 在 magpie 里使用

选一次模型：**Settings › Models › Speech → Speech to text** 选 `cloudflare-whisper/@cf/openai/whisper-large-v3-turbo`。之后聊天输入框的听写、Artifacts 听写，以及任何调用 `/v1/audio/transcriptions` 的客户端都会用它。

也可以直接调网关：

```sh
curl http://127.0.0.1:3425/v1/audio/transcriptions \
  -F file=@audio.wav \
  -F model=cloudflare-whisper/@cf/openai/whisper-large-v3-turbo \
  -F response_format=verbose_json \
  -F language=zh
```

```json
{
  "task": "transcribe",
  "language": "zh",
  "duration": 11,
  "text": "…",
  "segments": [{ "id": 0, "start": 0, "end": 10.34, "text": "…", "words": [{ "word": "…", "start": 0, "end": 0.52 }] }],
  "usage": { "type": "duration", "seconds": 11 }
}
```

`/v1/audio/translations` 用同样的表单，`task` 为 `"translate"`，答案是把音频翻成英文的文本。不写 `model` 时按 Settings › Models › Speech 里选的模型走。

`response_format` 支持 OpenAI 的那五种：

| `response_format` | 答案 |
| ----------------- | ---- |
| `json`（默认）    | `{"text": …}`，并带 `duration` 与 `usage`，供 magpie 按秒计价 |
| `text`            | 纯文本 |
| `vtt`             | Workers AI 自带的 `vtt`；没有时由 `segments` 生成 |
| `srt`             | 由带时间轴的 `segments` 生成 |
| `verbose_json`    | `task`、`language`、`duration`、`text`、`segments`（含 `words`）与 `usage` |

## 它怎么工作

magpie 交给插件的 `/v1/audio/transcriptions` 请求是 OpenAI 的 multipart 表单（`file`、`model`、`language`、`prompt`、`response_format`…）。而 Cloudflare Workers AI 的 OpenAI 兼容端点**没有音频接口**（只有 `/v1/chat/completions`、`/v1/embeddings` 和 gpt-oss 的 `/v1/responses`），whisper 只能走 Workers AI 自己的 run 端点。插件就做这一层翻译：

- 插件里只列一个模型 `@cf/openai/whisper-large-v3-turbo`，声明为「只收音频、不产出可聊天内容」——magpie 因此把它放在 **Settings › Models › Speech**，不会混进任何聊天模型列表，也不会出现在 agent 的模型菜单里；
- 转写请求被改写成 `POST https://api.cloudflare.com/client/v4/accounts/<id>/ai/run/@cf/openai/whisper-large-v3-turbo`，body 为 `{"audio": "<base64>", "task": "transcribe", "language"?, "initial_prompt"?}`——该模型输入 schema 接受的形式（`audio` 为 base64 字符串）；
- Workers AI 的答案（`text`、`transcription_info`、`segments`、`words`、`vtt`）按客户端的 `response_format` 还原成 OpenAI 的形状；
- 供应商的错误按 OpenAI 的错误形状返回、HTTP 状态保留（账号无权使用模型的 403、模型名不对的 400 等）；每日免费额度用尽（错误码 `3036`）的 429 会补上指向当日 00:00 UTC 的 `Retry-After`，否则 magpie 会每 15 分钟无谓重试到午夜。

**和社区 Workers AI 插件的关系**：两者互不冲突，可以同时安装、共用同一个 Cloudflare API token。社区的 `@magpie-community/opencode-cloudflare-workers-ai-auth` 用 provider id `cloudflare-workers-ai` 服务聊天模型（`@cf/qwen/qwen3.8-27b` 等）；本插件用 `cloudflare-whisper` 只服务 whisper 这一个转写模型。

## Options

```sh
magpie plugin options cloudflare-whisper '{"accountId": "…"}'
```

| 选项        | 默认 | 说明 |
| ----------- | ---- | ---- |
| `accountId` | —    | 登录时 Account ID 留空时使用的默认值 |

## 排错

| 你看到                                                          | 含义与处理 |
| --------------------------------------------------------------- | ---------- |
| `needs a 32-character hex Account ID`                           | 登录时填 Account ID，或在 Options 里设 `accountId` |
| `403 … not allowed to access @cf/openai/whisper-large-v3-turbo` | 该 Cloudflare 账号没有开通这个模型；到控制台的 Workers AI 页面确认 |
| `401` / `Authentication error`                                  | token 不对或缺 Workers AI 权限：检查后重新登录 |
| `429`，`Retry-After` 指向 UTC 午夜                              | 当天免费 Neurons 已用完，UTC 00:00 重置 |
| 网关里找不到模型                                                | 确认插件已登录；`/v1/models?kind=transcription` 应列出 `cloudflare-whisper/@cf/openai/whisper-large-v3-turbo` |
| `Model … absent from the current catalog`                       | 不是本插件的错误：这个提示来自社区的聊天插件（models.dev 目录） |

## 开发

```sh
bun test            # 16 个测试，全部假网络，不需要 token
```

真实 API 的验证是手动的：用插件自身的 `config` → `auth.loader` → `fetch` 走一遍 `/audio/transcriptions`（设置 `CLOUDFLARE_ACCOUNT_ID` 与 `CLOUDFLARE_API_TOKEN`，配一个短语音 wav），不提交任何 token。

## 插件契约要点

- 单个 async 插件函数；`config`、`auth.methods`（一个 `api` 方法，`password` 与 `text` 两个提示）、`auth.loader`。`loader(getAuth)` 读契约账号形态（`auth.key`、`auth.metadata.accountId`）。
- `authorize` 返回 `{ type: "success", key, metadata }` 或 `{ type: "failed", error }`。
- 模型的 `capabilities.output` 全为 false：magpie 据此把它判为 transcription（id 里有 `whisper`），只走音频路由（`internal/provider/plugins.go` `PluginServing`）。
- `loader` 返回的 `fetch` 承接该账号的所有请求；URL 是 loader 的 `baseURL` + 路由路径，可能还带着 `${CLOUDFLARE_ACCOUNT_ID}` 模板——插件一律用登录账号的有效 base 重建 run 地址，不信任 URL 里的 account 段。
- 零运行时依赖，ESM，Bun >= 1.4。

## 版本 / 许可

|             |     |
| ----------- | --- |
| **Version** | 0.1.0 |
| **License** | [MIT](LICENSE) — Copyright (c) 2026 zydou |
| **Runtime** | Bun >= 1.4, ESM only |
| **Author**  | [@zydou](https://github.com/zydou) |

登录与模板 URL 的形态参考了 MIT 许可的
[@magpie-community/opencode-cloudflare-workers-ai-auth](https://github.com/magpie-community/plugins/tree/main/packages/cloudflare-workers-ai)
（Copyright (c) 2026 Guislabert）。

MIT © [zydou](https://github.com/zydou)
