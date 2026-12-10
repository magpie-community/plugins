# @magpie-community/opencode-workrally-auth

非官方：在 [magpie](https://usemagpie.ai) 和 OpenCode 里使用腾讯 **WorkRally** 桌面端的内置对话模型 —— 混元（Hy4）、DeepSeek-V4.1-Flash、豆包 Seed 2.0-lite、GLM-5.3、MiniMax。插件负责浏览器登录，并把 Agent 的对话请求转发给 WorkRally 自己的模型代理。

- 供应商 id：`workrally`，模型写作 `workrally/deepseek-v4.1-flash-official`
- **唯一**登录方式：浏览器登录（打开 Edge / Chrome，登录后自动取回登录态）
- 不需要填写 API Key，也不需要 WorkRally CLI
- 独立维护的上游仓库：[xiachang/WorkRallyToMagpie](https://github.com/xiachang/WorkRallyToMagpie)

## 安装

```bash
magpie plugin add @magpie-community/opencode-workrally-auth
magpie plugin login workrally     # 打开浏览器
magpie plugin                     # workrally (WorkRally, 8 models)  signed in
magpie provider test workrally    # ✓ chat … · deepseek-v4.1-flash-official
magpie quota                      # workrally · 账号 · 内置模型 8 个可用
```

在 magpie 里：插件 → 发现（或已安装）→ WorkRally → 登录。OpenCode 按 OpenCode 的插件方式加载即可，`package.json` 的 `magpie` 字段会被 OpenCode 忽略。

## 登录

插件会在一个**临时的浏览器配置**里打开 `https://workrally.qq.com/ps-login?source=client`：

1. 在窗口里登录（扫码或账号密码都行，由 WorkRally 页面决定）；
2. 登录回调（`/zenstudio/api/tviLoginCallback`）一落下，插件就读出 `workrally.qq.com` 的 Cookie，用 `/zenstudio/api/user` 验证一次；
3. 浏览器自动关闭，账号以 WorkRally 的邮箱（`ecell`）或用户 id 命名保存。

注意：

- 每次登录都用全新的临时配置，**不会**复用你日常浏览器里已有的 WorkRally 账号，因此多账号互不干扰；重复登录同一个账号会替换它。
- 需要本机装有 **Edge 或 Chrome**（其他 Chromium 内核浏览器可用 `WORKRALLY_BROWSER=/path/to/browser` 指定）。
- 登录超时 8 分钟，中途取消不会留下临时文件。

## 模型

登录后插件向 `/api/wuji/desktopModels` 读取该账号的内置模型，按账号缓存 5 分钟。读不到时退回随包的清单（下面这些，来自 WorkRally 桌面端的 `builtin-models-store.json`），并在账号下方说明原因（"已使用内置模型清单"）。

| 模型 id | 名称 | 上下文 / 输出 | 图片 | 推理档 |
| --- | --- | --- | --- | --- |
| `hy4-flash` | Hy4-Flash | 1M / 64K | ✓ | low, high |
| `hy4` | Hy4 | 1M / 64K | — | low, high |
| `deepseek-v4.1-flash-official` | DeepSeek-V4.1-Flash | 1M / 128K | ✓ | low, high, max |
| `doubao-seed-2-0-lite-260428` | Doubao-Seed-2.0-lite | 256K / 128K | ✓ | — |
| `glm-5.3-flash-external` | GLM-5.3-Flash | 1M / 128K | ✓ | max, high, low |
| `glm-5.3-external` | GLM-5.3 | 1M / 128K | — | max, high, low |
| `minimax-m3-external` | MiniMax-M3 | 1M / 128K | — | — |
| `MiniMax-M4` | MiniMax-M4 | 1M / 60K | ✓ | — |

`auto` 是 WorkRally 自己的路由名，不会列出；你自己在 WorkRally 里添加的外部模型（`isExternal`）也不由这个插件代理。

## 工作方式（协议来源）

以下内容全部来自本机安装的 WorkRally 桌面端 0.9.25（`resources/app.asar`）：

| 用途 | 端点 | 鉴权 |
| --- | --- | --- |
| 对话 | `POST https://workrally.qq.com/api/llmproxy/chat/completions` | `Cookie: <登录 Cookie>` + `Authorization: Bearer rally-proxy`（固定字面量） |
| 模型清单 | `GET /api/wuji/desktopModels` | 同上 |
| 账号信息 | `GET /zenstudio/api/user` | 同上 |

请求体会被包装成桌面端的样子（`lib/request.mjs` 的 `venusWrapBody`）：

- 补齐 `project_id` / `session_id` / `run_id` / `agent_id`（`workrally-desktop`）/ `source`；
- 按模型家族合并 `extra_params`：claude、deepseek 默认开启思考并给 `reasoning_effort: high`；GLM / Qwen / Kimi / MiniMax / Hunyuan 只开 `thinking_enabled`；gemini-3 用 `reasoning_effort: medium`；`-external` 模型不去动思考开关；
- 思考模式下 `temperature` 固定为 1、删除 `top_p`、`tool_choice` 从 `required` 降级为 `auto`；claude 模型不发 `temperature`；
- `max_tokens` 缺省按 8192 补齐；gpt-5 系列改名为 `max_completion_tokens`；
- claude 模型打上 `cache_control` 断点，gemini 模型的工具 schema 按 Gemini 规则清洗。

`session_id` 优先取 magpie 的会话 id（`chat.headers` 注入的 `x-workrally-session`），因此同一段对话在 WorkRally 侧也是一个会话。

## 登录失效

WorkRally 没有 refresh token：登录态就是一串 Cookie。插件对上游的 401 / 403 做判断并告诉 magpie 该怎么处理：

| 上游回答 | 结果 |
| --- | --- |
| 401 / 403 且内容指向登录、令牌、会话 | `X-Magpie-Sign-In: expired`，账号被标记为需重新登录 |
| 401 但只提到模型不可用 | `X-Magpie-Sign-In: kept`，账号不变，请求交给网关故障转移 |
| 429 / 5xx | 原样返回，由网关换账号或稍后重试 |
| 网络异常 | 返回 502，网关继续故障转移 |

重新登录这个账号即可恢复（`magpie plugin login workrally`）。

## 用量卡片

WorkRally 桌面端的额度（积分）只在 WorkRally 自己的界面里显示，没有可读的接口，因此插件**不会编造额度窗口**：卡片显示账号名、组织名，以及该账号可用的内置模型数量。为了不干扰路由判断，这个窗口标了 `aside`（只展示，不参与路由）。

## 隐私与安全

- 登录态保存在 magpie 的 `plugin-auth.json`（magpie 以 600 权限保存）；插件不读、不写、不打印 Cookie，日志里只有状态码。
- Agent 自己带的 `Authorization` / `Cookie` / `x-api-key` 等凭据在转发前全部剥离，换成本账号的登录态。
- 只转发到 `/api/llmproxy/chat/completions`；其他路径直接 404，不会被当作通用代理使用。
- 本插件只使用你自己账号的正常额度，不绕过计费、风控或签到机制。

## 排错

| 现象 | 处理 |
| --- | --- |
| `没找到 Edge 或 Chrome` | 安装 Edge/Chrome，或用 `WORKRALLY_BROWSER` 指定路径 |
| 登录窗口打开后一直等不到结果 | 在窗口里完成登录；回调域必须是 `workrally.qq.com` |
| `WorkRally 拒绝了这次登录的 Cookie` | 换回正常登录方式重试；若 WorkRally 改版，见下方"维护" |
| 账号被标记"需要重新登录" | Cookie 失效，重新登录该账号 |
| 模型列表回到内置清单 | 读不到 `/api/wuji/desktopModels`，账号本身仍可用 |

## 维护

协议是抓 WorkRally 桌面端得到的，没有公开文档。若 WorkRally 改版导致登录或对话失效，按同样的方法重新核对：

1. 解开 WorkRally 桌面端的 `resources/app.asar`；
2. 在 `.vite/build/main.js` 中搜索 `api/llmproxy`、`desktopModels`、`tviLoginCallback`、`venusWrapBody`/`resolveBuiltinRequest`；
3. 更新 `lib/config.mjs`、`lib/request.mjs` 与 `test/` 中的对应断言。

## 许可

MIT。本插件与腾讯 WorkRally 无隶属关系。
