# 公益站管理

Magpie 插件「公益站管理」（`magpie-plugin-freemodel`）：用一个插件管理十一家公益站点供应商。基于 `magpie-plugin-xingchi@0.11.0`，保留原有七个供应商及其多账号、浏览器登录、模型分组、余额、签到和协议处理，并支持 FreeGG、雍和AI、JarvisAI 与 12ZX。

## 安装

```sh
magpie plugin add github:jay511992/magpie-plugin-xingchi-freegg
magpie plugin login freegg
magpie plugin login openminds
magpie plugin login yonghe
magpie plugin login jarvisai
magpie plugin login twelvezx
```

已有 Xingchi 或 OpenMinds 插件时，先用 `magpie plugin list` 查看安装状态，再选择由本插件服务的供应商，例如：

```sh
magpie plugin use magpie-plugin-freemodel openminds
magpie plugin use magpie-plugin-freemodel xingchi
```

对其余需要切换的供应商执行相同命令。供应商 ID 保持不变，既有账号继续使用；旧插件可保留作为回滚项。需要切回时，用同一命令指定旧插件名称。

## 十一家供应商分别保存账号

| 供应商 ID | 站点 | 登录方式与签到 |
| --- | --- | --- |
| `xingchi` | [星驰](https://xingchiapi.com) | 浏览器、API Key、网页令牌；原有面板签到 |
| `chatflowsai` | [ChatflowsAI](https://ai.chatflowsai.com) | 同上；原有自定义签到 |
| `omniai` | [OmniAI](https://sub.omniai.cc) | 同上；原有自定义签到 |
| `apifuli` | [Apifuli](https://apifuli.com) | 同上；原有兑换签到 |
| `apikey-casa` | [Apikey Casa](https://apikey.casa) | 同上；额度刷新时保留自动补签 |
| `qingxiang` | [轻享AI](https://gogo.aiqingxiang.xyz) | 同上；额度刷新时保留自动补签 |
| `openminds` | [OpenMinds](https://openminds.one) | 浏览器、API Key、网页令牌；新增每日领取 |
| `freegg` | [FreeGG](https://freegg.app) | GitHub 登录或长期只读令牌查余额与签到状态；独立模型 API Key |
| `yonghe` | [雍和AI](https://a.12300.top/dashboard) | 浏览器、API Key、网页令牌；站点签到组件接口 |
| `jarvisai` | [JarvisAI](https://jarvisai.to) | 模型 API Key；网页登录后可查余额、每日签到 |
| `twelvezx` | [12ZX](https://api.12zx.net) | 模型 API Key；网页登录查询余额与每日签到，可配对模型 Key |

登录命令为 `magpie plugin login <供应商 ID>`。模型前缀也是对应 ID，例如 `openminds/…`、`yonghe/…`、`jarvisai/…`。原七站和雍和AI 以邮箱区分同站多账号；早期保存在 `xingchi` 下、带有站点元数据的账号仍按原站点路由。

原七站和雍和AI 的浏览器登录会打开独立 Chrome/Edge 窗口，使用临时 profile。登录后插件读取网页会话和可用模型 Key；登录过程可能创建缺少的分组 Key，或为插件创建的未分组 Key 补上分组。仅刷新模型目录不会创建 Key。

可通过 `XINGCHI_BROWSER` 指定浏览器，通过 `XINGCHI_PROFILE` 指定临时 profile 的父目录。

12ZX 登录会打开普通浏览器窗口，用户在站点完成登录、Cloudflare 和验证码后，插件接收本站登录响应，并通过浏览器的存储与 Cookie 接口读取会话；登录后立即跳转也能继续接收。此流程不执行 `Runtime.evaluate`、不注入页面脚本，也不代填密码。若网站只发放访问令牌而没有续期 Cookie，插件仍会在令牌有效期内保存账号并签到；令牌过期后需要重新网页登录。

## Apifuli 与 Apikey Casa：签到以网站回读为准

两站共用兑换签到接口。签到时先读取当天状态，只有响应是有效 JSON、业务成功且 `checked_in` 明确为 `false` 时才最多提交一次 `POST`。提交后重新读取当天状态，只有网站明确返回 `checked_in: true` 才向 Magpie 报告签到成功，奖励金额和连续天数也取回读结果，不再使用提交响应里的猜测值。

HTML/WAF 验证页、业务错误和缺失字段不会被当作“未签到”或成功；签到窗口会显示「签到状态暂时无法确认」，已取得的余额仍正常显示。状态查询单独允许 12 秒，避免 Apifuli 常见的数秒延迟把签到卡片藏掉。提交响应丢失或遇到重定向时只做只读确认，不在本次操作中再次提交。Apikey Casa 在额度刷新时触发的自动补签也以网站回读确认，不再仅凭 `POST` 的 HTTP 200 标记完成。

## FreeGG：余额令牌与模型 Key 分开添加

- **GitHub 登录（每日补贴）**：浏览器窗口打开 FreeGG 登录页并自动跳转 GitHub 授权（自动跳转失败时可在页面手动点击 GitHub 登录），用 GitHub 完成授权。插件先监听网站自己的登录与续期响应，只有同一次响应中的续期 Cookie 与浏览器当前值一致时才保存账号并关窗，不会为确认登录额外发起续期请求。余额查询与每日检查优先使用当前访问令牌，仅在网站判定它过期后才轮换续期 Cookie；是否发放每日补贴以及发放金额由站点决定。
- **长期只读令牌（余额）**：填写 FreeGG 安全设置生成的长期令牌。插件读取 `/api/user/self`，结合 `/api/status` 的 `quota_per_unit` 显示本人 USD 余额；令牌权限允许时也读取标准签到状态。
- **模型 API Key（模型调用）**：单独填写模型 Key，验证实时 `/v1/models` 目录。该 Key 不用于面板余额查询。

GitHub 登录账号会自动带上模型：插件用面板会话读取你已有的令牌（只读，不创建、不修改），选用一个启用且未过期的 Key 拉取模型目录，并把该 Key 保存到账号；目录随账号刷新。模型账号需要查余额时，再添加只读令牌账号。

刷新 FreeGG 余额时，旁边的「每日签到」按网站返回显示：

- **今日已签到**：网站开启标准签到，且明确返回今天已签。
- **今日未签到**：网站明确返回今天未签，提示到 FreeGG 网站完成签到。
- **标准签到未开放；每日自动补贴状态无法确认**：网站关闭标准签到。每日自动补贴是独立机制，不能据此判定已领取或未领取。
- **无法确认今天是否已签到**：状态缺失、格式异常或令牌无权限；已取得的余额仍会显示。

插件仅在 `/api/status` 明确开启标准签到时读取 `GET /api/user/checkin`，不提交签到或补贴领取请求。每日检查只在网站明确报告已签时向 Magpie 返回已签到；不会将余额上涨、会话续期或一次成功查询当成补贴到账证明。只有模型 Key 的账号不能查询签到，需另加网站账号。

模型请求只能发往配置的同源模型路径；跨域或面板路径会被拒绝，不自动跟随重定向。

## JarvisAI：模型、余额与每日签到

```sh
magpie plugin login jarvisai
```

在 JarvisAI 控制台创建 API Key 时选择 **Codex（GPT）** 分组。只用模型时，在 Magpie 选择“JarvisAI API Key”并粘贴；若还要查余额和签到，选择“JarvisAI 网页登录”，粘贴同一把模型 Key，再在弹出的浏览器中手动完成 Cloudflare 验证和网站登录。网页登录账号会同时保存网站会话和模型 Key；原 API Key 登录入口仍可单独用于模型调用。

插件验证 Key 后读取 `/v1/models`，目录以该 Key 实际可用的模型为准；[官方教程](https://jarvisai.to/guide/)列出的模型包括 `gpt-6.1-sol`、`gpt-6.3-astra` 和上一代 `gpt-6-astra`。余额从网站个人资料读取，按美元显示；刷新余额不会提交签到。每日签到先读 `GET /perks/api/status`，已签到时不提交；未签到时只发一次 `POST /perks/api/checkin`，随后再查状态确认。请求结果不明时当天会保留待确认标记，不会自动重复提交。

模型调用固定使用 `https://jarvisai.to/v1/responses`，只支持流式 Responses 请求；不会改用 Chat Completions，也不会自动重试。请求会保留 ua-switcher 已注入的身份头；缺少时才按插件 `userAgent` 选项补齐。官网说明服务会话上限为 27 万 tokens，并建议在约 25 万时 compact；这是站点会话限制，不代表模型固有上下文窗口。除 low、medium、high、xhigh 外，GPT-6 系列可选 `max`，`gpt-6.3-astra` 在可用的供应商目录中还可选 `persistent`（需要 Codex CLI 0.177.0 或更新版本）。插件原样转发档位，实际支持情况以站点响应为准。

使用前也请留意 JarvisAI 的隐私说明：站点会记录发送给模型的内容，并用于额度结算、处理故障、识别刷量以及研究和改进模型。不要在提示词中粘贴密码或密钥。

## 12ZX：模型、余额与每日签到

```sh
magpie plugin login twelvezx
```

在弹出的浏览器中完成登录后，插件用只读账号接口确认身份，关闭本次窗口并将账号加入 Magpie。若网站没有发放续期 Cookie，插件会保留可用的访问令牌，不再等待不存在的凭据；令牌过期后需重新网页登录。网站没有说明令牌有效期时，插件不会自行设为十分钟过期，以网站的认证结果为准。取消或未完成登录而超时也会关闭本次窗口；签到接口暂时不可用不会阻止账号保存。

在 Magpie 账号设置里启用每日签到，并保持 Magpie 运行。插件先读取网站和当前账号的签到状态；已签到或账号未开放签到时不会提交。需要 Cloudflare 或验证码时，请先在 12ZX 网页完成验证。签到最多提交一次，并重新读取状态确认；如果提交结果不明，当天不会自动重发。提交记录保存在 Magpie 提供的工作目录下的 `twelvezx-checkins` 中，同账号重新登录或重启后仍保留；宿主未提供工作目录时，只能在当前进程内防重。奖励按站点返回的原始额度单位显示，不换算成美元。

已有网页登录账号更新后可直接查询余额，无需重新登录。余额按网站的 `quota / quota_per_unit` 换算为 USD；余额刷新不会触发签到。

模型调用需要在 12ZX 控制台创建的模型 API Key，网页登录令牌不能代替它。在登录方式中选择“模型 API Key”即可单独接入模型；若希望同一账号同时显示模型和余额，选择“网页登录”，在可选输入框中填写模型 Key 后完成网页登录。旧网页登录账号没有模型 Key 时，可重新登录并填写该项。插件从 `/v1/models` 读取实际目录，支持本站的 Responses 和 Chat Completions 请求，不自动创建 Key 或探测模型。

### 整站统一使用 400k 上下文

12ZX 的所有模型默认按 **400000 tokens（400k）** 报告上下文长度，新刷出的模型也会使用同一设置，无需逐个修改。在 Magpie 的插件页打开「公益站管理」选项，修改 `twelvezxContext` 后刷新 12ZX 模型目录即可统一调整；填写整数 tokens，例如 `400000` 或 `600000`，不要填写 `400k`。设为 `0` 可关闭整站覆盖，改用站点目录提供的长度；目录未说明时沿用 `128000`。输出上限不会超过所配置的上下文。

`twelvezxContext` 是插件的独立选项，不会自动同步供应商「高级设置」里的上下文值。Magpie 已有的单模型覆盖仍优先；若某个模型没有跟随统一值，请清除它的旧单模型覆盖。这里调整的是 Magpie 使用的目录规格，12ZX 上游实际能否接收 400k 输入仍以站点限制为准。

## 雍和AI：独立账号、模型目录与每日签到

```sh
magpie plugin login yonghe
```

选择“雍和AI 浏览器登录”或“网页令牌”可以保存面板会话，读取余额及签到状态；只填 API Key 的账号可用于模型，但不能签到。网页令牌同样支持下文的 `access_token` / `refresh_token` JSON。

面板地址为 `https://a.12300.top`，模型地址为 `https://a.12300.top/v1`。供应商 ID 和模型前缀为 `yonghe`。个人面板请求带 `X-User-UI-Request: 1`，会话续期、签到和模型接口不带这个头。

签到按站点公开组件适配：先读 `GET /api/checkin/status` 的 `enabled`、`checked`、`today_amount`；已签、关闭或状态异常时不提交。可领取时发送一次 `POST /api/checkin`，奖励按网页标签显示为人民币余额；请求失败或遇到重定向不自动重发。请求结果不明时，应先核对网站记录。

需要每日自动签到时，在 Magpie 的雍和AI 账号设置中开启每日签到，并保持 Magpie 运行。普通余额刷新不提交签到。模型目录刷新只读取列表，不发送工具能力探测请求；雍和AI 不启用轮次学习、历史封装或 Codex 自动续接。

## OpenMinds：沿用旧账号，新增每日领取

已有账号无需迁移。插件兼容旧的 `metadata.accessToken`、`metadata.refreshToken`、`metadata.email`，以及 API 类型账号的 `key` 和浏览器账号的 `access`。

新增账号可选择浏览器登录或网页令牌。网页令牌支持裸 `access_token` 或以下 JSON：

```json
{"access_token":"…","refresh_token":"…"}
```

在已登录的站点控制台复制：

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token")
}))
```

将 JSON 粘到“网页 access_token”中。API Key 可填写本人已有 Key；留空时沿用上游的自动选择/配置分组 Key 流程。只有模型 Key、没有网页会话的账号不能签到。

在 Magpie 的 OpenMinds 账号设置中开启每日签到，并在需要调度时保持 Magpie 运行。

每次领取先验证账号身份，再读取 `GET /claim/api/status`。已领取、暂停、余额已满时不提交。可领取时最多发送一次 `POST /claim/api/daily`，随后通过 GET 确认；即使 POST 响应丢失，也不会自动重发。结果不明时会提示“已提交，结果尚未确认”，请先查询网站记录。

会话返回 401 时，插件使用刷新令牌续期并核对邮箱，写回时在宿主账号锁内保留最新模型 Key。OpenMinds 的 `/api/v1/` 面板请求包含 `X-User-UI-Request: 1`；领取接口和模型接口不带这个头。

## 原有协议与对话能力继续保留

- 原七站保留 Responses 协议改写、模型分组与倍率、实时目录和工具能力探测。目录刷新可能发出小型模型探测请求，消耗以站点计费为准。
- Xingchi 等启用对话限制的站点保留动态轮次学习、原文历史封装和高预算下的追加式冻结。Apifuli、Apikey Casa、轻享AI、OpenMinds、雍和AI 不启用轮次学习与历史封装。
- ChatflowsAI 保留每会话滚动一小时 100 次用户输入限制；回复按流式增量转发，不等待整段回复结束。
- 原七站与雍和AI 的模型规格和推理选项沿用基底；雍和AI 不发送工具能力探测请求，也暂不向 Magpie 声明模型支持工具调用。FreeGG 仅使用实时目录，通用规格为 `128000` 上下文、`32768` 输出。JarvisAI 仅读取实时模型目录，按站点文档设置 27 万 tokens 的会话上限；实际能力与额度以上游为准。

```sh
magpie plugin options magpie-plugin-freemodel '{"historyPacking":true,"preserveMax":true,"codexAutoHandoff":false,"codexAutoOpen":true,"twelvezxContext":400000}'
```

`bufferChatflowsStream` 已移除，旧配置中保留该字段也会被忽略。

对话请求的 User-Agent 一律交给 ua-switcher 插件注入，本插件不再改写、也不再做 403 回退重试。本插件直发的面板请求、模型目录、工具探测与签到统一带 Codex CLI 同款 UA（OS/架构段按本机动态拼装，与 ua-switcher 的 codex 档一致）；`userAgent` 可在 Magpie 的插件选项里直接改（默认 `codex`），可选 `codex`、`opencode`、`claude`、`cline`、`cursor`、`omp`、`pi`、`kilo`、`roo` 或完整 UA 字符串。顶层 `baseUrl`、`panelBaseUrl` 仍只覆盖 Xingchi，不会改道其他站点。

FreeGG 地址可单独设置为 `sites.freegg` 的 `panelBaseUrl`、`apiBaseUrl`、`baseUrl`；地址须为 HTTPS，本机测试可用 loopback HTTP。

### 可选的 Codex 自动续接

保留 [Codex Stop 钩子示例](examples/codex-handoff.hooks.json) 和 `scripts/codex-handoff.mjs`。此功能需要将插件作为本地绝对路径登记；脚本与 Magpie 使用的插件必须是同一目录。

将示例合并到已有的 Codex `hooks.json`，把 `<PLUGIN_DIRECTORY>` 替换为实际插件目录，再开启 `codexAutoHandoff`。`--all-projects` 覆盖原七站的本机 Codex 会话；可替换为单个项目目录以缩小范围。FreeGG 和雍和AI 不参与此上限学习与续接。

续接依据已观察到的有效轮次预算创建只读新会话，只传递选中的文字摘录，不自动带入图片和全部工具输出。`codexAutoOpen: false` 可禁止自动打开。关闭 `codexAutoHandoff` 即停止自动续接。

## 开发、打包与验收

需要 Node.js 22+。运行时没有新增第三方依赖。

仓库内的 [`magpie-provider-integration` Skill](.agents/skills/magpie-provider-integration/SKILL.md) 记录本项目新增供应商时的宿主契约、登录、模型、余额、签到和验收要求。在支持 Codex Skills 的工具中可用 `$magpie-provider-integration` 调用。

```sh
npm test
npm run package:magpie
```

Windows 打包脚本生成 npm TGZ、ZIP 和可安装目录，位置记录在 `dist/magpie-package.json`。

宿主测试自动发现本机 Magpie 的 Bun 和插件宿主，也可设置 `MAGPIE_BUN`、`MAGPIE_HOST`。它使用独立临时账号文件，网络仅连接本地 HTTP fixture；未安装宿主时该项会跳过。设置 `MAGPIE_PLUGIN_UNDER_TEST` 可检查解压后的打包目录或实际安装目录。测试记录放在系统临时目录，或 `MAGPIE_TEST_OUTPUT` 指定的目录。

本地测试用例包含十一家供应商注册、12ZX 的网页登录响应捕获、账号身份核验、签到状态检查、单次提交与结果不明保护；还覆盖 JarvisAI 模型 Key 与网页会话配对、余额只读、轮换续期、流式 Responses，以及 FreeGG 余额与模型 Key 分离、OpenMinds 旧账号/续期、异号续期拒绝、重定向领取保护、单次领取、模型工具调用与 SSE，以及宿主重启后的凭据保存。ChatflowsAI 用例包含增量文本与工具事件、旧缓冲选项、旧账号路由、未带结束事件的 SSE 原样转发和 cyber_policy 终止。雍和AI 用例包含站点隔离、面板请求头、签到字段、已签到时不再提交、领取结果不明、余额刷新不签到、无主动模型探测及 cyber_policy 终止。12ZX 真实登录、签到到账和次日调度仍需按下列清单验收。

### 真实环境验收清单

- [ ] Magpie 插件页显示本插件，十一个供应商均可见；各供应商的服务来源选择本插件。
- [ ] 原七站既有账号仍能读取对应站点余额和模型，不出现重复供应商或跨站账号覆盖。
- [ ] ChatflowsAI 长回复逐步显示，工具调用可正常续发；旧配置中的 `bufferChatflowsStream: true` 不会恢复整段等待。
- [ ] FreeGG GitHub 或只读令牌账号刷新余额后，同时显示「每日签到」；与官网状态核对。标准签到关闭时应显示补贴状态无法确认，不能显示已签到。
- [ ] FreeGG GitHub 登录后窗口自动关闭并保存账号；超过 15 分钟再刷新余额，随后重启 Magpie 再刷新，仍能读取余额。
- [ ] FreeGG 签到状态查询失败时仍显示已取得的余额；只有模型 Key 的账号提示添加网站账号。
- [ ] FreeGG 单独添加模型 Key 后能读取目录并完成一次模型请求。
- [ ] OpenMinds 旧账号无需重登即可读取余额；当天未领取时手动执行一次，并核对网站记录和到账金额。
- [ ] 再次执行 OpenMinds 签到显示已领取；暂停或余额已满时不提交领取。
- [ ] 网页会话过期后续期仍属于同一账号，模型 Key 保持正确；保持 Magpie 运行，核对次日调度。
- [ ] 雍和AI 账号独立显示余额和签到状态；刷新模型目录不产生模型生成请求，余额刷新不提交签到。
- [ ] 用户允许实际领取后，核对雍和AI 签到到账与当天再次签到的已领取状态；开启每日签到后核对次日调度。
- [ ] JarvisAI 用 Codex（GPT）分组的 Key 刷新目录，确认可见模型与 `/v1/models` 返回一致，并完成一次流式 Responses 调用。
- [ ] JarvisAI 选择“网页登录”方式配对模型 Key，确认浏览器登录成功后余额显示正确；仅 API Key 账号显示需要网页登录提示。
- [ ] JarvisAI 当天已签到时不提交；执行一次自动签到并核对到账金额和重复调用状态；次日确认每日调度。
- [ ] 12ZX 已有网页登录账号刷新余额，与官网数值一致且不触发签到；填写模型 API Key 后刷新目录，并完成一次普通模型请求。
- [ ] 在「公益站管理」插件选项确认 `twelvezxContext: 400000`，刷新插件供应商 `twelvezx`（不是手动供应商 `12zx`）的目录；无单模型覆盖的已有模型和新模型均显示 400k。
- [ ] 12ZX 手动登录后能保存同一账号；未签到时最多提交一次并确认网站记录。若没有续期 Cookie，访问令牌过期后需重新登录，因此不能保证次日无人值守签到。
- [ ] Apifuli 当天已签到时再执行签到显示已签到且不发送 `POST`；未签到时只提交一次，随后回读网站记录，奖励金额与回读结果一致。状态接口超时或返回验证页时，余额仍显示且签到窗口提示无法确认，不显示成功。
- [ ] 若 Apikey Casa 启用额度刷新时的自动补签，网站当天记录出现后才能视为完成；HTML/业务错误不会让本地显示已完成。

## 更新说明

### 0.15.15 · 2026-12-23

- 修复上游目录新增 `gpt-6.2-sol` 时因静态模型清单缺少该条目而回退到 128000/32768 兜底的问题；共享供应商现在按 GPT-6 规格登记 1050000/128000 上下文与输出，并开放 low/medium/high/xhigh/max 推理档位。

### 0.15.14 · 2026-12-18

- 修复 Apifuli 签到可能把 HTTP 200 的 HTML/WAF 页面、业务失败或缺少 `checked_in` 的响应当作成功并提交的问题。
- Apifuli 签到提交后回读当天状态，以网站明确返回的 `checked_in: true`、奖励和连续天数确认结果；HTTP 200 但未入账不会报告成功，奖励也不再取未确认的 `POST` 返回值。
- 提交响应丢失、异常或遇到重定向时不重发提交，只读确认；确认成功才返回签到结果，否则提示到官网核对。
- Apifuli、Apikey Casa 的状态查询时限调整为 12 秒；状态超时或格式异常时显示「无法确认」而不是让签到窗口消失，余额读取不受影响。Apikey Casa 的额度刷新自动补签同样要求回读确认。

### 0.15.13 · 2026-12-18

- 修复 FreeGG GitHub 登录时旧响应 Cookie 与新访问令牌错配的问题：按请求关联响应，只保存与浏览器当前 Cookie 一致的凭据。页面正在续期时等待它结束，旧响应迟到不会覆盖新会话。
- 先启动登录捕获再跳转 GitHub，被动读取网站自己的登录与续期响应，不再额外发送确认续期请求。
- 登录完成、取消或超时后关闭本次窗口；保持短期访问令牌与按需续期机制。真实账号需跨过约 15 分钟的访问令牌期限，再核对额度能否正常刷新。

### 0.15.12 · 2026-12-15

- FreeGG 用站点返回的短期访问令牌到期时间，而不是 30 天登录会话的到期时间；登录后先使用现有令牌，不再因刷新余额立即消耗续期 Cookie。
- 访问令牌过期时才续期，并处理旧令牌的单次刷新冲突，避免把临时冲突误报为必须重新登录。

### 0.15.11 · 2026-12-15

- FreeGG 余额旁新增「每日签到」状态，依据网站明确的开关和 `stats.checked_in_today` 显示已签、未签或无法确认；标准签到关闭时单独说明每日自动补贴状态未知。
- 每日检查与余额展示使用同一状态判断，不再用余额增加推断补贴已领取，也不会把会话续期报告成签到成功。查询状态不提交签到。
- 签到状态查询失败不会遮住已取得的余额；保存轮换凭据后再读取可选状态，并拒绝串写操作期间被替换的账号。

### 0.15.10 · 2026-12-15

- 新增 `twelvezxContext` 插件选项，默认 `400000`，统一覆盖 12ZX 全部模型的上下文长度，包括刷新后新增的模型。设为 `0` 可恢复站点目录规格和原有 128k 兜底。
- 此选项独立于供应商高级设置；已有单模型覆盖仍按 Magpie 的优先级生效。仅修改本地模型规格，不改变上游实际容量。

### 0.15.9 · 2026-12-15

- 12ZX 新增账户余额查询，已有网页登录账号可直接使用；查询只读取资料和额度换算比例，不提交签到。
- 新增独立模型 API Key 登录，以及网页登录时可选配对模型 Key；模型目录从 `/v1/models` 读取，模型请求使用独立 Key，面板令牌仅用于账户接口。
- 保留 12ZX 登录捕获、会话续期和当天签到防重机制。新增能力以本地模拟和打包宿主验证为准，真实账号余额、模型调用与次日签到仍需更新后验收。

### 0.15.8 · 2026-12-14

- 修复 12ZX 登录接口只返回访问令牌时，插件一直等续期 Cookie 导致账号无法保存的问题；身份核验成功后会保存有效访问令牌并关闭窗口。
- 账户请求按 12ZX 网页的规则直接携带访问令牌，不再添加 `Bearer ` 前缀。未知有效期的令牌不再被人为设为十分钟失效；网站返回 401 时提示重新登录。
- 访问令牌有效期间可查询并执行签到；若网站未提供续期凭据，令牌过期后提示重新登录，因此不能保证次日无人值守签到。
- 当天的提交记录独立于登录凭据保存；重新登录同一账号或重启 Magpie 后，结果不明的签到也不会再次提交。

### 0.15.7 · 2026-12-14

- 修复 12ZX 网页显示登录成功，但浏览器持续等待、账号未加入 Magpie 的捕获路径：补充本站存储读取与 Cookie 延迟到达处理，不执行页面脚本。
- 登录仅核对账号身份，签到状态在签到时单独读取；取消、超时和完成时清理本次登录窗口。

### 0.15.6 · 2026-12-14

- 新增 12ZX 独立供应商，支持网页登录与每日签到，不接入模型和余额。
- 登录响应按网站实际格式捕获 access token 与 HttpOnly refresh cookie；账号身份从只读资料接口确认，不执行页面脚本。
- 签到前读取网站及账号签到状态，最多提交一次并回读确认；验证码由用户在网站完成，结果不明时当天不自动重发。

### 0.15.5 · 2026-12-14

- npm/Magpie 包标识改为 `magpie-plugin-freemodel`；GitHub 安装地址暂保留原仓库地址，避免更新入口失效。

### 0.15.4 · 2026-12-14

- 各供应商的 `gpt-6.3-astra` 模型目录新增 `persistent` 推理档位。

使用插件 `0.15.4` / Magpie `0.1.6430`，于 2026-12-14 验收 `gpt-6.3-astra` 的 `persistent` 档位：

| 供应商 | 实测结果 |
| --- | --- |
| 星驰 Xingchi | 当天已有成功用量记录 |
| OmniAI | Codex CLI 实测通过，返回 `OK` |
| Apifuli | Codex CLI 实测通过，返回 `OK` |
| OpenMinds | Codex CLI 实测通过，返回 `OK` |
| JarvisAI | Codex CLI 实测通过，返回 `OK` |
| 轻享AI | Codex CLI 实测通过，返回 `OK` |
| FreeGG | 当时账号目录没有该模型，未测 |
| 雍和AI | 当时账号目录没有该模型，未测 |
| Apikey Casa | 当时账号目录没有该模型，未测 |
| ChatflowsAI | 按要求跳过，未访问或测试 |

五家 CLI 实测均按会话 ID 核对 Magpie 用量记录；星驰复用当天已有记录。上述成功记录均为 `effort=persistent`、HTTP `200`、`served_model=gpt-6.3-astra`、`error=false`、`swapped=false`、`handed_on=false`，没有模型切换或转交其他路由。

本次验收确认该档位的请求能成功完成；`effort` 是 Magpie 记录的请求档位，不能据此判断上游实际投入的推理量或推理质量。

### 0.15.3 · 2026-12-14

- `jarvisai`：刷新模型目录后，GPT-6 系列新增 `max`，`gpt-6.3-astra` 另增 `persistent`。

### 0.15.2 · 2026-12-14

- JarvisAI 网页登录通过 CDP 被动读取本站登录响应，不执行页面脚本；账号可配对 Codex（GPT）模型 API Key，并读取 USD 余额。
- 网页会话续期会核对账号身份；资料暂时不可读时保留已轮换的凭据，余额和签到需等身份核验成功后继续。操作期间换了账号会停止本次操作。
- 签到先核对账号和站点日期，最多提交一次并读取结果确认。未确认的当日提交会保留标记，不报告成功，也不会重发。

### 0.15.0 · 2026-12-13

- 新增 JarvisAI 独立供应商，支持 Codex（GPT）分组 API Key、实时模型目录与流式 Responses；余额、签到和网页登录暂未接入。
- 模型请求固定走同源 `https://jarvisai.to/v1/responses`，不转发到其他站点，也不自动重试；文档补充站点会话限制和内容记录说明。

### 0.14.3 · 2026-12-10

- 插件显示名改为「公益站管理」；`userAgent` 进入 Magpie 插件选项编辑器（默认 `codex`），恢复 `opencode` 等预设名映射，预设名与完整 UA 字符串均可直接填写。

### 0.14.2 · 2026-12-10

- 盲区直发请求（面板、余额、签到、模型目录、工具探测）补齐 Codex CLI 的三个指纹头：`originator: codex_cli_rs`、`x-codex-window-id`、`session-id`。窗口 UUID 在插件加载时生成一次，生命周期内不变，与真实 Codex CLI 行为一致；开启 `codex_cli_only` 严格指纹校验的网关也能通过。

### 0.14.1 · 2026-12-10

- 盲区直发请求统一改用 Codex CLI 同款 UA（`codex_cli_rs/…`，OS/架构/终端段按本机动态拼装，与 ua-switcher 的 codex 档格式一致）；九个供应商共用实现，`userAgent` 仍可覆盖为任意完整 UA 字符串。

### 0.14.0 · 2026-12-10

- 对话请求的 User-Agent 与 403 回退重试整体移除，交给 ua-switcher 插件的 chat 请求头注入接管；`userAgent` 选项不再影响对话请求，只作用于盲区直发请求。

来源与 MIT 许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [LICENSE](LICENSE)。
