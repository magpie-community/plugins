# 讯飞 Loomy · 原生供应商

把讯飞 Loomy 的模型接进 magpie 的**原生 API Key 体验**：纯网络登录、逐头复刻官方聊天请求、
不依赖官方客户端、不注入官方系统提示词。

> 本仓库是 [Johorion/magpie-loomy-auth](https://github.com/Johorion/magpie-loomy-auth) 的增强分支，
> 独立发布为 `magpie-loomy-auth-plus`（npm 包 `magpie-loomy-auth-plus`）。
> 原 `xiaobaozheng/magpie-loomy-auth` 已暂停维护，后续改动都在本仓库。
> 第三方实现，与讯飞官方无关；请自行评估使用风险。

## 它和上游 Johorion/magpie-loomy-auth 有什么区别

上游指 [Johorion/magpie-loomy-auth](https://github.com/Johorion/magpie-loomy-auth)（npm `@johorion/magpie-loomy-auth`，当前 0.5.7）。
本仓库保留上游的全部能力（四种登录方式、请求头、提示词处理、安全加固、团队积分、锁住永久积分），
改动集中在**积分查询预算**、**跨重启缓存**和**一次性奖励开关**：

| | 上游 `Johorion/magpie-loomy-auth` | 本仓库 `magpie-loomy-auth-plus` |
|---|---|---|
| 登录 | 微信扫码 / 短信 / 读取本机客户端登录态（自动续期）/ 粘贴 session | 同左，四种方式一致 |
| 官方客户端 | 不依赖；可选从本机客户端读取登录态，401 时自动续期 | 同左 |
| 系统提示词 | 不注入，并剥掉误抄进来的官方 soul prompt | 同左 |
| 请求头 | 官方 7 个追踪头，逐头一致 | 同左 |
| 积分查询（展示） | 进程内缓存 60 秒；每次刷新额度都查余额，新手任务按 10 分钟缓存 | **按剩余量分档长缓存**：>1000 分 2 小时、500~1000 分 30 分钟、≤500 分 5 分钟；团队读数最多 30 分钟；卡片显示「读数于 N 分钟前」 |
| 聊天前额度闸 | 复用 60 秒额度缓存 | **本地推算**：上次真读 − 放行聊天数 × α；只在跨档 / 超 2 小时 / 上游 400 / 跨日 / 手动刷新时真读；「锁住永久积分」保持 60 秒真读 |
| 身份查询 | 每次拉取模型目录都查一次 `GET /user/identity` | **三态缓存**：纯个人 7 天、有团队 24 小时；拨开关 / 手动刷新 / 401 时立即重查 |
| 查询通道 | 无统一节奏器 | **串行 + 900ms 间隔 + 抖动 + 令牌桶**（20 次/分钟，突发 8）；429/403/503 冷却 90 秒起指数退避、20 分钟封顶；跨业务日错峰 0~600 秒 |
| 跨重启缓存 | 仅进程内缓存，重启后重新查询 | 额度 / 身份 / 团队状态按账号指纹落盘 `cache.json`，TTL 内重启直接复用（不存 session / token / 手机号） |
| 一次性奖励（新手任务 + 邀请码） | 每次刷新额度时后台自动领取，按账号 12 小时节流；内置两枚社区兜底邀请码 | **手动开关**（默认关）：关闭时零奖励请求；打开后 8 小时 / 7 天 / 失败 30 分钟节流；删除内置兜底码，只用本地码库或 `LOOMY_INVITE_CODE` |
| 查询日志 | 无 | `usage-requests.jsonl` + 统计，卡片与开关显示今日 / 本小时 / 累计次数（可关） |
| 版本 | 0.5.7 | 0.5.8-fork.14 |

## 安装

```bash
magpie plugin add magpie-loomy-auth-plus                        # npm
magpie plugin add github:xiaobaozheng/magpie-loomy-auth-plus    # 或直接从 GitHub 安装
magpie plugin list            # 应看到 loomy (讯飞 Loomy)
```

> 上游版是 [Johorion/magpie-loomy-auth](https://github.com/Johorion/magpie-loomy-auth)（npm `@johorion/magpie-loomy-auth`），不包含本仓库的改动。

## 登录

四种方式（都不需要安装官方客户端；只有第 3 种会读取本机已装客户端的登录态）：

1. **微信扫码登录**：选这条会给出二维码页地址，用手机微信扫一扫；首次使用需在页内绑定手机号。**装在 NAS 上时地址是 NAS 的局域网地址（如 `http://192.168.5.14:4399/wechat/qr`），用同网段的电脑打开即可**；本地桌面则自动开浏览器。
2. **手机号 + 短信验证码**：输入手机号，收到验证码填入。
3. **读取本机 Loomy 客户端登录态（自动续期）**：本机装过官方客户端并登录过时，直接读取它的登录态；session 失效（401）时也会自动从客户端找回有效 session。
4. **粘贴 session**：已经有 session 的话直接粘。

拿到的 session 就是凭据，等价于「原生 API Key」。

## 模型

目录来自 `GET /api/v1/models`（进程内缓存 10 分钟），**以那一轮上游实际下发的为准**：

- `deepseek-v4.1-flash-1017`（DeepSeek V4.1 Flash 1017，x2.0）—— 带日期的固定版
- `Hy4-Flash`（Hy4 Flash）
- `GLM-5.3-Flash`（x0.8）
- `qwen3.8-flash`（x0.8）
- `spark-x2.6`（x2.5，已不再免费，当前是上游的默认模型）
- `auto`（自动）

两条规则值得知道：

1. **DeepSeek 只展示带日期那条。** 上游同时下发裸名 `DeepSeek-V4.1-Flash` 和带日期的
   `deepseek-v4.1-flash-1017`；裸名不固定快照，所以插件跳过它。带日期的 id **换过版本**
   （`deepseek-v4-flash-1017` → `deepseek-v4.1-flash-1017`），插件认整张清单而不是死认某一个。
2. **上游删掉的模型不会留在菜单里。** 上游删模型是不报错的：请求删除的 id 仍然 **200**，
   只是响应里的 `model` 被静默换成 `spark-x2.6`。所以插件在拿到活目录后只补 `auto` 一条，
   其余以上游当轮下发为准 —— 宁可菜单少一项，也不给一个「选了 A 得到 B」的假选项。

视频生成模型（`seedance-*`）不会出现在对话模型列表里：上游把它们的 `type` 标成了 `chat`，
但输出只有视频，实测选中即 `404 该模型暂未开放`。

## 提示词

- 本插件**不加**任何 system / developer 消息，不改写调用方的 messages。
- 官方客户端的「灵魂提示词」是客户端本地注入的，服务端不注入 —— 实测带自定义 system 的请求，
  回复会被尊重（`SENTINEL42` 用例）。
- 如果你把客户端那整段 soul prompt 抄进了请求，插件会在发送前剥掉（`src/prompt.mjs`），
  避免模型变成「Loomy 办公助手」口吻。

## 一次性奖励领取（新手任务 + 邀请码，手动开关）

新手任务（最多 1 万）和邀请码（双方各 +5000，每号仅一次）都是一次性奖励，检查它们需要额外的
GET（`onboarding` / `activation` / `invitations`）。为了不让没需求的用户为此付费，**默认关闭**：

- 账号设置里有 `自动领取一次性奖励` 开关（默认关）。关闭时**一个奖励相关请求都不发**，
  新手任务的 aside 展示也不拉取；需要领就去 Loomy 客户端手动操作。
- 打开后按账号节流：有可领项 **8 小时**一轮；确认「没有任务、也没有可绑的码」则打标记
  **7 天**一轮；领取失败 **30 分钟**后重试，并把每一项失败明细（任务名 / 分数 / 上游文案）
  写进 Magpie 日志，提示到客户端手动领取。
- 已确认绑定过邀请码（`activated: true`）是终态：**7 天内不再查** `activation`。
- 节流时间写进 `rewards.json`（同 `invites.json` 目录，可用 `LOOMY_REWARD_STORE` 覆盖），
  宿主重启不会重放整簇请求。
- 这**不是签到**：没有签到钩子，卡片上不会出现签到入口。
- 邀请码库：领取时顺手把自己的码记进本地库（Windows：`%APPDATA%\magpie-plugin-loomy-auth\invites.json`，
  其它平台：`~/.config/magpie-plugin-loomy-auth/invites.json`，可用 `LOOMY_INVITE_STORE` 覆盖路径），
  新号只从库里挑一个不属于自己、且本号还没兑换过的码自动兑换。**不再内置任何社区兜底码**；
  需要固定绑某一枚码时用 `LOOMY_INVITE_CODE=CODE1,CODE2` 显式指定。
- 库文件损坏或目录不可写时静默跳过，不影响使用。

## 积分查询请求日志

插件会在真正向 Loomy 发出积分相关查询时记一条日志，用来核对请求量、排查风控：

- Windows：`%APPDATA%\magpie-plugin-loomy-auth\usage-requests.jsonl`
- 其它平台：`~/.config/magpie-plugin-loomy-auth/usage-requests.jsonl`
- 同目录的 `usage-request-stats.json` 保存累计总数、按类型、按天和按小时统计
- 账号设置里有 `积分查询日志` 开关（默认开）；开关下方直接显示
  `今日 N 次 · 本小时 M 次 · 累计 T 次`，卡片上也会显示一条只读统计
  `积分查询请求：今日 N 次 · 本小时 M 次 · 累计 T 次`，不会被计入额度或参与路由
- Magpie 日志里也会出现：`积分查询 +1：个人积分余额（/api/v1/points/balance）· 累计 N 次 · 今日 M 次 · 本小时 K 次`

只统计实际发出的 GET 查询（余额、流水每页、团队余额、团队身份、新手任务、邀请状态/邀请码）；
缓存命中不算，写端点、模型目录和聊天请求不算。日志不含 session / token。
关闭开关后不再记录新请求，也不显示统计窗口；重新打开会恢复已有历史累计。
可用 `LOOMY_USAGE_REQUEST_LOG` 覆盖 JSONL 路径。

## 查询限速（防上游风控）

所有非聊天的积分查询共用一套按账号的出站节奏器，用来削掉「同一秒连打 6~9 个端点」这种脚本形态：

- **串行**：同一账号同时只有一个查询在飞；
- **最小间隔**：两次查询之间至少 900ms，再加 0~300ms 随机抖动（固定间隔本身就是机器指纹）；
- **令牌桶**：每账号 20 次/分钟、最多攒 8 个。冷启动那一簇（identity×2 + balance + onboarding×2 + activation + invitations）一次放完，超出的排队等令牌，而不是连发。

只覆盖积分查询通道；聊天请求走 `src/chat.mjs` 自己的节流，登录 / 短信 / 微信扫码不经过这套节奏器。
单测注入的 stub fetcher 不排队。可用环境变量调整：

- `LOOMY_QUERY_PACING=0` 整体关闭；
- `LOOMY_QUERY_GAP_MS`（默认 900）、`LOOMY_QUERY_JITTER_MS`（默认 300）、
  `LOOMY_QUERY_PER_MIN`（默认 20）、`LOOMY_QUERY_BURST`（默认 8）覆盖各档；
- 变量留空按默认值处理，不会被 `Number("")` 变成 0 而误关限速。

## 额度

今日池 / 永久池 / 团队池按 magpie 的路由语义上报（见 `docs/internals.md`）。
展示读数按剩余量分档缓存：剩余 >1000 分时 2 小时，500 < 剩余 ≤ 1000 分时 30 分钟，
剩余 ≤500 分时 5 分钟；团队读数最多缓存 30 分钟。卡片在读数旧过 10 分钟时追加「读数于 N 分钟前」。
聊天前的额度闸走本地推算（`估算剩余 = 上次真读 − 放行聊天数 × α`），只在跨 1000/500/100 档、
超过 2 小时、上游返回 400、跨业务日或手动刷新时真读；「锁住永久积分」打开时固定 60 秒真读。
插件在聊天前用额度读数做本地闸，耗尽直接 429，不去撞上游报错。

额度缓存、身份读数（纯个人 7 天 / 有团队 24 小时）和团队状态按账号指纹落盘到
`%APPDATA%\magpie-plugin-loomy-auth\cache.json`（其它平台 `~/.config/magpie-plugin-loomy-auth/cache.json`，
可用 `LOOMY_CACHE_STORE` 覆盖）：宿主重启后仍在 TTL 内就直接复用，不再重复打
identity / balance / records。磁盘只存指纹、时间戳与读数（含额度窗口文案与团队 ID，`plan` 文案里可能带团队名），不存 session / token / 手机号；
原始 `at`/`until`/`syncedAt` 保留，跨业务日与 TTL 校验照旧；`clearUsageCache()` 会同步清除磁盘上的额度与个人身份缓存。

## 锁住永久积分

插件设置里有个 `锁住永久积分` 开关（默认关）。**Loomy 今日 5000 用完后，上游会静默继续扣永久积分且不报错**——默认策略只是「优先别烧」（永久池只展示、最后才用），并不保证绝不烧。打开这个开关后，本地闸改成**只看今日赠送额度**：今日见底就直接 429、根本不发上游，**永久积分一分不动**；只剩永久积分的号在锁定期间等同不可用。要临时用永久积分，把它关掉即可。

## 故障排查

| 现象 | 看这里 |
|---|---|
| `503 no_provider_error`（`metadata.provider_name=venus`） | 上游可调度实例为 0，换模型或等一会；不是鉴权问题 |
| `openresty 504` | 上游网关超时，宿主会换号重试 |
| 首字几十秒 | 上游容量；同时段换模型对照可确认 |
| `100002` / `401` | session 过期，重新登录 |

## 安全

见 [docs/security.md](./docs/security.md)。一句话：凭据只进不回、只连两个官方域、不碰本机其它应用的数据。

## 协议与逆向证据

见 [docs/internals.md](./docs/internals.md)：基线版本、asar 哈希、请求头表、系统提示词结论、
「反代风控」的实测边界、性能基线。
