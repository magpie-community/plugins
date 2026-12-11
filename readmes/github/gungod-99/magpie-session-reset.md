# 会话历史保护 · Magpie 插件 (`magpie-session-reset`)

[![Tests](https://github.com/gungod-99/magpie-session-reset/actions/workflows/test.yml/badge.svg)](https://github.com/gungod-99/magpie-session-reset/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/gungod-99/magpie-session-reset)](https://github.com/gungod-99/magpie-session-reset/releases/latest)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-blue)](https://usemagpie.ai/docs/plugins)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Magpie 多中转站 Responses 中间件与原生风格插件页面**，包名 `magpie-session-reset`（原名 `xingchi-session-reset`），版本 **0.6.0**。适用于任何存在单会话轮次上限（如 100 轮模型回复限制或用户轮次限制）的 Responses 中转站（已实测适配 Chat、星驰、Omni 等多家供应商），在接近上限时按分段 Epoch 无损滚动归档较早历史，保留完整上下文、工具参数与结果、任务顺序以及分段内高提示词缓存命中率，让长对话持续工作而无需频繁 `/new`。

在 Magpie 的 **会话历史保护** 页面仅显示当前已开启的供应商，支持一键勾选启用、实时搜索、右侧精简面板调整轮数，并提供可分页查看、展开详情与单条/批量删除的 **历史与日志** 面板。

Multi-provider Magpie Responses middleware, observer hooks, and native-style local service page (`page.service`) for epoch-aligned, cache-friendly, lossless ordered text-history archives (`history-v5`). Lists only currently enabled Magpie providers, records paginated & deletable rollover/diagnostic logs without storing prompt bodies or keys, and enforces both model-turn and user-turn budgets. Independent community plugin; not an official Magpie or relay product.

## 安装

在 Magpie 中打开 **Plugins → Discover → Unofficial, on GitHub**，找到仓库 `gungod-99/magpie-session-reset`，点击 **Install / 安装**。本仓库使用官方 `magpie-plugin`、`magpie-page` GitHub topics；搜索索引和发现页缓存可能延迟显示。

也可一条命令安装：

```sh
magpie plugin add github:gungod-99/magpie-session-reset#main
```

Windows 用户可下载 [main 源码 ZIP](https://github.com/gungod-99/magpie-session-reset/archive/refs/heads/main.zip)，解压后双击 `install.cmd`。离线安装与从旧包名 `xingchi-session-reset` 迁移的方法见[安装配置教程](docs/安装配置教程.md)。

## 页面配置与历史日志

### 1. 规则配置（仅显示已开启供应商）

1. 安装并启用插件，打开 Magpie 左侧栏的 **会话历史保护** 页面。
2. 左侧列表通过本机网关 `/v1/models` 实时同步，**仅显示当前已开启的供应商**（自动排除已关闭供应商），并标注模型数量与 `Responses` 协议标识。
3. 直接勾选左侧复选框即可一键按默认 `80 / 24` 启用保护，点击任意行可在右侧面板自定义触发轮数、保留近期轮数、启用状态与是否移除历史推理块，底部点击 **保存更改** 即刻生效。

![Magpie 中的供应商规则配置页面](docs/rules-page.jpg)

### 2. 历史与日志（分页查看、展开详情、单条/批量删除）

切换到顶部的 **历史与日志** 标签，可实时查看每一次滚动归档、错误或诊断透传记录：
- 支持按 `全部 / 滚动归档 / 诊断日志 / 错误` 与供应商筛选；
- 点击单行展开查看 `Epoch`、模型项前→后、用户轮次前→后、归档条数、缓存键轮换、Token 命中率与耗时；
- 支持 **单条删除**、**清空当前筛选** 以及 **分页浏览（10 / 20 / 50 条/页）**；
- 本地日志存于 `~/.config/magpie/session-reset/events.jsonl`，**绝不记录对话正文、工具参数或 API Key**。

![Magpie 中的分页历史与日志页面](docs/history-page.jpg)

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| 触发轮数 | 80 | 同时约束模型输出项数与用户轮次，达到该阈值时按分段 Epoch 滚动，整数 2–95 |
| 保留近期轮数 | 24 | 每次分段滚动后至少保留的近期原生轮数，正整数且小于触发轮数 |
| 移除历史推理块 | 开启 | 多 Key 轮询中转站建议开启以防跨账号推理密文报错；关闭后仍会清理绑定密文并保守计入模型项预算 |
| 启用此规则 | 开启 | 关闭后暂不处理该供应商 |
| 记录全部诊断日志 | 关闭 | 关闭时仅记录滚动归档与错误；开启后同时记录未滚动请求统计 |
| `port`（插件选项） | `3489` | 本地回环页面服务端口，如与系统保留端口冲突可在插件选项修改 |

## 核心机制

- **分段 Epoch 稳定归档（大幅提升长会话提示词缓存命中）**：无状态确定性分段（默认 80/24 下步长 `step = 55`）：
  - **Epoch 0（1–79 轮）**：历史原样发送，保留原始 `prompt_cache_key`。
  - **Epoch 1（80–134 轮，连续 55 轮）**：归档前缀字节级完全不变，原生近期历史从 24 轮自然增长至 78 轮（+1 条归档 = 79 < 80），`prompt_cache_key` 确定性切换为 `...-e1`，实测同分段续轮缓存命中率可达 **91.6%**。
  - **Epoch 2（135–189 轮）**：前进至下一个分段，原生轮次回到 24 轮，归档前缀与 `...-e2` 再次稳定 55 轮，以此无限续接。
- **双维度轮次保护（模型输出项 + 用户轮次）**：同时统计模型输出项（助手回复、工具调用、`mcp_approval_request` 及关闭 `dropReasoning` 时保留的推理摘要）与用户消息轮次，任意一侧达到阈值即触发安全滚动。
- **完整工具与 MCP 审批边界**：保持并行工具调用与 `mcp_approval_request` / `mcp_approval_response` 完整配对不被切分；推理摘要与其紧邻模型输出保持在同一侧。
- **严格指令顺序与零重复执行**：续接策略自动插入在开头 `system` 指令之后；同一请求周期内 `onRequest` 与 `onProvider` 通过 `ctx.state` 去重跳过重复序列化；支持 `magpie/<provider>/<model>` 路由前缀。
- **与客户端压缩互补，实现不断线长会话**：在 token 未达窗口上限前，通过无损归档突破 100 轮限制；接近窗口上限时，`/responses/compact` 原样放行并保留原生 `compaction` 锚点，搭配 Magpie 默认的 `compaction=magpie` 实现无限续接而无需 `/new`。
- **完整兼容历史格式**：向后兼容旧版 `xingchi-session-reset/history-v4`、`history-v1` 及 `continuation-v1` / `history-v2` / `history-v3` 归档与旧版 `providers`/`all` 配置迁移。

## 更新、停用与卸载

```sh
magpie plugin update
magpie plugin off magpie-session-reset
magpie plugin on magpie-session-reset
magpie plugin rm magpie-session-reset
```

升级包含本地服务的新版本后，若页面暂未自动刷新，在插件列表将其关闭再开启一次即可重启本地服务。

## 开发与验证

安装 [Bun](https://bun.sh) 后运行：

```sh
bun run test
bun pm pack --destination ./dist
```

多中转站实测、缓存命中数据与离线回归详见[验证报告](docs/验证报告.md)。

## 参考与许可证

- [Magpie 官方插件文档](https://usemagpie.ai/docs/plugins)
- [安装与配置教程](docs/安装配置教程.md)
- [验证报告](docs/验证报告.md)
- [变更记录](CHANGELOG.md) · [MIT](LICENSE)
