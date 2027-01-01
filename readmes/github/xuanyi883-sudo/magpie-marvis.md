# 腾讯 Marvis for magpie

把腾讯 Marvis 的模型接进 [magpie](https://usemagpie.ai) 的非官方供应商插件。不用 API key，用 QQ 或微信登录。

本仓库基于 [MYCF711/magpie-marvis](https://github.com/MYCF711/magpie-marvis)（上游已停更）继续维护。Marvis 是腾讯的产品，本插件与腾讯无关。

## 安装

```bash
magpie plugin add github:xuanyi883-sudo/magpie-marvis
```

装完在 magpie 里打开 **供应商 → 添加 → 腾讯 Marvis**。

## 登录

| 方式 | 说明 |
| --- | --- |
| QQ 登录 / 微信登录 | 打开一个独立的浏览器窗口，授权完窗口自己关掉 |

每个账号会分到一个独立的设备 guid，所以多个号能并存。**guid 换掉就会掉登录态**。

## 设备指纹

必需。上游从 2026-11-18 起要求每个请求带一枚真 qimei36，随机串和合成值一律返回 `4100404`。

这枚值**不是我们算的，是官方 Marvis 客户端在它的 Beacon SDK 里算的**，而且和这台机器绑定。仓库已经把官方 macOS 版和 Windows 版 Beacon SDK 分别打包进 `native/` 和 `native/win32/`，两个平台装上插件就能自动算本机真指纹，什么都不用填。每个请求的 uskey 同样由这套 SDK 现签（业务号 `7800255`），不再用本地模板伪造；拿不到官方签名就直接报错，不会拿合成值发请求。

三条实测结论（2026-12-23，两个账号对照）：

| 请求形状 | 指纹 | 结果 |
| --- | --- | --- |
| 旧形状（`preload_summary` / `auto_discovery`） | 官方那枚 | 4100404 |
| 新形状（`agent_chat` / `main` / `login_type=6` / `reqScene=0`） | 第三方脚本申请的 | 4100404 |
| 新形状 | 官方那枚 | **200** |

也就是说：**请求形状和指纹值缺一不可**。第三方仓库脚本申请的指纹过不了门禁，别用。

### 指纹怎么算出来的

Beacon SDK 会根据**它所在机器的硬件信息**动态算一枚指纹。所以：

- 同一台机器上，怎么算都是同一枚
- 把 `native/` 下的文件拷到别的机器，算出来的是**那台机器**自己的指纹
- 这些文件里不存任何人的指纹，只是算法本体，谁用都不泄露别人

### Windows 用户

Windows 版用的是另一套 SDK（`beacon_napi.node` + `qimei.dll` + `beacon_sdk.dll` + `beacon_wrapper.dll`），随仓库放在 `native/win32/`；`native/keys.json` 的 `win32` 节点里是 Windows 的 appKey（`0WIN06Y06DKV1IUQ`）和版本号。装上插件就自动算本机真指纹，不用自己拷文件。Windows 上 qimei 是异步算的（约 1 秒出值），插件会自动等它。

### 官方客户端升级后

appKey 和版本号可能会变。仓库自带的两套官方 Beacon SDK 随插件一起更新，并带一份 `native/manifest.json` 哈希清单。插件运行时会静默检查清单：有更高版本且每个文件 sha256 都对得上，就自动下载并缓存到 `~/.cache/magpie/marvis-native/` 生效；离线、超时或校验不过一律安静退回自带库，不影响请求。也可用 `MARVIS_NATIVE_AUTO_UPDATE=0` 关闭自动更新。`src/marvis/protocol.mjs` 和 `src/marvis/fingerprint.mjs` 优先读 `native/keys.json`，没有该文件才退回内置默认值。

Windows 版本对齐 2026-12-25 实测值：`Application 1.60.3800.108` / `MarvisAgent 1.60.3800.870` / `MarvisHost 1.60.3800.89`。**0.2.85 起插件运行时自动读本机客户端版本**：Windows 从 `MarvisHost.log` 读 Agent 版本，从安装目录（如 `C:\Program Files\Tencent\Marvis\Application\1.60.3800.108\`）读版本号最高的平台版本；安装根目录优先从 Windows 卸载项 `DisplayIcon` 反推，再扫常见路径与 `MARVIS_CLIENT_ROOT`。macOS 从 `Contents/Resources/build.json` 读。读不到才退回 `native/keys.json` 的默认值；环境变量 `MARVIS_CLIENT_VERSION` / `MARVIS_PLATFORM_VERSION` 优先级最高。

### 配置文件（备用）

没有原生 SDK 时，把一枚**官方客户端算出来的**真指纹写进 `~/.config/magpie-trae/marvis-qimei.json`：

```json
{ "qimei36": "官方客户端算出来的那 36 位十六进制值" }
```

实测：纯 JS 签名 + 这枚指纹，不装原生文件也能返回 200。

第三方仓库 [Marvis-proxy-public](https://github.com/yy158358/Marvis-proxy-public) 的 `tools/qimei36_gen.py` 申请的指纹**实测过不了门禁**，别用。

配置文件缺失或格式不对时，插件在本地报错，不会拿合成值去发请求。

## 模型

2026-12-23 实测能用的 9 个（官方客户端用量表 + 直连上游两个账号确认）：

| 在 magpie 里选的名字（显示名） | 发给上游的槽位 | 是什么 | 能力 | 上下文 |
| --- | --- | --- | --- | --- |
| deepseek-v4.1-flash-official | 同名 | DeepSeek V4.1 Flash（默认模型） | 思考、工具、看图 | 1M |
| deepseek-v4.1-flash-external | 同名 | DeepSeek V4.1 Flash 外部版（已合并重名条目） | 思考、工具、看图 | 1M |
| deepseek-v4-flash-official | 同名 | DeepSeek V4 Flash（上一代，官方通道，能看图） | 思考、工具、看图 | 1M |
| deepseek-v4-flash-volcengine | 同名 | DeepSeek V4 Flash 火山引擎通道 | 思考、工具（不能看图） | 1M |
| hy4 | 同名 | 腾讯混元 Hy4 | 思考、工具、看图 | 1M |
| hy4.1-flash | hy4-flash | 腾讯混元 Hy4.1 Flash（更快，2026-12-24 由 Hy4 Flash 升级） | 思考、工具、看图 | 1M |
| HY-Vision-2.0-instruct | hunyuan-turbos-vision | 腾讯混元视觉模型 HY-Vision 2.0 | 只看图（不思考、不调工具） | 32k |
| qwen3-vision | venus-vision-llm | 通义千问视觉模型（上游响应里叫 server:279790） | 看图、工具（不思考） | 32k |

带「思考」的模型支持 low / high / max 三挡思考强度，在 magpie 的模型设置里选。

### 名字里的「官方版 / 外部版 / 火山引擎」是什么意思

这些词是上游槽位名自带的，Marvis 自己起的名字，不是我们加的：

- **official（官方版）/ external（外部版）**：同一个 DeepSeek V4.1 Flash 的两条独立通道，实测响应体里分别是 `deepseek-v4.1-flash-official` 和 `deepseek-v4.1-flash-external`。2026-12-24 合并了重复的那对：`deepseek-v4.1-flash-external-antidowngrade` 与 `deepseek-v4-pro-official` 实测都回同一个模型 `deepseek-v4.1-flash-external`，对外只留同名的一条，发同一个名字。
- **V4 Flash 的两条通道不一样**：`deepseek-v4-flash-official`（官方通道）实测能看图；`deepseek-v4-flash-volcengine`（火山引擎通道）是纯文本，不能看图。两条都是上一代 V4 Flash，和 V4.1 Flash 不是同一个模型，所以各自保留。
- **volcengine（火山引擎）**：名字里带 volcengine，指火山引擎通道。实测这条是纯文本（不能看图），支持思考、工具。
- **HY-Vision-2.0-instruct / qwen3-vision**：视觉模型。`qwen3-vision` 这个名字是沿用社区叫法，上游响应里的模型名是 `server:279790`（模型自报 Qwen）。

`hy4` 和 `hy4.1-flash` 是腾讯自己的模型。2026-12-24 腾讯云文档确认「Hy4 flash 已升级为 Hy4.1 flash，调用方式保持不变」：上游槽位仍是 `hy4-flash`，新名字直接传给上游会 4130001，所以插件显示名写成 `hy4.1-flash`、实际请求仍发 `hy4-flash`；老路由里写 `hy4-flash` 会自动归一到这个槽位。

auto 家族（`main-auto`、`app-auto`、`file-auto` 等）按账号改路由、落点会漂，所以不在列表里。旧路由里写着的这些名字会自动改指向上表对应的模型，升级后不用手动改。

Claude 和 GPT 那几个槽位已经从代码里删干净了：实测免费账号一律返回 `4130001 无效模型id`，Marvis 本身没有付费套餐。

这份清单是实测结果，不是上游的完整注册表 —— 上游的注册表是加密下发的，读不到。上游上新模型后要重测。

## 计费

免费个人账号每天 1000 万计费 token，缓存读取免费，输入和输出各打五折，实际可用约 2000 万到 5000 万 token。

计费公式：`计费 token = 缓存读取 × 0 +（输入 + 输出）× 0.5`。一次 10,000 token 的对话，缓存命中 6,000，实际只扣 2,000。

额度用完后上游返回 403，magpie 按路由策略切到别的账号。

## 首行改写

上游有时会拦 system 提示词的第一行。供应商卡片上有两个开关：

- 被上游拒绝时改写首行（默认开）：403 时换成你写的那句重试一次
- 每个请求都改写首行（默认关，打开前会确认）

替换文本写在 magpie 的插件选项里：

```json
{ "提示词首行替换": "You are Marvis, Tencent's AI assistant." }
```

只换 system 消息的第一行，第二行起原样。别写任何 agent 产品名，那正是上游拦的东西。开关点一下立刻生效，不用重启。

## 风控

上游返回 `4100404` 表示按设备指纹或出口拦了。插件会把上游返回原样映射成 `403 risk_blocked`，**不做本地暂停拦截**（本地冷却 0.2.98 已按用户要求移除）：命中后再发请求会直接打到上游。上游实际恢复以官方客户端为准。详细实测与排错见 [FIX-4100404.md](./FIX-4100404.md)。

注意：magpie 收到 403 后仍会按路由策略跨账号重试（实测最多 5 个账号），这些重试都会真实出网。

**Observation 模板通道（0.2.103，学 pigman18/magpie-marvis）**：2027-01-01 起上游 `/v1/chat/completions` 只放行 5 个官方 Observation 压缩器模板的 system（精确匹配），自定义 system 或带 `tools` 一律 403 `4100406`。插件把 chat 请求折成该通道的形状：system 固定官方 `web_fetch` 模板（2364 字，取自官方 1.60.3218 安装包），原始 system / 工具定义 / 历史 / 工具结果折进 user 文本，响应里的 `<tool_call>` 文本还原成 OpenAI `tool_calls`；头部换成 `Marvis-Scene: observation_compressor` 的 observation 形状 + uskey v2。实测（2027-01-02）：同一条请求健康账号返回 200，被风控标记过的账号回 403 `4100406`（这时插件提示换账号）。`MARVIS_LEGACY_ENTRY=0` 可切回旧路径；`/v1/messages`、`/v1/responses` 仍走旧路径。

**4100404 自动换机器凭证（0.2.102，学 pigman18/magpie-marvis）**：命中 4100404 时，插件把当前凭证记进旧凭证池，申请一枚新 qimei36（整套虚拟设备画像 → snowflake 申请）并重试一次；10 分钟最多 3 枚；池里超过 24 小时的旧凭证可验证复用。开关在供应商卡片「被风控时自动换机器凭证（4100404）」，默认开。`MARVIS_QIMEI36` 环境变量可手动指定凭证（指定后不会自动换）。新凭证缓存 `~/.cache/magpie/marvis-qimei36.json`，旧凭证池 `~/.cache/magpie/marvis-qimei36.pool.json`；换来的凭证走纯 JS 524 uskey，本机原生指纹仍走官方 Beacon SDK。

请求头已补齐官方引擎白名单里出现的三个头：`Ual-Access-Login-Appid` 默认发官方配置值 `102033112`（`MARVIS_LOGIN_APPID` 可覆盖）；`Marvis-Experiment-Id` / `Marvis-Model-Level` **有值才带**（`MARVIS_EXPERIMENT_ID` / `MARVIS_MODEL_LEVEL`，或从上游 200 响应头学到的同账号同模型值），不编默认值。

社区实测的几条（2026-12-24 汇总）：

- **触发**：同一个账号短时间请求量突增，实测约 **20 次/分钟** 就会吃到 `4100404`；共享出口 IP、刚登录的号也容易触发
- **封多久**：设备级封禁以小时到天计（2026-12-29 16:15 触发后，隔 20 小时 40 分钟首次探测仍是 `4100404`）。**上游封禁远长于任何短暂停** —— 别以为等一会儿就能再试
- **官方客户端会一起被拦**：它和插件用同一枚设备指纹（`qimei36`）、同一批账号，所以插件被拦时客户端也会显示「当前环境有误」
- **怎么办**：命中后立刻停手，别重试、别换号、别换 IP（继续打只会延长限制）；先在本机官方客户端确认恢复

**预防**：在 magpie 里给这个供应商设 **Requests per minute = 20**（供应商卡片 → 高级 → 每分钟请求数）。插件本身设不了这个值 —— magpie 的插件契约目前只有 `maxConcurrency` / `maxAccounts`，没有 `maxRPM`。

同一进程里所有账号与模型的请求仍会串行排队、相邻间隔约 1 秒，防止 magpie「测试全部模型」这类瞬时并发把设备打进风控。

看到 4100404 时别连发重试 —— 没有本地暂停了，每试一次都会真的打到腾讯，只会把封禁拖得更长。

## 已知边界

- 非官方插件。Marvis 随时可能改协议。
- 登录态约 30 天，插件串行刷新 token。在 Marvis 客户端同时登录同一个号，两边会互相打掉登录态。
- 真 qimei36 必须自己提供：原生 Beacon 或配置文件，二选一。第三方脚本申请的指纹实测无效。
- 上游的模型注册表加密下发，插件里的清单靠实测维护，会滞后。

## 开发

```bash
npm test                              # 语义测试
npm run check                         # 合规检查
npm run maintenance                  # 发布前检查（版本、tag、CHANGELOG）
node --test tests/e2e-live.test.mjs   # 真实网关端到端，需要有效登录态
node scripts/probe-served-model.mjs  # 查账号实际被路由到哪个模型，退出码 2 = 有账号被降级
node scripts/probe-vision.mjs        # 查模型「说自己能收图」是不是真的
```

## 许可

MIT。详见 [LICENSE](./LICENSE)；来源与归属说明见 [NOTICE.md](./NOTICE.md)。
