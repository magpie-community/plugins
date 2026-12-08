# magpie-yiaho

[yiaho.com](https://www.yiaho.com/en/free-gpt-6/) 的 18 个免费网页聊天机器人，作为 [magpie](https://github.com/aqiu817/) 供应商接入。无需任何账号。

> English: 18 free web chatbots from yiaho.com (WordPress + AI Engine Pro) as a magpie provider. No account required.

上游是 WordPress + AI Engine Pro：18 个公开聊天机器人（GPT-6 Luna、GPT-5 系列、Grok 4.20、DeepSeek、家模型、任务 bot）通过标准 `/v1/chat/completions` 暴露。

## 功能

| 能力 | 状态 | 说明 |
|------------|--------|-------|
| 流式 SSE | ✅ | 增量 delta，`[DONE]` 收尾 |
| 非流式 | ✅ | 标准 `chat.completion`，含用量估算 |
| 工具调用 | ⚠️ | 提示词协议桥（`` ↔ OpenAI `tool_calls`），**尽力而为**——上游模型服从率不稳定（见已知边界） |
| system 提示词 | ✅ | 上游无 system 角色，折叠进外发消息 |
| 多轮记忆 | ✅ | 客户端重发全量 messages，上游按数组恢复上下文 |
| 视觉 | ❌ | 上传链路需 multipart + WAF 重放，未暴露 |
| 模型数 | 18 | 见 `src/context.mjs` 的 `MODEL_ROUTES` |

## 安装

```
magpie add plugin magpie-yiaho
```

然后在供应商里用「免登录匿名启用」方式启用——不需要任何凭据。

## 已知边界（对真机上游实测，2026-12-07 全量点名）

1. **单条消息上限 8000 字符**（按字符不按 token；Grok 页面 4000）。超长输入触发上游 PHP 报错；插件不拦，请自行控制长度。
2. **限流约 10 条/分钟（按 IP）**。插件用滑动窗口闸（9 条/分钟）排队外发，而不是直接失败。
3. **`deepseek` / `deepseek-fr` 上游故障**（每条消息 PHP 500，网站自身复现）。插件如实报错。
4. **站上的模型名有水分**。多个 "GPT-5" 挂件实际重指向 GPT-6 Luna 后端；`gpt-5-agi` 与 `gpt-4o` 自报 GPT-6 Luna。只有 `grok-4` 独立核验为真 Grok。
5. **多轮记忆需客户端重发全量 messages**（OpenAI 无状态语义）；上游按 messages 数组恢复上下文。
6. **工具调用是尽力而为**。上游是网页 bot 后端，没有原生 function calling；插件用 few-shot 提示词桥模拟。实测上游模型对指令的服从率不稳定（简单工具+明确问题多半能吐出正确的调用块，复杂场景会回落成普通文本回复）。探测时请节制——短时间高频新建会话会触发连接级临时封禁（`Chat access is temporarily suspended`，约 1 小时）。

## 架构

```
magpie 客户端
   │  POST /v1/chat/completions
   ▼
index.mjs                    会话键派生 → 会话池 → 限流闸
   │
   ├─ src/history.mjs        system 折叠、You:/AI: transcript、chatId（SHA-256）
   ├─ src/upstream.mjs       start_session → submit（X-WP-Nonce）、WAF 两跳、错误分类
   └─ src/relay.mjs          AI Engine SSE（live/end 帧）→ OpenAI chunks
   ▼
yiaho.com (WordPress AI Engine Pro)
```

- **会话池**：上游 `sessionId` + `restNonce` 按对话缓存（TTL 25 分钟；nonce 上游更早过期，失败自动重建）。
- **chatId 隔离**：每个对话一个 `y2a-<sha256[:20]>`，不相干对话不共享上游记忆。
- **工具桥**：`tools` 序列化进指令文本；回复里的 `` 解析回 OpenAI `tool_calls`（`finish_reason: "tool_calls"`）。
- **WAF 说明**：站点挂在 o2switch Tiger Protect 后面。Python 参考实现（yiaho2api）用 Node 子进程解 JS 挑战；本插件实测**首跳 307 + Set-Cookie `o2s-chl`、手动两跳重放即过**（无需解挑战），WAF 硬拦时给出明确报错（插件宿主内不做无头求解）。

## 开发

```
npm test        # node --test tests/plugin.test.mjs（43 测试，无网络）
```

## 协议

Apache-2.0
