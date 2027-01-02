# magpie-pascal

双引擎融合的 [Pascal Editor](https://editor.pascal.app) 非官方 [Magpie](https://usemagpie.ai) / OpenCode 供应商插件。零第三方运行时依赖，无需额外的 `setup.mjs` 外部代码拉取脚本，安装即用。

**Provider ID:** `pascal`

> 非官方插件，与 Pascal 官方无关。请求消耗你自己的 Pascal 账号 credits，对话会留存在对应项目中，请勿上传涉密或不允许外传的数据。

## 架构亮点（双引擎智能路由）

| 路由引擎 | 认证方式 | 适用模型 | 能力特点 |
| --- | --- | --- | --- |
| **Web Scene Engine** (`/api/ai/scene`) | Web Session Cookie（手动粘贴 / 可选浏览器自动读取） | 16 个主流聊天模型 | **真流式（含工具参数流式输出）**、上游超时防卡死、批量淘汰旧图保缓存、思考强度原样透传、缓存统计、Magpie 余额显示、`readOnly: true` 不修改场景 |
| **Official Responses Engine** (`/api/v1/responses`) | 官方 API Key | `architect-pro` / `architect-high` / `architect-medium` / `architect-low` | **真流式**、支持 `previous_response_id` 增量上下文、409 忙重试、客户端断开自动取消云端任务 |
| **Clean Automation Engine** (`/api/workspace/automations`) | 仅官方 API Key 且开启兜底 | 16 个主流聊天模型（兜底） | 完全自研零外部切片、不污染 `stderr`、绝不拦截安全分类器、支持 429 自动轮换 5 槽位与断连取消（轮询假流式，会在工作区创建 `magpie-pascal:*` 规则） |

## 本分支增强优化（基于 `lilicocon/magpie-pascal`）

- **按推理强度自适应的上游超时保护**：内置建连（60s）与按 `effort` 自适应的首字/流中空闲超时（`off` **150s / 75s**，`low`/`medium`/默认 **180s / 90s**，`high` **240s / 120s**，`xhigh`/`max` **270s / 150s**，贴合 Pascal 服务端 ~275–300s 实际窗口，也可通过 `PASCAL_WEB_CONNECT_TIMEOUT_MS` / `PASCAL_WEB_FIRST_EVENT_TIMEOUT_MS` / `PASCAL_WEB_IDLE_TIMEOUT_MS` 覆盖）；按真实输出进度计时（不被状态/空事件续命），并在遇到 `ECONNRESET` 断流时输出清晰的排查提示；收到 `[DONE]` 立即结束流。
- **工具参数实时流式输出与单轮单文件引导**：识别 `{"tool": "...", "parameters": {...}}` 后边收边推 `tool_calls.arguments` 分片（自动修复非法换行、尾逗号并还原 `hxxps://` 链接），并在中途截断时明确报错；同时在工具指令中引导**单轮最多写/大改 1 个文件（总代码 ≤180 行）**（只读工具照常并行），防止一轮并行写多个文件撞穿 Pascal 服务端断线红线。
- **凭证热重载与真实 401/403 诊断**：在 Magpie 中重新导入新 Cookie / Project ID 后无需重启即自动热读取最新凭证；拆开上游 `401`（会话过期）与 `403`（权限/项目/套餐受限）并透传 Pascal 原始报错正文，同时补全浏览器标准的 `Origin` / `Referer` 请求头。
- **可选 Pascal 专属推理上限开关 `cap_effort_high`（默认关闭）**：可在 Magpie 插件选项中随时开启（或设 `PASCAL_WEB_CAP_EFFORT_HIGH=1`），仅对 Pascal 网页端将 `xhigh`/`max` 映射为 `high`，不影响客户端其他渠道的全局推理强度设置。
- **批量旧图清理保缓存**：超过 4.4 MB 请求体上限时一次性将旧图淘汰至 ~55% 水位并保留最新图片，减少连续读图导致的 Prompt Cache 雪崩。
- **UI 杂活 0 积分本地拦截**：可选开关 `intercept_housekeeping`（默认开启，`PASCAL_WEB_INTERCEPT_HOUSEKEEPING=0` 可关），本地直接响应提示词预测、话题分类和标题生成，**绝不拦截安全分类器**。

## 安装

```sh
magpie plugin add github:Ddd0213/magpie-pascal
magpie plugin login pascal
```

## 登录方式

执行 `magpie plugin login pascal`（或在 Magpie 桌面端点击登录）提供 4 种模式，按需选择：

1. **从本机浏览器自动读取 Pascal 登录（默认首选，一键自动）**
   - 无需输入任何字段，点一下即自动读取 Chrome / Chromium / Edge / Brave / Arc / Vivaldi 登录态（macOS / Linux），16 模型真流式 + 余额显示，Cookie 过期按同账号校验自动续期。
2. **双引擎融合：API Key + 自动读浏览器 Cookie（20 模型全真流式）**
   - 填官方 API Key，Cookie 与 Project ID 均可选留空（自动从本机浏览器读取）。Architect 模型走官方 `/api/v1/responses`，其余 16 模型走 Web `/api/ai/scene` 真流式。
3. **网页 Cookie（手动粘贴，安全无 Keychain）**
   - 只粘贴 `__Secure-better-auth.session_token` 与 `project_…`（也支持直接粘贴完整编辑器网址），绝不接触浏览器数据库与系统钥匙串（Windows 同样适用）。
4. **纯官方 API Key（不碰 Cookie / 钥匙串）**
   - 使用在 [Pascal Settings](https://editor.pascal.app/settings?view=api-keys) 创建的可撤销专用 API Key；可显式指定隔离用的私有 `projectId`（支持粘贴网址），并可开关非 Architect 模型的 Saved Automations 兜底。

## 支持模型（共 20 个）

| 系列 | 模型 ID | 默认路由 |
| --- | --- | --- |
| **Architect** | `architect-pro` `architect-high` `architect-medium` `architect-low`（兼容 `claude-opus-5-6-architect-pro/high` 别名） | Official `/api/v1/responses` (API Key) |
| **GPT** | `gpt-6-3-astra` `gpt-6-2-astra` `gpt-6-2-sol` `gpt-6-1-terra` | Web Scene（或 API Key Automation 兜底） |
| **Claude** | `claude-opus-5-6` `claude-sonnet-5-6` `claude-fable-5-2` | Web Scene（或 API Key Automation 兜底） |
| **Gemini** | `gemini-4-neon` `gemini-4-carbon` `gemini-helium` | Web Scene（或 API Key Automation 兜底） |
| **DeepSeek** | `deepseek-v4-pro` `deepseek-v4-1-flash`（无图片） | Web Scene（或 API Key Automation 兜底） |
| **其他** | `glm-5-4` `kimi-k3-1-pro`（无图片） `grok-4-7` `amazon-ergo-1-0`（无图片） | Web Scene（或 API Key Automation 兜底） |

## 测试

```sh
npm test
```

## License

MIT
