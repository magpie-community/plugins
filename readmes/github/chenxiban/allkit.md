# Allkit

Magpie 的**账号保活与到期预警**插件：给 WorkBuddy、MiniMax Code、Trae CN、Qoder CN 的登录态续期，一页看清谁快到期、今天消耗了多少、哪些账号要处理。

> 版本 `0.1.5` · Magpie 插件 · 零 npm 依赖 · MIT · 作者 sunnychen

## 长什么样

页面顶部一行体检摘要，写清今天签了几个、几个账号要处理、几项快到期；账号数旁有红点，异常时才出现：

![卡片视图（Trae CN）](docs/shot-trae.png)

每个 provider 有独立的「立即签到」与「保活」条，保活显示上次结果和下次计划时间：

![Qoder CN](docs/shot-qoder.png)

MiniMax Code 的访问令牌几小时一换、由刷新令牌自动续期，登录态显示「有效（自动续期）」：

![MiniMax Code](docs/shot-minimax.png)

## 它做什么

- **自动保活**：按各账号到期时间排期（带 ±抖动、错峰，避免所有账号同一时刻打同一出口 IP），在进入续期窗口前用该账号经 Magpie 网关发一个 1-token 的 `chat/completions`（带该 provider 客户端 UA，不耗额度）触发上游刷新。状态落 `allkit-provider-keepalive.json`（不含令牌）。WorkBuddy 类 provider 另有一道 **25 小时硬上限**：官方客户端每天轮换 refresh token，静止太久会被吊销，所以不论到期还有多远，每天至少真正跑一次。**保活不依赖有人用网关**：插件加载后起一个 30 分钟的常驻巡检，服务器空转时也照跑，签到与旅行一并由它驱动。
- **到期预警**：登录态和积分包快到期时列在体检摘要里，阈值（默认 7 天）可在页面改。已过期的直接标「登录态已过期」。
- **今日体检**：登录态异常、今天签到失败或要验证码、保活失败的账号会被列出来，账号数旁挂红点。判定全部来自本地状态文件，不猜。
- **用量趋势**：近 30 天每日消耗折线（可切 7/30 天），按近 7 天日均算出「还能用几天」。缺数据的日期断开不补零——补出来的 0 会让折线骗人。
- **批量操作**：全部签到、全部旅行、全部保活、Trae/Qoder 全部签到，一键提交；要连点两次确认。
- **账号视图**：按余额 / 到期 / 名称排序，账号可置顶，零余额账号可隐藏。到期预警天数、排序、置顶、隐藏都是长期偏好，存在插件 options 里。
- **provider tab**：顶部按 provider 切换（WorkBuddy / MiniMax Code / Trae CN / Qoder CN / WPS 灵犀）。
- **账号概览**：剩余/总额、已用进度、今日所得/消耗、账号可用数、最近到期；总量进度条可在「已用 / 剩余」间切换。
- **登录态**：WorkBuddy / Trae / Qoder 显示令牌剩余天数；MiniMax Code 的访问令牌几小时一换、由刷新令牌自动续期，故显示「登录态：有效（自动续期）」，不报剩余天数。
- **每日签到补位**：WorkBuddy、MiniMax Code、Trae CN 由 Magpie 原生签到；MiniMax、Trae CN、Qoder CN 都支持「立即签到」手动补签。Trae 走官方 `checkin_credits` status/claim 接口，Qoder 走每日 `campaigns` 领取；Qoder 缺设备身份或当前没有活动时会如实回显原因，不伪造成功。
- **账号导入/导出**：WorkBuddy 走 wb-switch；MiniMax Code、Trae CN、Qoder CN 各用本 provider 的 JSON（含令牌，可恢复登录，导出文件落 `$XDG_CONFIG_HOME/magpie/allkit-exports`）。导入先 dry-run 预览「将写多少」，确认无误再点「确认写入」落库，落库前 `plugin-auth.json` 自动备份；Trae/Qoder 只动本 provider 的账号，不碰 WorkBuddy/MiniMax。
- **卡片 / 紧凑**：紧凑行可点开看明细。

## 它不做什么

- **不注册 provider、不接管登录**。账号的登录与令牌刷新由各 provider 的社区插件（`@magpie-community/opencode-workbuddy-auth`、`opencode-minimax-auth`、`opencode-trae-auth`、`opencode-qoder-auth`、`@johorion/magpie-wps-lingxi`）负责，Allkit 只是后面补上的那一半。
- **不替换 Magpie 原生签到**。WorkBuddy / MiniMax / Trae 的每日签到仍由 Magpie 原生执行；Allkit 只补手动签到入口和状态展示，手动签到前会先看原生记录，已签过就不重复请求。
- **不把令牌带到页面**。页面在 Magpie 沙盒 iframe 里只读快照 `page/data.js`，不联网、不含任何令牌；账号与令牌只在插件进程里读写。

## 配置项

在 Magpie 的插件设置里改（写入插件 options，刷新页面即生效）：

| 选项 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `autoCheckin` | 布尔 | `false` | 每日签到补位开关 |
| `checkinAt` | 时间字符串 | `09:05` | 每日签到时间（±3 分钟防风控） |
| `autoTravel` | 布尔 | `false` | 猫猫旅行开关 |
| `travelEveryMin` | 数字 | `30` | 旅行间隔（分钟，±20%） |
| `autoTasks` | 布尔 | `false` | 自动成长任务开关 |
| `taskAt` | 时间字符串 | — | 成长任务执行时间 |
| `density` | `card` / `compact` | `card` | 账号视图密度 |
| `expiryWarnDays` | 数字 | `7` | 到期预警阈值（天），页面可改 1–30 |
| `sortBy` | `default` / `balance` / `expiry` / `name` | `default` | 账号排序方式，页面可改 |
| `pinned` | 字符串数组 | `[]` | 置顶的账号 key，页面可加可撤 |
| `hideZero` | 布尔 | `false` | 隐藏零余额账号（置顶账号豁免） |

自动保活默认开启，开关在页面每个 provider 的「保活」条里，状态存 `allkit-provider-keepalive.json`。到期预警阈值、排序、置顶、隐藏零余额这四项是页面上的长期偏好，写在插件 options 里，刷新即生效。

## 数据来源（只读，不含令牌）

| 数据 | 来源 |
| --- | --- |
| 账号与到期 | `plugin-auth.json` |
| 今日签到（所得 / 连签） | `plugin-checkin.json`（Magpie 原生签到写的） |
| 总额 / 已用 / 剩余 / plan | `quotas.json` |
| 今日消耗 | `credits-daily.json` 的 `days[今天]` |
| 手动签到结果 | `allkit-minimax-checkin.json`、`allkit-provider-checkin.json`（本插件发起后记录，同名账号按当天覆盖展示） |
| 保活状态 | `allkit-provider-keepalive.json`（本插件按 tick 自检后写，不含令牌） |
| 掉线（需重新登录） | `logins.json` 的 `lapsed`（Magpie 写的）；WorkBuddy 的掉线时刻取社区插件状态文件里的厂商拒绝时间，取不到才用 `allkit-lapsed.json` 里记的首次发现时间 |

## 常见问题

**Q：改了开关，刷新页面后没变回来？**
开关的值写在插件 options 里，页面加载时会读实时 options 回显；若仍不对，多半是浏览器缓存了旧的 `app.js`，强制刷新（Ctrl+F5）一次即可。

**Q：点「立即签到」提示今日暂无活动 / 缺设备身份？**
Qoder CN 的每日积分需要该账号的设备身份，服务器上没有 Qoder 客户端 / CLI 时会如实回报；装上 Qoder CN 客户端或 CLI 后再试，或当日本就没有活动。Trae CN 同理，已签过会显示「今日已签」。

**Q：导入会不会把别的 provider 的账号弄丢？**
不会。Trae / Qoder 的导入只动本 provider 的账号；导入先 dry-run 预览，确认写入前 `plugin-auth.json` 会自动备份。

**Q：自动保活会不会耗额度？**
不会。保活只是发一个 `max_tokens: 1` 的极小请求去触发上游刷新，成本约等于 0，而且只在进入续期窗口前发。

**Q：服务器夜里没人用网关，保活还会跑吗？**
会。插件加载后会起一个 30 分钟的常驻巡检，到点自己跑签到 / 旅行 / 保活，不需要有人发请求触发。早期版本只挂在「加载」和「每次请求」上，夜里等于停摆。

**Q：为什么我的 WorkBuddy 号突然要重新登录？**
两种可能。一是 refresh token 静止太久被上游吊销（`12153 invalid_grant: refresh token revoked`），0.1.5 起用 25 小时硬上限防这个；二是账号已在别处被踢。前者修好后不再复发，后者只能重新登录一次。已经吊销的账号需要重新登录，插件不会自动救回。

**Q：页面上的余额和用量是从哪来的？**
全部来自 Magpie 写下的本地文件（见上表），页面只读快照，不联网、不含令牌。

## 工具（前缀 `allkit_`）

```
allkit_pool    --action list|import|export   账号池（默认 MiniMax Code，导入默认 dry-run）
allkit_growth  --action status|task|school|travel|streak|daily
allkit_models                                模型目录/套餐（只读）
allkit_usage   --period 1d|7d|30d [--detail N]
```

## 安装

从 Magpie 插件市场（Plugins → Discover → Unofficial 里的 **Allkit**）一键安装，或在命令行装：

```bash
magpie plugin add chenxiban/allkit      # 从 GitHub 仓库装（仓库根即插件）
magpie plugin add magpie-allkit         # 已发布到 npm 后按包名装
magpie plugin add npm:magpie-allkit     # 显式按 npm 包名装
```

本地开发时直接从仓库目录装：

```bash
magpie plugin add .
```

## 目录

```
index.mjs          插件入口：工具 + 加载时刷新快照（含写盘节流，避免本地插件热重载死循环）
lib/               账号池、签到、用量、MiniMax 与通用 provider 适配（minimax*.mjs / extra-providers.mjs / provider-checkin.mjs：Trae、Qoder 手动签到 / provider-keepalive.mjs：自动保活，含 WPS 灵犀）、页面快照
page/              index.html / app.js / providers.js（provider tab）/ style.css / mm.css / icon.svg
tools/             命令行：导入、巡检、重生成快照
```

## 许可

MIT © 2026 sunnychen。基于 [wbkit](https://github.com/zseeu1/wbkit)（Copyright © 2026 zseeu1，MIT）改名与扩展；上游及第三方 MIT 署名见 [`NOTICE`](./NOTICE)。
