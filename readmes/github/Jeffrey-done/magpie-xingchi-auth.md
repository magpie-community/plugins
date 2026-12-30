# magpie-xingchi-auth

星驰（api.xingchiapi.com）GPT 模型的 magpie / OpenCode 供应商插件。
装进 magpie 后，任何连到 magpie 网关的 agent（DeepSeek Harness、Claude Code、
Codex、OpenCode 等）都能选 `xingchi/gpt-6.3-astra`、`xingchi/gpt-6.1-sol`。

## 安装

```sh
magpie plugin add github:Jeffrey-done/magpie-xingchi-auth
magpie plugin login xingchi   # 填星驰 API Key（sk-...）
magpie provider test xingchi  # 冒烟
```

如果之前装过社区版 `magpie-plugin-xingchi`（provider id 同为 `xingchi`），
先 `magpie plugin rm magpie-plugin-xingchi` 再装本插件，避免冲突。

## 为什么需要插件

星驰网关的门禁（2026-12-30 实测）：

- `/v1/chat/completions` 已停用，只认 `/v1/responses` 且必须流式
- 客户端身份门：UA 须为最新 Codex CLI（`codex_cli_rs/0.178.0`），
  普通客户端 403 `client_not_allowed`
- 不支持 `store` / `previous_response_id` 续链，input 里的
  system/developer 角色会被丢弃

插件把 Chat 形状请求（DeepSeek Harness 等）翻成 Responses 流式请求并带
Codex 身份头，system/developer 提升为 instructions；原生 Responses 请求
只做门禁适配后透传。上游 SSE 翻回 Chat chunk，工具调用、reasoning
摘要与续链签名、usage 都带。额度卡显示钱包余额与今日用量。

模型列表实时从 `/v1/models` 拉取（星驰按分组账号池返回，池子会变），
拉不到时用内置兜底清单。单会话接近上游 100 轮上限时自动裁剪发送历史。

单账号自用：只使用你自己保存的 API Key，不轮换账号、不转售。
