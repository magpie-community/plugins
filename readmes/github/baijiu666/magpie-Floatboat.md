# magpie-Floatboat

把 Floatboat 的模型网关接进 magpie。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-Floatboat
```

## 能力

- 浏览器登录、从本机导入；多账号。
- 模型目录 34 条（21 文本 + 4 图片 + 9 语音）；流式、工具调用、token 自动续期、额度卡片。
- 非 2xx 原样返回；裸 401 不写标记头，402 加 `kept`，429 保留 `Retry-After`。

## 已知限制

- 图片与语音模型成功路径未实测（账号被上游封禁）；决策模型未接入。
- 细节见 `docs/protocol.md`。

## 许可

MIT
