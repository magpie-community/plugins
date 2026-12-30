# magpie-plugin-omniai

[OmniAi](https://sub.omniai.cc) 的 Magpie / OpenCode 供应商插件。
供应商 ID 为 `omniai`，模型以 `omniai/gpt-6.1-sol` 这样的名称出现。

支持浏览器、API Key、网页令牌三种登录，多账号、每日签到、余额和今日用量、分组倍率与实时模型，以及 Responses 长会话的动态历史封装。

## 安装

从 GitHub 安装：

```sh
magpie plugin add github:SorenBoot/magpie-plugin-omniai
magpie plugin login omniai
magpie provider test omniai
magpie quota omniai
```

从源码本地安装时，在本项目目录执行 `magpie plugin add .`，登录和验证命令相同。

GitHub 仓库带有 `magpie-plugin` Topic，可由 Magpie「插件 → 发现 → 非官方插件 · GitHub」自动发现，搜索 `OmniAi` 或 `SorenBoot`。新增标签后需要等待 GitHub 索引、Magpie 插件目录及本地缓存刷新；直接使用上述安装命令无需等待搜索更新。

Windows 未把 Magpie 加到 PATH 时，使用它的安装路径：

```powershell
$pluginDir = (Resolve-Path .).Path
& '<Magpie 安装目录>\magpie.exe' plugin add $pluginDir
& '<Magpie 安装目录>\magpie.exe' plugin login omniai
```

在 Magpie 的供应商中也可以选择 OmniAi 并登录。自动签到入口为「供应商 → OmniAi → 编辑 → 高级 → 签到」，开启「OmniAi · 每日签到」后可设置签到时间及各账号的开关，用量卡片也会显示签到状态。新安装的插件默认关闭自动签到；插件列表中的启用开关与自动签到开关分别控制插件加载和每日签到。Magpie 按签到时间和站点返回的下次重置时间调度签到；插件本身不运行定时任务。

OpenCode 可以在 `opencode.json` 中加载本地入口，再执行 `opencode auth login`：

```json
{
  "plugin": ["./index.mjs"]
}
```

Magpie 的每日签到、额度卡片、后台续期属于宿主扩展。独立 OpenCode 不会自动执行这些 Magpie 专有功能。

## Magpie 图标

`icon.png` 来自 OmniAi 网页实际显示的 Logo，随插件打包，由 `auth.icon` 以 `data:image/png;base64,...` 提供给 Magpie。`package.json` 的 `magpie.icon` 指向仓库中的同一张图片，用于安装前的发现卡片。更换图标时替换该文件，再重新加载插件。站点的 `/logo.svg` 是默认 Sub2API 图标。

## 三种登录方式

| 入口 | 使用方式 | 模型 | 每日签到 |
| --- | --- | --- | --- |
| OmniAi 浏览器登录 | 插件打开独立 Chrome / Edge，用户正常登录后自动接收会话 | 支持 | 支持 |
| OmniAi API Key | 填入现有 Key，登录时请求实时模型列表验证 | 支持 | 需要网页会话 |
| OmniAi 网页令牌 | 填入网页登录令牌或 JSON，可选刷新令牌 | 支持 | 支持 |

浏览器登录和网页令牌登录用邮箱标识账号，可以重复登录以更新同一账号。不同邮箱分别保存在 Magpie 中。
网页会话保存为 OAuth 型凭据：`access` 是模型 API Key，`panelToken` 是网页令牌，`refresh` 是刷新令牌。
浏览器登录不需要把密码交给插件。

网页令牌方式可以在已经登录 OmniAi 的浏览器控制台复制：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
  expires_at: Number(localStorage.getItem("token_expires_at")),
}))
```

把整块 JSON 粘贴到网页令牌栏即可。也可分别填写裸 access_token 和 refresh_token。
留空 API Key 时，插件优先复用账号已有的有效分组 Key；缺少 Key 的可用 OpenAI 分组会在浏览器或网页令牌登录时创建一把 `magpie-omniai-g<分组ID>`。
显式填写的 API Key 会先核对是否属于当前网页账号的有效分组；校验失败时不会创建其他 Key。
读取 Key 分页失败时停止登录，避免误判为没有 Key。刷新模型只读取现有 Key，不创建或改绑。

刷新令牌可用时，Magpie 在会话即将过期前调用续期；查询面板返回 401 时，插件也会续期一次并重试。并发查询共用一次续期结果。
没有刷新令牌时，会话过期需要重新登录。

## 浏览器窗口

每次登录使用全新的临时 profile，不读取已有浏览器 profile。登录结束或取消后关闭本次窗口并清理临时目录。

| 平台 | 默认临时目录的父目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\magpie\omniai-browser` |
| macOS / Linux | `~/.config/magpie/omniai-browser`，遵循 `XDG_CONFIG_HOME` |

- `OMNIAI_BROWSER`：指定 Chrome / Edge 可执行文件。
- `OMNIAI_PROFILE`：指定临时 profile 的父目录，登录时仍创建独立的 `login-*` 子目录。

## 签到与额度

OmniAi 的签到是独立接口，网页入口 `/custom/daily-checkin` 内嵌 `/checkin/`：

| 用途 | 接口 | 凭据 |
| --- | --- | --- |
| 账号识别 | `GET /api/v1/auth/me` | 网页令牌 |
| 续期 | `POST /api/v1/auth/refresh` | 刷新令牌 |
| 查询签到 | `GET /api/checkin/status` | 网页令牌 |
| 领取奖励 | `POST /api/checkin` | 网页令牌 |
| 分组与 Key | `GET /api/v1/groups/available`、`GET /api/v1/keys` | 网页令牌 |
| 实时模型 | `GET /v1/models` | API Key |
| 余额和用量 | `GET /v1/usage` | API Key |

签到先查询状态，再决定是否领取。站点关闭、今日已签、账号不可领取都不会提交领取。
HTTP 409 映射为今日已签；其他失败保留原因，不自动重发领取请求。再次执行时会先查状态。
奖励金额由站点返回，基础奖励不写死；字符串金额在接口入口转换为数值。
连续天数使用真实 `streak`，与本月签到天数分别展示。下次重置使用站点的 `next_reset_at`。

余额窗口使用真实钱包余额，不把签到金额当成可提现现金。今日消费、请求数和 token 数来自用量接口。

## 模型与分组

实时模型以当前账号各 OpenAI 分组 Key 的 `/v1/models` 为准；同名模型保留一条，优先主分组，再按倍率排序。
模型 ID 保持上游原名，分组路由存在账号元数据中，请求时使用该组 Key。
当前适配 OpenAI Responses 分组；其他协议分组需要分别验证后接入。

GPT-6 Astra、GPT-6.1 Sol、GPT-6.3 Astra 的模型规格采用参考目录的 1,050,000 总上下文 / 128,000 最大输出值；该值是客户端规格配置，不代表本插件已实测完整窗口。
未知模型使用 128,000 / 32,768 规格，推理能力不擅自推定。
刷新目录只发送查询，不为每个模型自动发送付费能力探测。

`gpt-6.3-astra` 提供 `low`、`medium`、`high`、`xhigh`、`max` 五档思考级别。分组设有上限时，插件只列出上限以内的档位。插件原样转发请求中的 `reasoning.effort`。
本次 OmniAi 流式实测中，五档请求均成功完成。`low` 和 `medium` 的响应都回传了 `high`，其余三档与请求一致。`persistent` 返回 `response.failed`，提示该值无效，因此不列入可选档位。

## 轮次限制处理

插件只识别明确的 `session_turn_limit_exceeded`，分别处理用户轮数与模型回复条目预算。
收到“模型已回复 N 轮”时，N 视为被拒绝时的计数，不能当成精确上限。

上限未知时发送原始历史。明确失败后，从原始历史封装较早的已完成记录，并在还没有输出时重试一次：

- 用户轮次有明确上限时，保留近期原生回合，并为封装容器预留余量。
- 只有模型拒绝计数时，先以拒绝计数和实际发送条目数的较小值的一半作为预算，再留 5 个条目的余量。
- 旧历史保留角色、字段和原文 JSON，图片、文件、音频仍作为原生附件携带。
- 保留未完成工具调用及跨边界引用，不拆开推理与同一响应的工具调用；无法安全减少时保留原请求。
- 普通限流、额度不足和上游错误不触发轮次重试。
- 流式开头最多预读 1 秒 / 64 KiB；已经开始输出的内容和工具调用不重放，后续错误只更新下一次请求的预算。

预算按实际网关、Key、模型和限制类型隔离，保存在 Magpie 配置目录的 `omni-turn-limits.json`，有效期 1 小时。
文件只包含 SHA-256 组合哈希、预算和时间，不保存 API Key 原文。成功请求不会延长缓存有效期。

历史封装改变传输结构，不生成摘要、不减少 token 占用，也不扩大上下文窗口。它不会执行 Codex `/compact`，不会自动新建聊天。
可以关闭：

```sh
magpie plugin options magpie-plugin-omniai '{"historyPacking":false}'
```

其他选项：`baseUrl`（默认 `https://sub.omniai.cc/v1`）、`panelBaseUrl`（默认跟随网关 origin）、`userAgent`（可选完整字符串，默认保留调用方）。
鉴权只注入配置网关同源请求，跨域请求移除凭据，携带凭据的请求不自动跟随重定向。

## 验证

离线回归需要 Bun：

```sh
bun test
```

真实接口检查使用 Node.js 22 以上版本或 Bun，不需要运行时依赖。请先进入本项目目录：

```sh
node scripts/smoke.mjs --browser
```

也可以通过环境变量提供 `OMNIAI_API_KEY`，或用 `OMNIAI_SESSION_FILE` 指向包含上述网页令牌 JSON 的本地文件。
默认会验证登录、目录、用量、普通响应、流式响应、工具调用，以及 105 / 205 次工具历史的恢复和内容保留，会产生真实模型调用用量。
`--read-only` 只查询登录、目录和用量，不创建账户 Key、不调用模型、不签到，也不能与 `--browser` 或 `--checkin` 同时使用。
`--refresh` 显式续期网页会话；与 `OMNIAI_SESSION_FILE` 同时使用时，成功后会以原子写入方式更新该文件，权限保持为仅当前用户可读写。`--checkin` 明确执行真实签到并再次查询确认。

2026-12-07 的真实接口验证：API Key 和网页令牌登录、目录与用量、工具调用、普通与流式响应通过。
105 次工具历史首次超限后改为 45 个原生条目，重试成功；205 次历史命中预算一次成功；105 次流式历史也成功。
三项均正确返回随机项目标记、早期纠正后的 `retry_limit=7` 和最后步骤号，未产生额外工具调用。
本机 Magpie 宿主验证了账号保存、重载、会话续期和新令牌写回。
独立 Chrome 验证了空白 profile、接收真实会话和再次登录隔离；该检查复用了已经取得的真实网页会话，测试环境没有自动填写密码。浏览器登录入口能读取该真实会话；账号密码表单的完整人工输入流程尚未在测试自动化中复现。
真实签到由插件提交一次，领取 328 站内额度，连续 5 天，本月 5 次 / 1540；再次调用返回 `done`，未重复提交。
离线回归共 105 项测试、351 个断言，覆盖 GPT-6.3 Astra 的思考档位和请求转发。

## 参考与许可

浏览器登录、历史封装、轮次缓存及流式错误处理参考并改编自
[2228293026/magpie-plugin-xingchi](https://github.com/2228293026/magpie-plugin-xingchi)，
基于提交 `206ffe9be03457449198005d93409c4e18d19520`（v0.4.1）。
保留原作者 postdare 的 MIT 版权声明，详见 [LICENSE](LICENSE)。
OmniAi 的接口、字段、鉴权和真实恢复结果已分别核验。
