# Fish Audio for Magpie

![Fish Audio](assets/icon.png)

用自己的 Fish Audio API Key 在 Magpie 中朗读文本。插件沿用 Magpie 社区 ElevenLabs 插件的 Provider 接口，通过网关的 `POST /v1/audio/speech` 调用 Fish Audio，并流式返回音频。

## 安装

```sh
magpie plugin add github:ULTIMATE215/magpie-fishaudio
magpie plugin login fishaudio
```

从 Fish Audio 创建 API Key 并粘贴到 Magpie 的登录提示。Scoped Key 需要 `tts:write`。如果要按名称查找工作区音色，再添加 `models:read`。[Fish Audio API Keys](https://fish.audio/app/api-keys/)

在 Magpie 的 **设置 → 模型 → 语音 → 文本转语音** 选择 Fish Audio 模型，即可用于 Magpie 自带的朗读功能。可以先选 **Fish Audio S3 Pro Free**。它适用 Fish Audio 的免费额度和频率限制。[Fish Audio 模型说明](https://docs.fish.audio/developer-guide/models-pricing/models-overview.md)

## 选择和试听音色

已有插件可在 **插件 → 已安装** 更新 Fish Audio。打开 **提供商 → Fish Audio → 音色**，选择公开音色并点击 **试听**。插件从 Fish Audio 加载中英文公开样本，播放这些样本无需发起语音合成。选择 **输入音色 Model ID** 后，填写 32 位 ID 也可直接试听。插件会通过已登录的 Fish Audio 账户读取该音色的样本，无可用样本时使用 S3 Pro Free 合成一段简短语音，适用账户的 API 额度和频率限制。试听后可点击 **保存音色** 设为默认音色。[Fish Audio 音色库](https://fish.audio/)

点击 **保存音色** 后，Magpie 朗读和使用默认音色的网关请求会采用所选音色。恢复厂商的音色时，选择 **Fish Audio 默认音色** 再保存。

## 网关调用

### 聊天兼容接口

`GET /v1/models` 会列出 `fishaudio/s3-pro-free` 等 7 个聊天兼容模型。使用 OpenAI 兼容客户端时，将 Base URL 设为 `http://127.0.0.1:3425/v1`，刷新模型列表并选择 Fish Audio 的 **TTS · Chat API** 模型。

发送到 `POST /v1/chat/completions` 的最后一条 `user` 消息会被直接朗读。回复的 `choices[0].message.content` 包含原文，`choices[0].message.audio.data` 包含 Base64 编码的音频。支持音频回复的客户端可直接播放，其他客户端可由调用方解码保存。

```sh
curl --fail-with-body http://127.0.0.1:3425/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"fishaudio/s3-pro-free","messages":[{"role":"user","content":"你好，这是一条来自 Magpie 网关的语音。"}],"modalities":["text","audio"],"audio":{"format":"mp3"}}' \
  --output speech.json

python3 -c 'import base64,json; data=json.load(open("speech.json")); open("speech.mp3","wb").write(base64.b64decode(data["choices"][0]["message"]["audio"]["data"]))'
```

设置 `stream: true` 时返回 SSE，音频分块位于 `choices[0].delta.audio.data`，按顺序拼接后进行 Base64 解码。`audio.voice` 指定音色 ID，省略时使用提供商面板中保存的默认音色。`audio.format` 支持 `mp3`、`opus`、`wav` 和 `pcm`。`speed` 控制语速。

### 语音接口

直接获取音频文件时，调用 `POST /v1/audio/speech`。

```sh
curl --fail-with-body http://127.0.0.1:3425/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"fishaudio/tts-s3-pro-free","input":"你好，这是一条来自 Magpie 的语音。","response_format":"mp3"}' \
  --output speech.mp3
```

启用了 Magpie 网关密钥时，两个接口都在请求中添加 `Authorization: Bearer <Magpie 网关密钥>`。Fish Audio API Key 由插件使用。第三方客户端的语音合成设置可填写下表的语音接口模型 ID。

| 聊天兼容模型 ID | 语音接口模型 ID | Fish Audio 模型 |
| --- | --- | --- |
| `fishaudio/s3-pro-free` | `fishaudio/tts-s3-pro-free` | S3 Pro Free |
| `fishaudio/s3-pro` | `fishaudio/tts-s3-pro` | S3 Pro |
| `fishaudio/drama-3` | `fishaudio/tts-drama-3` | Drama 3 |
| `fishaudio/s2.1-pro` | `fishaudio/tts-s2.1-pro` | S2.1 Pro |
| `fishaudio/s2.1-pro-free` | `fishaudio/tts-s2.1-pro-free` | S2.1 Pro Free |
| `fishaudio/s2-pro` | `fishaudio/tts-s2-pro` | S2 Pro |
| `fishaudio/s1` | `fishaudio/tts-s1` | S1（Fish Audio 将于 2026-12-31 停用） |

- `voice` 接受 Fish Audio 音色的 Model ID，也可填写当前工作区中已就绪的音色名称。明确指定的音色优先于面板中的默认音色。省略 `voice` 或传入 `default`、`alloy`、`nova` 等默认音色名称时，使用面板中保存的音色。[Fish Audio 音色库](https://fish.audio/)
- `response_format` 支持 `mp3`、`opus`、`wav` 和 `pcm`。WAV 和 PCM 使用 24 kHz、16 位、单声道。`stream_format` 可以省略或设为 `audio`。
- `speed` 会限制在 Fish Audio 支持的 0.5–2.0 范围内，再传给 `prosody.speed`。表演提示可用所选 Fish Audio 模型支持的标签直接写在 `input` 中。[Fish Audio 文本转语音接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)

## 开发

```sh
npm test
magpie plugin add .
```

插件代码采用 MIT 许可证。OpenCode 兼容入口来自 Magpie 社区的 ElevenLabs 插件。[上游源码](https://github.com/magpie-community/plugins/tree/c8a8a8ef65ed98d18572606b8cdeca1a33d0c128/packages/elevenlabs)

插件图标来自 Fish Audio 官网。[官方图标](https://fish.audio/favicon-96x96.png)
