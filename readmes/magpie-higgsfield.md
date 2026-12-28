# Higgsfield for Magpie

[简体中文](#简体中文) · [English](#english)

在 Magpie 中用 Higgsfield 账号生成图片和视频，查看积分用量，并在提交前确认费用。

Use your Higgsfield account in Magpie to create images and videos, track credits, and check the price before you submit a job.

## 简体中文

[快速开始](#快速开始) · [生成与报价](#生成与报价) · [积分与重置](#积分与重置) · [工具列表](#工具列表) · [常见问题](#常见问题) · [English](#english)

这是独立维护的社区插件。使用原版 Magpie 和 Higgsfield 网页授权即可，无需 API Key、Higgsfield CLI 或额外的后台服务。

### 快速开始

1. [在 Magpie 打开插件详情](https://usemagpie.ai/p/github/HaneWari/magpie-higgsfield)，核对发布者 `HaneWari` 后点击安装。也可在「插件 → 添加插件」中输入 `github:HaneWari/magpie-higgsfield`。
2. 打开 Higgsfield 供应商，选择「登录 Higgsfield」。在同一台电脑上打开的官网授权页确认账号，五分钟内完成授权。登录后先刷新一次「用量」，让 Magpie 记录起始读数。
3. 打开「设置 → 模型 → 图像」，在「生图模型」和「视频生成」中分别选择默认模型。把「生图 MCP 服务器」分配给需要使用的 Agent，并保持 Magpie 网关运行。

**只想查看用量？** 完成前两步即可。若还需要让 Agent 查询余额、查看模型参数或使用已有素材，在「资源库 → MCP 服务器」中分配 `magpie-higgsfield`。本地安装时，服务器名称取自插件文件夹名。

| 要做什么 | 使用哪个入口 |
| --- | --- |
| 用默认或指定模型生成图片、视频 | Magpie 生图 MCP 的 `generate_image`、`generate_video` |
| 查价格、查账单、用参考素材或设置模型专用参数 | 插件的 [13 个独立工具](#工具列表) |
| 使用音频或 3D 模型 | 先用 `capabilities` 核对当前工作区支持的类型，再用插件工具询价 |

**其他安装方式**（任选一种）

- 从 [GitHub Releases](https://github.com/HaneWari/magpie-higgsfield/releases) 下载 `magpie-higgsfield-1.1.4.zip` 并解压，在「添加插件」中选择含 `package.json` 的文件夹。Magpie 直接从这里加载插件，请保留该文件夹。也可在上一级目录运行 `magpie plugin add ./magpie-higgsfield`。
- 通过 [npm](https://www.npmjs.com/package/magpie-higgsfield) 安装时，可以按包名安装，也可以在包名后加 `@1.1.4` 指定版本。

```sh
magpie plugin add magpie-higgsfield
magpie plugin login higgsfield
magpie quota
```

**升级本地安装**时，先退出 Magpie 并备份原插件目录。用新版文件夹替换旧版，保持路径和文件夹名不变。重新打开 Magpie，刷新模型和用量。账号由 Magpie 单独管理，无需删除或编辑账号文件。其他安装方式请沿用原渠道更新，避免重复加载。

### 生成与报价

> **生成可能消耗积分。** 「允许按报价生成媒体」默认开启，「允许切换工作区」默认关闭。只需查询和询价时，在 Higgsfield 的「插件选项」中关闭生成。此时独立工具 `estimate` 仍可询价，已取得的报价也不能提交。

第一次使用时，可以请 Agent 先给一份报价。

> 用我的默认 Higgsfield 图像模型，给一幅雨夜街景插画询价。告诉我模型、计费工作区和所需积分，等我确认后再生成。

#### 使用 Magpie 生图 MCP

1. 首次调用只询价。Magpie 可能把报价显示成工具错误。看到 `quote_required`、「未提交」和 `HF-CONFIRM` 确认行，表示尚未创建任务。
2. 如果账号有多个工作区，先核实要使用个人还是团队积分。工具要求确认当前工作区时，把 `[HF-WORKSPACE <workspace_id>]` 放在提示词第一行，下一行保留原文。这一步不会切换工作区。
3. 确认模型、提示词、工作区和价格后，Agent 在五分钟内以相同参数再调用同一工具一次。把报价返回的完整 `HF-CONFIRM` 行原样放在提示词最前面，替换之前的工作区行。插件会在发送给 Higgsfield 前移除控制行。

```text
[HF-CONFIRM <quote_id> <max_credits> <workspace_id>]
原始提示词
```

省略 `model` 时使用 Magpie 中保存的默认模型。可指定图片张数、宽高比或视频时长。尺寸会换算成宽高比，实际像素取决于模型。需要参考图、蒙版或其他专用参数时，请使用下方独立工具。插件不会自动上传本地文件，也不会忽略参考图继续生成。

#### 使用独立工具

1. 先用 `workspaces` 核对计费工作区。用 `models` 的 `get` 操作和 `model_id` 查看参数。需要参考素材时，使用 `media` 返回的已有素材 ID。
2. 调用 `estimate`，传入 `kind` 和包含 `model` 的 `params`。有多个工作区时，另传当前 `workspace_id`。询价参数会发给 Higgsfield。为避免触发自动导入，插件会拒绝外链和内嵌文件。
3. 检查报价中的 `credits`、`can_submit`、`input_check` 和 `adjustments`。用户同意后，向 `generate` 传入 `quote_id`、`max_credits` 和 `confirm: true`，只提交一次。收到 `unlim_choice` 时，先确认使用免费权益还是积分，再重新询价。仅在用户明确要求时使用 `use_free_gens` 或 `use_unlim`，若免费请求返回非零报价，请停止。
4. 查看 `submitted` 并保留 `job_ids`。图片通常会等待结果，视频可以异步完成。用 `job_status` 查询原任务，遵循返回的轮询间隔。

**两种入口的报价各自有效。** 报价限原账号、工作区、Agent、参数和插件进程，五分钟内只能使用一次。重启网关、修改参数或报价过期后请重新询价。提交前插件会重新核价，并复查授权、工作区和可用余额（若上游提供）。`max_credits` 只用于提交前校验，最终扣款以 Higgsfield 为准。

**遇到 `job_submitted`、`uncertain`、超时或下载失败时，请勿自动重试生成。** 先查询原任务。没有任务 ID 时，可以尝试 `history` 并传入 `include_pending: true`，或查看官网作品库。暂时找不到记录也可能代表任务仍在处理中。

### 积分与重置

在「用量」页切换「剩余／已用」，计数、百分比和进度条会一起切换。

| 卡片显示 | 如何理解 |
| --- | --- |
| 本期合计 | 有额外积分且能核实本期完整流水时，「已用」为最近一次订阅发放后的累计扣款，「剩余」为当前钱包余额。分母为两者之和，可能随充值、赠送、退款或过期而变化。旁边另列套餐剩余。 |
| 本月 | 已知月额度时显示套餐用量。缺少月度明细时，按钱包余额和月额度中较小的一项估算剩余，并标注「估算」。如果钱包余额更高，「共可用」会显示钱包总额。 |
| 余额 | 月额度未知或为零时，仅展示当前可用积分。免费生成次数单独计算。 |

**每天用掉的积分。** Magpie 第一次读取某个计量时建立基线，此后把已用量的正增量记在下次读取当天。例如，已用量从 0 增至 0.25，当天会增加 0.25 积分，重复刷新不会多记。首读前的消费可以计入本期合计，日图无法回填。关机期间的消费会记在下次读取日。

**流水与估算。** 对于开放 `transactions` 的订阅账号，插件最多读取三页流水，每页最多 50 条，只短暂缓存发放摘要和扣款合计。只累计 `spend` 扣款，退款不冲减累计值。若无法核实工作区、套餐或本期发放边界，会回到月度计量，此时可能漏掉额外积分消费。流水没有注明扣款来源时，无法判断消耗了哪类积分。

**重置日。** 倒计时对应套餐刷新，额外积分可能另有有效期。插件优先采用 Higgsfield 返回的时间。有可靠依据时，年付按每 30 天、月付按成功续费的自然月周期推算并标注「预计」。仅有日期时保留日期。续费失败、停续或套餐变更可能影响结果。

如果重置时间未知，可在[我的订阅](https://higgsfield.ai/me/settings/subscription)查看「本月剩余积分」旁的提示，选择「登录并补充积分日历」。填写发放周期、下一次重置时间和每月额度，额度未知填 `0`。支持官网中文 UTC 提示、`YYYY-MM-DD` 和带时区的 ISO 8601 时间。只知道一次日期时选择「仅记录这次刷新日期」。同一账号从原账号行重新登录会保留日历。日历只用于匹配的工作区和套餐。

`balance` 返回 `available`、`monthly_allowance`、`monthly_remaining`、`reset_at`、`reset_in_seconds` 和采样时间。流水可核实时还会返回 `cycle_spent`、`cycle_started_at` 和 `cycle_spent_source`。各项的 `*_source` 标明数据来自官网、手动录入、流水或估算。使用 `fresh: true` 可跳过 12 秒余额缓存。也可查阅[积分明细](https://higgsfield.ai/me/settings/usage)、[积分规则](https://higgsfield.ai/creator-hub/help-center/credits/how-credits-work)和[续费说明](https://higgsfield.ai/creator-hub/help-center/plans/when-does-my-subscription-renew)。

### 工具列表

以下是独立 MCP 工具的短名。客户端可能在名称前加上服务器或路由前缀。

| 工具 | 用途 |
| --- | --- |
| `balance` | 查询套餐、积分余额、本期扣款和重置时间 |
| `transactions` | 按时间倒序查看积分收支。接口未开放时返回官网入口 |
| `workspaces` | 列出工作区，确认当前计费对象 |
| `select_workspace` | 切换工作区，需要开启开关并明确确认 |
| `plans` | 查看套餐和积分包选项，购买及续费在官网完成 |
| `capabilities` | 查看上游接口、可报价及可生成的媒体类型和本地权限 |
| `models` | 用 `list`、`search`、`recommend` 或 `get` 查询模型和参数 |
| `media` | 查看已上传的图片、视频或音频及其 ID |
| `voices` | 列出可选音色和音色 ID |
| `estimate` | 对一组图像、视频、音频或 3D 参数询价，实际支持范围取决于工作区 |
| `generate` | 提交一次已确认的报价，可能扣费 |
| `job_status` | 查询单个任务的进度和结果地址 |
| `history` | 查看创作历史。上游支持时可包含排队和执行中的任务 |

### 账号与隐私

- **授权范围。** 仅向可信 Agent 分配工具。确认行和 `confirm` 由 Agent 传递，插件无法核实聊天中的用户意图。建议在客户端为 `generate_image`、`generate_video`、`generate` 和 `select_workspace` 开启逐次审批。网关可能无法区分某些客户端，请勿把报价单号当作访问凭证。
- **工作区和账号。** 浏览器和 MCP 可能选中不同的工作区。切换可能影响同账号的其他 MCP 客户端，积分不会随之转移。独立工具默认使用 `primary`。次账号可用卡片上六位的 `MCP account` 别名指定 `account`。移除主账号后请显式指定次账号。原生媒体请求使用 Magpie 路由到的账号。
- **登录信息。** 插件通过 `higgsfield.ai/_clerk` 使用 OAuth 和 PKCE，申请 `openid email offline_access`。Magpie 在配置目录的 `plugin-auth.json` 中管理账号、令牌及可选日历。请勿分享该文件。插件不接收密码或读取浏览器 Cookie。退出登录可移除本地账号，服务端授权需在 Higgsfield 账号安全设置中撤销。
- **数据传输。** 请求发往 `mcp.higgsfield.ai/mcp`。所选 Agent 及其模型服务可能看到提示词、结果链接、工作区及工具返回的数据。请勿在参数中填写密钥。需要代理时，请核对 Magpie 全局网络设置。
- **媒体下载。** 仅允许从任务返回的 `*.higgsfield.ai` 或 `*.higgs.ai` HTTPS 地址下载，拒绝重定向，不附带 OAuth、Cookie 或网关请求头。图片上限 32 MiB，视频上限 256 MiB。原生视频索引仅在当前进程中保存，最多 256 项，最长 24 小时。
- **本机网关。** 支持 Streamable HTTP 的客户端可使用 Magpie 显示的地址。默认媒体端点为 `http://127.0.0.1:3425/mcp/magpie/image`，聚合端点为 `http://127.0.0.1:3425/mcp/magpie/tools`。后者可能包含其他插件。优先按 Agent 分配独立服务器，避免将无访问控制的网关暴露到公网。

### 常见问题

**模型或工具没有出现？** 模型来自当前账号和工作区的 [Higgsfield MCP](https://higgsfield.ai/zh/mcp) 目录。切换工作区或更改套餐后，点击供应商的「重新获取模型」，再新开 Agent 会话。如果曾隐藏插件工具，在「插件 → 已安装」选择「交给 Agent」。遇到 `401` 请重新登录，遇到限流请稍后再试。

**为什么聊天列表里有媒体模型？** 部分客户端混合展示不同类型的模型。插件只提供图像和视频输出，不接受聊天请求。同名模型会按变体区分，名称末尾的「· 图像」「· 视频」表示输出类型。显示名称不会改变实际模型 ID。若只显示 ID，请切换到显示名称。

在 Magpie 0.1.7864 中，可在「网关 → 模型 → 对话模型」搜索 `higgsfield/`，逐项关闭「在 Agent 的模型列表中」。保留供应商中的模型勾选，不要停用模型。这样仍可通过生图 MCP 或 `/v1/models?kind=image,video` 使用它们。通用列表可能只展示前 24 项，单类超过 40 项时工具参数也可能省略枚举。

**为什么只有半宽进度条？** Magpie 0.1.7864 的普通计量默认分两列。可在「设置 → 额度 → 高级 → 额度卡片列数」选择固定多列。当实际至少排出两列且每张卡片窄于 260 CSS 像素时，计量会铺满卡片。该设置影响整页，选择「自动」可恢复。插件不修改布局。

**无法询价？** 先刷新 `capabilities` 并核对工作区、模型和必需素材。插件优先使用 `estimate_*_cost`，支持嵌套 `anyOf` 和本地 `$defs` 引用。旧版 `generate_*` 只有明确声明布尔参数 `params.get_cost` 且类型无歧义时才可用于询价。原生入口还需要上游提供任务查询能力。

### 开发与验证

插件使用 ESM，无第三方运行依赖。下列命令在完整源码目录执行。需要 Node.js 22 或更高版本、Python 3，以及用于宿主测试的 Magpie 和 Bun。可通过 `--bun` 指定 Bun 路径。

```sh
npm test
npm run test:magpie -- --fixture
npm run test:magpie -- --media
npm pack --ignore-scripts
python scripts/release.py
npm run test:magpie -- --plugin ./dist/magpie-higgsfield
```

宿主测试使用独立配置、随机回环端口和 `MAGPIE_NO_ACCOUNTS=1`。`--fixture` 模拟 OAuth、令牌轮换、模型、用量和插件工具。`--media` 另测原生询价、模拟提交与结果返回。两者都不使用真实账号或积分。打包脚本核对 npm 包与源码，生成安装目录、安装 ZIP 和源码 ZIP。发布方式见 [Magpie 插件规范](https://usemagpie.ai/docs/zh/plugins#publish)。

代码采用 [MIT 许可](LICENSE)。[Higgsfield 官网图标](https://higgsfield.ai/icon.png)和相关商标归各自权利人所有。

## English

[Quick start](#quick-start) · [Quotes and generation](#quotes-and-generation) · [Credits and resets](#credits-and-resets) · [Tool reference](#tool-reference) · [Troubleshooting](#troubleshooting) · [简体中文](#简体中文)

This independent community plugin works with the standard Magpie app. Sign in on the Higgsfield website. You do not need an API key, the Higgsfield CLI, or a separate background service.

### Quick start

1. [Open the plugin in Magpie](https://usemagpie.ai/p/github/HaneWari/magpie-higgsfield), check that the publisher is `HaneWari`, and select **Install**. You can also enter `github:HaneWari/magpie-higgsfield` under **Plugins → Add plugin**.
2. Open the Higgsfield provider and choose **Sign in with Higgsfield**. Confirm the account on the Higgsfield website on the same computer within five minutes. Refresh **Usage** once so Magpie can record an initial reading.
3. In **Settings → Models → Images**, pick defaults for **Image generation** and **Video generation**. Assign the **Image generation MCP server** to the agents that need it. Keep the Magpie gateway running.

**Only tracking usage?** Stop after step 2. To let an agent check balances, inspect model parameters, or use existing assets, assign `magpie-higgsfield` in **Library → MCP servers**. For a local installation, the folder name determines the server name.

| What you want to do | Where to start |
| --- | --- |
| Create an image or video with a default or selected model | `generate_image` or `generate_video` on Magpie’s built-in server |
| Get a quote, look up charges, use reference assets, or set model-specific options | The plugin’s [13 tools](#tool-reference) |
| Use audio or 3D models | Check `capabilities` for the current workspace, then request a quote with the plugin tools |

**Other installation options** (choose one)

- Download `magpie-higgsfield-1.1.4.zip` from [GitHub Releases](https://github.com/HaneWari/magpie-higgsfield/releases). Unzip it and select the folder containing `package.json` in **Add plugin**. Magpie loads the folder directly, so keep it in place. You can also run `magpie plugin add ./magpie-higgsfield` from its parent directory.
- Install by package name through [npm](https://www.npmjs.com/package/magpie-higgsfield). Append `@1.1.4` to the package name to pin that version.

```sh
magpie plugin add magpie-higgsfield
magpie plugin login higgsfield
magpie quota
```

**To update a local installation**, quit Magpie and back up the plugin folder. Replace it with the new folder at the same path, keeping its name. Reopen Magpie and refresh models and usage. Magpie stores your sign-in separately, so leave the account files alone. If you installed through another channel, update through that channel to avoid loading two copies.

### Quotes and generation

> **Generation can spend credits.** **Allow quoted generations** is on by default. **Allow changing the active workspace** is off. For read-only access and quotes, turn generation off in the provider’s **Plugin options**. The standalone `estimate` tool still works. Existing quotes can no longer be submitted while generation is off.

Try asking your agent for a quote first.

> Get a quote for an illustration of a rainy street at night using my default Higgsfield image model. Show me the model, billing workspace, and credit cost. Wait for my approval before generating it.

#### Using Magpie’s built-in server

1. The first call requests a quote. Magpie may display it as a tool error. A `quote_required` response with `未提交` (“not submitted”) and an `HF-CONFIRM` line means no job has been created.
2. If you have several workspaces, check whether you want to use personal or team credits. When prompted, put `[HF-WORKSPACE <workspace_id>]` on the first line and keep the original prompt below it. This confirms the current workspace without switching it.
3. Once you approve the model, prompt, workspace, and cost, the agent calls the same tool once more with the same parameters within five minutes. It copies the entire `HF-CONFIRM` line from the quote above the original prompt, replacing any workspace line. The plugin removes the control line before sending the prompt to Higgsfield.

```text
[HF-CONFIRM <quote_id> <max_credits> <workspace_id>]
Original prompt
```

Omit `model` to use the saved default in Magpie. You can specify the image count, aspect ratio, or video duration. The plugin converts dimensions to an aspect ratio. The model determines the actual pixel dimensions. For reference images, masks, and other model-specific inputs, use the standalone tools below. The plugin will neither upload local files automatically nor silently discard a reference image.

#### Using the standalone tools

1. Check the active billing workspace with `workspaces`. Inspect model parameters with the `get` action of `models` and a `model_id`. For references, use existing asset IDs returned by `media`.
2. Call `estimate` with `kind` and a `params` object containing `model`. Also supply the active `workspace_id` if you have multiple workspaces. Higgsfield receives the parameters to calculate the quote. The plugin rejects external URLs and embedded files to avoid automatic imports.
3. Review `credits`, `can_submit`, `input_check`, and `adjustments`. Once the user approves, call `generate` once with `quote_id`, `max_credits`, and `confirm: true`. If you receive `unlim_choice`, ask whether to use the available entitlement or credits, then request a new quote. Set `use_free_gens` or `use_unlim` only on explicit request. Stop if a request for free generation returns a nonzero price.
4. Check `submitted` and keep the `job_ids`. Magpie usually waits for images, while videos may finish asynchronously. Check the original job with `job_status` and follow the suggested polling interval.

**Use a quote through the same interface that issued it.** Each quote is valid once for five minutes, within the original account, workspace, agent, parameters, and plugin process. Get a new quote after restarting the gateway, changing parameters, or letting the quote expire. Before submission, the plugin checks the price again, verifies permissions and workspace, and checks available credits when provided. `max_credits` is a local preflight check. Higgsfield determines the final charge.

**Never resubmit automatically after `job_submitted`, `uncertain`, a timeout, or a failed download.** Check the original job first. If you lack a job ID, try `history` with `include_pending: true` or visit your creations on the website. A job may still be processing even if it does not yet appear in history.

### Credits and resets

Switch between **Remaining** and **Used** on the Usage page to change the count, percentage, and progress bar together. The plugin uses the following Chinese labels on the card.

| Card label | What it means |
| --- | --- |
| 本期合计 · Cycle total | When you have extra credits and the full cycle can be verified, Used sums debits since the latest subscription grant. Remaining is your current wallet balance. Their sum is the denominator and can change with top-ups, gifts, refunds, or expiration. A separate note shows the remaining plan credits. |
| 本月 · Monthly allowance | Shows plan usage when the monthly limit is known. If the breakdown is unavailable, the plugin estimates the remaining amount as the smaller of the wallet balance and the monthly limit. `估算` marks an estimate. If the wallet holds more, `共可用` shows the full wallet balance. |
| 余额 · Balance | When the monthly limit is unknown or zero, the card shows available credits. Free generation counts are tracked separately. |

**Credits used per day.** Magpie establishes a baseline the first time it reads a meter. It records increases in the amount used on the day of the next reading. A change from 0 to 0.25 adds 0.25 credits to that day. Refreshing again adds nothing. Earlier charges can appear in the cycle total, but Magpie cannot backfill the daily chart. Spending while Magpie is closed appears on the next reading day.

**Transactions and estimates.** For subscriptions with access to `transactions`, the plugin checks up to three pages of 50 entries each. It briefly caches only a grant summary and the total debited. It counts `spend` entries and does not subtract refunds from gross spending. If the workspace, plan, or start of the cycle cannot be verified, the card falls back to monthly usage, which can miss spending from extra credits. A transaction without a funding source cannot identify which credit pool paid for it.

**Reset dates.** The countdown applies to the plan. Extra credits can have separate expiration dates. The plugin prefers dates supplied by Higgsfield. When there is enough information, it estimates 30-day grants for annual plans or calendar-month grants on successful monthly renewal. `预计` marks an estimate. A date alone stays a date. Failed renewals, cancellation, or plan changes can affect the schedule.

If the reset is unknown, check the note beside **Monthly credits left** on [My subscription](https://higgsfield.ai/me/settings/subscription). Choose **Sign in with a credit calendar** and enter the grant schedule, next reset, and monthly allowance. Enter `0` for an unknown allowance. The calendar accepts the website’s Chinese UTC notice, `YYYY-MM-DD`, or an ISO 8601 timestamp with a time zone. Choose **Only the supplied date** for a single known reset. Signing in again from the same account row preserves the calendar for the matching workspace and plan.

`balance` returns `available`, `monthly_allowance`, `monthly_remaining`, `reset_at`, `reset_in_seconds`, and the sample time. Verified spending adds `cycle_spent`, `cycle_started_at`, and `cycle_spent_source`. The `*_source` fields distinguish vendor data, manual entries, transactions, and estimates. Set `fresh: true` to bypass the 12-second balance cache. See [credit activity](https://higgsfield.ai/me/settings/usage), [how credits work](https://higgsfield.ai/creator-hub/help-center/credits/how-credits-work), and [subscription renewal](https://higgsfield.ai/creator-hub/help-center/plans/when-does-my-subscription-renew).

### Tool reference

These are the short names of the standalone MCP tools. Your client may add a server or routing prefix.

| Tool | Purpose |
| --- | --- |
| `balance` | Check the plan, wallet balance, cycle spending, and reset date |
| `transactions` | List credit activity, newest first. Returns a website link if the API is unavailable |
| `workspaces` | List workspaces and identify the active billing workspace |
| `select_workspace` | Switch workspaces with the option enabled and explicit confirmation |
| `plans` | View subscription and credit pack options. Purchases and renewals take place on the website |
| `capabilities` | Check upstream tools, media types available for quotes and generation, and local permissions |
| `models` | Inspect the catalog and model parameters using `list`, `search`, `recommend`, or `get` |
| `media` | Find uploaded images, videos, or audio and their asset IDs |
| `voices` | List voices and voice IDs |
| `estimate` | Quote one image, video, audio, or 3D request, subject to workspace support |
| `generate` | Submit one approved quote. This may spend credits |
| `job_status` | Check a single job’s progress and result URL |
| `history` | List creations, including queued or running jobs when supported |

### Accounts and privacy

- **Permissions.** Assign tools only to trusted agents. The agent supplies the confirmation line or `confirm` parameter. The plugin cannot independently verify consent in chat. Enable per-call approval for `generate_image`, `generate_video`, `generate`, and `select_workspace` in your client. The gateway may not distinguish every client, so do not use quote IDs as credentials.
- **Workspaces and accounts.** The browser and MCP may have different active workspaces. Switching can affect other MCP clients on the same account. It does not transfer credits. Standalone tools default to `primary`. For another account, pass its six-character `MCP account` alias from the card as `account`. Specify it explicitly after removing the primary account. Native requests use the account selected by Magpie’s routing.
- **Sign-in.** The plugin uses OAuth with PKCE through `higgsfield.ai/_clerk` and requests `openid email offline_access`. Magpie stores accounts, tokens, and optional calendars in `plugin-auth.json` in its configuration directory. Keep that file private. The plugin does not collect passwords or read browser cookies. Sign out to remove the local account. Revoke server-side access in Higgsfield’s account security settings.
- **Data sent.** Requests go to `mcp.higgsfield.ai/mcp`. Your agent and its model provider may see prompts, result links, workspace details, and tool responses. Keep secrets out of parameters. If you need a proxy, check Magpie’s global network settings.
- **Downloads.** The plugin accepts only HTTPS result URLs supplied by the job on `*.higgsfield.ai` or `*.higgs.ai`. Downloads reject redirects and omit OAuth, cookies, and gateway headers. Limits are 32 MiB per image and 256 MiB per video. The native video index holds up to 256 entries in memory for up to 24 hours in the current process.
- **Local gateway.** Streamable HTTP clients can use the addresses shown by Magpie. The default media endpoint is `http://127.0.0.1:3425/mcp/magpie/image`. The aggregate endpoint `http://127.0.0.1:3425/mcp/magpie/tools` can expose other plugins too. Prefer assigning individual servers per agent. Keep an unprotected gateway off the public internet.

### Troubleshooting

**Missing models or tools?** The [Higgsfield MCP](https://higgsfield.ai/zh/mcp) catalog reflects your account and active workspace. After a workspace or plan change, select **Fetch models again** on the provider and start a new agent session. For hidden tools, select **Give to agents** under **Plugins → Installed**. Sign in again after a `401` or wait if the service rate-limits you.

**Why do media models appear in chat?** Some clients mix model types in the same list. The plugin provides image and video outputs only and rejects chat requests. It distinguishes variants that share a name and appends `· 图像` for images or `· 视频` for videos. Display labels preserve the original model IDs. Switch to display names if you only see IDs.

In Magpie 0.1.7864, search for `higgsfield/` under **Gateway → Models → Chat models** and turn off **Listed for agents** for those entries. Keep the models selected in the provider and enabled. They remain available through the built-in media server and `/v1/models?kind=image,video`. The general list may show only 24 entries. Tool descriptions can omit the enumeration when one media type has more than 40 entries.

**Why does the meter use half the card?** Magpie 0.1.7864 normally uses two columns inside a card. Select a fixed column count under **Settings → Allowances → Advanced → Allowance card columns**. If at least two columns fit and each card is narrower than 260 CSS pixels, the meter takes the full card width. This affects the whole page. Choose **Auto** to restore automatic layout. The plugin leaves layout settings unchanged.

**No quote available?** Refresh `capabilities` and check the workspace, model, and required assets. The plugin prefers `estimate_*_cost` and supports nested `anyOf` and local `$defs` references. Legacy `generate_*` endpoints qualify for quotes only when they explicitly declare an unambiguous boolean `params.get_cost`. Magpie’s native interface also requires job lookup support.

### Development and testing

The plugin uses ESM with no third-party runtime dependencies. Run these commands from a full source checkout. You need Node.js 22 or later and Python 3. Host tests also require Magpie and Bun. Pass `--bun` to specify a Bun executable.

```sh
npm test
npm run test:magpie -- --fixture
npm run test:magpie -- --media
npm pack --ignore-scripts
python scripts/release.py
npm run test:magpie -- --plugin ./dist/magpie-higgsfield
```

Host tests use separate configuration, random loopback ports, and `MAGPIE_NO_ACCOUNTS=1`. `--fixture` simulates OAuth, token rotation, models, usage, and plugin tools. `--media` also exercises native quotes, simulated submissions, and result delivery. Neither test uses real accounts or credits. The release script checks the npm tarball against the source and builds an install folder, an install ZIP, and a source ZIP. See [Magpie’s publishing guide](https://usemagpie.ai/docs/plugins#publish).

The code is available under the [MIT license](LICENSE). The [Higgsfield site icon](https://higgsfield.ai/icon.png) and trademarks belong to their respective owners.
