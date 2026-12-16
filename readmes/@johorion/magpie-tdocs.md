# 腾讯文档（magpie）

腾讯文档 AI 的 magpie 供应商：浏览器登录 docs.qq.com 复用本机登录态，走 agentgateway 的 AG-UI 事件流，提供聊天、任务与积分额度。

## 安装

```sh
magpie plugin add github:Johorion/magpie-tdocs
```

## 能力

- 浏览器登录 `docs.qq.com`，复用本机登录态，不需要手动粘贴 key
- 模型目录实时拉取
- 聊天走 agentgateway 的 AG-UI 事件流，支持任务与积分额度展示
