# Magpie Coze · 扣子

![Magpie Coze · 扣子中国站的对话、视频、图片、语音和积分工具](assets/banner.svg)

[![Tests](https://github.com/Persim17/magpie-coze/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Persim17/magpie-coze/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Persim17/magpie-coze?color=335cec)](https://github.com/Persim17/magpie-coze/releases/latest)
![Magpie Bun](https://img.shields.io/badge/Magpie-Bun-23734d)
[![License MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-6838d1)](LICENSE)

**在 Magpie 里用扣子生成视频、图片和语音，查看每次生成前后的积分变化。**

[在 Magpie 中打开插件](https://usemagpie.ai/p/github/Persim17/magpie-coze) · [快速开始](#快速开始) · [工具一览](#工具一览) · [English quick start](#english-quick-start)

`magpie-coze` 是面向扣子中国站的独立社区插件。一次 OAuth 授权即可使用两种功能，按需选择。

- **继续用 Codex 等助手**，通过 9 个 MCP 工具预估费用、调用 Seedance、生成图片、合成语音和查账。无需切换主模型，也无需创建扣子 Agent。
- **使用扣子对话模型**，在 Magpie 中选择 `magpie-coze/<模型 ID>`。可用模型随账号、项目和权限变化。

## 快速开始

准备好支持插件工具的 [Magpie](https://usemagpie.ai/)、Git 和一个有可用编程项目的[扣子中国站](https://www.coze.cn/)账号。插件复用 Magpie 自带的 Bun，无需另装 Node.js。

### 1. 安装插件

[打开插件详情](https://usemagpie.ai/p/github/Persim17/magpie-coze) 并确认安装，或在终端运行以下命令。两种方式选一种即可。

```sh
magpie plugin add github:Persim17/magpie-coze
```

默认安装主分支。要固定到正式版 [v2.2.0](https://github.com/Persim17/magpie-coze/releases/tag/v2.2.0)，请改用 `magpie plugin add github:Persim17/magpie-coze#v2.2.0`。

### 2. 登录并启用工具

在 Magpie 的「供应商」中选择 **magpie-coze**，按照浏览器提示完成扣子授权。在「资料库 → MCP」里，只给需要的助手启用 **magpie-coze**。使用 Magpie 插件时，无需再配置独立的 MCP 服务。

### 3. 验证连接

新开一个助手会话，发送这段话：

> 只调用 magpie-coze 的 check 和 credit_balance，告诉我项目是否连通、还剩多少积分。不要生成任何媒体。

看到 `connected: true` 和 `remaining` 余额，即可确认项目连接和余额查询正常。`check` 还会列出 `chat` 与 `media.image`、`media.video`、`media.speech`；每条模型标明来自 `account`、`project` 或 `builtin`。目录只表示发现了候选模型，不保证账号一定有权生成。此检查不提交生成任务，`llmCount` 仅统计原生接口返回的文本模型。

## 使用示例

**查账** · 不提交生成任务

> 用 magpie-coze 查询最近 7 天的积分消耗，按北京时间逐日列出，再单独列出当前视频项目的用量。

**生成视频** · 确认后会消耗扣子额度

> 用 Seedance 2.0 生成一段 4 秒、480p、16:9 的无声视频。清晨的山谷，薄雾慢慢散开，镜头缓缓前推。先等我确认，再提交一次。返回任务号，完成后保存 MP4，并告诉我估计消耗和剩余积分。

**本地图转视频** · 分两步确认

> 先用 credit_estimate 估算一张首帧、4 秒、480p、16:9、无声的 Seedance 2.0 视频费用。暂时不要读图或上传。

> 我同意将指定的本地图片上传到扣子作为首帧，生成一次视频。告诉我任务号，完成时用桌面通知提醒我，无需在对话里反复查询。

**接着查进度** · 把占位符换成原任务号

> 用 video_status 查询任务 `<taskId>`，成功后下载视频。如果下载失败，保留原任务号，不要重新生成。

## 工具一览

| 工具 | 用途 | 常用参数与默认值 |
| --- | --- | --- |
| `check` | 检查登录并列出聊天、图片、视频和语音模型 | `refresh` 默认 `false`；设为 `true` 可跳过缓存重新读取目录 |
| `credit_balance` | 查询当前账号余额和各来源剩余积分 | 无参数 |
| `credit_estimate` | 生成前按本机同规格记录估费，不提交任务 | `kind` 填 `video`、`image` 或 `speech`。视频、图片沿用生成参数的默认值，`references` 填参考图或首尾帧数量。语音另填字符数 `characters` |
| `credit_usage` | 按日、分类和项目查询扣子用量 | `startDate`、`endDate` 使用 `YYYY-MM-DD`，默认今天，含首尾最多 31 天 |
| `credit_history` | 查询本机当前账号的生成记录 | 可按 `taskId` 或 `recordId` 筛选，默认最近 10 条 |
| `video_create` | 提交文生视频或图生视频任务 | `model` 可填 `2.0`、`1.5-pro` 或 `check` 返回的 `media.video` 模型 ID。其余默认 4 秒、480p、16:9、无声。不会自动换模型 |
| `video_status` | 查询进度和实际返回的模型，成功后尝试下载 MP4 | 必填 `taskId`。只查状态时设 `download: false` |
| `image` | 根据提示词和可选参考图生成图片 | 可填 `check` 返回的 `media.image` 模型 ID；省略时使用账号可用目录中的首个图片模型。`size` 支持 1.5K、2K，默认 2K；`images` 最多 4 张 |
| `speech` | 将文字合成为 MP3 | `text` 为台词，`speaker` 为音色，`rate` 为语速调节值（−50 至 100，默认 0） |

视频的 `firstFrame`、`lastFrame` 和图片的 `images` 可混用 HTTPS 地址和插件所在电脑上的绝对路径。使用尾帧时必须同时提供首帧。

**本地图会上传到扣子。** 仅在用户同意后设置 `allowUpload: true`，默认拒绝上传。支持 JPEG、PNG、WebP 普通文件，单张最多 10 MiB，不接受符号链接。插件先检查整批文件，再用临时文件名经扣子 CLI 上传，结束后清理本机副本。原图中的 EXIF 等元数据也会上传，请事先去除敏感信息。扣子临时附件的保留时间由平台决定。

## 模型目录与调用稳定性

- 对话模型会合并编程项目和原生接口并去重，媒体模型只出现在 `check`，不会混入聊天模型列表。
- 同一账号、项目和通道范围共享短时缓存；目录请求短暂失败时只重试一次，并在 15 分钟内沿用同一范围的最近快照。`401`、`403` 不会沿用旧目录。
- 对话流等待响应头最长 60 秒，流式回复闲置最长 90 秒；空回复、断流、未授权或参数不完整的工具调用会被拒绝，不会把半截工具调用交给客户端。
- 视频生成使用账号的扣子计费项目，图片生成使用当前账号的主会话；两者都不把编程项目当作计费上下文。
- 目录读取可以安全重试；视频和图片生成任务不会自动重放，避免重复扣费。服务端明确拒绝的 `4xx` 记为 `rejected`、未提交；超时、断流或响应不明仍记为 `unknown`，应先用原任务号或 `credit_history` 核对。

## 计费与任务恢复

**建议为 `video_create`、`image` 和 `speech` 开启逐次确认。** 多账号用户请先核对默认账号和余额。

- **避免重复扣费。** 提交视频后保存 `taskId`。服务运行时会自动检查进度，最长两小时。超时、重启或下载失败时，使用原任务号查询。没有拿到任务号时，先查本地记录和扣子后台。
- **生成前估费。** `credit_estimate` 取当前账号近 30 天最多 20 笔同规格成功记录的积分中位数，返回 `estimatedCredits`、样本数和历史范围。图片匹配模型、尺寸和参考图数量，视频匹配模型、首尾帧数量、时长、比例、分辨率和音频开关，语音按字符数匹配。并发、充值、延迟、未确认和缺少规格的旧记录均不参与。没有样本时结果为 `null`，不代表免费。估值不保证实际价格，也不限制扣款。
- **视频完成通知。** `video_create` 默认开启 `notify`，设为 `false` 可关闭。macOS 和装有 `/usr/bin/notify-send` 的 Linux 桌面会在视频成功、失败、取消或过期时尝试提醒一次。需允许系统通知并保持插件运行，`notification: requested` 只说明已请求通知。重启后首次访问账本时恢复两小时内的任务。通知不自动下载文件，需要保存时用原任务号调用 `video_status`。
- **单次费用看估算。** 插件会对比生成前后的积分余额。若连续两次无法读取生成前余额，就停止提交。任务结束后查看 `billing.message`。并发消费、充值或延迟入账都可能影响估算。
- **对账看统计范围。** `credit_history` 只包含本机记录。`credit_usage` 来自扣子账单，按北京时间统计，项目合计可能包含其他调用。最终费用以扣子账单为准。

## 数据与权限

Magpie 管理登录和续期。插件通过扣子接口或官方 CLI 发送任务所需的对话、提示词、台词和参考图地址，没有自建中转服务。助手会话中可能留有账单或临时下载地址。

| 本机数据 | 默认位置 |
| --- | --- |
| 生成和下载的文件 | `~/Downloads/Coze-Media/` |
| 按账号区分的 SQLite 账本 | `~/.local/share/magpie-coze-media/ledger/credits.sqlite` |
| Magpie 插件登录信息 | `~/.config/magpie/plugin-auth.json` |

账本记录账号摘要、任务和项目标识、状态、余额、时间、估费规格和通知开关，不保存提示词、凭证、本地图片路径或媒体链接。提交问题时，请勿上传登录文件、账本、下载目录或带签名的链接。

## 常见问题

**升级后找不到模型或工具？** 确认供应商 ID 为 `magpie-coze`，重新选择模型，停用重复的供应商或独立 MCP，再新建会话。若尚未迁移授权，使用原扣子账号登录即可继续查看该账号的本地账本。

**Magpie 提示找不到 Node.js？** 更新到主分支并移除过期的 `MAGPIE_NODE` 覆盖项。仅需手动指定运行时时，才将它设为 Node.js 22.13+ 可执行文件的绝对路径。

**如何指定项目或限制对话通道？** 在启动 Magpie 前设置 `COZE_PROJECT_ID` 可指定编程项目。默认会合并原生接口和编程项目的模型目录，项目对话仅支持文本。设置 `COZE_NATIVE_ONLY=1` 可仅使用原生模型。

## 其他安装方式

<details>
<summary>从源码安装与运行测试</summary>

```sh
git clone https://github.com/Persim17/magpie-coze.git
cd magpie-coze
npm ci --ignore-scripts --no-audit --no-fund
npm test
magpie plugin add "$PWD"
```

如需固定版本，请在安装依赖前用 `git checkout` 切换到已核对的提交。测试使用模拟数据，无需真实账号，不消耗积分。Magpie 直接加载本地目录，请保留该目录。

</details>

<details>
<summary>给其他 MCP 客户端配置 stdio</summary>

先在 Magpie 中完成授权。准备好 Git、uv、Node.js 22.13+ 和 npm，确保客户端能在 `PATH` 中找到它们。将以下命令配置为客户端的 stdio 服务：

```sh
uvx --from git+https://github.com/Persim17/magpie-coze@main magpie-coze
```

此入口读取 Magpie 配置目录中的 `plugin-auth.json`。可用 `MAGPIE_CONFIG_DIR` 指定可信的绝对目录。首次启动会按锁文件下载依赖到 `~/.cache/magpie-coze/`。

</details>

## English quick start

Use Coze China models in Magpie, or keep your current assistant and give it nine MCP tools for Seedance video, image generation, text-to-speech and credit tracking.

1. Install Git. The plugin uses Magpie’s built-in Bun runtime. You need a Coze China account with an accessible coding project.
2. [Open the plugin in Magpie](https://usemagpie.ai/p/github/Persim17/magpie-coze) or run `magpie plugin add github:Persim17/magpie-coze`.
3. Sign in under **Providers → magpie-coze** and enable the tools for your assistant in **Library → MCP**.
4. Start a new chat and ask: “Run only `check` and `credit_balance`. Do not generate media.”

Use `credit_estimate` to check past costs before spending credits. Local image paths require user consent and `allowUpload: true` to upload to Coze. Set `notify: false` to disable desktop video notifications.

Media generation uses your Coze credits. If a video times out, call `video_status` with the original `taskId` to avoid paying for a second submission.

## 许可证

项目代码和文档采用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)。第 2 条规定了对 Anthropic 及其关联方的限制，以及独立用户自行选择工具的条件。第三方依赖保留各自许可。
