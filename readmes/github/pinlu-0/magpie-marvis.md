# 腾讯 Marvis · magpie 供应商插件

> **维护状态：正常维护（pinlu-0 维护分支）。** 上游若改协议，本仓库会跟着修；问题请提 issue。

> 非官方插件。Marvis 是腾讯的产品，本插件只是把它自己的模型网关接到 magpie 上，
> 与腾讯无关。边界见下方「已知边界」。

> 谱系：`MYCF711/magpie-marvis` 0.2.57（MIT，2026-11-17 暂停维护）
> → `try2223/magpie-marvis-2api` 0.3.4（补上 uskey 现签）
> → 本仓库 0.3.5。
>
> 上游 2026-11-17 16:42 起要求 `Ual-Access-MarvisExt.uskey` 按本次请求的 bus_info 现签，
> 原实现的随机字节一律 `403 {"code":4100404}`。根因与排查顺序见
> [MAINTENANCE.md](./MAINTENANCE.md)，版本变化见 [CHANGELOG](./CHANGELOG.md)。

把**腾讯 Marvis**（应用宝 AI 助手）背后的模型接进 [magpie](https://usemagpie.ai) /
OpenCode —— 不用 API key，用你的 **QQ 或微信** 登录。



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
- [docs/uskey-service.md](./docs/uskey-service.md) — 出票桥（可选，多机共用一个账号池时才需要）
- [THIRD-PARTY.md](./THIRD-PARTY.md) — 第三方代码声明

**只是想用的话，读完 DEPLOY-WITH-AI.md 就够了**，其它是给改代码的人看的。

## 快速开始

前提：**magpie 已经装好**。四步，完整版见 [docs/install.md](./docs/install.md)。

```bash
# ① 装插件（zip 解开的目录最稳；npm 未发布时用 github:）
unzip magpie-marvis-2api-0.2.98.zip -d ~/magpie-marvis-2api-0.2.98
magpie plugin add ~/magpie-marvis-2api-0.2.98

# ② 出票：**不需要任何配置**
#    插件内建纯 JS 实现，装完就能用。
#    第一次请求会向上游申请 qimei36（约 600ms），之后 1ms，并落盘缓存。

# ③ 登录（服务器用「粘贴回调地址」那条）
magpie plugin login marvis

# ④ 验证
magpie accounts          # ● marvis 账号1  令牌用量 24% …
```

> ⚠ **别用 `.tgz` 装**：`magpie plugin add xxx.tgz` 会报
> `exports no OpenCode plugin function`（它把压缩包当 JS 模块读了）。

## 它能给你什么

| | |
|---|---|
| **模型** | DeepSeek V4.1 Flash（主路由 + 防降级路由，**两条都能识图**）、DeepSeek V4 Flash、hy4-flash、HY-Vision 2.0 instruct —— **共 5 个对外模型**（Claude/GPT 槽位在免费号上无权限，已在 0.2.70 屏蔽） |
| **额度** | 一个号每天 1000 万**计费** token（缓存免费 + 输入输出五折，实际能跑 2000 万～5000 万+） |
| **流式** | ✅ SSE 逐 token |
| **思考** | ✅ `reasoning_content` 可见 |
| **工具调用** | ✅ 完整 function calling |
| **系统提示词** | ✅ 完全可替换（`messages[0]`） |

> 如果 magpie 有全局「视觉模型」设置，建议指向 `marvis/HY-Vision-2.0-instruct`；
> DeepSeek 主路由也能识图，但 HY-Vision 更专注图片理解。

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
magpie plugin add github:pinlu-0/magpie-marvis               # 本维护分支（推荐）
magpie plugin add github:try2223/magpie-marvis-2api          # 原始基线（不再跟进）
magpie plugin add ./magpie-marvis-2api-0.3.5                 # 下载 Release 里的 zip 解开后指向这个目录
```

⚠ **本插件与 npm 上的 `magpie-marvis`（0.2.57）同 provider id（`marvis`）**，
两个都装会互相抢签名权。先卸掉旧的那个：

```bash
magpie plugin rm magpie-marvis
```

装完登录。命令行：

```bash
magpie plugin login marvis
```

或图形界面：magpie 设置里 **供应商 → 添加 → 腾讯 Marvis**。三种登录方式：

- **QQ 登录** / **微信登录**：自动打开一个隔离浏览器窗口，授权完窗口自己关掉，不用复制任何东西
- **从本机 Marvis 导入**：装了 Marvis 客户端并且登录过的话，一条命令读出来
- **QQ / 微信登录（粘贴回调地址）**：magpie 跑在**没有浏览器、没有显示**的地方（NAS 容器、Linux 服务器、
  Docker/WSL）时用这条——授权页在你自己的浏览器里打开，登录完把地址栏那条
  `…marvis_oauth?login_type=…&code=…&state=…` 整条粘贴回 magpie 的输入框即可

## 设备指纹（上游要求每次现签，插件自动完成）

请求头 `Ual-Access-MarvisExt` 里要带 **uskey**（设备指纹）和 **qimei36** 两个值。

**上游从 2026-11-17 16:42 起校验它们必须按「本次请求」的上下文现算**
（bus_info：`marvisAgentTag` / `marvisConversationID` / `marvisResponseID` /
`marvisScene` / `model` / `nonce` / `originOpenID`）。随机字节、或与请求对不上的值，
一律返回 `403 {"code":4100404}`。

所以插件**自己算**：内建一份纯 JS 实现，`uskey` 和 `qimei36` 都在这台机器上现算，
不依赖任何外部服务、不需要 Python、不需要 curl、也不需要客户端的 DLL。

```
第一次请求   向上游申请 qimei36（约 600ms）→ 落盘缓存
之后每次     本地签 uskey（0.7ms）
magpie 重启  读回缓存（3ms）
```

设备身份按 `originOpenID` 隔离：每个账号一台独立虚拟设备，MAC 由 openid 的
sha256 派生（确定性），所以重启、换机、删缓存都不会换设备。

**可选的加速层**（只有我们自己服务器上这么跑）：如果本机起了出票桥，
配 `MARVIS_USKEY_URL` 后插件会优先问它，冷启动更快一点。没有也不影响功能。

```
POST /uskey   {"bus_info": "…", "guid": "…"}  →  {"uskey": "…", "qimei36": "…"}
```

参考实现（Python）在 `examples/uskey-service/`，只是给你对照用的，**不必部署**。

**Windows** 也可以把客户端的 `beacon_napi.node` + `qimei.dll` + `beacon_sdk.dll` +
`beacon_wrapper.dll` 放进插件目录的 `native/`，插件会优先用它们 —— 同样可选。

`qimei36` 必须与 uskey 同源（同一台设备），否则上游判 403。
有真机值时**只绑定一个账号**（首个请求方），其余账号走随机设备，不共用 ——
同一 qimei36 挂多个号会被上游看成"一台设备批量操作"。
见 [docs/uskey-service.md](./docs/uskey-service.md)。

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
  - `claude-sonnet-4-6` / `claude-opus-4-6` / `gpt-5.4` 在免费号上回
    `4130001 无效模型id`，插件翻成 `404 model_unavailable`，magpie 会搁置该模型；
      有权限的套餐应该能用，但本仓库没有验证过
- **响应体里的 `"model":"default"` 会被改写成请求的模型名**：上游只对「按默认路由答」的请求
  回这个占位符，宿主拿它和请求名一比会误报「被换了模型」。插件只替换这一种字面量，
  其他模型名一律原样透传（不掩盖真实信号）。

出票服务怎么搭（含 Windows 直连 native/、Linux 纯 Python、qimei36 怎么取或自动生成）：
见 [docs/install.md](./docs/install.md)（装插件 → 配出票 → 登录 → 验证的完整流程）与
[docs/uskey-service.md](./docs/uskey-service.md)（出票服务接口与三条落地路径），
仓库里带了一份可直接用的参考实现 `examples/uskey-service/`。

## 模型命名：入口名 vs 真实实例名

腾讯内部给同一个模型准备了几个名字，**只有一部分能当 `model` 传**。2026-12-07 实测：

| 对外显示名（你看到的） | 插件发给上游的 `model`（槽位） | 上游返回的真实模型（2026-12-17 实测） |
|---|---|---|
| `DeepSeek-V4.1flash-1017` | `deepseek-v4.1-flash-external` | `deepseek-v4.1-flash-external` |
| `Deepseek-V4.1flash-261017` | `deepseek-v4-pro-external` | `deepseek-v4.1-flash-external` |
| `deepseek-v4flash-260731` | `hy3-preview-agent` | `deepseek-v4-flash-volcengine` |
| `Hy4 flash` | `hy3-preview-agent-real` | `hy4-flash` |
| `HY-Vision-2.0-instruct` | `hunyuan-turbos-vision` | `HY-Vision-2.0-instruct` |
| `hunyuan-2.0-instruct-20251111` | 同名 | 响应体**没有** `model` 字段（可用，回 Hello） |
| `venus-vision-llm` | 同名 | `server:279790`（12-18 实测） |
| `main-auto` | 同名 | `default` |
| `file-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `computer-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `browser-auto` | 同名 | `deepseek-v4.1-flash-external` |
| `app-auto` | 同名 | `deepseek-v4.1-flash-official`（12-18 实测；12-17 曾落到旧快照 deepseek-v4-flash-202605） |
| `claude-sonnet-4-6` / `claude-opus-4-6` / `claude-opus-4-6-thinking` | 同名 | 4130001 无效模型id（免费号无权限） |
| `gpt-5.4` | 同名 | 4130001 |
| `glm-5v-turbo-thinking` / `memory-compress` | 同名 | 4130001 |
| `kimi-k2.5` | 同名 | 5104002（RPC 报错） |
| `deepseek-v4.1-flash-official` | 同名 | `deepseek-v4.1-flash-official`（官方通道，上游不回日期版本） |

**复现方法**（2026-12-17 定稿）：用插件自己的 `llmHeaders()` 生成请求头，再交给 **curl** 发 —
关键不是 TLS 栈，而是 `scene: "agent_chat"` + `agentTag: "main"`（用 `preload_summary` /
`auto_discovery` 会稳定 403 `4100404`，且 `bus_info.model` 必须与 body 的 `model` 一字不差）：

```bash
cd /opt/magpie-marvis-2api
HOME=/opt/magpie MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey \
  node scripts/probe-upstream-model.mjs <槽位> [更多槽位...]
```

**上游返回的 model 名会变**（12-17 → 12-18 就改过一轮）。`SERVED_BY_SLOT` 过期会让面板
把正常请求误判成 moved。同步一条命令：

```bash
node scripts/sync-served.mjs --write    # 探测全部槽位 → 写回 SERVED_BY_SLOT → 重启 magpie
```

`KNOWN_WIRE_MODELS` 从 `SERVED_BY_SLOT` 动态派生，不用另改。

**让服务器自己定时盯**（改了名字 → 写回 → 重启 magpie）。

下面 `<插件目录>`：zip 解到 `/opt/magpie-marvis-2api` 的就是它；用 `magpie plugin add`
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
/opt/magpie-marvis-2api/scripts/sync-served-cron.sh # 也可以手动跑一次
```

- 日志 `/var/log/marvis-sync-served.log`
- 脚本会自己找 magpie 配置目录（`$HOME/.config/magpie`、`/opt/magpie/.config/magpie`）；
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
3. **`bus_info` 里的 `model` 必须和请求体的 `model` 一字不差**，否则 403 `4100404`。
   插件已经保证这一点；手工拼请求的人容易踩。

本插件 0.2.71 起把主槽位从 `main-auto` 换成 `deepseek-v4.1-flash-external`：
返回体天然就是真实模型名，不再需要改写 `"default"`，也不会再有 swapped 误报。
老配置里写 `marvis/main-auto` 的会自动归一到新槽位。

## 首行改写（供应商卡片里的两个开关）

被上游内容过滤拦下（403 `非法请求`）时，处理的是 system 提示词的**第一行**。
开关就在**腾讯 Marvis 的供应商编辑器**里（和账号、路由、模型同一张卡，标题「插件选项 / Plugin options」）：

| 开关 | 默认 | 打开后 |
| --- | --- | --- |
| 被上游拒绝时改写首行 / `first_line_fallback` | **开** | 被 403 拦下的请求，把 system 首行换成**你自己写的那句**重试一次；正常请求一个字节都不改 |
| 每个请求都改写首行 / `first_line_always` | 关 | 每个请求都把首行换成你自己那句（开了会先弹一次确认） |

两个都关 = 一个字节都不改，403 原样报错。

**首行只能你自己写**（2026-11-17 起不再做「已知客户端身份句 → 等价句」的自动改写）：
上游拦的是首行里的身份词对，而这套黑名单一直在长 —— 我们能猜到的等价句，过几天也会被加进去，
跟着猜只是军备竞赛。所以插件只做一件事：把**你写的那句**写进请求。

写在哪：设置 → 插件 → 腾讯 Marvis 那一行的「选项」框（值必须是一个 JSON 对象）

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

- 引号里那句就是会被写进 system 首行的文本；留空或删掉 = 内置兜底句
- 别写任何 agent 产品名（那正是被拦的东西）
- 老版本的形状仍然读：`{ "text": "…" }`、`{ "firstLine": { "text": "…" } }`，不用手动迁移

换掉的只是 system 消息的**第一行**，第二行起原样。

> 开关是 magpie 自己的扩展点（`auth.options`，#2038）：点一下立刻保存，插件下一个请求就读到，**不用重启**。

自定义首行那句除了 JSON，还有一个**输入框**（`magpie.panels` 面板）。⚠ 面板清单是窗口启动时拉的：
用命令行更新插件后要按 **Ctrl+R** 或关掉窗口重开，输入框才会出现；开关不受影响。

> 两个开关都带 `placement: "top"`，所以画在**账号下面、路由上面**（magpie #5269）。
> 面板（输入框）没有位置字段，只能追加在编辑器末尾；想让它也置顶需要 magpie 上游支持。

## 调用报 4100404？先跑这一条

`4100404 请求被风控拦截` 有三种成因，**先分清是哪一种**，否则会朝错方向折腾
（最常见的是去重登，白费力气 —— 它压根不是登录问题）：

| 错误码 | 含义 | 怎么办 |
|---|---|---|
| `4100404` | uskey 签名不对，或设备被标记 | 先跑下面的自检；自检正常就是设备被标记，停几分钟别并发 |
| `4100403` | 登录态过期 | 重新登录 |
| `4130001` | 模型 id 无效（套餐未授权） | 换模型，`claude-*` / `gpt-5.4` 免费号用不了 |

```bash
node scripts/probe-fingerprint.mjs          # 离线自检，不读账号、不打网关、不耗额度
node scripts/probe-fingerprint.mjs --json   # 机器可读；退出码 2 = 指纹链路坏
```

它检查五项：qimei 配置可读 / qimei36 申请成功（36 位 hex）/ uskey 签名成功（504 字符）/
uskey 绑住 bus_info / 同输入可复现。**任何一项失败都说明上游改了协议**，
问题在 `src/marvis/local-uskey.mjs` 或 `src/marvis/qimei-*.mjs`，与你的账号无关。

排查顺序与已知边界见 [MAINTENANCE.md](./MAINTENANCE.md)。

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
