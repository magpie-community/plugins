# magpie-DuckAI

把 DuckAI 接入 magpie。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-DuckAI
```

## 能力

- 6 个聊天模型 + 1 个生图模型；支持 `/v1/images/generations`。
- 浏览器登录/令牌与本机导入；额度卡片。

## 已知限制

- 上游不支持客户端工具调用；错误与状态码按上游原文返回。
- 细节见 `docs/protocol.md`。

## 许可

MIT
