# magpie-workbuddy-warmup

给 **WorkBuddy 免费模型 token 窗口** 用的 magpie 插件：每天到了你选的时间（这台电脑的本地时间），给勾选的账号各发一条最小请求（`hi`，`max_tokens: 16`），把免费窗口开起来。

WorkBuddy 的免费窗口（deepseek-v4.1-flash 约 50M / 24 小时，kimi-k3.2-flash 约 25M / 5 小时）是**从上一条被应答的请求开始计时**的：窗口结束后到下一条请求来之前，这张额度卡片会直接消失；下一条请求才决定新窗口从什么时候开始。这个插件就是替你在固定时间发出那「下一条请求」。

> 纯 JS（ESM），不需要构建，直接跑在 magpie 自带的 Bun 里。界面中/英文跟随 magpie。

## 安装

```bash
magpie plugin add github:howe8943-afk/magpie-workbuddy-warmup
# 本地目录：
magpie plugin add ./magpie-workbuddy-warmup
```

也可以在 magpie 的 **Plugins → Discover** 里搜 `WorkBuddy Warmup`（仓库打了 `magpie-plugin` topic，会出现在 Unofficial 下）。

装好后侧边栏 **Plugins → WorkBuddy Warmup** 打开页面。服务由 magpie 插件宿主在启动时拉起（`magpie.page.service`），不需要一直开着页面。

## 用法

页面上三件事，改完自动保存：

1. **预热时间**：选一个时间点「添加时间」，可以加多个（例如 `08:00`）。按本机时间算，改系统时区/夏令时也跟着走。
2. **模型**：勾要预热的模型（`deepseek-v4.1-flash` / `kimi-k3.2-flash`）。
3. **账号**：列表里打勾，带「全选」「全不选」。每个账号右侧还有一个「立即」按钮，只给这一个账号马上发。

每个账号每行显示当前窗口状态（`空闲` / `窗口进行中 · 20:47 结束 · 已用 67%` / `已用尽 · 21:52 重置`）和计划（`下次 08:00` / `将在 08:00:05 预热` / `已预热 08:00`）。

- **自动预热**勾选框：取消后暂停（保留勾选的账号和时间），再勾上恢复。
- **立即预热**按钮：马上给勾选的账号各发一条（窗口正在计时的账号只发、不改计划）。发送在后台跑，按钮上会显示进度 `发送中 2/6…`，页面不用等。
- 账号从没用过这个免费窗口时，网关没有它的额度卡片——页面就显示「空闲」，到点照常会发。

## 到点时会发生什么

| 情况 | 行为 |
|---|---|
| 到点，窗口空闲（没有卡片 / 已结束） | 立刻发一条 `hi`（误差几百毫秒） |
| 到点，窗口还在计时 | 不抢发，等它结束后再发：估算卡片 `(est.)` 结束后 5 秒，被 429 拒绝的卡片（厂商给的精确重置点）结束后 3 秒 |
| 发出去被 429 拒绝 | 15 秒后刷新卡片再看；出现被拒卡片就按厂商重置点 + 3 秒等，然后重发 |
| 发送失败（网络 / 5xx） | 60 秒后重试，最多 4 次，之后这个时间点记为失败 |
| 同一个时间点 | 只发一次（成功或失败后都不再重发） |
| 刚勾选账号（第一次） | 只记下当前时间点，**不补发**，等下一个时间点；想马上发就点「立即预热」或账号行上的「立即」 |
| 改了预热时间 | 重新对齐到当前时间点，**不补发**，等下一个时间点 |
| magpie 关着，错过了时间点 | 重开后补发一次；但如果下一个时间点 10 分钟内就到，就不补，等下一个 |

到点时插件会先让 magpie 刷新相关账号的额度卡片，再决定是现在发还是等窗口结束。定时器会按「下一个时间点 / 下一次发送时间」精确醒来，不是 30 秒一轮地碰运气。

## 设置

| 项 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 自动预热总开关 |
| `times` | `["08:00"]` | 每日预热时间点（本机时间，`HH:MM`，可多个） |
| `models` | `["deepseek-v4.1-flash"]` | 勾选的模型 |
| `accounts` | `[]` | 勾选的账号（额度卡片里的账号名） |
| `resetGraceSeconds` | 5 | 估算卡片 `(est.)` 结束后多等多久再发 |
| `refusedGraceSeconds` | 3 | 被拒卡片（厂商精确重置点）结束后多等多久 |
| `maxTries` | 4 | 一个时间点最多尝试发几次 |
| `retrySeconds` | 60 | 发送失败后多久重试 |

## 数据位置

- `~/.config/magpie/workbuddy-warmup/state.json`：设置、每个账号+模型的进度、最近 100 条发送记录
- `~/.config/magpie/workbuddy-warmup/token`：本地服务 API 的 token（随机生成，0600）
- 可用环境变量 `WORKBUDDY_WARMUP_DIR` 覆盖目录；`MAGPIE_ADDR` 覆盖网关地址（默认 `http://127.0.0.1:3425`）

插件只调用本机 magpie 网关（读 `/v1/magpie/quotas`、刷新 `/v1/magpie/quotas/refresh`、发 `/v1/chat/completions`），**不读取账号 token / 凭据**，`permissions` 为空。本地服务只监听 `127.0.0.1`，API 要求 token 并校验 Host / Origin。

## 风险与限制（请先读）

- **预热是真实请求**，会记入窗口用量（`hi` 约几十 token，可忽略）。AI 版 `workbuddy-ai` 倍率 x0.00 不扣积分；CN 版 `workbuddy` 的 deepseek 是扣积分的（x0.11），插件只处理 `workbuddy-ai`。
- **账号风控**：定时自动请求有可能被 WorkBuddy 判定为异常用量（magpie 里就有「账号存在异常行为」检测）。请自担风险，不要多账号高频刷。
- **magpie 没运行时不执行**：服务跑在 magpie 插件宿主里；magpie 关闭期间不发，重开后按上表补发。
- **估算窗口每天会晚几秒**：`(est.)` 卡片的 `resetsAt` 是本地账本估算的，插件等它结束后 5 秒才开下一个窗口，所以每天会比前一天晚约 5 秒（长期跑会慢慢后移）。想重新对齐：在页面上把时间删掉再加一次（或改一下时间），插件就会跳过当前窗口、等下一个时间点准时发。
- **kimi 不一定在模型列表里**：勾选 `kimi-k3.2-flash` 后以发送记录为准；失败会显示错误并按 `retrySeconds` 重试，可以取消勾选。
- 窗口名按 `<model> tokens (est.)` / `<model> tokens` 匹配（`deepseek-v4.1-flash-sg` 映射到 `deepseek-v4.1-flash` 的窗口）。WorkBuddy 改了卡片名的话需要改 `src/rules.mjs` 的 `windowBaseOf`。
- **页面刷新**：页面每 10 秒向本地服务取一次状态，不按 `document.hidden` 停（magpie 窗口藏起来再显示后，隐藏页面的可见性状态有可能回不到 visible，按它停就再也不刷新了）；回到页面或窗口重新获得焦点时立刻再取一次。状态行的「上次检查」是调度器最近一次 tick 的时间。
- **安装到占位版本**：npm 新包发布后有几分钟是暂存发布，`latest` 会短暂指向没有入口文件的占位版本 `0.0.0-stage`，这时安装会报 “isn't an OpenCode or magpie plugin … no main or exports … no index file”。等 `npm view magpie-workbuddy-warmup version` 显示正式版本号后再装即可。

## English

A magpie page plugin that keeps WorkBuddy's free-model token windows open: every day at the local times you pick, it sends one tiny request (`hi`, `max_tokens: 16`) to each selected `workbuddy-ai` account for the selected models (deepseek-v4.1-flash ~50M / 24h, kimi-k3.2-flash ~25M / 5h), so the next free window starts right away.

- Install: `magpie plugin add github:howe8943-afk/magpie-workbuddy-warmup`
- Page: **Plugins → WorkBuddy Warmup**. Add one or more times (your computer's local time), tick the models, tick the accounts (Select all / Clear), and it saves automatically. There is also an **Auto warmup** pause checkbox, a **Warm now** button, and a per-account **Warm** button.
- At a chosen time: if the window is idle, it sends immediately; if a window is still running, it waits for the window to end (estimated card +5 s, 429-refused card +3 s) and then sends. A 429 is retried after the vendor's reset point +3 s; other failures retry after 60 s up to 4 times. Each time slot sends at most once. A freshly ticked account or a changed time schedule does **not** send right away — it waits for the next time slot.
- It only talks to the local magpie gateway (`/v1/magpie/quotas`, `/v1/magpie/quotas/refresh`, `/v1/chat/completions`), reads no account tokens or credentials, and declares `permissions: []`.
- Risks: each warmup is a real request (a few dozen tokens; `workbuddy-ai` is billed at x0.00, no credits). Automated requests may be flagged by WorkBuddy as unusual usage — use at your own risk. Nothing runs while magpie is closed. The estimated window drifts a few seconds later each day; re-add the time to re-align.

## 开发

```bash
bun test          # 56 个测试：规则 + 状态迁移 + 假网关集成 + 页面静态检查（tests/*.test.mjs）
```

带路页 `page/index.html` 里必须保留 `<script src="_magpie/bridge.js"></script>`（在 `boot.js` 之前）：magpie 的插件页面要在 10 秒内通过它向 magpie 说 hello，不然 magpie 会显示「此页面已停止工作 / 页面没有响应」把这一页换掉；`boot.js` 也靠它拿主题、界面语言和端口。

状态页 `ui/` 跑在 magpie 的沙箱 iframe 里（`sandbox="allow-scripts"`）：没有表单提交（没有 `allow-forms`）、没有 `localStorage`、没有 `alert`/`confirm`。按钮一律用 `type="button"` 加 click 处理，不要用 `<form>` 和 `type="submit"`，否则在 magpie 里点了没反应。

文件结构：

```
index.mjs            宿主入口：只导出 default { id, server }，起本地服务 + 调度器
src/rules.mjs        纯规则：卡片匹配、每日时间点（本机时间）、到期/结果判定（无 IO）
src/scheduler.mjs    调度器：定时 tick（按到期时间精确醒来）、刷新卡片、发送、状态快照、改设置、立即预热
src/gateway.mjs      网关调用：读额度、刷新卡片、发 hi
src/store.mjs        state.json 原子读写、token
src/server.mjs       本地 HTTP 服务：页面 + JSON API（token / Host / Origin 校验）
page/                带路页（加载 magpie 的桥说 hello，再整页跳转到本地服务；magpie web 时走 magpie.service）
ui/                  状态页面（原生 DOM，无依赖，中/英文跟随 magpie）
```

## License

MIT
