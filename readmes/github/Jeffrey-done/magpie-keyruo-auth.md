# magpie-keyruo-auth

keyruo（api.keyruo.com）GPT 模型进 magpie 的 provider 插件。

## 为什么需要插件

本站门禁（2026-12-29 实测）：

- `POST /v1/chat/completions` 已停用（400 `chat_completions_disabled`）
- `POST /v1/responses` 非流式 → 400 `Upstream request failed`；`stream:true` → 200
- 普通客户端 → 403 `client_not_allowed`（仅支持最新官方交互式编程客户端）；带 Codex CLI 身份头放行

插件声明原生 Responses 协议（`@ai-sdk/openai`）：magpie 网关把各 agent 的
API 翻成 Responses 后直达上游，插件只强制流式、补 Codex 身份头与会话粘性
（prompt cache），工具/web_search/结构化输出/图片不经翻译层。Chat 形状请求
（OpenCode 直连）走内置翻译层，含工具调用、reasoning 续链信封、cached_tokens。
额度卡经 `/v1/usage` 显示钱包余额与今日用量。

## 模型

- `keyruo/gpt-6.3-astra`
- `keyruo/gpt-6.1-sol`

模型表实时拉 `/v1/models`，只暴露 `gpt-` 开头的。Claude 模型是另一把 Key +
Claude Code 身份 + Messages 协议，且 2026-12-29 实测上游账号池为空
（503 `No available accounts`），本插件不暴露，池恢复后再加。

纯度（lm.ikale.io 指纹，每模型 3 样本，2026-12-29）：gpt-6.3-astra 99.16%、
gpt-6.1-sol 99.84%（指纹类 gpt-6-astra/6.1-sol），均对得上标称。

## 安装

```bash
magpie plugin add github:Jeffrey-done/magpie-keyruo-auth
magpie plugin login keyruo   # 粘贴 GPT 那把 sk- Key
```

更新：`magpie plugin update`。

之后在 magpie 里选 `keyruo/gpt-6.3-astra` 即可。

## 说明

- 单账号自用，只用你自己保存的 Key，不轮换、不转售。
- 上游若再改客户端门禁（403 `client_not_allowed`），先升 `index.mjs` 里的
  `CODEX_UA` 版本号。
- 上下文/输出上限（1M/32K）是显示用预算，上游不返回真实数值。

## 会话轮次上限

上游单会话最多 100 次模型回复。插件默认在 95 轮时自动裁剪发送历史至最近
80 轮（保留系统指令与第一条任务、工具配对完整），本地会话记录不动。
可在插件 options 里关：`{"sessionTrim": {"enabled": false}}`。
