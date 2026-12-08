# 会话历史保护 · Magpie 插件

[![Tests](https://github.com/gungod-99/magpie-xingchi-session-reset/actions/workflows/test.yml/badge.svg)](https://github.com/gungod-99/magpie-xingchi-session-reset/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/gungod-99/magpie-xingchi-session-reset)](https://github.com/gungod-99/magpie-xingchi-session-reset/releases/latest)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-blue)](https://usemagpie.ai/docs/plugins)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Magpie 第三方 Responses 中间件与配置页面**，包名 `xingchi-session-reset`，版本 **0.4.0**。为星驰等供应商设置历史滚动规则，在接近原生模型输出项上限时，将较早记录转为完整、有序的文字归档，保留近期原生对话和工具配对。

在 Magpie 的 **会话历史保护** 页面选择供应商，分别设置触发轮数和近期保留轮数即可。插件沿用已有供应商的鉴权，无需再填写 API Key。

Magpie Responses middleware and settings page for complete ordered text-history archives. Retains tool arguments, full results and completion evidence across rollovers. Independent community plugin; not an official Magpie or Xingchi product.

## 安装

在 Magpie 中打开 **Plugins → Discover → Unofficial, on GitHub**，找到仓库 `gungod-99/magpie-xingchi-session-reset`，点击 **Install / 安装**。本仓库使用官方 `magpie-plugin` GitHub topic；搜索索引和发现页缓存可能延迟显示。

也可一条命令安装：

```sh
magpie plugin add github:gungod-99/magpie-xingchi-session-reset#main
```

Windows 用户可下载 [main 源码 ZIP](https://github.com/gungod-99/magpie-xingchi-session-reset/archive/refs/heads/main.zip)，解压后双击 `install.cmd`。Magpie 命令不在 PATH、离线 tgz 安装和旧版本迁移方法见[安装配置教程](docs/安装配置教程.md)。[Release](https://github.com/gungod-99/magpie-xingchi-session-reset/releases/latest) 中的包保留对应发布版本，旧包内的安装脚本可能仍使用固定标签。

推荐来源明确跟随 `main`，之后在插件列表点击本插件的 **更新** 即可安装该分支的新提交。已安装 `#v0.4.0` 的用户执行上述命令切换一次，无需卸载，原有规则和启停设置会保留。固定版本标签用于复现指定版本，不会自动切换到下一个版本；`v0.4.0` 附注标签还会触发部分 Magpie 版本的更新误报，详情见[教程常见问题](docs/安装配置教程.md#7-常见问题)。

官方 `magpie://plugin?name=…` 外部安装链接只接受 npm 包名，本项目从 GitHub 分发。可直接使用发现页的 Install 或上述 CLI 命令；无需构造 GitHub 深链接。

## 页面配置

1. 安装并启用插件，打开 Magpie 的 **会话历史保护** 页面。
2. 点击 **添加规则**，在 **供应商** 下拉框选择已配置的星驰或其他目标供应商。
3. 设置 **触发轮数 80**、**保留近期轮数 24**，按需调整 **移除历史推理块** 和 **启用此规则**。
4. 点击 **添加到规则**，再点击页面底部 **保存更改**。新规则对后续请求生效。
5. 使用 **编辑 / 删除 / 启用** 管理各供应商；没有规则的供应商不处理，空规则列表表示全部不处理。

供应商名称和匹配信息由 Magpie 提供，无需手填 ID。旧版设置会在页面中显示，保存时迁移；已删除供应商的规则标为不可用，仍可编辑或删除。添加、编辑、删除和启停均需 **保存更改**，未保存时可用 **放弃更改** 恢复。

![Magpie 中的供应商规则配置页面](docs/settings-page.jpg)

| 页面选项 | 默认值 | 作用 |
| --- | --- | --- |
| 触发轮数 | 80 | 达到该原生模型输出项数时滚动，整数 2–95 |
| 保留近期轮数 | 24 | 近期原生模型输出项数量，正整数且小于触发轮数 |
| 移除历史推理块 | 开启 | 删除历史推理项；关闭后也仅保留可读推理摘要 |
| 启用此规则 | 开启 | 关闭后暂不处理该供应商 |
| 启用诊断日志 | 关闭 | 全局排障统计，不记录对话正文、凭据或工具参数 |

工具调用也计为模型输出项，因此轮数不等同于用户发言次数。可执行 `magpie plugin list --json` 检查安装来源、选项和中间件钩子；版本以安装日志或已安装包的 `package.json` 为准，配置页在 Magpie 中打开确认。

## 历史如何保留

- 较早的用户要求、助手正文、工具名称、调用参数和完整结果按原始时间顺序进入 `history-v4` 文字归档，完成凭据和长输出中段内容一起保留。
- 后续滚动会展开已有完整归档再整理，保留任务切换、用户修正、早期完成报告和较新的实际工具结果，不把旧计划提炼成唯一的任务状态。
- 归档是历史数据，历史工具调用不会重新派发。模型结合最新用户要求、完整记录及近期原生结果继续工作；完成状态不明时应先检查现状。
- 近期记录保持原生工具调用与结果配对，切分点不跨越未完成调用。真实系统与开发者指令、媒体和原生压缩数据保留在各自位置。
- 清理过期会话引用、可移植消息 ID 和旧推理密文，不递归删除工具业务数据中的 `id` 或 `encrypted_payload`。只有服务器引用且无法取得完整内联历史时明确报告错误。
- 旧归档内部的 `system/developer` 内容保持历史数据身份，不提升为当前高优先级指令。`/responses/compact` 原样放行。

这是对原生历史项布局的整理，**不是 token 压缩，也不突破模型上下文窗口**。归档文字仍占用上下文和费用；过长会话仍需要客户端原生压缩。完整保留指经过上述可移植化处理的文字历史，不包括删除的推理密文或原请求的逐字节备份。

## 0.4.0 修复了什么

`0.3.1` 的有限检查点只保留少量工具结果摘录和助手进度，可能丢失调用参数、长输出中段、早期完成证据，或留下已经过时的 `in_progress` 计划。本版保留完整有序文字记录，让后续实际结果和用户任务切换仍能被模型看到。

**旧版已经丢弃的内容无法恢复。** 完整旧 `history-v1` 归档可以迁移；旧有损检查点只保留其中仍存在的数据及缺失标记。升级不会凭空补回旧正文、工具参数或结果。

2026-12-08 使用真实 Codex 客户端、`gpt-6.1-sol` 和授权的星驰 API 做了三个合成历史场景的版本对照，共六次上游请求。六次均为 HTTP 200、`response.completed`、客户端退出码 0；本版语义结果 **3/3 正确**，`0.3.1` 为 **0/3**。其中两次滚动后的已完成任务，本版报告完成，旧版错误要求重新验证。详情及验收边界见[验证报告](docs/验证报告.md)。

该测试不是连续 100 次真实模型调用。61 项离线测试及 22 项页面桥接检查已通过；真实 Magpie 页面已验证保存、重载和规则联动，10,000 条记录的约 2.2 MB 合成历史也通过宿主转发校验。安装与发布验收状态以验证报告为准。

## 适用范围

处理进入 Magpie 中间件链的 Responses 流量，需要支持静态插件页面及配置桥接的较新 Magpie。页面仅请求官方 `providers:list` 权限以读取供应商名称和 ID，不读取供应商密钥，不启动额外服务。

WebSocket、多模态上游续接和原生压缩密文的跨资源使用未做真实验收。媒体、原生指令锚点或未完成工具过多，无法安全滚动时仍需客户端处理。路由供应商钩子无法强制拒绝，宿主可能继续原请求。完整文字保留和本次场景通过也不保证模型在所有任务中都不会误判进度。

## 更新、停用与卸载

```sh
magpie plugin update
magpie plugin off xingchi-session-reset
magpie plugin on xingchi-session-reset
magpie plugin rm xingchi-session-reset
```

只更新本插件时，在 Magpie 插件列表点击它的 **更新**；推荐的 `#main` 来源按分支提交检查更新。CLI 的 `update` 会更新所有已装插件。升级后打开 **会话历史保护** 检查旧规则，再保存完成迁移。已有本地目录或 tgz 版本时，按[教程](docs/安装配置教程.md)去重，避免两个版本同时生效。

## 开发与验证

安装 [Bun](https://bun.sh) 后运行：

```sh
bun run test
bun pm pack --destination ./dist
```

离线测试覆盖有序完整归档、长工具结果、重复滚动、旧版迁移与权限边界、媒体和工具配对、供应商独立规则、页面配置迁移及验证脚本的完成事件检查。不使用 API 密钥。

需要重新做真实客户端验收时，安装原生 Codex CLI，并在测试进程环境中提供 `MAGPIE_TEST_API_KEY`：

```sh
bun run verify:client --report verification.json
```

默认向星驰 `gpt-6.1-sol` 发送三个合成历史场景；可用 `--codex`、`--endpoint`、`--model` 指定客户端与测试目标，用 `--baseline` 加入旧版入口对照，最多六次上游请求。脚本使用隔离的客户端目录，保留真实客户端生成的身份信息，仅请求模型报告下一步，不执行模型工具。报告记录响应、计数及语义结果，不保存鉴权头。普通 SDK 直接请求可能受上游客户端类型限制，不能把该拒绝当作归档功能结论。

本插件没有运行时第三方依赖，不读取本地 Codex 私人会话文件。发布包不应包含密钥、私人配置、本地验证目录或备份。

## 参考与许可证

- [Magpie 官方插件文档](https://usemagpie.ai/docs/plugins)
- [官方 GitHub 发现机制](https://github.com/yetone/magpie/blob/main/internal/plugin/github.go)
- [官方外部插件链接约束](https://github.com/yetone/magpie/blob/main/docs/reference.md#plugin-links)
- [变更记录](CHANGELOG.md) · [MIT](LICENSE)
