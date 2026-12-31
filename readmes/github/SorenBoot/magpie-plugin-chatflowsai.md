# ChatflowsAI Magpie 插件

[ChatflowsAI](https://ai.chatflowsai.com) 的 Magpie / OpenCode 供应商插件，供应商 ID 为 `chatflowsai`，模型名称形如 `chatflowsai/gpt-6.1-sol`。

按照同级 Omni 与 [magpie-plugin-xingchi](https://github.com/2228293026/magpie-plugin-xingchi) 的功能设计独立编写：三种登录、多账号、会话续期、每日签到、余额与用量、分组倍率、实时模型、工具能力探测、Responses 协议适配、动态历史封装、流式错误处理，以及默认关闭的 Codex 自动续接。运行时无需第三方依赖，使用 Node.js 22 以上版本或 Magpie 自带的 Bun。

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-chatflowsai
magpie plugin login chatflowsai
magpie provider test chatflowsai
magpie quota chatflowsai
```

本地源码安装可执行 `magpie plugin add '<插件目录>'`，将 `<插件目录>` 替换为实际目录。README 与示例中的路径均使用相对路径、环境变量或占位符，不包含开发机器的目录与用户名。

如果 Magpie 没有加入 PATH，将 `magpie` 替换成其可执行文件的完整路径。

自动签到在「供应商 → ChatflowsAI → 编辑 → 高级 → 签到」中开启，分别选择账号和执行时间。插件通过 `auth.checkin` 向 Magpie 提供签到功能，由 Magpie 调度；插件本身不运行定时任务。签到使用站点返回的 `next_reset_at`，本站目前每天北京时间 **12:00** 重置，新装插件不会自行开启自动签到。

OpenCode 可在插件目录下的配置中加载本地入口；配置位于其他目录时，将相对路径改为插件入口的位置：

```json
{
  "plugin": ["./index.mjs"]
}
```

随后执行 `opencode auth login`。每日签到调度、额度卡片、多账号管理与后台续期使用 Magpie 的宿主扩展，独立 OpenCode 不会自动执行这些扩展。

## GitHub 发布与发现

本项目为独立维护的第三方插件，仓库为 [SorenBoot/magpie-plugin-chatflowsai](https://github.com/SorenBoot/magpie-plugin-chatflowsai)，版本为 `v0.1.0`。

Topics 参考星驰插件，使用 `daily-checkin`、`magpie`、`magpie-plugin`、`openai-responses`、`opencode-plugin`、`chatflowsai`；其中站点标签替换为 ChatflowsAI。`magpie-plugin` 是 Magpie「插件 → 发现 → 非官方插件 · GitHub」检索的标签；该标签表示可被发现，不代表 Magpie 官方审核或认证。GitHub 索引与 Magpie 目录缓存刷新后才会显示。

公开仓库上传源码、测试、说明和站点图标，保留 `.gitignore`；`.local/`、网页登录会话和运行缓存不进入仓库。发布包通过 `package.json` 的 `files` 清单生成。

通过仓库地址安装与登录：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-chatflowsai
magpie plugin login chatflowsai
```

正式使用的实测范围和未验证项见本文「验证」部分。Codex 自动续接与模型工具探测默认关闭，按实际需要开启。

## 登录与多账号

| 登录方式 | 用法 | 模型与用量 | 每日签到 |
| --- | --- | --- | --- |
| ChatflowsAI 浏览器登录 | 在独立 Chrome / Edge 窗口正常登录，插件自动接收会话 | 支持 | 支持 |
| ChatflowsAI API Key | 填入 Key，使用实时模型接口验证 | 支持 | 需要网页会话 |
| ChatflowsAI 网页令牌 | 粘贴裸 access_token 或令牌 JSON | 支持 | 支持 |

浏览器登录读取同源页面的网页登录令牌，不需要向插件提供密码。每次登录使用全新临时 profile，结束或取消后关闭本次浏览器并清理本次目录。不同账号以站点返回的邮箱分别保存，同邮箱重新登录会更新其凭据；Telegram 登录账号也使用站点实际返回的邮箱标识。

已登录网站后，可以在该网站浏览器控制台复制：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
  expires_at: Number(localStorage.getItem("token_expires_at")),
}))
```

将整块 JSON 粘贴到网页令牌栏。没有刷新令牌时，会话过期需要重新登录。Magpie 保存的 OAuth 凭据中，`access` 是模型 API Key，`panelToken` 是网页令牌，`refresh` 是刷新令牌。

网页登录优先复用各可用 OpenAI 分组的有效 Key；没有任何 Key 的分组可以创建名为 `magpie-chatflowsai-g<分组ID>` 的 Key。已有失效或被限制的 Key 时，由用户在网站处理，不自动新建替代品。显式填写 API Key 时先验证它属于当前账号，不补建其他分组密钥。密钥分页不完整、数量变化或 ID 重复会停止登录，避免误判缺少 Key。

模型刷新只读取现有 Key。设置 `createKeysOnLogin: false` 可禁止登录时创建 Key。

| 环境变量 | 用途 |
| --- | --- |
| `CHATFLOWSAI_BROWSER` | Chrome / Edge 可执行文件 |
| `CHATFLOWSAI_PROFILE` | 临时登录目录的父目录，每次仍创建新 `login-*` 子目录 |

默认临时目录父目录为 Windows 的 `%LOCALAPPDATA%\magpie\chatflowsai-browser`；macOS / Linux 为 `$XDG_CONFIG_HOME/magpie/chatflowsai-browser` 或 `~/.config/magpie/chatflowsai-browser`。

## 签到与用量

2026-12-07 已核实真实站点接口：

| 功能 | 接口 | 凭据 |
| --- | --- | --- |
| 账号与钱包 | `GET /api/v1/auth/me` | 网页令牌 |
| 会话续期 | `POST /api/v1/auth/refresh` | 刷新令牌 |
| 分组 | `GET /api/v1/groups/available` | 网页令牌 |
| Key 分页 / 新建 | `GET /api/v1/keys` / `POST /api/v1/keys` | 网页令牌 |
| 签到状态 | `GET /api/checkin/status` | 网页令牌 |
| 领取奖励 | `POST /api/checkin` | 网页令牌 |
| 模型 | `GET /v1/models` | API Key |
| 钱包、配额及用量 | `GET /v1/usage?timezone=Asia%2FShanghai` | API Key |

签到先读状态，再决定是否领取；暂停、已签到或不可领取时不提交 POST。同账号并发执行共用一次领取操作，成功后再查状态确认。HTTP 409 映射为本轮已签到。网络或服务端失败、奖励金额异常不会自动重发领取请求；下次调用先读取真实状态。网页令牌返回 401 时只续期一次，再重试原操作；同一刷新令牌的并发续期共用结果并写回该账号。

本站当前返回的奖励为 50，重置时间为每天北京时间 12:00；插件使用接口实际返回的奖励和重置时间，不把 50 写成领取逻辑的常量。当前签到接口没有连续天数、月累计或累计签到次数，因此卡片不编造这些数字。奖励是站内额度。

额度卡片展示账户余额、今日消费、请求数、tokens 和本轮签到状态。无独立配额上限时，额度窗口使用累计实际消费作为已用量、余额加累计消费作为总额度，因此窗口剩余值等于钱包余额，供 Magpie 记录余额走势。有 Key 配额上限时使用其真实上限。签到状态失败仍保留已经读取的钱包和用量。

若站点返回分组 `balance_source: dedicated` 与账号 `dedicated_balance`，插件会同时展示钱包余额和专属额度，并按模型对应分组限制额度窗口。新登录默认选择普通钱包分组；同名模型优先路由钱包组，只有 VIP 组提供的独有模型才走专属额度。模型目录会保留 VIP 独有模型和分组标识。

## 模型、倍率与工具能力

模型目录来自各分组 Key 的实时 `/v1/models`，图片生成模型不列出。模型 ID 保持原名，同名模型只保留一条，优先普通钱包组，再按余额、账号主分组和倍率排序。VIP 组独有的模型仍会列出并使用对应专属 Key。请求使用所选分组的 Key，显示名保留倍率和分组名。登录时读取并保存分组与 Key 映射，日常目录查询复用该映射查询实时模型；在 Magpie 手动刷新模型时，重新读取分组和现有 Key。新增渠道缺少 Key 时需要重新登录或在网站手动创建，刷新本身不创建 Key。API Key 登录可以复用此前该 Key 的分组信息缓存；缓存中不包含密钥原文。

当前账号的实时模型目录以 `/v1/models` 返回为准。已实测的 `gpt-6.3-astra` 接受 `low / medium / high / xhigh / max` 思考强度；输入 786,432 token 成功，1,048,576 token 被上游拒绝，因此插件以 786,432 作为保守上下文规格。最大输出仍未单独完成边界实测，插件使用 32,768 的保守值。未知模型使用 128,000 / 32,768，不凭名字猜测推理能力。

设置 `probeToolSupport: true` 后，模型刷新会发送强制函数调用的小请求验证工具能力，最多 4 个并发，确定结果按网关、Key 和模型缓存 6 小时。同一探测并发共用结果；限流、临时错误与没有返回工具调用的成功响应保留“未确定”，不会记作不支持。该选项默认关闭，避免目录查询额外产生模型用量和等待时间。确定结果同时更新 `tool_call` 与宿主读取的 `capabilities.toolcall`。

已知推理模型提供 `low / medium / high / xhigh / max` 档位，受分组返回的最高档位限制；Responses 中保留指定的 effort，并默认请求 `summary: auto`。是否返回推理摘要由上游决定。

## 请求与长会话

Responses 请求关闭 `store`、移除 `previous_response_id`，将输入数组中的 system / developer 文本提升到 `instructions`，保留已有 instructions。只有系统指令时提供继续执行的 user 输入。Chat Completions 请求内容原样发送，仍使用正确的分组凭据；站点是否开放该接口由上游决定。

默认保留调用方 User-Agent；可以选择预设或完整字符串。收到明确 `client_not_allowed` 且尚未输出时，使用 `opencode` 预设重试一次，不将普通 403 当作客户端限制。

动态轮次处理只识别明确的 `session_turn_limit_exceeded`：

- 没有有效观察值时发送原始历史。用户回合限制与模型输出条目预算分别保存，不将限流、余额不足、token 上限或普通上游错误当作轮次限制。
- 只报告“模型已回复 N 轮”时，N 是拒绝时的计数。原生模型条目预算取 N 与本次发送数的较小值的一半，再预留 5 个条目；有明确模型上限时直接预留 5 个条目。
- 较早已完成的记录按原始角色、字段、原文 JSON 归档，保留纠正记录、工具参数和结果。图片、文件、音频与电脑截图继续作为原生附件发送，JSON 使用编号关联。
- 未完成调用、跨边界工具结果、条目引用，以及同一响应中的推理和并行调用保持完整。找不到安全边界时保留原请求。
- 重复封装会展开已有记录，避免嵌套 JSON；若当前请求进入归档，会在归档后原样重复其文本。后台通知不作为当前用户任务。
- 普通响应和流式开头尚未产生输出时最多重试一次历史封装；流式开头最多等 1 秒、检查 64 KiB。输出开始后只记录下次请求的预算，完整转发当前错误，不重放文本或工具调用。

观察值按网关、实际 Key、模型及限制类型隔离，保存于 Magpie 数据目录的 `chatflowsai-turn-limits.json`。文件只含 SHA-256 组合哈希、预算、类型和观察时间，不含 Key 原文；观察值有效期 1 小时，并发反馈取较小预算，成功请求不延长有效期。

历史封装保留原文，改变传输结构，不减少 token 占用，也不扩大上下文窗口。

## 可选 Codex 自动续接

`historyPacking` 在原请求内处理历史；`codexAutoHandoff` 是另一项默认关闭的可选功能。开启后，Codex 的 Stop 钩子可以在达到已观察的用户回合阈值时创建续接会话。

1. 本机需要支持 `app-server` 的 Codex CLI。若 `codex` 不在 PATH，使用 `CHATFLOWSAI_CODEX` 指定可执行文件。
2. 将 [示例](examples/codex-handoff.hooks.json) 中的 Stop 条目合并进自己的 `hooks.json`，保留已有钩子，并将脚本路径改成实际绝对路径。项目安装本身不会修改用户钩子。
3. 在 Magpie 的本地插件选项中设置 `codexAutoHandoff: true`。脚本每次读取已保存的选项，改回 false 即停止续接。

默认读取 `~/.config/magpie/plugins.json`。自定义 Magpie 数据目录时，用 `CHATFLOWSAI_MAGPIE_PLUGINS_FILE` 指向实际文件。`magpie` 模式要求插件以本地绝对路径登记且处于启用状态。可用 `preview` 模式检查阈值；`auto` 模式独立启用，不受 `codexAutoHandoff` 开关控制。

```powershell
node scripts/codex-handoff.mjs preview --all-projects --no-open
```

钩子只处理经 `magpie` 使用 `chatflowsai/` 模型的 Stop 事件，读取相关已登录账号的有效用户轮次观察值，取较小值；没有观察值或上限小于 2 时不创建会话。阈值为观察上限减 5，最少 2 个本地用户回合。`--all-projects` 可替换为单个项目绝对路径。

新会话沿用目录、模型和 Magpie 路由，以只读权限整理首轮需求、较早要求与最近四轮文本摘录，然后等待用户继续。摘录有长度上限，不包含完整工具输出与附件。旧会话保留原样。每个旧会话只尝试创建一次，失败后保留尝试记录与已知新 ID，避免重复创建。

`codexAutoOpen: false` 或 `--no-open` 可关闭自动打开；否则完成后通过 `codex://threads/<ID>` 打开新会话。新标题包含北京时间。本次开发不在用户真实会话上执行自动续接。

## 插件选项

```json
{
  "baseUrl": "https://ai.chatflowsai.com/v1",
  "panelBaseUrl": "https://ai.chatflowsai.com",
  "createKeysOnLogin": true,
  "probeToolSupport": false,
  "historyPacking": true,
  "userAgent": "",
  "codexAutoHandoff": false,
  "codexAutoOpen": true
}
```

`panelBaseUrl` 默认跟随网关 origin。User-Agent 预设为 `opencode / claude / cline / cursor / omp / pi / kilo / roo`，也可填写完整字符串。模型凭据只注入配置网关同源请求，跨源会移除 Bearer 与 API Key 请求头，不自动跟随重定向。

`icon.jpg` 直接取自本站公开设置中的 Logo，供登录供应商卡片和本地插件元信息使用。

## 验证

```powershell
npm test
```

默认运行本地接口、历史、缓存、流式和续接回归。可额外启用真实浏览器与真实 Magpie 宿主的本地集成验证：

```powershell
$env:MAGPIE_HOST = '<Magpie 源码目录>/src/internal/plugin/host.js'
$env:MAGPIE_BUN = '<Bun 可执行文件>'
$env:CHATFLOWSAI_BROWSER_TEST = '1'
npm test
```

这两项使用本地测试服务和测试令牌，分别验证真实浏览器的空白 profile、会话接收与目录清理，以及真实宿主的多账号保存、重启恢复和续期写回。

浏览器登录会显示独立窗口，等待最多 5 分钟。验证脚本登录成功后会立即将网页会话保存至 `.local/smoke/chatflowsai.session.json`，也可用 `CHATFLOWSAI_SESSION_FILE` 指定路径；会话变化时同步更新。后续可读取该文件继续验证，无须重复登录。脚本逐项输出通过进度，输出中不包含令牌或 Key。

真实网站验证脚本默认检查登录、模型、用量、普通响应、流式、强制工具调用，以及 105／205 次工具历史和流式历史中的早期标记、纠正值与最后步骤号，会消耗站内额度；脚本不会创建 Key。

```powershell
# 弹出独立浏览器，登录后执行真实验证。
node scripts/smoke.mjs --browser

# 弹出独立浏览器登录后只查询目录与用量；不调用模型、不续期、不签到。
node scripts/smoke.mjs --browser --read-only

# 或使用本地保存的会话执行同样的只读查询。
$env:CHATFLOWSAI_SESSION_FILE = '<会话文件路径>'
node scripts/smoke.mjs --read-only

# 显式续期；成功后更新上述会话文件。
node scripts/smoke.mjs --refresh

# 执行模型验证后签到，并再次查询确认不会重复领取。
node scripts/smoke.mjs --checkin
```

也可以通过 `CHATFLOWSAI_API_KEY`、`CHATFLOWSAI_ACCESS_TOKEN`、`CHATFLOWSAI_REFRESH_TOKEN` 提供凭据；`CHATFLOWSAI_MODEL` 指定验证模型，默认 GPT-6.1 Sol。`--read-only` 不能与 `--refresh`、`--checkin` 混用。

2026-12-07 已完成真实网站验证：

- 浏览器网页登录结果已由本机 Magpie 保存，账号随后成功识别余额、分组、现有 Key、模型目录和签到状态。
- GPT-6.1 Sol 的普通响应、流式响应和强制工具调用均通过。
- 同一用户任务中的 105 条工具历史、205 条工具历史，以及 105 条工具历史的流式请求均通过，早期项目标记、纠正后的值和最后步骤号均正确返回，没有重复执行已完成工具。
- 真实签到提交一次后领取 50 额度；余额从 75.65 USD 增至 125.63 USD，第二次调用确认本轮已签到且没有重复领取。下次重置时间为 2026-12-08 12:00（北京时间）。
- 上述 105／205 条工具历史没有触发 `session_turn_limit_exceeded`，插件的轮次缓存保持为空。因此，动态轮次学习与封装重试已通过本地接口回归，但 ChatflowsAI 的真实会话轮次限制目前尚未观察到。
- 58 项回归全部通过，包含真实 Magpie 宿主与真实 Chrome 的本地集成验证。本机 Magpie 已安装并登录，模型手动刷新成功，Magpie 到 ChatflowsAI 的 GPT-6.1 Sol 请求测试在 2.7 秒内通过。
- Magpie 真实用量卡片成功返回过 125.63 USD 余额和已签到状态；后续部分额度查询与模型目录请求出现间歇性宿主超时，同一时段 Omni 与 OpenMinds 插件也有超时。本插件直连验证与 Magpie 的真实模型请求均通过，完整代理超时原因尚未确定。
- 真实账号令牌续期尚未单独提交验证；续期与账号写回已通过本地接口和真实 Magpie 宿主测试。

## 实现来源

功能对照同级 Omni 与星驰 v0.4.1（提交 `206ffe9be03457449198005d93409c4e18d19520`），站点契约通过 ChatflowsAI 自身公开前端及登录后的接口只读核实。本项目的代码与回归测试独立编写，没有将参考仓库整包复制或替换名称。
