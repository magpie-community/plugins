# Magpie Pirten 长程 LongRun

独立的 Magpie 供应商插件，用于继续被 Pirten 三类会话边界打断的 Responses 对话：

- `本会话累计调用已达 100 次上限`
- `当前会话已达 100 轮上限`
- `当前会话上下文已接近 250K 上限`

它不改写客户端保存的对话，只在发往 Pirten 的出站请求上做历史折叠、会话别名轮换、预算收紧和零输出重试。

## 名称与协议

| 项目 | 值 |
| --- | --- |
| npm 包名 | `magpie-pirten-longrun` |
| 显示名 | `Magpie Pirten 长程 LongRun` |
| provider id | `pirten-longrun` |
| 上游基址 | `https://free.pirten.com/v1` |
| 协议 | OpenAI Responses，`@ai-sdk/openai` |
| 登录方式 | Pirten API key |

模型：

- `pirten-longrun/gpt-6.3-astra`（声明上下文 200K，输出 128K）
- `pirten-longrun/gpt-6.2-sol`（声明上下文 200K，输出 128K）

插件在 `config` 钩子里强制设置 `passthrough: true`，这样 Magpie 会保留 Codex 的原始 Responses 请求以及 `session-id`、`thread-id`、`x-codex-*`、`client_metadata` 等载体，插件才能完整轮换它们。

## 它如何处理三类边界

### 100 次累计调用

- 默认每 90 次请求主动轮换一次会话别名。
- 撞到 100 次错误时，仅在尚未向客户端输出任何内容的前提下，强制换别名并重试，最多再试 2 次。
- 同步改写 headers、`prompt_cache_key`、`client_metadata`、`metadata` 和嵌套的 `x-codex-turn-metadata`。
- 保留独立请求 ID、`installation_id` 等无关字段；轮换时移除 `x-codex-turn-state`。
- 并发请求同时撞限时复用同一个新别名，避免重复翻倍轮换。

### 100 轮对话

- 达到 90 个可见模型轮次时，把更早历史无损归档进一条 `user` checkpoint，默认保留最近 14 轮。
- 保留工具调用与工具结果的配对、动态 Codex developer 上下文和媒体块的原始类型及内容。
- Codex Responses Lite 的 `additional_tools`（工具声明）固定在请求开头原样保留，不会进入归档；`agent_message` 作为子代理消息随历史归档，不会阻断折叠。
- 撞到 100 轮错误时，以最近 4 轮为目标强制折叠并换别名重试一次；为保持工具配对，实际可能保留略多于 4 轮。
- `system`、稳定的 `developer` 和 compaction 是硬边界，不会被跨过；位于历史尾部的稳定 `developer` 会保留在原生尾部，其前面的历史仍可归档。

### 250K 上下文

- 发送前按 170K 输入 token 预算估算；超过时启用**有损预算裁剪**，把早期工具输出折成头尾摘录并收紧原生尾部。
- 用户消息原文不删；旧 reasoning 密文和体积过大的内联文本不会继续堆在预算归档里。预算归档把历史内联图片/媒体替换成一行文本占位，避免真实会话里 3 MB 级截图让压缩失效；最近保留轮次的媒体仍按原样透传。`foldResponsesInput()` 的常规 100 轮折叠仍是无损 JSON 归档；预算裁剪仅作为独立的大小上限保护，且强制折叠后仍会执行，保证重试体积单调下降。
- 撞到 250K 错误时记录该会话的收紧预算，强制折叠后换别名重试，最多再试 2 次。
- 重试耗尽返回 HTTP 503 `upstream_unavailable`，消息避免 `上限 / 额度 / limit / quota` 等触发 Magpie 休眠账号的词。

### 流式响应

- 成功 SSE 只预读开头直到出现第一段非空正文、推理或工具调用，然后边读边转发，不等待 EOF，不预读完整回复；空的 `output_item.added` / `content_part.added` 前置帧不会被视为已输出。
- 仅在还没有产生任何输出时识别 JSON 或 SSE 中的三类限制错误并重试。
- 非流式响应只在允许的错误状态码下识别结构化 `error.message`，不会因为普通错误正文回显限制字样而误重试；传输异常只返回固定 503 文案，不回显底层错误内容。
- 一旦已经输出正文、推理或工具调用，后续即使收到限制错误也原样透传，绝不重放。
- 重试前取消旧响应流；包装后的 SSE 会移除失效的 `content-length`、`content-encoding` 与 `transfer-encoding`。

SSE 开头等待上限为 1 秒。若上游超过 1 秒仍只停在无输出的前缀帧，插件会转为正常流式转发，之后才出现错误时不再重试。

## 出站请求约束

- 请求只允许发往 `https://free.pirten.com` 同源地址；跨源目标直接拒绝，不携带 API key。
- 每次实际发送（包括每次重试）前重新读取 `getAuth()` 中的最新 API key，并覆盖为 `Authorization: Bearer …`。
- 发往上游前删除全部 `x-magpie-*` 内部头、逐跳头，以及 `Cookie`、`Origin`、`Referer`、`Sec-*`、`X-Forwarded-*` 等浏览器来源信息。
- GPT/Codex 请求使用官方 `codex_cli_rs` UA；输入 UA 合法且版本不低于 `0.178.0` 时保留，否则使用 `codex_cli_rs/0.178.0`。
- 不接受 `previous_response_id` / `conversation` 续链；插件要求完整 `input` 历史并会移除这两个字段。
- 默认开启旧功能中的密钥脱敏（PEM、JWT、常见 token 形态），不会改原请求对象。

## 状态目录

插件不写 Magpie 自己的配置或缓存目录。默认状态位置：

- Windows：`%LOCALAPPDATA%\magpie-pirten-longrun\sessions.json`
- 其他平台：`$XDG_STATE_HOME/magpie-pirten-longrun/sessions.json`，未设置时为 `~/.local/state/magpie-pirten-longrun/sessions.json`

可用环境变量覆盖：

```bash
MAGPIE_PIRTEN_LONGRUN_DIR=/path/to/private/state
```

状态文件只保存：

- 原始会话身份的 SHA-256
- 随机 UUID 别名
- 使用次数与更新时间

不会保存 API key、请求正文或原始 session ID。状态目录使用 `0700`、状态文件使用 `0600`，拒绝符号链接或非普通文件；写入使用短期锁文件与原子替换，最多 1024 个会话、24 小时过期。如果现有文件损坏，插件会在内存中继续工作但不会覆盖它。

## 安装与使用

本地开发目录可直接加载：

```bash
cd magpie-pirten-longrun
magpie plugin add ./
```

发布到 npm 后：

```bash
magpie plugin add magpie-pirten-longrun
```

安装后在插件页面给 `Magpie Pirten 长程 LongRun` 添加 Pirten API key，然后选择 `pirten-longrun/gpt-6.3-astra` 或 `pirten-longrun/gpt-6.2-sol`。

本插件使用独立 provider id `pirten-longrun`，不会覆盖已有的 `pirten` / `pirten-2` 配置，也不会自动迁移它们。

## 当前取舍

- 只有 API key 登录；没有 OAuth、刷新令牌、额度查询、签到或浏览器登录。
- 模型表是静态的；新增模型需要更新 `src/context.mjs` 并升版本。
- 上下文窗口对外声明 200K，以促使客户端更早压缩；上游真实错误边界约为 250K。
- 会话改写只影响发往 Pirten 的请求，不修改客户端的会话文件或服务端已保存的历史。

## 开发与验证

```bash
npm test
npm run check
npm run check:ua
npm pack --dry-run
```

测试覆盖检查点折叠、工具配对、媒体保留、脱敏、完整 Codex 载体轮换、状态持久化、100 次/100 轮/250K 重试、并发去重、SSE 初始失败、已输出后不重放和流式不预读。

## 许可

MIT。来源与移植说明见 [NOTICE.md](./NOTICE.md)。
