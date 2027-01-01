# 华为 DevEco Code（magpie 供应商插件）

把华为 **DevEco Code（CodeGenie）** 的订阅与内置模型（`GLM-5.3`、`DeepSeek-V4.1-Flash-1017` 等）接进 [magpie](https://usemagpie.ai/docs/zh/plugins)，provider id 为 `deveco`。不需要本机安装或运行 DevEco Code CLI。

## 安装

```bash
magpie plugin add github:Johorion/magpie-deveco
magpie plugin login deveco
magpie quota
```

也可以按 npm 包安装：

```bash
magpie plugin add @johorion/magpie-deveco@latest
```

或在 magpie 桌面端 **插件 → 添加插件** 里填仓库地址，然后在供应商列表点登录。

## 功能

- **两种登录，支持多账号**
  - 华为账号浏览器登录：在 `127.0.0.1` 起回调服务（`10101` / `34567–34570`），自动拉起华为授权页。
  - 导入 JWT Token：无头 / 远程环境下直接粘贴 JWT 或 `JWT.json` 内容。
- **自动续期**：保存长期 JWT 凭据，`accessToken` 30 分钟到期前 5 分钟自动续；遇 `401` 自动刷新并重试一次。
- **动态模型目录**：从 `/codeGenie/modelConfig` 拉账号实际可用的模型、上下文窗口、推理档位与多模态能力，并过滤黑名单模型。
- **DevEco 网关协议修正**
  - 非流式请求走 `/no-stream/chat/completions`；
  - 按端点规范化 `Accept`：SSE 路径用 `text/event-stream`，`/no-stream/` 路径用 `application/json`（避免上层客户端的 `Accept: application/json` 触发 406）；
  - `developer` 角色降级为 `system`；对象形式 `tool_choice` 转枚举 `"required"` 并收窄 `tools`；
  - `max_completion_tokens` 转 `max_tokens` 并按模型输出上限钳制；
  - 开启 `chat_template_kwargs.enable_thinking`，让 GLM 推理内容走 `reasoning_content`，并清理历史消息里的残留 `</think>`；
  - 纯文本模型收到图片时自动改路由到视觉模型（并移除 `tools`），历史消息里的旧图替换为 `[图片]` 占位；
  - DevEco 的 `OverLimitRequestBody`（含 SSE 流内与 400/413）重写为标准 `context_length_exceeded`，让上层 Agent 自动压缩上下文；
  - 按 `chat.headers` 固定会话 `Chat-Id` / `Session-Id`，每轮结束或流中断后调用 `exitSessionQueue` 释放队列槽位。
- **用量显示**：优先查 `codeGenie/credit/query` 积分余额，未开通积分的账号回退 `queryUsageQuota`（每小时 / 每周 / 每月额度）。

## 注意

- 需要**中国大陆华为账号**且已**完成实名认证**。
- 与官方 DevEco Code 客户端一致，不支持从欧洲时区发起请求（返回 HTTP `451`）。
- 回调端口 `10101` / `34567–34570` 被占用时登录会失败——常见原因是本机 DevEco Code 客户端正在登录，先退出客户端再试。

## 开发

```bash
node --test "index.test.mjs"
```

测试用假 home，不会读取真实登录态。

## 许可

MIT，见 [LICENSE](LICENSE)。
