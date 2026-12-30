# PhanthyCode for magpie

把 [code.phanthy.com](https://code.phanthy.com) 接进 magpie：登录、模型目录、积分额度、每日签到、
活动汇总、签名推理——一个包全包，不需要安装官方桌面端。

```
provider   phanthycode        模型名 phanthycode/<id>
```

## 功能

### 登录

- **三种登录方式，装完点一下就能用**：浏览器授权（独立窗口，不碰你日常浏览器的 Cookie 与登录态）、
  从本机导入（官方客户端已登录时免浏览器）、粘贴令牌（前两条都不通时的兜底）。
- **令牌自动续期**：refresh_token 同账号串行刷新，多账号并发不会互相顶掉；服务端不轮换时沿用旧值，不会把你踢下线。
- **粘贴令牌能自愈**：粘整段 `.credentials.json` 会用里面的 refresh_token 现换一张新 access；
  粘的只有 refresh_token 也能登录；粘的只有 access token 会明确告诉你大约 30 分钟后要重来。
- **账号名直接显示**：卡片上是服务端给的打码手机号 / 邮箱，不是一串 ID；取不到就不编造。
- **登录窗口没弹出来也不卡住**：找不到 Chromium 时回退默认浏览器；窗口关了还能在 40 秒后用「继续授权」页接着完成。

### 模型

- **目录跟着账号走**：登录后拉这个账号真实可用的模型，上下文窗口、倍率、思考档位都由云端下发。
- **三级降级不掉档**：接口抖动 → 用上次快照；再不行 → 用内置静态表。模型列表不会因为一次网络波动变成 0 个。
- **倍率与免费标得准**：倍率 = 输入积分 / 百万 token ÷ 3000，与官方客户端逐条对得上；只有官方标价 0 的模型才标免费。
- **非聊天行不会混进来**：embedding / rerank / 语音 / 生图这些目录行会被过滤掉，选中不会报 400。

### 额度

- **积分卡片**：剩余 / 总量、任务预留、临期积分（挂在同一条可路由窗口上，智能路由的「到期前用完」有输入）。
- **到期提醒**：临期积分带作废时间与金额，magpie 会按它排序与提醒。
- **套餐信息**：套餐名与到期时间来自套餐接口，不猜。

### 签到

- **每天自动领**：magpie 设置 → 用量 里打开「自动签到」即可，默认不额外要求任何环境变量。
- **幂等**：领取用 `每天 + 设备身份` 的幂等键，重复调用不会重复领；日期以服务端给的日期为准，跨时区不会多领一次。
- **结果可核对**：卡片显示「今日已签到 +N · 连续 M 天」，金额是前后账单差出来的，不是猜的。
- **失败说得清**：设备未注册、账号已在桌面端绑定设备、登录失效各给各的说明，且都不影响模型对话与额度读取。

### 活动

- **额度卡片多一条「今日活动」**：今日是否已签到、给了多少、连续几天、进行中的活动有几个共多少积分，一行看完。
- **活动数据与签到同源**：用的是签到那次读取的同一个响应，不额外打接口。
- **不会乱占位**：拿不到数据时这一行不出现，也不会把「不知道」写成「未签到」。

### 推理

- **每请求签名**：设备密钥由插件自己生成（`~/.cache/magpie`），请求头按官方协议逐请求签名，不依赖桌面端。
- **403 换票按官方预算**：严格只认 `error.code === "request_not_authorized"`，最多 4 次、20 秒冷却、45 秒总预算；单飞换票后重签 canonical，透传 `retry-after` 与 `x-phanthy-lease-reason`。
- **401 桥内刷新**：单飞刷新 OAuth access（只重试一次），与 403 换票锁隔离；证明时间戳按 `clockSkewMs` 校正。
- **双 persona 严格隔离**：默认 A 路（`claude-cli/2.1.92 (external, cli)`、8 个 `X-Stainless-*`、12 段证明）；`PHANTHY_PERSONA=codeo` 切 B 路（`phanthy-codeo/0.2.23`、12 字段设备头，无证明与 Stainless 头），出站前校验互斥头集。
- **端点头集不混搭**：模型目录 2 头、签名面 8 头、普通数据面 5 头，按端点分发，不再统一叠全家桶；`ipCandidates` 上限 256。
- **产品事件子集**：上报 `login_succeeded` / `app_daily_active` / `message_sent` / `api_request_failed` 四类，避免「有 API 流量、零客户端事件」的画像矛盾；`PHANTHY_DISABLE_PRODUCT_EVENTS=1` 可关。
- **终局熔断**：一旦识别封禁文案或 `disabled_account` / `account_frozen`，落盘 24 小时全局停手，保留登录态（`X-Magpie-Sign-In: kept`），不换票、不切模型试探；后台自发请求另设单账号出站预算。
- **不误杀账号**：模型级错误带 `X-Magpie-Sign-In: kept`，不会因为某个模型不可用就把整账号标成登录失效。
- **不串会话**：会话头用进程内稳定 UUID，不截断宿主 sessionID，多开对话互不干扰。

### 稳定

- **多账号并发安全**：刷新、签到、目录、额度全部按账号隔离，两个同名账号也不会串成一把锁。
- **只写自己的目录**：所有本地状态只落在 `~/.cache/magpie`，不读不写官方桌面端的凭据（「从本机导入」只读一张未过期的云端 access token）。
- **错误都有下一步**：每个用户可见的失败都写明「发生了什么 + 现在该做什么」，超时统一落 504。

## 安装

在 magpie 的 **插件 → 发现** 里搜 `PhanthyCode`，点安装。

命令行：

```bash
magpie plugin add github:nircikt/magpie-phanthycode
```

装完在 provider 列表选 `PhanthyCode`，点登录。

## 使用

| 登录方式 | 什么时候用 | 说明 |
|---|---|---|
| 浏览器登录 | 默认 | 开一个独立窗口完成授权，回调由本机 loopback 接住；令牌归插件所有，能自动续期 |
| 从本机导入 | 官方客户端已经登录 | 只读一张未过期的云端 access token；不碰 refresh_token、推理令牌与设备私钥 |
| 粘贴令牌 | 前两条都不通 | 粘 `.credentials.json` 全文最好；只有 access token 也能用，但约 30 分钟后要重新粘 |

登录后选模型就能对话。额度卡片在你的账号详情里，签到状态也在那张卡上。

**自动签到**：magpie 设置 → 用量 → 打开该账号的「自动签到」。插件不会绕过这个开关偷偷签到。

## 设置项

| 设置 | 作用 |
|---|---|
| 邀请模式 | 关闭：自动用最新注册账号的邀请链接（没有就回退上一个可用账号，再没有才用预留邀请码）。开启：用 magpie 账号页设为首选（Make first）的账号作为邀请源。仅新注册账号可建立邀请关系。 |

浏览器登录**不再弹邀请码输入框**：点一下就直接进授权页。邀请链接由插件在后台自动带上（按上面那套自动源走），不需要你填任何东西。

## 自检

装完或「怎么不灵了」的时候，在插件目录跑：

```bash
node scripts/doctor.mjs                    # 环境 / 插件 / 本机登录 / 浏览器 / 云端连通 / magpie 侧记录
node scripts/doctor.mjs --token <access>   # 再用一张令牌实测账号：档案 / 目录 / 积分 / 套餐 / 签到状态（只读）
```

每条结论后面都跟着「下一步做什么」，退出码非 0 就是有失败项。

开发者自检：

```bash
npm test         # 全量用例（npm test 实测 829 通过）：钩子形状、签名 canonical、错误分类、多账号、签到幂等、活动行、粘贴令牌、版本四级链、429/503 退避、官方 SDK 头与会话头、运行时版本钉死
npm run check    # 插件规定 65 项（manifest / 图标 / 入口 / UA / 错误码 / 编码 / 防封接线静态门禁）；不含契约快照差分
npm run doctor
node scripts/probe-client-version.mjs   # 官方安装包实测版本 vs 插件基线（运维/CI 用，联网）
node scripts/contract-diff.mjs --constants-only   # 四项官方常量差分（SDK 0.80.0 / Runtime v24.3.0 / CLI 2.1.92 / codeo 0.2.23；默认模式，可接 CI）
node scripts/contract-diff.mjs --contract <file>  # 额外对固化契约快照做 HOOKS.md 字段差分（快照由 extract-contract.py 生成）
```

## 版本号从哪来

插件要对外装的「版本画像」和官方桌面端一致，所以版本号不写死：

1. `PHANTHY_CLIENT_VERSION` 环境变量（最高优先级，运维逃生口）；
2. 本机官方客户端的版本资源自解析 —— Windows 读 exe 的 PE `FileVersion`，macOS 读 `Info.plist` 的 `CFBundleShortVersionString`，结果缓存 5 分钟，`PHANTHY_DISABLE_LOCAL_PROBE=1` 可关；
3. 基线常量兜底（`BASE_CLIENT_VERSION`，文件里同时记 `BASE_PROBED_AT` 探测日期）。

三个出站标识同源：`x-phanthy-client-version`、`x-phanthy-cli-device.cliVersion`、数据面 UA `phanthy-code-cli/<版本>`。SDK `0.80.0`、Runtime `v24.3.0`、CLI `2.1.92`、codeo `0.2.23` 四项同样由 `resolveSdkConstants()` 从本机官方 sidecar 自解析并有基线回落；推理面 UA 是 `claude-cli/2.1.92 (external, cli)`，B 路 UA 是 `phanthy-codeo/0.2.23`，两者与桌面端版本无关。

基线漂了怎么办：跑 `node scripts/probe-client-version.mjs`，它会走「下载页 302 → 对象存储 → 只读 PE 的 `.rsrc` 节」拿到官方 latest 的真实 `FileVersion`，与基线不一致就退非 0 并打印该改哪个常量。

**运行时永不做远端版本探测**：官方 sidecar 不会去查自己的下载页，插件多发一条就是官方不可能产生的出站行为，等于自报「我不是官方客户端」。

## 内置模型

登录前也能看到这些（登录后以账号目录为准）：

| 发行商 | 模型 |
|---|---|
| Phanthy 自有 | `Phanthy-fast` · `Phanthy-pro` · `Phanthy-ultra` |
| DeepSeek | `deepseek-v4.1-flash-1017` |
| GLM（智谱） | `glm-5.2` · `glm-5.3` · `glm-5.3-flash` |
| Kimi（月之暗面） | `kimi-k2.7-code` · `kimi-k3` |
| Phana / Phano | `Phana-5.2f` · `Phana-5.5o` · `Phana-5.5s` · `Phano-6.1s` · `Phano-6a` |

上下文窗口、倍率、思考档位一律由云端目录下发，装好以后 `magpie plugin list` 拿到的才是这个账号真实的全部。

## 许可

MIT —— 见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。
