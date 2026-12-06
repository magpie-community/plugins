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

## 网关调用

```sh
curl --fail-with-body http://127.0.0.1:3425/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"fishaudio/tts-s3-pro-free","input":"你好，这是一条来自 Magpie 的语音。","response_format":"mp3"}' \
  --output speech.mp3
```

启用了 Magpie 网关密钥时，在请求中添加 `Authorization: Bearer <Magpie 网关密钥>`。Fish Audio API Key 由插件使用。

| 网关模型 ID | Fish Audio 模型 |
| --- | --- |
| `fishaudio/tts-s3-pro-free` | S3 Pro Free |
| `fishaudio/tts-s3-pro` | S3 Pro |
| `fishaudio/tts-drama-3` | Drama 3 |
| `fishaudio/tts-s2.1-pro` | S2.1 Pro |
| `fishaudio/tts-s2.1-pro-free` | S2.1 Pro Free |
| `fishaudio/tts-s2-pro` | S2 Pro |
| `fishaudio/tts-s1` | S1（Fish Audio 将于 2026-12-31 停用） |

- `voice` 接受 Fish Audio 音色的 Model ID，也可填写当前工作区中已就绪的音色名称。省略 `voice` 或传入 `alloy`、`nova` 等 OpenAI 音色名时，使用 Fish Audio 的默认音色。[Fish Audio 音色库](https://fish.audio/)
- `response_format` 支持 `mp3`、`opus`、`wav` 和 `pcm`。WAV 和 PCM 使用 24 kHz、16 位、单声道。`stream_format` 可以省略或设为 `audio`。
- `speed` 会限制在 Fish Audio 支持的 0.5–2.0 范围内，再传给 `prosody.speed`。表演提示可用所选 Fish Audio 模型支持的标签直接写在 `input` 中。[Fish Audio 文本转语音接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)

## 开发

```sh
npm test
magpie plugin add .
```

插件代码采用 MIT 许可证。OpenCode 兼容入口来自 Magpie 社区的 ElevenLabs 插件。[上游源码](https://github.com/magpie-community/plugins/tree/c8a8a8ef65ed98d18572606b8cdeca1a33d0c128/packages/elevenlabs)

插件图标来自 Fish Audio 官网。[官方图标](https://fish.audio/favicon-96x96.png)
