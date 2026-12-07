# OpenMinds Magpie 插件

[OpenMinds 公益站](https://openminds.one/usage) 的 Magpie 供应商插件，供应商 ID 为 `openminds`，模型以 `openminds/gpt-6.1-sol` 这样的名称出现。

支持浏览器、API Key、网页令牌三种登录，多账号、网页会话续期、每日领取、钱包与 Astra 专属额度、今日用量、分组模型路由，以及普通和流式 Responses 的动态会话轮次处理。运行时无需安装依赖，使用 Node.js 22 以上版本或 Magpie 自带的 Bun。

## 安装

在 Magpie 的插件页添加 `SorenBoot/magpie-plugin-openminds`，或执行：

```powershell
magpie plugin add github:SorenBoot/magpie-plugin-openminds
magpie plugin login openminds
magpie provider test openminds
magpie quota openminds
```

本地开发可在克隆后的项目目录安装：

```powershell
git clone https://github.com/SorenBoot/magpie-plugin-openminds.git
cd magpie-plugin-openminds
magpie plugin add .
```

每日领取使用 Magpie 的签到调度。在「供应商 → OpenMinds → 编辑 → 高级 → 签到」开启对应账号并设置时间；插件本身不启动定时任务。插件的启用开关和自动签到开关分别控制加载和领取。

## 登录与账号

| 登录入口 | 模型 | 用量 | 每日领取 |
| --- | --- | --- | --- |
| OpenMinds 浏览器登录 | 实时目录 | 面板钱包、今日用量、领取状态和 Astra | 支持 |
| OpenMinds API Key | 用 `/v1/models` 验证 | 依赖站点 `/v1/usage` 是否对该 Key 开放 | 需要网页会话 |
| OpenMinds 网页令牌 | 实时目录 | 同浏览器登录 | 支持 |

浏览器登录会启动独立的 Chrome / Edge 窗口。用户自行登录并完成站点要求的验证；插件只读取 OpenMinds 同源页面里的网页登录会话，不接收密码。每次使用全新的临时 profile，登录结束或取消后清理本次目录。

网页令牌入口接受裸 `access_token` 或 JSON。已登录网站后，可在该网站的开发者工具控制台复制：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
  expires_at: Number(localStorage.getItem("token_expires_at")),
}))
```

`refresh_token` 可选，缺少时会话过期需要重新登录。账号以站点返回的邮箱标识，同邮箱重复登录会更新账号，不同邮箱分别保存。Magpie 保存的 OAuth 凭据中，`access` 为模型 API Key，`panelToken` 为网页令牌。

登录优先复用每个可用 OpenAI 分组的现有有效 Key。完全没有 Key 的分组会创建名称为 `magpie-openminds-g<分组ID>` 的 Key；已有失效 Key 时由用户在面板处理。显式填写 Key 时先核对它属于当前账号，不补建其他 Key。分页未完整读取、读取期间数量变化、重复 ID 等错误均使本次登录失败，不创建 Key。刷新模型始终只读。

| 环境变量 | 用途 |
| --- | --- |
| `OPENMINDS_BROWSER` | Chrome / Edge 可执行文件路径 |
| `OPENMINDS_PROFILE` | 本次登录临时目录的父目录 |

默认临时目录的父目录在 Windows 为 `%LOCALAPPDATA%\magpie\openminds-browser`，macOS / Linux 为 `$XDG_CONFIG_HOME/magpie/openminds-browser` 或 `~/.config/magpie/openminds-browser`。每次只使用新建的 `login-*` 子目录。

## 每日领取与用量

OpenMinds 按当前余额补到当天目标，实际可领金额由 `/claim/api/status` 返回。插件先读状态，站点暂停、今天已领或可领金额不足 0.01 时不提交领取；可领时只提交一次 `/claim/api/daily`，再读取状态确认。并发触发共用一次领取。网络、5xx 或返回金额异常不会自动重发 POST；再次执行先查真实状态。

站点公开配置的时区为 `Asia/Shanghai`，下次领取时间按服务器 `Date` 响应头计算到下一次北京时间零点。站点未提供连续天数，因此插件不编造连续签到天数。邀请返利属于网站另一项操作，本插件每日任务只领取每日额度。

账号卡片区分钱包余额、每日目标、今日消费和 Astra 专属额度；专属窗口只约束对应模型。网页会话的余额与用量使用面板接口，领取状态失败时仍保留已读取的钱包和今日用量，并在相应条目显示原因。

| 用途 | 接口 | 凭据 |
| --- | --- | --- |
| 账号与钱包 | `GET /api/v1/auth/me` | 网页令牌 |
| 续期 | `POST /api/v1/auth/refresh` | 刷新令牌 |
| 分组与 Key | `GET /api/v1/groups/available`、`GET /api/v1/keys` | 网页令牌 |
| 新建缺失的分组 Key | `POST /api/v1/keys` | 网页令牌，仅登录阶段 |
| 今日消费、请求数和 tokens | `GET /api/v1/usage/dashboard/stats?timezone=Asia%2FShanghai` | 网页令牌 |
| 每日领取与 Astra | `GET /claim/api/status` | 网页令牌 |
| 领取每日额度 | `POST /claim/api/daily` | 网页令牌 |
| 模型 | `GET /v1/models` | 分组 API Key |
| API Key 用量 | `GET /v1/usage?timezone=Asia%2FShanghai` | API Key |

2026-12-07 已用有效 API Key 实测 `/v1/usage`，仍返回 HTTP 404 `unsupported_endpoint`；网页的 Key 用量页虽然调用该端点，当前账号无法通过它查询用量。纯 API Key 登录仍可读取模型和调用模型；查询钱包、今日用量与领取状态请使用浏览器或网页令牌登录。插件会显示这个限制，不把未知用量显示为零。

Magpie 会在令牌到期前调用续期钩子。面板返回 401 时也会续期一次，并将新会话写回该账号；同一刷新令牌的并发查询共用一次续期。

## 模型与会话轮次

模型目录来自各分组 Key 的实时 `/v1/models`。同名模型保留一条，优先已知有余额的分组，再优先主分组和较低倍率；发请求时使用所选分组的 Key，模型 ID 保持原名。当前接入 OpenAI 分组和 Responses，图片生成模型不列出。

GPT-6.1 Sol、GPT-6 Astra 的客户端规格为 1,050,000 总上下文、128,000 最大输出，参考已有插件的模型配置，未实测本站完整窗口。未知模型使用 128,000 / 32,768，不凭名字推定推理能力。刷新目录只查询模型，不发送付费能力探测。

轮次限制根据上游明确的 `session_turn_limit_exceeded` 动态学习，区分用户轮数和模型输出条目数：

- 没有有效观察值时发送原始历史。只对明确轮次错误处理，不将限流、余额不足、token 上下文限制或普通上游失败当作轮次限制。
- 用户轮次有明确上限时，为归档容器预留空间并保留近期原生消息。
- 模型只有“已回复 N 轮”的拒绝计数时，N 不当作上限；原生模型条目预算取 N 和本次发送数的较小值的一半。有明确模型上限时预留 5 个条目。
- 较早的已完成记录按原角色、字段和原文 JSON 归档，保持纠正记录、精确路径、代码、工具调用参数和结果。图片、文件、音频及电脑截图继续作为原生附件发送，并在归档中关联编号。
- 未完成工具调用、近期结果对较早调用的引用，以及同一响应的推理与并行调用保留在同一侧。找不到安全切点时保留原请求。
- 同一用户任务连续调用很多工具时，也可以按已完成步骤切分。最新用户请求已进入归档时在容器前部原样重复，帮助模型继续当前任务。重复归档会展开已有记录，避免嵌套 JSON。
- 普通响应和流式开头在尚无输出时最多重新封装并重试一次。流式最多预读 1 秒、64 KiB；已经产生文本或工具条目后不重放，只为下一次请求记录预算。

观察值按网关、实际使用的分组 Key、模型及限制类型隔离，存入 Magpie 数据目录的 `openminds-turn-limits.json`。文件只含 SHA-256 组合哈希、预算和观察时间，不含 Key 原文。观察值有效期 1 小时；并发反馈保留较小预算，成功读取不延长有效期。

历史封装改变传输结构，保留原文记录；不生成摘要，不减少 token 占用，也不扩大上下文窗口。它不会执行客户端压缩命令或另建聊天。

## 插件选项

```json
{
  "historyPacking": true,
  "createKeysOnLogin": true,
  "baseUrl": "https://openminds.one/v1",
  "panelBaseUrl": "https://openminds.one"
}
```

`historyPacking: false` 关闭历史封装与轮次重试；`createKeysOnLogin: false` 禁止登录时补建 Key。`panelBaseUrl` 默认跟随网关 origin。可选 `userAgent` 为完整字符串，未设置时保留宿主请求行为。2026-12-07 的 Node.js 直连和正式 Magpie 网关调用均在未配置此选项时通过，不设置其他网站的 UA 白名单。

模型凭据只注入配置网关同源请求；跨域移除 Bearer、`x-api-key`、`x-goog-api-key`，模型请求不自动跟随重定向。

## 验证

```powershell
node --test
```

默认运行离线接口与历史回归。真实 Magpie 宿主和真实浏览器的本地测试可显式开启。将以下路径替换为本机的 Magpie 插件宿主源码和 Bun 可执行文件：

```powershell
$env:MAGPIE_HOST = '/path/to/magpie/src/internal/plugin/host.js'
$env:MAGPIE_BUN = '/path/to/bun'
$env:OPENMINDS_BROWSER_TEST = '1'
node --test
```

这两项使用本地测试接口和测试令牌，验证真实宿主的加载、多账号保存、重启恢复与续期，以及真实浏览器的空白 profile、会话捕获和清理；不会访问真实账号领取额度。

真实网站验证脚本：

```powershell
# 使用浏览器取得真实会话；不创建 Key，账号需要已有可用分组密钥。
node scripts/smoke.mjs --browser

# 已保存的会话仅查询账号、目录和用量。
$env:OPENMINDS_SESSION_FILE = 'C:/path/to/session.json'
node scripts/smoke.mjs --read-only

# 显式续期并把新令牌写回会话文件；默认也验证模型请求。
node scripts/smoke.mjs --refresh

# 验证模型后提交一次真实每日领取并读取状态确认。
node scripts/smoke.mjs --checkin
```

也可用 `OPENMINDS_API_KEY`、`OPENMINDS_ACCESS_TOKEN`、`OPENMINDS_REFRESH_TOKEN` 提供凭据，`OPENMINDS_MODEL` 选择测试模型。默认真实验证包括普通与流式响应、强制工具调用、105／205 次工具历史及早期纠正值保留，会消耗站内额度。`--read-only` 不发模型请求、不续期、不领取、不创建 Key，不能与 `--browser`、`--refresh`、`--checkin` 一起使用。

截至 2026-12-07，39 项回归（含真实宿主和真实浏览器本地测试）全部通过。

2026-12-07 北京时间 13:09–13:14，通过 `node scripts/smoke.mjs --browser` 完成真实网站验证。用户在独立浏览器窗口手动登录，插件取得会话并复用已有 Key。浏览器登录、API Key 登录校验、实时模型目录和账号钱包查询通过；目录返回 `gpt-6.1-sol`、`gpt-6-astra`。模型请求使用 `gpt-6.1-sol`，普通响应、流式响应和强制工具调用全部通过。

该轮用量检查只断言了顶层查询无错误，没有分别断言今日消费、每日领取和 Astra 窗口的结果，不能将窗口名称出现视为全部数据校验通过。脚本现已增加今日用量与领取状态接口的独立查询和字段校验，任一失败都会停止并报错；这项加强后的检查已在下述补充验收中通过。

| 真实长历史场景 | 上游收到的原生模型条目 | 请求次数 | 内容验证 |
| --- | ---: | ---: | --- |
| 105 次已完成工具调用，普通响应 | 105 | 1 | 通过 |
| 205 次已完成工具调用，普通响应 | 205 | 1 | 通过 |
| 105 次已完成工具调用，流式响应 | 105 | 1 | 通过 |

三项均保留随机项目标记、早期纠正后的 `retry_limit=7` 和最后工具步骤号，没有重新调用已完成工具。这些请求均包含 3 条 user 消息，未触发本站的 `session_turn_limit_exceeded`，因此尚未观察到本站实际轮次上限，不能将其他站点的 20／100 轮作为本站上限。自动封装与超限恢复已通过本地回归，其真实上游触发过程仍待实际反馈验证。

本轮未提交真实每日领取、未主动续期真实会话，也未发送 `gpt-6-astra` 模型请求。相关流程已通过本地回归，真实权限和结果应以之后的站点请求为准。浏览器验证结束后已清理临时 profile，验证脚本未把登录凭据保存到 Magpie 的正式账号库。无凭据的本次报告保存在本地忽略目录 `.local/live-report.json`。

### 正式 Magpie 补充验收

2026-12-07 北京时间 13:35–13:48，已将本目录登记到正在使用的 Magpie，并通过正式浏览器登录把真实账号保存到 Magpie 账号库。正式界面显示 OpenMinds、两个实时模型、钱包、Astra 专属额度、今日消费及领取状态。自动签到已开启，沿用现有的每天 09:00，账号未被排除；宿主调度已写入今日 `done` 记录和北京时间次日零点的重置时间。

| 验收项 | 结果 |
| --- | --- |
| 钱包、今日用量、领取与 Astra 的独立查询 | 全部通过；加强后的只读验证共 6 项通过 |
| 真实每日领取状态与重复执行 | 账号测试前已领取 200 USD，两次执行均返回 `done`，未重复提交领取 POST |
| 真实会话续期与保存 | 由真实 Magpie 插件宿主调用续期；新的网页令牌、刷新令牌写回正式账号库，模型 Key 和账号标识保留正确 |
| 宿主重启恢复 | 使用正式账号库重启验证宿主后，账号仍已登录，两个模型及用量窗口均可读取 |
| 正式网关 Sol 普通响应 | HTTP 200，返回正确的随机验证标记 |
| 正式网关 Astra 普通、流式响应 | 两项 HTTP 200，返回正确的随机验证标记 |
| Astra 专属用量 | 测试前后累计已用由 6.08 变为 6.10 USD，累计获得保持 6.36 USD，剩余额度由 0.28 变为 0.26 USD |
| 纯 API Key 用量 | 有效 Key 返回 404 `unsupported_endpoint`，插件准确提示改用网页登录查询 |
| 101 个用户回合、100 条助手历史经正式网关 | HTTP 200，保留随机项目标记和纠正后的 `retry_limit=7`，未生成轮次限制缓存 |

三项正式网关模型响应头均确认 `x-magpie-provider: openminds`，`x-magpie-model` 为对应的 `openminds/gpt-6.1-sol` 或 `openminds/gpt-6-astra`。这轮使用正式配置与账号库验证了插件宿主的重启恢复，未重启整个 Magpie 服务进程。

101 个用户回合与前一轮 205 次工具历史都未触发本站轮次限制；当前仍没有本站上限的观察值，也没有把其他站点的上限写入缓存。自动封装与超限恢复保留本地回归结果，真实上游触发仍待自然反馈。账号今天已领，因此“从未领到成功到账”的真实 POST 分支尚未执行；当前已确认真实已领状态、重复执行和自动调度接入。

验收报告与界面截图保存在开发机的 `.local` 目录，由 Git 忽略，不包含在仓库或安装包中。正式账号与续期凭据由 Magpie 保存，开发验证的临时浏览器目录已清理。

## 参考

功能与 Magpie 宿主接入方式参考同级 Omni 项目以及 [magpie-plugin-xingchi](https://github.com/2228293026/magpie-plugin-xingchi)，站点面板接口也对照了 [Sub2API](https://github.com/Wei-Shaw/sub2api) 的公开定义。本项目针对 OpenMinds 独立编写实现与测试，没有将参考仓库整包复制改名；站点图标来自 OpenMinds 自身公开页面。
