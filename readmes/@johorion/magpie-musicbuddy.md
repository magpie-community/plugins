# magpie-musicbuddy

MusicBuddy（腾讯音乐人 AI 音乐创作平台）的 magpie provider 插件。

## 安装

```bash
magpie plugin add github:Johorion/magpie-musicbuddy
```

## 使用

- 浏览器登录只取令牌，运行期纯 HTTP。
- 聊天走 AG-UI SSE；音乐生成走 `/v1/audio/speech`；支持额度卡片、邀请选项与每日登录奖励。

## 模型与计费

- 7 个对话模型 + 3 个语音/音乐模型；按积分计费。

## 已知限制

- 上游不支持客户端工具调用；MV/视频接口未接。
- 细节见 `docs/protocol.md`。

## 许可

MIT
