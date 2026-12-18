# magpie-lighthouse

> `0.2.12` · provider id：`lighthouse`

腾讯云 Lighthouse AI 的非官方 magpie / OpenCode 插件，支持扫码登录、自动续期和 9 个模型。与腾讯云官方无关。

```powershell
magpie plugin add github:nircikt/magpie-lighthouse#0.2.12
magpie plugin login lighthouse
magpie provider on lighthouse
magpie provider test lighthouse
```

从 0.2.3 升级后若模型被下架，运行一次 `magpie provider models lighthouse all`。

更新保留现有登录；旧版 `Free` 模型名继续作为兼容别名，列表只显示模型本名。

## 积分与倍率

官方 [AI 积分制公告](https://orcaterm.com/doc/notice/orcaterm-ai-change)：2026-12-09 起，OrcaTerm 普通版每月 **1,000 积分**，专业版 **3,000 积分**，月度刷新、不结转；用完后内置模型暂停。

**Lighthouse 与 OrcaTerm 不能直接视为同一积分池。** 2026-12-16 核查：`lighthouse` 积分查询返回“未找到 agent 对应的业务”；插件显示“未公布独立额度”，并列出同账号的 **OrcaTerm 月度积分（参考）**，含实际已用、剩余和重置时间。参考卡不参与 Lighthouse 路由；网络异常显示“额度未知”，不会伪造 0 用量。

下表倍率取自 [官方模型选择器配置](https://dnspod.cloud.tencent.com/ajax/rainbow?action=getRainbowConfig) 的 `orcaterm.内置模型` / `priceRate`，仅作 OrcaTerm 计费参考；Lighthouse 独立倍率未公开。插件模型列表会刷新倍率，断网时使用下表快照。倍率不是每次请求固定扣分，实际消耗取决于输入、输出和上下文复用。

<!-- BEGIN GENERATED:model-table 由 scripts/check.mjs 生成，勿手改 -->
| 上游 model | 展示名 | 思考 | 上下文 | OrcaTerm 参考倍率 |
|---|---|---|---|---|
| `TokenHub/deepseek-v4-pro` | Deepseek-V4-Pro | ✓ | `128000` | ×0.31 |
| `TokenHub/deepseek-v4-flash` | DeepSeek-V4-Flash | — | `128000` | ×0.06 |
| `TokenHub/deepseek-v4.1-flash` | DeepSeek-V4.1-Flash | — | `128000` | ×0.06 |
| `TokenHub/glm-5.3` | GLM-5.3 | ✓ | `200000` | ×0.77 |
| `TokenHub/glm-5.3-flash` | GLM-5.3-Flash | — | `200000` | ×0.08 |
| `TokenHub/glm-5.2` | GLM-5.2 | — | `200000` | ×0.77 |
| `TokenHub/kimi-k3` | Kimi-K3 | — | `256000` | ×1.61 |
| `Hunyuan3/hy3` | Hy3 | ✓ | `256000` | 未公布 |
| `Hunyuan3/hy4-preview` | Hy4-preview | ✓ | `256000` | 未公布 |
<!-- END GENERATED:model-table -->

Hy3、Hy4-preview 的官方配置已停用（权重 0），没有有效公开倍率，保留兼容模型但不标为零倍率。DeepSeek-V4-Flash、GLM-5.2 也已从官方选择器隐藏，表中保留配置公布的正倍率。

## 已知边界

- **非官方接口**：上游没有版本承诺，改版即可能失效；本插件只做协议翻译。
- **额度**：Lighthouse 独立积分未公布，卡片显示“未公布独立额度”，OrcaTerm 月度积分仅作参考、不参与路由。
- **图片**：仅部分模型支持（见模型表）；不支持的模型会主动丢图，不会把 `files` 发上去撞 400。
- **工具**：上游不执行客户端工具。本插件**不做工具桥**，客户端传来的 `tools` 一律忽略；模型只会在正文里申请执行，由客户端决定。
- **输出上限**：上游请求体没有 `max_tokens` 字段，客户端设置不会生效，`limit.output` 只是声明值。
- **思考**：思考型模型默认开启；请求带 `reasoning_effort: "none"`（或 `thinking:false`）可关闭，其它请求不会回传 `reasoning_content`。
- **限流**：同账号按 6 秒间隔排队（严格 10 次/分钟）；需要突发可设 `LIGHTHOUSE_BURST`，但会更容易 429。
- **跨进程限流**：间隔状态落在 `<STATE_DIR>/pacer.json`，宿主每请求冷启动也共享；设 `LIGHTHOUSE_PACER=memory` 可退回进程内闸门。
- **重试**：聊天 POST **不会自动重放**（避免双份计费/会话）；只有额度、倍率这类幂等读取会重试。
- **登录页**：上游返回登录页时映射为 401 + 重新登录提示；其它 HTML 仍按 502 处理。
- **上下文声明**：`limit.context` 取 `min(模型窗口, trim 预算/2)`；默认约 10 万 token，`LIGHTHOUSE_CONTEXT_TOKENS` 覆盖值也会被同一预算夹住，不再出现“宿主放行、插件静默截断”。
- **空闲超时**：首字节 25s；流中 90s 无数据判超时（504），不会无限挂。
- **action 通道**：优先看 `X-OrcaTerm-Action` 响应头；首帧之后才出现的 `ask/review` 用 SSE `event: action` 补发。
- **会话 cid**：按「账号 + agent + 客户端 sessionID」复用；换 sessionID 才换 cid，历史仍走 transcript。
- **跨冷启动会话**：cid 落盘到 `<STATE_DIR>/sessions.json`（24h、512 条），冷启动仍复用；`LIGHTHOUSE_SESSION_PERSIST=0` 可关闭。
- **已验证宿主**：magpie `0.1.6649`（2026-12-18 实测 chat/quota/plugin add）。
- **usage**：宿主网关默认补 `usage` 帧；直连客户端按 `stream_options.include_usage` 决定，可用 `LIGHTHOUSE_USAGE=always|auto|request` 覆盖。
- **本地文件权限**：`net-state.json` / `pacer.json` / `sessions.json` / debug 日志 `0600`，浏览器 profile 目录 `0700`（Windows 用 icacls）。
- **超时可调**：`LIGHTHOUSE_TTFB_MS`（默认 25s）、`LIGHTHOUSE_IDLE_MS`（默认 90s）；UA 可用 `LIGHTHOUSE_UA` 覆盖。
- **控制台登录**：拿到 uin+skey 立即返回 cookie，不再空等“铸 session”（实测铸不出）；导入只读 profile，不加载远端页面。
- **扫码页懒加载**：`authorize()` 立刻返回，微信配置在页面打开后通过 `/config` 拉取。
- **Rainbow 候选**：官方选择器里的未知模型只在调试日志里提示，不会自动进路由目录。

## 使用说明

优先扫码登录。控制台 `uin + skey` 等同整个腾讯云控制台登录态；对话发送至腾讯云，凭据仅由 magpie 保存。部分模型支持图片，接口可能变化。客户端传 `tools` 不会启用工具调用。

开发：`node scripts/check.mjs`、`node --test --test-force-exit`。协议细节和环境变量见 [历史协议参考](docs/REFERENCE.md)，更新记录见 [CHANGELOG](CHANGELOG.md)。
