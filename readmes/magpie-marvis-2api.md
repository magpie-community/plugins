# 腾讯 Marvis · magpie 供应商插件

> **维护状态：正常维护。** 上游若改协议，本仓库会跟着修；问题请提 issue。

> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，
> 与腾讯无关。边界见下方「已知边界」。

> 本仓库基于 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis) 0.2.57（MIT）修复：
> 上游 2026-11-17 起要求 uskey 现签，原实现的随机字节一律 403。改了什么见
> [CHANGELOG](./CHANGELOG.md) 的 0.2.59 一节。

把**腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) /
OpenCode —— 不用 API key，用你的 **QQ 或微信** 登录。



## 下载统计

<img src="https://raw.githubusercontent.com/try2223/magpie-marvis-2api/stats/stats/chart.png" alt="每日累计下载" width="760">

[![总下载](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ftry2223%2Fmagpie-marvis-2api%2Fstats%2Fstats%2Fsummary.json&query=total&label=%E4%B8%8B%E8%BD%BD&suffix=%20%E6%AC%A1&color=blue)](https://github.com/try2223/magpie-marvis-2api/blob/stats/stats/README.md)
[![安装包](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ftry2223%2Fmagpie-marvis-2api%2Fstats%2Fstats%2Fsummary.json&query=packages&label=%E5%AE%89%E8%A3%85%E5%8C%85&color=success)](https://github.com/try2223/magpie-marvis-2api/blob/stats/stats/README.md)
[![Star](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ftry2223%2Fmagpie-marvis-2api%2Fstats%2Fstats%2Fsummary.json&query=stars&label=Star&color=yellow)](https://github.com/try2223/magpie-marvis-2api/stargazers)

明细与每日增量见 [`stats` 分支](./../../tree/stats/stats)。图表**每小时**由
[stats 工作流](./.github/workflows/stats.yml) 重新生成到 `stats` 分支（**主分支不再每天提交**，不会给你弹插件更新）。

## 文档地图

**给使用者**

- [DEPLOY-WITH-AI.md](./DEPLOY-WITH-AI.md) — 把 zip 丢给 AI 就能装好（推荐）
- [docs/install.md](./docs/install.md) — 手动安装的完整步骤
- [CHANGELOG.md](./CHANGELOG.md) — 每个版本改了什么

**给二次开发 / 维护者**

- [AGENTS.md](./AGENTS.md) — 从哪份文档开始读（按你当前在做什么分岔）
- [HOOKS.md](./HOOKS.md) — magpie 插件的钩子契约（改代码前必读）
- [GUIDE.md](./GUIDE.md) — 从零写一个 magpie 插件的顺序
- [CHECKLIST.md](./CHECKLIST.md) — 交付前 / 发版前两张表
- [docs/uskey-service.md](./docs/uskey-service.md) — 出票协议与参考实现（可选；插件已内置现签，3439 服务也提供 /uskey）
- [THIRD-PARTY.md](./THIRD-PARTY.md) — 第三方代码声明

**只是想用的话，读完 DEPLOY-WITH-AI.md 就够了**，其它是给改代码的人看的。

💬 讨论 / 反馈：[Telegram 群组 t.me/marvis2api](https://t.me/marvis2api)

## 快速开始

前提：**magpie 已经装好**。四步，完整版见 [docs/install.md](./docs/install.md)。

```bash
# ① 装插件（zip 解开的目录最稳；npm 未发布时用 github:）
unzip magpie-marvis-2api-0.5.0.zip -d ~/magpie-marvis-2api-0.5.0
magpie plugin add ~/magpie-marvis-2api-0.5.0

# ② 出票：**不需要任何配置**
#    插件内建纯 JS 实现，装完就能用。
#    QIMEI36：面板「Marvis」页面填官方那枚（固定，最快）或留空 → 每个请求现申请一枚（约 50–200ms）。

# ③ 登录（服务器用「粘贴回调地址」那条）
magpie plugin login marvis

# ④ 验证
magpie accounts          # ● marvis 账号1  令牌用量 24% …

# ⑤ ⚠ 必做：单账号每分钟请求数 = 20
#    magpie 面板 → 供应商 → marvis → 编辑 → 高级（Concurrency）→ Requests per minute → 20
#    见下文「⚠ 一定要设：单账号每分钟请求数（maxRPM）」
```

> ⚠ **别用 `.tgz` 装**：`magpie plugin add xxx.tgz` 会报
> `exports no OpenCode plugin function`（它把压缩包当 JS 模块读了）。

> ⚠ **429 风控和 maxRPM 的来龙去脉**：见下面「⚠ 一定要设：单账号每分钟请求数（maxRPM）」一节。

## 它能给你什么

| | |
|---|---|
| **模型** | DeepSeek V4.1 Flash（主路由 + 防降级路由 + official，都能识图）、Hy4 / Hy4 flash、Hy3 preview、HY-Vision 2.0 instruct、5 个 auto 路由、混元 / 其它 —— **共 17 个可用模型槽位（含 1 个文生图模型）**（另 6 个槽位免费号无权限、上游 4130001，0.4.0 起本地关闭不列出：claude-sonnet-4-6 / claude-opus-4-6 / claude-opus-4-6-thinking / gpt-5.4 / glm-5v-turbo-thinking / memory-compress；完整表见下方「模型命名」） |
| **额度** | 一个号每天 1000 万**计费** token（缓存免费 + 输入输出五折，实际能跑 2000 万～5000 万+） |
| **流式** | ✅ SSE 逐 token |
| **思考** | ✅ `reasoning_content` 可见 |
| **工具调用** | ✅ 完整 function calling |
| **文生图** | ✅ `marvis-image`（A2A vedas.image，约 67s / 1024²，见下方「文生图」）|
| **系统提示词** | ✅ 完全可替换（`messages[0]`） |

> 如果 magpie 有全局「视觉模型」设置，建议指向 `marvis/HY-Vision-2.0-instruct`；
> DeepSeek 主路由也能识图，但 HY-Vision 更专注图片理解。

## 面板里的「Marvis」页面（侧栏）

插件自带一个 magpie 页面（`magpie.page`，本地服务 127.0.0.1:3439），在面板左侧 **「Marvis」**：

| 模块 | 内容 |
|---|---|
| **账号与余量** | 每个账号一张卡片：启停按钮、登录类型、令牌到期提示、额度进度条、今日请求统计（成功 / 风控 / 其它失败）、4100404 冷却倒计时；汇总「账号数 · 总额度 · 总可用」 |
| **额度怎么算** | 进度条用**本地实时统计**的今日计费 token（`round((in+out)/2)`，缓存命中不计）；`total` 与校准值每 **60 秒**从上游钱包校正一次；页面可见时每 **1 秒**刷新，切走即停 |
| **登录 / 添加账号** | 说明 + 「从本机 Marvis 客户端导入登录态」按钮（**仅 Windows**，客户端 1.60.38+ 需管理员运行 magpie）；Linux/服务器上自动隐藏，提示用供应商页的「粘贴回调地址」登录 |
| **全局 QIMEI36** | 输入框 + 保存/清空 + 「从本机 Marvis 客户端读取」（仅 Windows）；下面「当前生效」逐账号列出各自用的 QIMEI36（单独 / 跟随全局 / 每请求新申请） |
| **账号级 QIMEI36** | 账号卡片「设置 QIMEI36」→ 二级弹窗：给该账号单独设一枚（含从本机读取），清空 = 跟随全局；优先级 账号 > 全局 |
| **一键读 QIMEI36** | Windows 上扫描本机官方客户端（AppData / 注册表安装目录 / 各盘常见目录）读它用的 qimei36（只读客户端数据，不读内存） |
| **启用/停用账号** | 卡片右上角按钮（走 magpie `/api/login/on|off`，需环境变量 `MAGPIE_WEB_KEY`，即 magpie 启动链接里的 `k=`） |

页面 API（调试用）：`GET /api/qimei`、`POST /api/qimei`（`{qimei36, openid?}`）、`POST /api/qimei/from-official`、
`GET /api/accounts`、`POST /api/account/toggle`、`POST /api/import-desktop`。

## 计费 / 额度

Marvis 免费账号 **一个号每天 1000 万计费 token**（`total_tokens`）。

**计费公式**：

```
计费 token = 缓存读取（cache_read）× 0
           + （输入 + 输出）× 0.5
```

- **缓存命中完全免费** —— `prompt_tokens_details.cached_tokens` 那部分 × 0，一个 token 都不扣
- **输入、输出都打五折** —— 实际跑 2 个 token，才扣 1 个计费 token
- 「输入」指**未命中缓存**的输入；命中缓存的部分已经乘 0，不会重复算

⚠ **1000 万是「计费 token」，不是「你能用的 token」** —— 实际可用量远不止这个数。
一次 10,000 token 的对话，按缓存命中算下来只扣 2,000：

| 一次对话 | 实际 token | 计费 token |
|---|---:|---:|
| 缓存命中 | 6,000 | 0 |
| 新输入 | 2,000 | 1,000 |
| 输出 | 2,000 | 1,000 |
| **合计** | **10,000** | **2,000** |

**实际 : 计费 = 5 : 1** —— 1000 万计费额度 **≈ 5000 万实际 token**；
缓存命中越多，实际能跑得越多（全无缓存也还有 2 : 1，即 2000 万）。

卡片上的数字来自 `POST /v3/marvis_get_wallet`，四个字段：

| 字段 | 含义 | 典型值 |
|---|---|---|
| `total_tokens` | 总额度（**计费** token） | `10,000,000` |
| `used_tokens` | 已用（**计费** token） | `6,432,691` |
| `avail_tokens` | 可用（上游直接给；拿不到时按 `total - used` 兜底） | `3,567,309` |
| `frozen_tokens` | 冻结中（并发请求预扣，结算后释放） | `0` |

⚠ **卡片刻度条上的百分比看的是 `used_tokens / total_tokens`**（magpie 的 `usage.used`
语义就是「用了多少」），所以数字越大表示**用得越多**。想核对真实剩余，看卡片文本里的
`X 可用 / 共 Y` 更准。

额度耗尽后上游回 **HTTP 402 + 业务码 3000001「用户名下token不足」** —— 不是封号。

**magpie 自己会换号**：它按 `usage` 钩子报的 `used / total` 选账号，某个账号额度用完
就直接跳过，用同一个 provider 里的下一个。插件不需要做任何事。

> 前提是额度数据已经读到。`quotas.json` 里还没有该账号记录时（刚加号、刚重启），
> magpie 可能仍会选中已耗尽的账号并回 402；等 usage 刷新后自动恢复。
> 额度**按号算、不共享**。

## 装

```bash
magpie plugin add magpie-marvis-2api                       # npm（推荐，一条命令）
magpie plugin add github:try2223/magpie-marvis-2api        # 直接从 GitHub
magpie plugin add ./magpie-marvis-2api-0.5.0             # 下载 Release 里的 zip 解开后指向这个目录
```

装完登录。命令行：

```bash
magpie plugin login marvis
```

或图形界面：magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**。三种登录方式：

- **QQ 登录** / **微信登录**：自动打开一个隔离浏览器窗口，授权完窗口自己关掉，不用复制任何东西
- **从本机 Marvis 导入**：装了 Marvis 客户端并且登录过的话，一条命令读出来
  - ⚠ 客户端 1.60.38 起由 `LocalSystem` 服务 `MarvisSvr` 拉起，需要**以管理员身份**运行 `magpie plugin login marvis` 才能读进程内存
- **QQ / 微信登录（粘贴回调地址）**：magpie 跑在**没有浏览器、没有显示**的地方（NAS 容器、Linux 服务器、
  Docker/WSL）时用这条——授权页在你自己的浏览器里打开，登录完把地址栏那条
  `…marvis_oauth?login_type=…&code=…&state=…` 整条粘贴回 magpie 的输入框即可
  - 若宿主只把从回调里抽出的**裸 code** 传回来（`state` 被剥掉，例如 agent2api 3.7.4），
    插件会用这次 `authorize()` 暂存的 `state`/`guid` 兜底（30 分钟内有效、用一次即作废），一样能登

## 设备指纹（上游要求每次现签，插件自动完成）

请求头 `Ual-Access-MarvisExt` 里要带 **uskey**（设备指纹）和 **qimei36** 两个值。

**上游从 2026-11-17 16:42 起校验它们必须按「本次请求」的上下文现算**
（bus_info：`marvisAgentTag` / `marvisConversationID` / `marvisResponseID` /
`marvisScene` / `model` / `nonce` / `originOpenID`）。随机字节、或与请求对不上的值，
一律返回 `403 {"code":4100404}`。

所以插件**自己算**：内建一份纯 JS 实现，`uskey` 和 `qimei36` 都在这台机器上现算，
不依赖任何外部服务、不需要 Python、不需要 curl、也不需要客户端的 DLL。

```
每次请求     uskey 按本次 bus_info 本地现签（< 1ms）
qimei36      面板填了（账号单独 / 全局默认）→ 直接用这一枚（不再发 qimei 请求）
             没填（默认）→ 每次请求现向 qimei 服务申请一枚（约 50–200ms）
```

**出票全在插件里自己做（0.4.10 起）**：`generateQimei`（申请 qimei36，纯 JS）+ `mintUskey`（现签 504 票，纯 JS）。
不再需要单独的出票桥（旧的 4617 Python 桥可以停掉）；

页面服务（3439）也带了兼容端点的 `/uskey`（与旧桥同样的请求/返回形状，内部走同一套 JS 现申请）：
```
POST http://127.0.0.1:3439/uskey  {"bus_info": "…", "guid": "…"}  →  {"ok":true,"uskey":"…","qimei36":"…"}
GET  http://127.0.0.1:3439/health →  {"ok":true,"backend":"node"}
```
如果显式配了 `MARVIS_USKEY_URL`，它只作为「本地生成失败时的兜底」。

参考实现（Python）在 `examples/uskey-service/`，只是给你对照用的，**不必部署**。

## 设备指纹（qimei36）—— 面板里填（全局 / 按账号），或留空每请求新申请

**在哪填**：magpie 面板侧栏 → **「Marvis」**（本插件自带的页面：账号与余量、登录入口、QIMEI36）→ 大输入框里粘贴
36 位 QIMEI36 → 「保存」（= 全局默认）。想给某个账号单独设一枚：点那个账号卡片上的「设置 QIMEI36」。
保存后不用重启，下一个请求就生效。

> magpie 装在 **Linux / 服务器**上时：页面里「从本机 Marvis 客户端读取」「从本机 Marvis 客户端导入登录态」两个按钮只在 Windows 上显示；
> 服务器用户：QIMEI36 在自己 Windows 电脑上跑下面的脚本取、粘到页面输入框；登录用供应商页「添加账号」里的
> 「QQ / 微信 登录（粘贴回调地址）」。

**规则**（`fingerprint.fixedQimei36()` / `pairOf()`）：

| 情况 | 用哪枚 qimei36 |
|---|---|
| 输入框里填了 | 每个请求都用这一枚（uskey 仍按每次请求的 bus_info 现签）|
| 输入框留空（没填）| 每个请求现申请一枚新的（备用方案，0.4.4 起）|
| 账号卡片里「设置 QIMEI36」填了 | 该账号单独用这一枚（优先于全局）|
| 插件选项「每请求新 QIMEI36（备用）」打开 | **强制**每请求新申请（忽略所有固定值）|

**这枚 QIMEI36 从哪来**（要填的是官方客户端那枚）：

实测（2026-12-23）：**官方客户端带出来的 qimei36 可以长期复用**（换账号、换出口连打 10+ 次全 200）；
我们自己新申请、复用的 qimei 只能发 1~3 次就会被上游 4100404（见下面「备用方案」）。

1. 在一台装了官方 Marvis 客户端并登录过的 **Windows 电脑**上，跑脚本 `get-official-qimei.ps1`。
   magpie 装在服务器 / Linux 上的人，在**自己的 Windows 电脑**上执行（脚本不依赖 magpie，也不依赖仓库）：

   ```powershell
   # 从 GitHub 下载脚本（raw；国内可换 https://cdn.jsdelivr.net/gh/try2223/magpie-marvis-2api@main/scripts/get-official-qimei.ps1）
   irm https://raw.githubusercontent.com/try2223/magpie-marvis-2api/main/scripts/get-official-qimei.ps1 -OutFile "$env:TEMP\get-official-qimei.ps1"
   powershell -ExecutionPolicy Bypass -File "$env:TEMP\get-official-qimei.ps1"
   ```
   也可以从 GitHub **Release 页面**下载附件 `get-official-qimei.ps1`，或解压 Release 的 zip 用里面的 `scripts\get-official-qimei.ps1`。
   脚本会自动找客户端位置（`%APPDATA%\Tencent\Marvis`、卸载注册表里的安装目录、各盘常见安装目录，装 D 盘也能找到），
   打印 36 位 hex，例如 `0123456789abcdef0123456789abcdef0123`。
2. 手动也行：打开 `%APPDATA%\Tencent\Marvis\db\`，在 `bc_0WIN06Y06DKV1IUQ_0e.db` 或它的 `-wal`
   里搜 `"q36":"…"`（或 `%APPDATA%\Tencent\Marvis\electron_data\Network\Cookies` 里搜 `qimei36=`）。
   文件被客户端占用时要用「共享读」打开（脚本已经这么做了）。
3. 把值贴到 **「Marvis」** 页面的输入框 → 保存。

说明与注意：
- 这枚 qimei 是**跟那台机器（硬件画像）绑定的**：每台机器取自己那枚，别在大量机器上复制同一枚。
- 一机多号共用同一枚实测也能过，但仍建议一机一枚。
- 它一旦被上游风控（同样是 4100404），就重新用脚本取一枚（或换台机器取）。
- 这个页面写的是 `<magpie 配置目录>/marvis-qimei36.json`（0600）。

### 备用方案：每个请求申请一枚新 qimei36（**不推荐**）

> ⚠ **不推荐**。留空输入框、或打开插件开关「每请求新 QIMEI36（备用）」，每个请求都会申请一枚新设备指纹。
> 这种做法**可能会**触发上游风控（4100404），反复触发有被判定为异常行为、进而**账号被封禁**的风险。
> **未进行实测，请自行判断。**
> 推荐用官方客户端那一枚（或用 `scripts/get-official-qimei.ps1` 从本机读出来），按账号保存。
> 自行选择该模式产生的任何后果（含账号被风控 / 封禁）由使用者自行承担，**与本插件作者无关**。
>
> 💬 欢迎加入讨论：[Telegram 群组 t.me/marvis2api](https://t.me/marvis2api)

每次请求 → 随机 MAC → 向 qimei 服务申请 qimei36 → 按本次 bus_info 现签 uskey；
`qimei36` 与 uskey 必须同源（同一台设备），否则上游判 403。
（出票桥 `POST /uskey` 加 `{"fresh": true}` 就是现生成一台新设备，不落盘、不复用。）

- 上游 2026-12-23 新规「qimei 刚申请就要用上」：同一枚 qimei 复用 1~2 次后会 4100404
- 实测每请求新 qimei 连打 5 次全 200；同一枚新 qimei 打 2~3 次就被拦
- 好处：不依赖官方客户端；代价：每请求申请一次（太频繁可能被 qimei 服务限流）
- 想强制走这条：插件选项里打开「每请求新 QIMEI36（备用）」（`qimei_fresh`），
  位置：magpie 面板 → 供应商 → marvis → 卡片里的插件选项（Off/On），点一下立刻生效。

**uskey 的长度**：只有 **504 字符**（v1，MiraiHub 那套：head8 + 0x5a + TLV 320）。
0.3.23 曾把默认切到官方客户端的 524 字符（v2），0.4.3 切回 504，**0.4.5 把 v2 代码整个删了**——
实测我们自己 mint 的 524 票**一律被上游 4100404**（官方抓包那枚能过，但它的
dev18 / head4 / tail8 不是随机字节、服务端有校验，算法没还原）；同一台设备换回 v1 就 200。

## 一个 uskey 只能用两次

上游对 uskey 有配额：**同一个 uskey 第 3 次请求起 403**（等 75 秒仍 403，是配额不是频率）。
所以插件**每次请求都现签一个**，且 nonce 与 bus_info 一起重算。

## 多账号

```bash
magpie accounts add marvis        # 再登一个号
magpie accounts                   # ● 在岗  ○ 待命（前面的用完自动接管）
```

**没有 CLI 开关某个账号**：启用/禁用改 `~/.config/magpie/logins.json` 里那条记录的
`"on": true|false`，改完重启 magpie。

额度是**按号**算的（每号每天 1000 万计费 token），换号不共享。

## ⚠ 一定要设：单账号每分钟请求数（maxRPM）

**上游 Marvis 对「同一个账号短时间请求量突增」有风控**：实测约 **20 次/分钟** 就会吃到
`403 4100404`（插件把它映射成 `429 risk_blocked`，magpie 会换下一个账号；但被风控的那台设备
可能要被封很久：我们见过一台设备被封十几个小时还没解）。

**装完插件马上设：** magpie 面板 → **供应商** → **marvis** → **编辑** → 高级（Concurrency）
→ **Requests per minute → 20** → 保存。

- 这是 magpie 的 provider 级 **`maxRPM`**：每个账号（key）在滚动 60 秒窗口内最多发多少请求，多了排队等。
- **不能靠插件预设**：magpie 的插件契约（`internal/plugin/host.js` 的 `declared()`）只认
  `maxConcurrency` / `maxAccounts`，**没有 `maxRPM`** —— 已提
  [yetone/magpie#11105](https://github.com/yetone/magpie/issues/11105)。等它支持后插件才能带默认值。
- 也可以直接改配置文件（停 magpie 后）：`~/.config/magpie/providers.json` 的 marvis 条目加 `"maxRPM": 20`，
  再起 magpie。
- 别设太大（>30 基本没用，突发还是会中），也别设太小（<10 会让正常对话经常排队）。**20 左右**。
- **不是每个账号都设**：`maxRPM` 是 provider 级字段，对 marvis 的所有账号生效；
  其它 provider 不用跟着设。

**429 是什么**

插件返回给 magpie 的 429 分两种（都表示「这个账号这次不行」→ magpie 换号）：

| error.code | 上游 | 意思 |
|---|---|---|
| `risk_blocked` | 403 + `4100404`「请求被风控拦截」 | 设备指纹 / 出口 IP / 请求量 触发的风控；**调低每分钟请求数**、换出口、或等 |
| `quota_exhausted` | 402 / `3000001` | 该账号当天令牌额度用完 |

**设备级请求闸门（0.5.13，替代旧的分级冷却）**：同一设备（guid）最多 2 个请求在飞、
10 秒内最多发起 5 次，超出的排队（最多等 10 秒）；等不到才返回 `429 request_busy`（`Retry-After: 3`）。
撞到 `4100404` 不再做本地冷却——直接 `429 risk_blocked`（`Retry-After: 3`），交给宿主换号/稍后重试。
（`MARVIS_REQ_MAX_CONCURRENT` / `MARVIS_REQ_WINDOW_MS` / `MARVIS_REQ_MAX_STARTS` / `MARVIS_REQ_WAIT_MS` 可调。）

**手动换设备（0.4.8 起）**：被 `4100404` **不再自动换设备**，只记上面的本地冷却。
用量卡片上的「更换 QIMEI36」按钮已撤（0.4.8）；要换设备：去面板的 **「Marvis」** 页面
（全局输入框，或账号卡片 →「设置 QIMEI36」单独换该账号的），或清空 → 每请求新申请。
换完设备下一发就生效（旧的冷却机制 0.5.13 起已移除）。

## 并发（concurrency）

插件在 `package.json` 里声明了 `magpie.maxConcurrency: 2` —— **每个账号**最多 2 个并发请求
（不是整个插件 2 个）。3 个账号就是 6 个并发。

**⚠ magpie 0.1.6650 起才按账号分配并发**（2026-12-18 实测）：

| magpie 版本 | 12 个并发同时发出时 |
|---|---|
| ≤ 0.1.6543 | 全部落在同一个账号上，不排队、不分给其它账号 |
| ≥ 0.1.6650 | 每个账号 2 个 → 3 个号 6 个立刻发；第 7 个开始排队（12 并发时后 6 个等约 4 秒） |

升级后实测（3 个账号 × 2）：

```
3 并发   → 立刻发出，不排队
6 并发   → 3 个账号各 2 个，立刻发出
8 并发   → 前 6 立刻，后 2 等位约 2 秒
12 并发  → 前 6 立刻，后 6 排队约 4 秒
```

**设置建议**

| 项 | 建议 | 说明 |
|---|---|---|
| 单账号并发 | **2（默认）** | 不要动 |
| 单账号上限 | **最多 3** | 直连上游测过 3/4/5/6/8 并发都 200，但 5 以上延迟从 3s 涨到 6s |
| 总并发 | 账号数 × 2（或 × 3） | 3 个号 = 6 或 9 |
| 需要更多并发 | **加账号** | 不要调高单账号并发来顶 |

单账号超过 3 的风险：**6004 频限**（按时间窗算请求量，并发越高越快打满，撞到就冷却）
和 **4100404 风控**（按设备指纹 + 出口 IP，同一设备/同一 IP 下多个号会被一起拦，换号没用，
要分散得换网络出口）。

**改法**（优先级 `auth.maxConcurrency` > `package.json` 的 `magpie.maxConcurrency`）：

```bash
# 改插件 package.json 的 magpie.maxConcurrency；或用 magpie 面板的账号配置
```

**会话**：同一会话请串行，并发请开不同会话——同会话并发会让上下文交错。

## 已知边界

- **非官方**：Marvis 随时可能改协议。改了就提 issue。
- **登录态 30 天**：`refresh` 会**成对轮换** token，旧的立刻失效。插件已经串行化了刷新
  （同账号同时只允许一次），但如果你在 Marvis 客户端里也登录同一个号，两边会互相打掉。
- **跨平台**：出票服务在 Linux 上可用纯 Python 实现（见上节，不需要 qemu）；「从本机 Marvis 导入」这条登录路仅在 Windows 可用。
- **一个 qimei36 只给一台机器用**：两台同时用会互相踩，表现是「刚还能用，突然所有请求 403」。
- **`/v1/chat/completions` 不需要 UAL 签名**：那是 `/v3/*` 业务接口的事。把签名头加到模型
  网关上会从 `403 风控` 变成 `401 登录态过期`。
- **模型槽位与实际模型不总是一一对应**（实测，2026-12-07 免费号）：
  - `deepseek-v4.1-flash-1017` / `hy4-flash` / `HY-Vision-2.0-instruct` 正常
    （`hy4-flash` 的槽位内部名叫 `hy3`，上游回的 model 就是 `hy4-flash`，这是真实情况）
  - `claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` / `gpt-5.4` /
    `glm-5v-turbo-thinking` / `memory-compress` 在免费号上回 `4130001 无效模型id`，
    **0.4.0 起本地关闭**（不进模型列表；残留路由本地 404，不出网）。把 id 从
    `src/context.mjs` 的 `UNAVAILABLE_MODEL_IDS` 删掉即可重新放出
- **响应体里的 `"model":"default"` 会被改写成请求的模型名**：上游只对「按默认路由答」的请求
  回这个占位符，宿主拿它和请求名一比会误报「被换了模型」。插件只替换这一种字面量，
  其他模型名一律原样透传（不掩盖真实信号）。

出票（uskey + qimei36）**插件已内置**（0.4.10 起纯 JS 现签，不需要部署任何服务）：
看上面的「设备指纹（QIMEI36）」一节；协议细节与可选的参考实现见
[docs/uskey-service.md](./docs/uskey-service.md)（`examples/uskey-service/` 仅作对照），
安装与登录步骤见 [docs/install.md](./docs/install.md)。

## 模型命名：入口名 vs 真实实例名

腾讯内部给同一个模型准备了几个名字，**只有一部分能当 `model` 传**。2026-12-07 实测：

| 对外显示名（你看到的） | 插件发给上游的 `model`（槽位） | 上游返回的真实模型（2026-12-21 更新） |
|---|---|---|
| `DeepSeek-V4.1flash-1017` | `deepseek-v4.1-flash-external` | `deepseek-v4.1-flash-external` |
| `Deepseek-V4.1flash-261017` | `deepseek-v4-pro-external` | `deepseek-v4.1-flash-external` |
| `deepseek-v4flash-260731` | `hy3-preview-agent` | `deepseek-v4-flash-volcengine` |
| `deepseek-v4-flash-volcengine` | 同名（2026-12-22 新增）| 同名（纯文本；给图会瞎猜/挂起）|
| `Hy4 flash` | `hy3-preview-agent-real` | `hy4-flash` |
| `HY-Vision-2.0-instruct` | `hunyuan-turbos-vision` | `HY-Vision-2.0-instruct` |
| `hunyuan-2.0-instruct-20251111` | 同名 | 响应体**没有** `model` 字段（可用，回 Hello） |
| `venus-vision-llm` | 同名 | `server:279790`（12-18 实测） |
| `main-auto` | 同名 | `default` |
| `file-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `computer-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `browser-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `app-auto` | 同名 | `deepseek-v4.1-flash-official`（12-18 实测；12-17 曾落到旧快照 deepseek-v4-flash-202605） |
| `claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` | 同名 | 4130001 无效模型id（免费号无权限）**0.4.0 起本地关闭** |
| `gpt-5.4` | 同名 | 4130001 **0.4.0 起本地关闭** |
| `glm-5v-turbo-thinking` / `memory-compress` | 同名 | 4130001 **0.4.0 起本地关闭** |
| `kimi-k2.5` | 同名 | 5104002（RPC 报错） |
| `deepseek-v4.1-flash-official` | 同名 | `deepseek-v4.1-flash-official`（官方通道，上游不回日期版本） |
| `hy4` | 同名 | `hy4`（12-21 实测；独立模型，不是 hy4-flash） |
| `marvis-image` | 同名（文生图，不走 /chat） | —（A2A vedas.image，见「文生图」） |

**复现方法**（2026-12-17 定稿）：用插件自己的 `llmHeaders()` 生成请求头，再交给 **curl** 发 —
关键不是 TLS 栈，而是 `scene: "agent_chat"` + `agentTag: "main"`（用 `preload_summary` /
`auto_discovery` 会稳定 403 `4100404`，且 `bus_info.model` 必须与 body 的 `model` 一字不差）：

```bash
cd <插件目录>
MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey \
  node scripts/probe-upstream-model.mjs <槽位> [更多槽位...]
```
（magpie 的配置目录不在 `~/.config/magpie` 时，在命令前加 `HOME=<magpie 用户的 home>`。）

**上游返回的 model 名会变**（12-17 → 12-18 就改过一轮）。`SERVED_BY_SLOT` 过期会让面板
把正常请求误判成 moved。同步一条命令：

```bash
node scripts/sync-served.mjs --write    # 探测全部槽位 → 写回 SERVED_BY_SLOT → 重启 magpie
```

`KNOWN_WIRE_MODELS` 从 `SERVED_BY_SLOT` 动态派生，不用另改。

**让服务器自己定时盯**（改了名字 → 写回 → 重启 magpie）。

下面 `<插件目录>`：zip 解开的目录，或 `magpie plugin add` 装到的目录；用 `magpie plugin add`
装的在 `~/.config/magpie/plugins/node_modules/magpie-marvis-2api`。

**Linux（systemd timer，每 6 小时 00/06/12/18:30）**

```bash
cd <插件目录>
# ① 不在 /opt/magpie-marvis-2api 的话，先改 service 里的路径
sed -i "s#/opt/magpie-marvis-2api#$(pwd)#" deploy/systemd/marvis-sync-served.service
# ② 装 unit
cp deploy/systemd/marvis-sync-served.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now marvis-sync-served.timer
systemctl list-timers marvis-sync-served.timer      # 看下次触发时间
<插件目录>/scripts/sync-served-cron.sh              # 也可以手动跑一次
```

- 日志 `/var/log/marvis-sync-served.log`
- 脚本会自己找 magpie 配置目录（`$HOME/.config/magpie` 等候选）；
  都不对就在 service 里加 `Environment=MAGPIE_CONFIG=/…/magpie`
- 日志写到别处：`Environment=MARVIS_SYNC_LOG=/path/to/log`

**Windows（任务计划程序，每天 06:30 / 18:30，管理员 PowerShell）**

```powershell
cd <插件目录>
powershell -ExecutionPolicy Bypass -File deploy\windows\install-task.ps1
#   可选参数： -Root <插件目录>   -Times "06:30","18:30"
Get-ScheduledTask -TaskName "MarvisSyncServed_*"    # 看已注册
Start-ScheduledTask -TaskName "MarvisSyncServed_0630"  # 立刻试一次
```

- 任务名 `MarvisSyncServed_0630` / `MarvisSyncServed_1830`
- 日志 `%TEMP%\marvis-sync-served.log`
- 有变化时脚本 `Restart-Service` 名字/显示名含 magpie 的 Windows 服务
- 配置目录默认 `%USERPROFILE%\.config\magpie`，也会试 `%APPDATA%\magpie`、`%LOCALAPPDATA%\magpie`；
  都不对就用环境变量 `MAGPIE_CONFIG` 指定
- 要卸载：`Unregister-ScheduledTask -TaskName "MarvisSyncServed_0630"`（和 `_1830`）

**不能当 `model` 传的**（400 `4130001 无效模型id`）：
`deepseek-v4-1-flash-261017`（连字符版只是展示名）、`deepseek-v4-flash-ga-260731`、
`claude-sonnet-4-6`、`claude-opus-4-6`。

**`hy4-flash` 就是 `hy3` 槽位的真实模型** —— 腾讯这个槽位叫 hy3，背后跑的是 hy4-flash。
旧名 `hy3` / `deepseek-v4-1-flash-261017` 仍可写，插件会归一，不会 400。

三条要点：

1. **带连字符的 `deepseek-v4-1-flash-261017` 只是展示名**，拿去当 `model` 会 400。
   可传的是**带点号的** `deepseek-v4.1-flash-external`。
2. **`main-auto` 是入口路由**，它只回 `"default"` —— 光看响应看不出实际跑的是什么。
   上游响应头 `marvis-actual-model` 会写这次真正落到的模型（0.3.17 起插件把它透出为响应头
   `x-marvis-actual-model`，落点跟请求槽位不一致时日志里也会打一行 `[marvis] 实际落点：… → …`）。
3. **`bus_info` 里的 `model` 必须和请求体的 `model` 一字不差**，否则 403 `4100404`。
   插件已经保证这一点；手工拼请求的人容易踩。

本插件 0.2.71 起把主槽位从 `main-auto` 换成 `deepseek-v4.1-flash-external`：
返回体天然就是真实模型名，不再需要改写 `"default"`，也不会再有 swapped 误报。
老配置里写 `marvis/main-auto` 的会自动归一到新槽位。

## 文生图（插件供图 / magpie 的「图像生成」）

`marvis-image` 是**图像生成模型**（不是对话模型）：走 Marvis 的 A2A `vedas.image` 接口，
不走 `/v1/chat/completions`。名字里的 `image` 是给 magpie 看的 —— 它按
`DrawsID` / `ImagesAPI` 关键词把插件模型收进「设置 → 图像生成」选择器（HOOKS 十一之三）。

**怎么用**

1. magpie → 设置 → 模型 → **图像生成** → 选 `marvis-image`（不选不会出现入口）
2. 调 OpenAI 兼容的 `/v1/images/generations`（或客户端里的画图按钮）：

```bash
curl -s http://127.0.0.1:3425/v1/images/generations \
  -H "Authorization: Bearer <magpie key>" -H "Content-Type: application/json" \
  -d '{"model":"marvis-image","prompt":"一只坐在窗台上的橘猫，水彩风","size":"1024x1024","n":1}'
```

返回标准 OpenAI images 形状：`{"created":…,"data":[{"b64_json":"…"}]}`。

**边界**

- 生成很慢：实测 512² 57s、1024² 57~78s、1280×720 66s、1024×1536 94s、2048² 91s（云端沙箱里跑）
- 超时：magpie 的「图像生成超时」默认 **5 分钟**（`settings.imageTimeout`，可设 1~60 分钟）；到点它会 abort 请求。
  插件自己的轮询上限是 15 分钟（`POLL_DEADLINE_MS`），所以你调大 magpie 超时它也会跟着等
- 尺寸：`size` 写 `宽x高`（`1280x720`、`1024x1536`、`2048x2048` 都实测按请求出图）—— 上游是按提示词文字里的「尺寸 WxH」出图；
  写 `auto` 或不写尺寸则由上游自己定（见过它回 1536x1024 / 1024x1536）
- `n` 最多 4（逐个排队生成，时间翻倍）
- 不支持 `images/edits`（返回 400）
- 在**对话**里选 `marvis-image` 会得到本地 404（提示去「图像生成」里选它）
- 依赖账号的 Marvis 权益；被风控（4100404）时返回 `429 risk_blocked`（**先看上面的 maxRPM 一节**）

## system 与 tools 的文本桥接（供应商卡片里的开关）

上游对部分账号「只要 `tools` 非空就 403 4100406」，对 system 则只认「以官方 Marvis 模板
（3,535 字）逐字开头」，其余一律 403。

| 开关 | 默认 | 打开后 |
| --- | --- | --- |
| ① 保留原 system / `keep_system` | **开** | 先试「原 system 原样 + 工具文本桥」；关掉则跳过一级直接从官方模板开始 |
| ② 官方 system 模板前缀 / `official_system_fallback` | **开**（当前上游必需） | system 以官方 Marvis 模板（前 3535 字）开头，后面接调用方原 system 原文。当前上游只认这种开头 |
| ③ 前级被拒时折成 user 消息 / `system_to_user` | **开**（自动兜底，最后一级） | 前面几级都失败后，把整段 `system`/`developer`（含 Anthropic 顶层 `system`、Responses `instructions`）折成**最前面一条独立 user 消息**再试一次 |
| 工具折成文本发送 / `tools_bridge` | **开** | 带工具的请求默认按文本桥接发送：去掉 `tools`，把工具定义（名字/说明/schema）与调用协议写进 **system 固定前缀**；上游仍用 `stream:true`，回复里的 exec 代码块在**流结束后统一校验通过**才还原成原生 `tool_calls`。关掉则工具原样随请求发出（上游会 403） |
| 允许调用前先说明一句 / `bridge_preamble` | **关** | 默认严格：整条回复只能是 exec 代码块，前面夹说明文字就不执行。打开后允许代码块前有一段说明文字（剥掉后仍按工具名精确匹配 + 参数 Schema 校验） |

- system 平时**原样发送**（上游已放开 system）；被拒才逐级降级（① → ② → ③）
- 每 30 分钟一次 1-token 探针确认当前放行级别，自动作为起步级别（`/api/tier` 与页面顶部卡片可见）
- 工具描述从结构化 schema 变成文本，选工具/填参数准确率可能略降
- 关掉 `tools_bridge`：工具原样发送，若上游仍拦则请求失败

### 工具调用的严格校验（fail-closed）

文本桥接的解析只认约定协议；不符合的一律当普通文本，**不产出 tool_call**：

- 整条回复必须是**一个或多个完整的 `exec` 代码块**，信封 `{"name","arguments"}` 齐全；混入正文、裸 JSON、`<tool_call>`、DSML、未闭合标签等都不执行（`bridge_preamble` 打开后仍不接受裸 JSON 等其它形态）
- 工具名必须与本轮工具表**精确一致**；`arguments` 要过该工具的 JSON Schema 校验（type / required / properties / enum / min/maxLength / pattern / minimum / maximum / items / additionalProperties / allOf·anyOf·oneOf 等）；同一对象里出现**重复 JSON 键**直接拒绝
- 遵守 `tool_choice`（`none` 不出调用 / 指定函数只许该函数 / `required` 必须至少调一次）和 `parallel_tool_calls=false`（多调用整批拒绝）
- 流式：`reasoning_content` 实时透传；正文与工具调用在**流完整结束**（有 `finish_reason` 且收到 `[DONE]`、无损坏帧）且整批校验通过后才提交；流中断 / 帧损坏 / `finish_reason≠stop` 都不交付任何 tool_call
- 校验失败**不再伪装成普通文本**：非流式返回 **422** `{"error":{"code":"tool_bridge_invalid","message":…}}`，流式发一条 `error` 事件（`code` 为 `tool_bridge_invalid` 或 `bridge_incomplete_stream`）
- 发往上游之前先做**请求预检**：不支持的 tool 类型 / 消息角色、已废弃的 `functions`/`function_call`、`tool_choice` 形状不对、`n≠1`、`parallel_tool_calls` 非布尔、Responses API 带 tools、tool 历史不完整（同一轮内 call id 重复、未知或缺失的 tool 结果）直接 400，不出网
- 日志分字段：`protocol_mode` / `protocol_validation` / `validated_tool_calls` / `tool_execution_status`（无法确认执行结果时记 `unknown`）

| 能力 | 状态 |
| --- | --- |
| 普通 function tools（桥接） | 支持：名字精确 + 参数 Schema 校验（离线测试） |
| 多轮工具调用（历史 `tool_calls` + `role:tool`） | 支持：历史摊平为文本；历史完整性预检 |
| 并行工具调用 | 支持：整批校验，`parallel_tool_calls=false` 时拒绝多个 |
| System / Developer 角色 | 支持；① 原样 → ② 官方模板前缀 → ③ 折 user |
| Responses API | 透传（`instructions` 参与 system 兜底），工具不走桥接 |
| MCP / Codex 专有工具、子代理调度 | 未验证（不做声明） |
| 模型快照 / 推理档位 | 只认上游响应头；请求值不等于上游实际值 |

## 你的号被降级了没有？跑一条命令

auto 家族（`main-auto` / `file-auto` / `computer-auto` / `browser-auto`）在服务端是**按账号**改路由的：
同一个槽位，A 号可能服务 `deepseek-v4-1-flash-261017`，B 号被换到某个**旧快照**。

⚠ **旧快照的名字不固定** —— 已知出现过 `deepseek-v4-flash-ga-260731`（issue #13）、
`deepseek-v4-flash-202605`（issue #43）。所以别记名字、也别信槽位名，
**只认响应体里的 `model` 字段**：

```bash
node scripts/probe-served-model.mjs          # 每个账号 × main-auto / 防降级槽位，各打一次
node scripts/probe-served-model.mjs --json   # 机器可读；退出码 2 = 有号被路由到别的快照
```

它绕开 magpie、直接用插件自己的 `llmHeaders()` 打上游（供应商关着也能跑），只读本机账号文件、不改任何配置。

被降级了怎么办：**换 `deepseek-v4-pro-external`（卡片上的 `deepseek-v4-1-flash-261017-antidowngrade`）** ——
那条是固定映射，不受账号级改路由影响。名字里的 `-antidowngrade` 只是显示后缀，上游回的仍是 `261017`。

## 开发

```bash
node scripts/check.mjs      # 合规检查（退出码非 0 就是不合规）
node --test                 # 语义测试
node tests/e2e-live.mjs     # 真实网关端到端（需要有效登录态）
```

## 许可

MIT。详见 [LICENSE](./LICENSE)，归属说明见 [NOTICE.md](./NOTICE.md)。
