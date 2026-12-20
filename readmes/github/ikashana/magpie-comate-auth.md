# magpie-comate-auth

给 [Magpie](https://usemagpie.ai) 加一个**文心快码（Baidu Comate）**供应商插件（供应商 ID：`comate`）：会员积分卡片 + **动态模型目录**（当前 18 个模型，含 `GLM-5.4`、`Kimi K3`、`Kimi K3.1 Pro`、`DeepSeek V4.1 Flash` 等），直连 Comate HTTP API，无需本地监听端口或 CLI 进程。

## v0.2.0 升级亮点

在保留原有**自动压缩重试**、**积分落盘缓存**与**百度搭子登录态零操作复用**的基础上，完整吸收了社区版 `@magpie-community/opencode-comate-auth`（v0.1.5）的核心能力：

- **动态模型目录**：调用 `/api/v2/api/models/available` 自动拉取最新模型、真实上下文窗口（`maxContextWindow`）、倍率（`ratio`）、视觉/思考能力与 `effortConfig` 档位（离线兜底 18 个模型）。
- **细粒度错误映射与脱敏**：`model.unavailable` → `503`、`QUOTA_EXCEED` / `DOWNGRADE` → `429`、`NEED_RETRY_EXCEPTION` → `503`，带 SSE 空闲超时与 `license` 自动脱敏；流式请求在打开 `200 SSE` 前先等待首个事件，让 Magpie 自动回退真正生效。
- **思考流与思考强度透传**：转发 `reasoningDelta` 为 OpenAI `reasoning_content`，支持 `reasoning_effort`、`thinking.budget_tokens` 与 `x-magpie-effort` 请求头。
- **工具调用双模式桥接**：流式 XML 工具调用拆分器（支持跨分片、`<arguments>` / `<parameter>`、截断自动重试）+ 可选实验性虚拟 MCP 模式（`mcp_tool_mode`），并兼容原生 `FUNCTION_CALL` 增量事件。
- **多轮前缀哈希会话复用**：可通过 UI 开关（`session_reuse`，默认开启）控制，失效会话在吐字前自动透明重建。
- **5 种登录方式**：官网一键设备授权、零操作复用百度搭子（`dumate`）登录态、只读本机 Comate/VS Code 客户端 License、手动粘贴 License、粘贴百度网页 Cookie（解锁积分卡片）。
- **独有保留能力**：
  - `NeedCompressionException` 自动压缩重试（按模型上下文 70% 预压缩 + 异常自动带 `needCompression: true` 重发 + 仍超限返 `400 context_length_exceeded`）。
  - 积分卡片落盘缓存（`comate-usage-cache.json`，600s TTL，不含凭据）+ `FLAKY_UNAUTHORIZED` 防误标过期 + `bce-*` Cookie 清洗。
  - 纯内存图片上传（支持 `data:` URL、`file://` 与 HTTP 图片，最多 5 张、单张 ≤ 10MB）。

## 安装与卸载

```powershell
# 从 GitHub 安装
magpie plugin add github:ikashana/magpie-comate-auth

# 或从本地目录就地加载
magpie plugin add <本地目录>

# 卸载
magpie plugin rm magpie-comate-auth
```

## 登录方式

1. **文心快码官网一键设备授权（推荐，免抓包）**：浏览器打开授权页并确认即可自动获取 License（最长等待 3 分钟）。
2. **复用 magpie 里已登录的百度账号（零操作）**：只读本机 `<data>/plugin-auth.json` 中的 `dumate` / `comate` Cookie，自动同步积分卡片并支持 `refresh()` 跟随重登。
3. **自动读取本机 Comate 客户端 License**：只读检测环境变量 `COMATE_LICENSE` / `COMATE_SETTINGS_PATH` 或 Comate/VS Code `settings.json` 中的 License。
4. **手动粘贴 Comate License**：从 `https://comate.baidu.com/zh/user` 复制 License UUID。
5. **粘贴百度网页 Cookie（同时解锁积分卡片）**：从 `comate.baidu.com` 请求头复制完整 Cookie（必须含 `BDUSS`）。

> 仅使用 License 登录时模型可正常调用，积分卡片会提示需绑定百度网页 Cookie 后解锁。

## 可配置项（Magpie 插件选项）

| 选项 Key | 默认 | 说明 |
| --- | --- | --- |
| `session_reuse` | `true` | 多轮会话复用（省额度），按消息前缀哈希续会话 |
| `mcp_tool_mode` | `false` | 实验性 MCP 工具桥接（关闭时使用 XML 桥接） |

## 积分卡片显示内容

| 字段 | 含义 |
| --- | --- |
| `plan` | 从席位积分反推：`会员 · 席位 25,000 分/月 · 下期 MM-DD 补满`（无席位显示 `Free`） |
| `balance` | 席位 + 增购 + 赠送 + 独立积分包的可用合计 |
| `windows[]` | 每类总额 > 0 的积分明细：`已用 / 总额` |
| `user` | 百度账号显示名 |

## 隐私说明

- 除 `comate.baidu.com`（及图片 URL 本身）外，不向任何第三方服务器发送数据。
- Cookie 与 License 由 Magpie 保存在本机 `plugin-auth.json` 中，报错文案自动脱敏 License。
- `comate-usage-cache.json` 仅缓存脱敏后的卡片展示字段，不写入任何 Cookie 或 License。

## 踩过的坑

- **不能带 `bce-*` cookie**：从百度搭子复用的登录态里含 `bce-sessionid` 等智能云控制台 cookie，带着访问 `comate.baidu.com` 会被误判 `没有授权!`。`buildCookieHeader` 已自动剔除。
- **别保存服务端下发的 `SESSION`**：带 `Set-Cookie: SESSION` 再请求余额反而会报未授权，插件不维护 cookie jar。
- **短时间连打会被限流**：余额接口只打一次、不重试，缓存 10 分钟并在 `FLAKY_UNAUTHORIZED` 时回落旧数据且不标 `expired`。
- **日期不经 UTC 转换**：`seatPointsNextUpdate` 按接口原串截取日期，避免跨时区少一天。

## 开发测试

```powershell
node --check index.mjs
node --test test.mjs
```

## 许可

MIT
