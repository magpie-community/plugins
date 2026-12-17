# magpie-freellmapi

> 插件仓库：<https://github.com/SLN178716/magpie-freellmapi>
>
> 接入的上游项目：[FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi)

把本地运行的 [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi) 桌面端，作为一个 Magpie 供应商接入，覆盖它提供的全部模型类型：

- 对话 / 推理 / 视觉模型
- 生图（含图片编辑）
- 视频生成
- TTS（text-to-speech）
- STT（audio transcription）
- System One 决策模型
- 翻译 / 摘要专用模型
- 联网搜索（Tavily、Exa、Firecrawl、Brave 等引擎池）
- embedding / rerank（通过 Magpie 工具调用，见下方说明）

## 为什么需要这个插件

FreeLLMAPI 的 `GET /v1/models` 只返回聊天模型，但它的本地 API 实际还提供
`/v1/images/generations`、`/v1/videos/generations`、`/v1/audio/speech`、
`/v1/audio/transcriptions`、`/v1/decisions`、`/v1/search`、`/v1/embeddings`、
`/v1/rerank` 等接口。Magpie 只靠 `/v1/models` 无法发现这些模型。

本插件会读取 FreeLLMAPI 桌面端的本地数据库 `freeapi.db`（`models`、`media_models`、
`embedding_models` 三张表），把聊天以外的模型也注册进 Magpie。数据库不可用时，
使用内置的媒体模型快照作为回退。

## 前置条件

1. 安装并启动 FreeLLMAPI 桌面端，保持本地 API 在 `http://127.0.0.1:31415` 监听。
2. 在 FreeLLMAPI 里至少配置一个可用的平台 Key（否则模型能列出，但调用会返回没有可用凭证）。

## 安装

在 Magpie 的「插件 › Discover」里搜索 `FreeLLMAPI` 或 `magpie-freellmapi` 即可安装
（本仓库带有 `magpie-plugin` 主题标签，Magpie 会自动收录到 Discover 的 GitHub 插件列表；
首次出现可能需要等 GitHub 搜索缓存刷新几分钟）。

也可以命令行安装：

```bash
magpie plugin add https://github.com/SLN178716/magpie-freellmapi
magpie plugin login freellmapi
```

安装后建议开启自动更新：

```bash
magpie plugin autoupdate magpie-freellmapi on
```

登录时填入 FreeLLMAPI 的 API Key（默认值见 FreeLLMAPI 桌面端的 API 设置页）。

也可以从本地目录安装（适合开发调试）：

```bash
magpie plugin add "D:\WorkSpace\Project\OLD\mini-g\magpie-freellmapi"
```

登录后重启/刷新 Magpie，FreeLLMAPI 的模型会按类型出现在模型选择器里。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FREELLMAPI_BASE_URL` | `http://127.0.0.1:31415/v1` | FreeLLMAPI 本地 API 地址 |
| `FREELLMAPI_API_KEY` | 空 | 没有走 `magpie plugin login` 时使用的 API Key |
| `FREELLMAPI_DB` | 自动探测 | 指定 `freeapi.db` 路径 |

数据库默认探测路径：

- Windows: `%APPDATA%\FreeLLMAPI\freeapi.db`
- macOS: `~/Library/Application Support/FreeLLMAPI/freeapi.db`
- Linux: `$XDG_DATA_HOME/FreeLLMAPI/freeapi.db` 或 `~/.local/share/FreeLLMAPI/freeapi.db`

## 模型 ID

为避免不同模态之间的 ID 冲突，插件使用合成 ID：

| 类型 | ID 形式 | 示例 | 实际调用的 FreeLLMAPI 模型 |
| --- | --- | --- | --- |
| chat | 原始 ID | `claude-sonnet-4` | `claude-sonnet-4` |
| 生图 | `image-*` | `image-auto`、`image-flux-2-flex` | `auto`、`flux-2-flex` |
| 视频 | `video-*` | `video-cogvideox-flash` | `cogvideox-flash` |
| TTS | `tts-*` | `tts-kokoro` | `kokoro` |
| STT | `transcribe-*` | `transcribe-whisper-large-v3` | `whisper-large-v3` |
| 决策 | `decision-*` | `decision-clef` | `clef` |
| 翻译 | `translate-*` | `translate-command-a-translate-08-2025` | `command-a-translate-08-2025` |
| 摘要 | `summarize-*` | `summarize-*` | 对应摘要模型 |
| embedding | `embedding-*` | `embedding-bge-m3` | `bge-m3` |
| rerank | `rerank-auto` | `rerank-auto` | 由 FreeLLMAPI 自动选择 |

翻译 / 摘要模型在 Magpie 的对话接口里会被拦截，转换为
`POST /v1/text/translate` 或 `POST /v1/text/summarize`，并把结果包装成 OpenAI
`chat.completion`（支持 `stream: true` 的 SSE）。

## 视频接口说明

Magpie 使用 OpenAI Videos API：

1. `POST /v1/videos`
2. `GET /v1/videos/{id}`
3. `GET /v1/videos/{id}/content`

FreeLLMAPI 的 `/v1/videos/generations` 是同步接口，直接返回 MP4 字节。插件会在内存和
`~/.cache/magpie/freellmapi-videos` 中缓存生成的视频，并模拟上述三个接口。
生成成功后视频立即可用；插件重启后内存缓存清空，但仍会尝试从磁盘缓存读取。

## embedding / rerank

Magpie 当前的插件 provider 不会把插件的 embedding / rerank 模型挂到
`/v1/embeddings` 或 `/v1/rerank`（这两个路由只读取内置目录/预设）。因此插件仍然会
注册这些模型以供展示，同时提供两个 Magpie 工具：

- `freellmapi_embed`：调用 `POST /v1/embeddings`
- `freellmapi_rerank`：调用 `POST /v1/rerank`

在 Magpie 的 Agent / 工具界面里启用这两个工具即可使用。

## 搜索

插件注册了 10 个搜索源：

- `freellmapi`：自动回退的聚合搜索
- `flm-tavily`、`flm-exa`、`flm-firecrawl`、`flm-linkup`、`flm-parallel`、
  `flm-serpsearch`、`flm-brave`、`flm-keenable`、`flm-outcrawl`

另外提供 `freellmapi_search` 工具，参数为 `query`、`count`、`engine`。

## 支持的图片尺寸

- `1024x1024` 这类 `宽x高`
- `1:1`、`3:4`、`4:3`、`16:9`、`9:16` 等比例
- 通过 `resolution` / `image_size` 指定 `1K`、`2K`、`4K`

插件会把比例/分辨率换算成 FreeLLMAPI 需要的 `宽x高`。

## 限制

- 模型清单依赖 FreeLLMAPI 桌面端数据库。数据库结构若未来变化，插件会退回到内置快照。
- `/v1/rerank` 没有模型清单，因此只暴露一个 `rerank-auto` 条目。
- `/v1/audio/translations` 未在 FreeLLMAPI 中实现；请使用 `/v1/audio/transcriptions`。
- 未配置平台 Key 时，模型仍能列出，但调用会失败并返回 FreeLLMAPI 的原始错误说明。
- 本地插件代码不会随 Magpie 账号同步到其他设备；每台设备都需要安装一次。

## 上游项目

本插件只负责把本地 FreeLLMAPI 接入 Magpie，不包含 FreeLLMAPI 本身：

- FreeLLMAPI: <https://github.com/tashfeenahmed/freellmapi>
- Magpie: <https://github.com/yetone/magpie>

## License

MIT
