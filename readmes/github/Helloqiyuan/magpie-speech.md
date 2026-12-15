# magpie-speech

把 Magpie 网关已有的两个语音能力暴露成 MCP 工具，供 ZCode 等 agent 调用：

- `speech_to_text`：语音转文字，调用 `POST /v1/audio/transcriptions`
- `text_to_speech`：文字转语音，调用 `POST /v1/audio/speech`

不需要修改 Magpie 源码或替换 `magpie.exe`。Magpie 会自动把插件的工具注册成 Library 里的 HTTP MCP 服务器（`http://127.0.0.1:3425/mcp/magpie/tools/magpie-speech`），也可以从 `magpie tools` 看到。

## 背景

Magpie 网关本身已经以 OpenAI 兼容格式提供语音接口：

- `POST /v1/audio/transcriptions`：语音转文字
- `POST /v1/audio/speech`：文字转语音

但有些 agent 不支持、或无法直接调用 OpenAI 等通用格式的 TTS / 语音文字互转接口，只能通过 MCP 工具获得外部能力。因此本插件把这两个接口封装成 MCP 工具 `speech_to_text` 和 `text_to_speech`：agent 只要支持 MCP，就能通过工具调用使用 Magpie 里已配置的语音模型，而不需要自己实现或对接各家的音频 API。插件不改变 Magpie 原有的网关接口，只是为它增加一层 MCP 入口。

## 安装

从 GitHub 安装：

```sh
magpie plugin add github:Helloqiyuan/magpie-speech
```

仓库带有 `magpie-plugin` topic，也可以等 Magpie 刷新后在 Plugins → Discover → Unofficial 里找到 **Magpie Speech** 并安装。

安装后在 Library 里把 `magpie-speech` 分配给需要的 agent（或打开 MCP router）：

```sh
magpie library mcp agents magpie-speech zcode
```

`magpie plugin` 应显示 `tools magpie-speech_speech_to_text, magpie-speech_text_to_speech`；`library.json` 会新增名为 `magpie-speech` 的 HTTP 服务器。

### 从本地副本开发

```sh
git clone https://github.com/Helloqiyuan/magpie-speech.git
magpie plugin add ./magpie-speech
```

更新已安装的版本：

```sh
magpie plugin update magpie-speech
```

卸载：

```sh
magpie library mcp agents magpie-speech none
magpie plugin rm magpie-speech
```

## 模型

两个工具都复用 Magpie 里配置的模型：

- 语音转文字：`GET /v1/models?kind=transcription` 返回的模型（如 Whisper、`gpt-4o-transcribe` 等）
- 文字转语音：`GET /v1/models?kind=speech` 返回的模型（如 `tts-1`、`gpt-4o-mini-tts` 等）

调用时省略 `model`，插件会自动选第一个可用模型；也可以显式传 `model: "provider/model"`。没有任何可用模型时会返回可读的错误提示。

## 工具参数

### `speech_to_text`

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `audio` | 是 | 音频来源：本机绝对路径（mp3/wav/m4a/webm/ogg/flac/aac/opus）、`http(s)://` URL 或 `data:audio/...;base64,...`；传了 `workspace` 时相对路径按该目录解析；上限 25 MB |
| `workspace` | 否 | 调用方当前工作区的绝对路径（如 `D:\path\to\workspace`）；传了之后 `audio` 可传相对该目录的路径 |
| `model` | 否 | `provider/model`，省略时自动选第一个语音转文字模型 |
| `language` | 否 | ISO-639-1 语言代码，如 `zh`、`en` |
| `prompt` | 否 | 引导转写的文本（人名、术语、标点） |
| `response_format` | 否 | `json`（默认，返回其中的 `text`）、`text`、`srt`、`vtt` |
| `temperature` | 否 | 0–1 |

返回转写后的文本。Magpie 插件 API 拿不到调用方的工作目录，所以相对路径需要调用方通过 `workspace` 传入工作区目录。

### `text_to_speech`

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `input` | 是 | 要朗读的文本 |
| `workspace` | 否 | 调用方当前工作区的绝对路径（如 `D:\path\to\workspace`）；传了之后，未传 `path` 时音频保存到 `<workspace>\generated-audio\` |
| `model` | 否 | `provider/model`，省略时自动选第一个文字转语音模型 |
| `voice` | 否 | 声音名，默认 `alloy` |
| `response_format` | 否 | `mp3`（默认）、`opus`、`aac`、`flac`、`wav`、`pcm` |
| `speed` | 否 | 0.25–4 |
| `instructions` | 否 | 朗读风格、语气、口音 |
| `path` | 否 | 保存位置：绝对文件路径或文件夹；相对路径相对于输出目录（有 `workspace` 时为 `<workspace>\generated-audio\`，否则为 `~/Downloads/magpie-speech/`）；省略时保存到该输出目录 |

音频会保存为文件并返回绝对路径，同名文件已存在时自动加 `-1`、`-2`，不会覆盖。若 vendor 返回的格式与请求的 `response_format` 不同（例如服务端返回 `audio/wav`），文件名和返回信息会按实际格式（如 `.wav`、`Format: wav (asked mp3)`）标注。

调用示例（把当前工作区一起传进去）：

```json
{"input": "你好，这是测试。", "workspace": "D:\\path\\to\\workspace"}
```

这样音频会保存到 `D:\path\to\workspace\generated-audio\`；ZCode 等 agent 调用时应把自己的当前工作区路径作为 `workspace` 传入。

## 限制

- Magpie 的插件工具结果只能是文本，所以 `text_to_speech` 采用「落盘 + 返回路径」，而不是把 base64 音频塞进回复。
- 插件通过环境变量 `MAGPIE_ADDR` 访问本机网关（默认 `127.0.0.1:3425`），走回环地址不需要 key。
- Magpie 插件 API 不提供调用方 agent 的工作目录，因此插件不会自动知道当前工作区：请调用方把工作区绝对路径通过 `workspace` 参数传入（或 `path` 直接给出绝对路径）。
- 实际转写/朗读需要 Magpie 里已经配置并暴露了对应的 speech-to-text / text-to-speech 模型。

## 测试

```sh
node test.mjs
# 或使用任意 Bun 运行时
bun test.mjs
```

`test.mjs` 启动本地 mock 网关，覆盖 multipart 转写、文本/SRT 响应、TTS 原始音频与 JSON base64、文件保存与不覆盖、实际格式识别、`workspace` 参数、模型发现和错误处理。

## License

[MIT](./LICENSE)
