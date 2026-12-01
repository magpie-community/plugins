# 星驰历史归档 · Magpie 插件

[![Tests](https://github.com/gungod-99/magpie-xingchi-session-reset/actions/workflows/test.yml/badge.svg)](https://github.com/gungod-99/magpie-xingchi-session-reset/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/gungod-99/magpie-xingchi-session-reset)](https://github.com/gungod-99/magpie-xingchi-session-reset/releases/latest)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-287a66)](https://usemagpie.ai/docs/plugins)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**适用于 Magpie 网关的第三方 Responses 中间件插件**，包名为 `xingchi-session-reset`，当前版本 `0.3.1`。针对星驰 API 实测的 `session_turn_limit_exceeded`，在历史接近原生模型输出项上限时保留原始用户要求及顺序，把较早的助手与工具记录转为有限的续接检查点，同时保留近期原生消息和完整工具配对。

Magpie gateway middleware for Xingchi API. Keeps ordered user requirements and bounded continuation checkpoints while preserving recent native tool-call pairs. This is an independent community plugin, not an official Magpie or Xingchi product.

`0.3.1` 基于朋友提供的 `0.3.0` 续接方案，修复旧归档指令角色提升、带会话引用的完整旧归档被误拒绝、数组形式的失败计划被采信三项问题。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 安装

### 在 Magpie 中点击安装

1. 打开 **Plugins → Discover → Unofficial, on GitHub**（插件 → 发现 → GitHub 非官方插件）。
2. 找到 **星驰历史归档 · Magpie 插件**，仓库为 `gungod-99/magpie-xingchi-session-reset`。
3. 点击 **Install / 安装**。默认对供应商 ID `xingchiapi` 生效。

本仓库已按 Magpie 官方机制配置 `magpie-plugin` GitHub topic，仓库根目录包含完整 `package.json` 和中间件入口，无需安装时构建。GitHub 搜索索引和 Magpie 最多约十分钟的缓存可能使新仓库延迟显示；找不到时直接使用下面的一条命令。

> Magpie 的 `magpie://plugin?name=…` 外部链接目前只接受 npm 包名，不接受 GitHub 仓库。此项目尚未发布到 npm，因此不提供无法工作的深链接按钮。上面的 Magpie 发现页 Install 与下面的 GitHub 安装命令均不依赖 npm 发布。

### 一条命令安装

前提：已经安装 Magpie，且 `magpie` 命令可用。

```sh
magpie plugin add github:gungod-99/magpie-xingchi-session-reset
```

插件沿用 Magpie 已有供应商的鉴权，不需要另填 API Key。若供应商 ID 正是 `xingchiapi`，使用默认配置即可。下载 Release 源码 ZIP 后，Windows 用户也可双击根目录的 `install.cmd`；命令不在 PATH 时见[安装配置教程](docs/安装配置教程.md)。

### 配置

先用 `magpie providers` 查看供应商 ID。显示名称“星驰 API”和实际 ID 可能不同。按需替换 `xingchiapi`：

```powershell
magpie plugin options xingchi-session-reset '{"all":false,"providers":["xingchiapi"],"maxModelTurns":80,"keepRecentModelTurns":24,"dropReasoning":true,"diagnostics":false}'
```

Windows PowerShell 5.1 的 JSON 参数传递与新版 PowerShell 不同，推荐使用自带脚本配置：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -ProviderId xingchiapi
```

检查加载：

```sh
magpie plugin list --json
```

`middleware` 应出现本插件、`onRequest` 和 `onProvider`，并且没有加载错误。CLI 新进程计数为零不代表应用未经过插件。完整教程见 [docs/安装配置教程.md](docs/安装配置教程.md)。

## 工作方式

- 默认在达到 80 个非检查点原生模型输出项时触发，保留近期 24 个原生输出项。
- 用户原始任务、追加要求、修正及停止指令保持原生 `user` 角色和先后顺序，最新请求可以结合此前要求理解。
- 较早的助手和工具正文转换为一个 assistant 续接检查点：最多保留六条工具结果摘录、两条助手进度及有限的已报告计划，不另调用模型摘要。
- 固定续接规则区分历史观察和当前任务，要求结合近期原生工具结果继续未完成步骤；检查点不是重新执行旧操作的清单，也不是独立完成证明。
- 工具调用及结果按 `call_id` 配对，切分点不穿过调用配对；未完成调用留在原生历史。
- 外层真实系统和开发者指令、图片和文件等非文字内容，以及原生 `compaction` 数据保留；旧归档内部的数据不会提升为原生高优先级指令。
- 去掉历史会话引用、可移植消息 ID 和旧推理密文；不递归删除业务工具载荷中的 `id` 或 `encrypted_payload`。
- 完整的旧 `history-v1` 归档可以迁移，带过期会话引用也可识别；只剩计数的旧归档保留正文缺失标记，不编造内容。只有服务器引用、缺少内联历史时，直连供应商路径拒绝为 409。`item_reference` 不会直接丢弃。
- `/responses/compact` 原样放行。

检查点消息标记：

```text
[Session continuation checkpoint]
```

## 参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `providers` | `["xingchiapi"]` | 实际供应商 ID，也接受 `magpie:xingchiapi` |
| `all` | `false` | 对全部 Responses 供应商应用，通常不启用 |
| `maxModelTurns` | `80` | 触发阈值，整数 2–95 |
| `keepRecentModelTurns` | `24` | 保留近期原生输出项，正整数且小于阈值 |
| `dropReasoning` | `true` | 删除历史 reasoning；false 时也只保留可读摘要 |
| `diagnostics` | `false` | 记录版本和处理计数，不记录正文、密钥或工具参数 |

工具调用也保守计为模型输出项，所以计数不等于用户消息次数。

诊断中 `modelTurnsBefore/After` 表示不含检查点的原生模型输出项，`checkpointMessagesBefore/After` 单独统计检查点，`modelItemsSentBefore/After` 表示两者合计。例如保留 24 个近期原生输出项并加入一个检查点时，实际模型项合计为 25，不能把 24 当成实际发送总数。

## 验证与限制

本版回归覆盖三项审查修复、用户要求顺序、接受和拒绝的计划更新、重复归档、双钩子幂等、工具配对、媒体保留及诊断计数。2026-12-01 的执行状态和结果见[验证报告](docs/验证报告.md)。

2026-11-27 对 `0.2.0` 的历史验收曾确认：未过滤的 101 条助手消息返回 HTTP 400 `session_turn_limit_exceeded`；经旧版处理后，101/250 条合成历史在星驰 API 和本地 Magpie 网关可生成完整答案。这些是旧版的合成请求测试，**不是本版实测，也不是 250 次连续真实模型调用**。

`0.3.1` 使用有损的有限检查点，**不会完整保存旧助手正文、全部工具参数或全部工具结果**。检查点只保留有限摘录；原生角色布局、推理状态和模型效果可能变化。用户要求、近期记录和媒体仍占用 token，用量变化取决于实际内容，也不改变账户额度、计费、上下文窗口或其他上游限制。

仅覆盖进入 Magpie 中间件链的 Responses 流量。没有实测 WebSocket、原生压缩上游续接、多模态上游续接。大量原生媒体或待完成工具无法安全归档时需要客户端压缩。`onProvider` 不能强制拒绝；无法转换时宿主可能按原请求继续处理。

历史兼容性验收环境为 Magpie `0.1.4966`、Bun `1.4.5`，本版环境与执行状态以验证报告为准。插件没有运行时第三方依赖，不读取本地 Codex 会话文件。

## 更新、停用与卸载

```sh
magpie plugin update
magpie plugin off xingchi-session-reset
magpie plugin on xingchi-session-reset
magpie plugin rm xingchi-session-reset
```

`update` 会更新所有已装插件，执行前按自己的需求备份。已有本地 tgz 版本的迁移与回滚方法见安装教程。

## 开发与打包

安装 [Bun](https://bun.sh) 后：

```sh
bun test ./index.test.js
bun pm pack --destination ./dist
```

测试覆盖有损检查点、原输入不变、旧归档迁移、计划更新结果、工具配对、重复处理、指令与媒体保留、供应商匹配和不可迁移引用。GitHub Actions 执行同一套离线测试，不使用 API 密钥。

本机已有星驰供应商和运行中的 Magpie 网关时，可执行合成续接验收：

```sh
bun run verify:gateway --report verification.json
```

脚本默认请求 `http://127.0.0.1:3425/v1/responses`，模型为 `xingchiapi/gpt-6.1-sol`；可通过 `MAGPIE_GATEWAY_URL`、`MAGPIE_TEST_MODEL`、`MAGPIE_GATEWAY_API_KEY` 环境变量覆盖。它发送两个合成场景，只让模型报告下一步，不执行文件操作。直连上游时需设置相应地址、模型、密钥，并加 `--transform` 先应用本版转换；报告仅保存状态和计数，不保存凭据。真实请求会使用所配置供应商。

## 参考与许可证

- [Magpie 官方插件文档](https://usemagpie.ai/docs/plugins)
- [官方 GitHub 发现机制实现](https://github.com/yetone/magpie/blob/main/internal/plugin/github.go)
- [官方外部插件链接约束](https://github.com/yetone/magpie/blob/main/docs/reference.md#plugin-links)
- [MIT](LICENSE)
