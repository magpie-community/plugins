<div align="center">

<img src="icon.png" width="132" height="132" alt="magpie-doubao">

# 🐟 magpie-doubao

### Let an agent on the Magpie gateway call Doubao Work's cloud.

**A Doubao Work cloud-calling provider for the Magpie gateway.**<br>
An agent sends one OpenAI request; Doubao Work runs it in its own cloud sandbox — up to 6 hours, files attached, clarification answered back, artifacts retrieved — with no desktop app and no macOS/Windows requirement.

[![npm](https://img.shields.io/npm/v/magpie-doubao?color=111111&logo=npm&logoColor=white)](https://www.npmjs.com/package/magpie-doubao)
[![downloads](https://img.shields.io/npm/dm/magpie-doubao?color=111111)](https://www.npmjs.com/package/magpie-doubao)
[![magpie](https://img.shields.io/badge/magpie-community%20plugin-blueviolet)](https://usemagpie.ai/docs/plugins)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)
[![platform](https://img.shields.io/badge/Windows%20%C2%B7%20macOS-x64-4F46E5)](#)

**[核心能力](#核心能力)** &nbsp;·&nbsp; **[边界说明](#边界说明)** &nbsp;·&nbsp; **[测试与目录](#测试与目录)** &nbsp;·&nbsp; **[发布与提交约定](#发布与提交约定)**

> **⚠️ Honest note — read this before installing.** This is an unofficial plugin against Doubao Work's private client protocol; an upstream change can break it without notice. **Task mode sends real requests to Doubao's servers**: `doubao_office_task: true` makes Doubao's cloud sandbox run commands and read the files you attach, on their infrastructure, charged to your account — it is not a local simulation. **Your vault account can be rate-limited or asked to verify**: Doubao sometimes responds with a verification challenge, and the plugin then refuses to keep hitting upstream until you clear it by hand in the browser; no retry loop will fix that. **The gateway writes to local disk**: task records, and an append-only event log of task progress, live under `~/.local/state/magpie-doubao-gateway` (or `$DOUBAO_GATEWAY_DATA`) until they age out. Credentials stay in the plugin's own vault and are never written to the gateway folder.

</div>

**无需安装豆包客户端，让底层 Agent 通过 magpie 网关调用豆包对话与云端沙箱任务模式。**

基于 MIT 开源项目 [miaocell/magpie-doubao-work-auth](https://github.com/miaocell/magpie-doubao-work-auth) 构建，针对「底层 Agent 派发云端沙箱工作任务」补全了长连接传输、非图片附件上传、澄清回填与产物下载闭环。

**使用前必须知道的边界**：本插件是豆包工作客户端私有协议的非官方接入，上游一改就可能失效。**任务模式会真机请求豆包服务器**——开了 `doubao_office_task: true`，命令是你的豆包云端沙箱里跑的，你附上的文件也上传到那边，用的是你的账号额度，不是本地模拟。**账号可能被风控**：豆包会要求人工验证，验证前插件不会继续打上游，重试没用，需要在浏览器里手动过掉。**网关会落盘**：任务记录与任务事件日志写在 `~/.local/state/magpie-doubao-gateway`（或 `$DOUBAO_GATEWAY_DATA`），按保留期自动清理；凭据只留在插件自己的保管库里，不写进网关目录。

## 核心能力

- **对话与工具调用**：OpenAI `/v1/chat/completions` 与 Codex `/v1/responses`，支持流式、推理档位与 `tool_calls`。
- **图片与文件附件**：
  - 图片（png / jpeg / webp / gif，≤ 20MB）：通过 `image_url` 上传，只接受 `data:` URL、纯 base64 字符串和公网 `http(s):` 地址；本地路径、`file://` 与内网地址会被拒绝。
  - 非图片文件（PDF / Word / TXT / ZIP 等，≤ 200MB，> 5MB 自动走三阶段分片上传）：Chat Completions 支持 `type: "file"` / `type: "file_url"`，Responses 支持 `input_file`。
- **云端沙箱工作任务（`doubao_office_task: true`）**：
  - 底层 Agent 在请求顶层或 `extra_body` 传入 `doubao_office_task: true`，由豆包云端沙箱执行命令、读取上传附件、读写文件并生成图片。
  - `doubao_enable_sandbox: true`（顶层或 `extra_body`，默认 `false`）把 `client_option.enable_sandbox` 置为 `true`；`doubao_task_input`（对象或 JSON 字符串，默认 `{"project_context":{}}`）透传 `task_input_json`，用于续跑已有沙箱工作区时带上 `agents_md` / `home_dir` 等环境信息。注意：只开沙箱开关、不带服务端分配的 `sandbox_id` 是否被接受，尚未线上验证。
  - `/chat/completion` 走自建 `node:https` 流式传输，规避 Node 内置 fetch 的 300 秒静默断流，对齐上游 6 小时任务上限。
  - 正文与进度/结果分离，末尾通过 `## 任务执行记录` 交付 `### 进度`、`### 工具结果`（兼容 `display_content` 与 `content` 两种格式）以及 `### 产物文件`（`10020` 下载链接与 `uri`）；意外截断时保留已收到的正文/图片并附 `stream_truncated` 标记。
- **澄清回填（`10082`）**：支持流中途 `onAskHuman` 回调旁路回填，或返回 `409 task_interaction_required`（含 `clarify_id` 与 `questions`）后调用 `POST /v1/doubao/ask_human` 按选项回填（自由文本答案因抓包未出现字段名，传入会明确报 `400 free_text_unverified`）。暂存的澄清块有效期 30 分钟，过期回 `410 clarify_expired`；调用方自带 `raw_block` 时不受此限。
- **沙箱产物拉取**：支持直接下载 `10020` 返回的签名 HTTPS 链接，或调用 `POST /v1/doubao/fetch_file`（过期时自动通过 `/alice/message/get_file_url` 刷新下载链接）及 `POST /v1/doubao/sandbox_files`。
- **多账号、额度与风控**：DPAPI / AES-256-GCM 加密保管库、多账号冷却隔离、临时会话租约与延迟清理、只读签到状态展示（保管库在 `%LOCALAPPDATA%\magpie-doubao`；0.2.2 及更早版本的 `magpie-doubao-work-auth` 目录不会自动迁移，升级后重新登录一次即可）。
- **模型列表走缓存**：`provider.models` 默认读会话上的 300 秒目录缓存（刷新失败另有 10 分钟退避），反复打开模型列表不再每次都打上游。要立即拉最新目录：设 `DOUBAO_MODELS_REFRESH=1`，或用 `auth.loader()` 返回的 `catalog({ refresh: true })`。
- **重新登录 15 秒内生效**：会话最多每 15 秒重读一次保管库（`READY_TTL_MS`），重新登录后新 Cookie 不用再等一分钟。

## 边界说明

- **执行位置**：任务跑在豆包云端托管沙箱内，看不到本机文件，也不驱动「云电脑」设备；需要分析资料请随消息或文件附件传入。`client_option.enable_sandbox` 默认 `false`，可用 `doubao_enable_sandbox: true` 打开（线上是否接受「只开开关不带沙箱 id」待验证）。
- **一次性会话**：工作任务每次都会新建会话，不复用上下文；禁止与 OpenAI `tools` 或非 `text` 的 `response_format` 同用（返回 `400 incompatible_task_mode`）。
- **未覆盖真网的场景**：`10082` 澄清自由文本答案字段名尚未捕获，暂不支持自由文本作答；> 5MB 三阶段分片上传已在真机验证（6MB 文件上传成功，见 `../DELIVERY.md`）。

## 测试与目录

零外部依赖（Node.js ≥ 20）：

```sh
node --test "test/*.test.mjs"
```

| 路径 | 说明 |
| --- | --- |
| `index.mjs` | magpie 插件入口（`config` / `auth` / `provider`） |
| `lib/chat.mjs` | `/chat/completions`、`/responses` 及 `/ask_human`、`/fetch_file`、`/sandbox_files` 端点 |
| `lib/protocol.mjs` | OpenAI ↔ 豆包请求体组装（含工作任务字段与附件收集） |
| `lib/stream.mjs` | SSE 事件流解码（`10019`、`10020`、`10010`/`10084`/`10085`、`10082` 与截断恢复） |
| `lib/session.mjs` | 账号会话、Cookie jar、串行锁与 `node:https` 长流传输 |
| `lib/image.mjs` / `lib/image-source.mjs` | 图片（20MB）与通用文件（200MB / 5MB 分片）上传 |
| `lib/ask-human.mjs` | `10082` 澄清问题抽取与选项回填构造 |
| `lib/sandbox-files.mjs` | `10020` 产物解析、`/alice/message/get_file_url` 刷新与下载、`/alice/office/file_sync/get_files` 查询 |
| `lib/lease.mjs` | 临时会话租约、崩溃兜底与任务延迟清理 |

## 发布与提交约定

发布由仓库根的 `.github/workflows/publish.yml` 完成：推送到 `main`（或手动 `workflow_dispatch`）时，`scripts/publish.mjs` 先拿 `package.json` 的版本号查 npm registry——

- **已发布** → `publish=false`，后续所有步骤（两套测试、npm 发布、GitHub Packages 镜像）全部跳过。重复推 main 是空操作，不会失败。
- **未发布**（`404`）→ `publish=true`，跑插件全套（`magpie-doubao/test/*.test.mjs`）与网关全套（`gateway/test/*.test.mjs`），任一失败即中止，绝不带着失败发布。
- **查不到 / 网络错误** → 直接退出非 0，**不会**把「不确定」当成「未发布」，避免重复发布报错。

本地可先跑门禁（不会真的发布）：

```sh
node scripts/publish.mjs
```

**提交信息格式**：后续 commit 统一用 `版本号: 一句话变更`，冒号前是这次改动对应的版本号。功能变更与 CI / 发布变更分开提交，例如：

```
0.2.0: 任务进度 SSE 与可回放事件日志
ci: 对齐 squeeze 的发布工作流与门禁
```

## 许可与致谢

MIT License。核心认证、模型解析、额度/签到、会话管理与基础流协议源自 [miaocell/magpie-doubao-work-auth](https://github.com/miaocell/magpie-doubao-work-auth)，详见 [CREDITS.md](CREDITS.md) 与 [LICENSE](LICENSE)。
