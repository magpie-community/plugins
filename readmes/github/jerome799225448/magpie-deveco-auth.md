# 华为 DevEco Code（magpie 反代插件）

将华为 **DevEco Code（CodeGenie）** 订阅与内置模型（`GLM-5.3`、`DeepSeek-V4.1-Flash-1017` 等）直接接入 [magpie](https://usemagpie.ai/docs/zh/plugins)，无需本地提前安装或运行 DevEco Code CLI，provider id 为 `deveco`。

## 功能特性

- **三种方式登录（支持多账号）**
  - **华为账号浏览器登录**：在 `127.0.0.1`（`10101` / `34567–34570`）启动回调服务，自动拉起华为授权页完成登录。
  - **导入 JWT Token**：支持在无头/远程环境下直接粘贴 JWT Token（或 `JWT.json` 内容）完成接入。
  - **读取本机 DevEco Code 登录态**：自动解密并导入本机已登录的 `@deveco/deveco-code`（`~/.config/deveco/token.enc`）或 `opencode-deveco` 凭据。
- **自动无感续期**：保存长期 JWT 凭据，magpie 在 30 分钟 `accessToken` 到期前 5 分钟自动续期；遇到 `401` 时也会自动刷新并重试一次。
- **动态模型列表**：从 `/codeGenie/modelConfig` 拉取账号实际可用模型、上下文窗口、推理档位与多模态能力，并自动过滤黑名单模型。
- **协议兼容与异常修正**：
  - 自动在非流式请求时切换至 `/no-stream/chat/completions`；
  - 将 OpenAI `developer` 角色降级为 `system`，将对象形式 `tool_choice` 转为枚举 `"required"` 并收窄 `tools`；
  - 将 `max_completion_tokens` 转为 `max_tokens` 并按模型输出上限钳制；
  - 启用 `chat_template_kwargs.enable_thinking` 让 GLM 推理内容走 `reasoning_content`，并清理历史消息中的残留 `</think>`；
  - 纯文本模型收到图片时自动路由至视觉模型（并移除 `tools`），历史消息旧图自动替换为 `[图片]` 占位符；
  - 将 DevEco 的 `OverLimitRequestBody`（含 SSE 流内与 400/413 错误）重写为标准的 `context_length_exceeded`，确保上层 Agent 自动压缩上下文；
  - 结合 `chat.headers` 的会话 ID 固定 `Chat-Id` / `Session-Id`，并在每轮结束或流中断后调用 `exitSessionQueue` 释放队列槽位。
- **用量显示**：优先查询 `codeGenie/credit/query` 积分余额，未开通积分的账号自动回退至 `queryUsageQuota`（每小时 / 每周 / 每月额度）。

## 安装与使用

### 从 GitHub 安装

```bash
magpie plugin add github:jerome799225448/magpie-deveco-auth
magpie plugin login deveco
magpie quota
```

### 从本地目录加载

```bash
magpie plugin add "/Users/shaofuming/工作区/脚本/magpie插件/deveco"
magpie plugin login deveco
magpie quota
```

也可在 magpie 桌面端 **插件 → 添加插件** 中填入本目录路径，然后在供应商列表中点击登录。

## 注意事项

- 需要**中国大陆华为账号**且已**完成实名认证**。
- 与官方 DevEco Code 客户端一致，不支持从欧洲时区发起请求（将返回 HTTP `451`）。
- 浏览器 OAuth 登录使用端口 `10101` 及 `34567–34570`，请避免与 DevEco Code CLI 同时执行登录操作。
- 凭据保存在 magpie 本地配置目录 `plugin-auth.json`（权限 `600`）中。
