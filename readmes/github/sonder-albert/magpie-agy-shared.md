# Antigravity Shared ACP

[English](README.en.md) · 非官方 Magpie 供应商插件 · ID：`agy-shared`

让 Swarm 的不同分支共用一个 Antigravity CLI 聊天进程。每个分支有单独的 ACP 会话、消息流、工具目录和回调。某个分支等待工具时，其他分支可以继续。

## 使用

1. 推荐使用 Antigravity CLI 1.6.5 或更新版。在 Magpie → 插件中按 GitHub 仓库安装 `github:sonder-albert/magpie-agy-shared`。
2. 添加 **Antigravity Shared ACP**。如果这台电脑只有一个已登录的 **Antigravity (agy TUI)** 账号，可明确选择关联它，沿用其本地登录目录。新登录、账号不唯一或不想共享登录状态时，选「使用 Google 登录」。
3. 在主任务、子代理或路由组中选 `agy-shared/` 开头的模型，例如 `agy-shared/gemini-4-neon`。原来的 `agy-tui/` 不会自动切换。

也可以通过 CLI 安装：

```sh
magpie plugin add github:sonder-albert/magpie-agy-shared
magpie plugin login agy-shared
```

在 Codex 中需要可见的子线程时，请明确让 Codex 用内置的 `spawn_agent` 创建子代理，并在原线程汇总。子代理可以单独选择 `agy-shared/` 模型。Codex 记录父子关系和每个子线程的结果，插件只处理模型请求。直接在 agy 内部创建的任务不会自动注册为 Codex 子线程。

## 共享的边界

- 同一个插件宿主内，每个账号按需启动一个 `agy acp --process-per-session=false`。共享模式默认不限制同时请求、会话或等待工具的数量。等待不占一个独立终端。手动设置的网关上限、机器资源和上游配额仍会限制实际吞吐量。额度检查、版本检查、登录和生图可能短暂另起进程。
- 只在本机回环地址接收 MCP 回调，用独立随机密钥和会话 ID 验证归属。工具表随会话给出；公共目录只暴露一个通用入口。客户端保留完整消息和工具调用 ID，按调用者、会话和子代理续接。
- 最后一个在途请求结束后，聊天进程空闲 60 秒退出。取消单路不会杀掉其他会话。进程崩溃会影响当时所有在途请求，新请求会重建进程。
- `AGY_TUI_MAX_PARKED`（正整数，默认不限）和 `AGY_TUI_PARK_TIMEOUT_MS`（默认一小时）控制等待队列。CLI 的 MCP 超时也可能先到。ACP 模式不支持视频输入；视频请用原 TUI 插件。恢复原路线时将模型选回 `agy-tui/`，再停用本插件即可。
- 会话续接在 macOS arm64、Magpie 0.1.8055、agy 1.6.6 上实测。其他平台尚未实测。

关闭会话失败或创建会话超时后，新请求会启动替代进程。旧进程会等其他会话结束再退出，期间两个进程可能短暂并存。退出或更换登录时，该账号的新旧进程都会结束，包括正在等待工具的会话。

## 会话续接和缓存

客户端仍需发送完整历史。插件按登录身份、调用范围、模型和推理级别、工具、搜索设置、历史内容及最后一条回答匹配。匹配后只将新增消息传入原生会话，沿用同一工具服务。两个分支同时从同一条回答继续时，只有一个能接手原会话。改写历史、客户端压缩后替换前文、缺少调用范围或无法安全追加时，插件按请求重新构建上下文。带有临时文档的会话不会留用。

每个账号最多保留 32 个已答复的会话索引，保留期为一小时。索引只在插件进程内，原生历史保存在 agy 自己的会话目录。在线会话等待下轮输入时仍可接收 MCP 通知并返回通用工具目录，此时不能执行工具。这样其他分支活动时，agy 仍能保留该会话的工具说明。

聊天进程退出后，若原生历史仍在，插件可用 `session/resume` 恢复会话。agy 会将工作目录写入系统指令。空闲退出时会删除临时目录，重启时在原路径新建空目录，路径被占用则另选新路径。设置 `AGY_TUI_CARRY=0` 可关闭完成答复后的续接。

服务端决定缓存命中量，匹配前缀不保证命中。按 token 统计时，用各请求 `cached_tokens` 之和除以 `input_tokens` 之和，后者已包含缓存读取。原生压缩会重写历史前缀，压缩请求的用量也会计入。

图片和超过 10,240 字节的工具文本会在原调用等待期间通过 `session/prompt` 追加，超长文本按 UTF-8 字节分段。追加成功后才向 MCP 返回简短的引用。无法追加时走历史重建路径。等待队列保留用于核对前缀的哈希和有上限的文本。

## 共享 ACP 长对话

本地修订版使用同一个 `agy acp --process-per-session=false` 进程。单条文本超过 180,000 UTF-8 字节时，先像 TUI 一样写入本次请求独立的历史步骤，然后用 `session/resume` 载入，只把最后一段交给 `session/prompt`。需要支持恢复会话的 agy 和可写的本地会话目录。恢复失败会报错。超出模型窗口时返回 `context_length_exceeded`。压缩沿用客户端和 agy 的原生行为，超长历史的早期细节可能丢失。

随包网关中间件只处理模型名以 `agy-shared/` 开头的 Responses 和 Chat 请求。在转给插件前，按原供应商策略保留最近最多 3 张、合计 4 MiB 的历史内嵌图片，其余用文字占位。保留当前轮的图片和工具结果。中间件不修改本地聊天记录。

## 真实端到端验证

在 macOS 或 Linux 上实测进程切换时，将 `AGY_PATH` 设为 agy 的绝对路径，将 `MAGPIE_E2E_HOME` 设为系统临时目录下的一次性测试目录。在该目录对应的用户环境安装本地插件，仅登录 `agy-shared`。测试 `relink` 时使用关联 TUI 账号的登录方式。在包目录运行 `python3 test/lifecycle.e2e.py agy-shared close new resume relink logout`。脚本会启动独立的本机网关，暂停真实测试子进程以触发超时，核对原工具调用的返回值。**会消耗模型额度，最后会退出测试账号。**

仅在已登录的专用本机网关执行。**会消耗模型额度**。在仓库根目录运行：

```sh
MAGPIE_E2E_URL=http://127.0.0.1:3425 node test/swarm.e2e.mjs 65
```

长上下文测试使用真实服务，按需选择运行。以下命令要求设置 `MAGPIE_E2E_URL` 指向专用本机网关。`codex-*` 测试还要求 `MAGPIE_E2E_CATALOG` 指向 Magpie 生成的 Codex 模型目录 JSON，并在 PATH 中提供 Codex CLI。百万窗口测试会消耗较多额度。

```sh
node test/history-images.e2e.mjs codex 6 5
node test/context.e2e.mjs tool 5 240000
node test/context.e2e.mjs pictures 1 330000
node test/context.e2e.mjs window 1 1490000
node test/context.e2e.mjs compact 1 1435000
export MAGPIE_E2E_MODEL=agy-shared/gemini-4-neon
node test/codex-agents.e2e.mjs follow
node test/cache.e2e.mjs siblings 12000 3
node test/codex-window.e2e.mjs 987000 auto 18000 1000000 dense
```

`codex-agents` 使用临时 Codex 线程，检查两个子线程的模型、并发、独立答案和父线程汇总。加上 `follow` 后会在同两条子线程各追问一次。它不会在桌面留下会话。`siblings` 逐个启动分支，再并发检查之前已答完的分支能否继续调用工具。`dense` 以交替字母和数字生成测试数据，在 Codex 单次输入限制内触达百万 token。单次报告超过模型上限时保留累计用量，计算窗口峰值时将其排除。

测量缓存时显式设置 `MAGPIE_E2E_MODEL`。命令中的长度参数指随机填充的字符数，实际 token 数以服务端用量为准。最后一条命令使用 Codex app-server，指定用户填充量、自动压缩模式、工具返回填充量和最低峰值 token 数。它沿用目录中的压缩阈值。

```sh
export MAGPIE_E2E_MODEL=agy-shared/claude-sonnet-5-5
node test/cache.e2e.mjs turns 120000
node test/cache.e2e.mjs mixed 30000 5 220000
node test/cache.e2e.mjs fork 24000
node test/cache.e2e.mjs idle 24000
node test/cache.e2e.mjs compact 200000
export MAGPIE_E2E_MODEL=agy-shared/gemini-4-neon
MAGPIE_E2E_EFFORT=high node test/cache.e2e.mjs series 1040000
MAGPIE_E2E_EFFORT=high node test/cache.e2e.mjs native 1489000
node test/codex-window.e2e.mjs 352000 auto 47000 272000
```

直接对照官方 ACP 时，另设 `MAGPIE_E2E_AGY` 为官方 CLI 路径，`MAGPIE_E2E_ACCOUNT` 为隔离测试 HOME 下已登录的测试账号目录。运行 `node test/direct-cache.e2e.mjs high 150000`。脚本在两条路径中发送相同的随机文本，分别核对每轮回答和用量。

脚本使用真实 HTTP 流式请求。每路先让模型携带专属参数调用同名工具，再由客户端现场生成随机标记。等全部请求到达后，逆序提交工具结果，检查每路参数、调用 ID、流内容和最终标记。可设置 `MAGPIE_E2E_MODEL` 指定另一模型。

0.1.1 真实网关实测：65 路同时在途，全部到达工具等待点，逆序回传后 65 个标记全部正确。130 次请求均为 HTTP 200，共 26 秒。单个聊天进程采样 RSS 峰值约 508 MiB。实际吞吐量与内存取决于配额、上下文和工具大小。

基于 [magpie-community/plugins 的 agy-tui 0.1.125](https://github.com/magpie-community/plugins/tree/933029d7928ea6220c826d290c2f62335a9a0db4/packages/agy-tui) 和[上游提案 #3129](https://github.com/magpie-community/plugins/pull/3129)。保留原作者的 [MIT 许可证](LICENSE)。本版本使用独立的供应商 ID，默认启用共享 ACP，非 Google 或 Magpie 官方发布。
