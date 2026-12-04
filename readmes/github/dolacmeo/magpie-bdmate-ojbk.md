# magpie-bdmate-ojbk

百度搭子 **DuMate** 的 Magpie / OpenCode 供应商插件：包名 `magpie-bdmate-ojbk`，
一个包带**三个供应商**（百度搭子个人版 / 企业版 + 文心快码 Comate），各自一张卡、分别登录。

> 包名是 `magpie-bdmate-ojbk`；本地检出的文件夹名可能还叫 `magpie-dumate-ojbk`，
> 安装登记的是文件夹路径，两者不必一致。

| 供应商 id | 名称 | 后端 |
|---|---|---|
| `dumate` | 百度搭子个人版 | `console.bce.baidu.com` + `dumate-svc/gateway/apis/v1` |
| `dumate-enterprise` | 百度搭子企业版 | `<企业域>/api/dumate-enterprise/app` + `dumate-svc/gateway/apis/ais-v2` |
| `comate` | 文心快码 Comate | Comate 云端（复用本机 Comate 登录态） |

> ⚠ 这两个 provider id 与社区插件 `magpie-dumate-plus`（`dumate`）和
> `magpie-dumate-enterprise`（`dumate-enterprise`）**重名**，装本插件前先
> `magpie plugin rm` 掉那两个，否则两张卡抢同一个 id。

## 登录方式

**个人版**

1. 浏览器登录：起一个临时 Chromium 窗口（Edge/Chrome/360 等，独立配置），在窗口里登录
   www.dumate.cn，插件用 CDP 等 `bce-sessionid` 出现后自动关窗
2. 桌面端登录态（读本机 `qianfan-desktop-app/auth.json` + `.cookie-key`，只读）
3. 粘贴 Cookie（`bce-sessionid` / `bce-long-term-sessionid`）

**企业版**

1. 浏览器登录（企业域）：临时窗口里完成登录，滑块验证也能过，抓到 `dumate_enterprise_sessionid` 即完成
2. 企业域 + 账号密码
3. 企业域 + 手机号短信验证码
4. 企业域 + 邮箱验证码
5. 桌面端登录态（只读复用）
6. 粘贴 auth.json（含 `.cookie-key` 或 `_cookieKeyBase64`）

企业版三条登录走官方 **Agent Identity** 接口，全程不开浏览器：
`GET {企业域}/api/dumate-enterprise/app/v1/login_url` 拿到 authorize 地址，登录页里带着
`SESSION_ID` 与 `ENABLED_LOGIN_METHODS`（PASSWORD / SMS / EMAIL）：

```
POST /v1/agent-identity/inbound/login/session/{sessionId}/passwordLogin  {username,password}
POST /v1/agent-identity/inbound/login/session/{sessionId}/send-code      {type:MOBILE|EMAIL, contact}
POST /v1/agent-identity/inbound/login/session/{sessionId}/code-login     {type, contact, code}
```

登录成功后服务端返回 `redirectUrl`，插件跟随它收集 `dumate_enterprise_sessionid`，
再用 `/v1/user` 校验 `tenantId`。发码被风控（滑块）挡住时会提示改用桌面端或粘贴 Cookie。

## 模型清单

- 个人版：`GET gateway/apis/v1/models`（实测 55 个），失败退回内置 3 条快照。
- 企业版：`POST {企业域}/api/dumate-enterprise/app/v1/model/list-all`（实测 9 个），
  按 `enabled !== false && accessStatus === "Running"` 过滤，上下文/输出取自
  `maxInputTokens` / `maxOutputTokens`；结果缓存 5 分钟，`refresh` 绕过。
- 清单取不到时把 magpie 传入的快照原样交回（宿主判 `fellBack` 并显示 `listError`）。

## 用量与签到（个人版）

- 用量：`GET /api/dumate/points/quota_overview`，**只统计搭子自己的池**（`product === "dumate"`），
  不含 comate 等其它产品池：余额 = 各 active 池的 `max(0, total - used)` 之和，副标题
  `剩余 X / 共 Y 积分（已用 Z）`，分类余额同样按 active 池拆成 订阅 / 加购(`plan_point`) /
  赠送(`grant_point`、`event_bonus`)；套餐名按 `packageType` 映射（Pro / Max / Plus / 体验版）；
  被限流时另加一条提示窗。窗口里的 `used` 是「已用/总」百分比，供 magpie 路由排序。
- 做任务（`auto_tasks`）：签到后按官方成长计划跑一遍 —— `growth-plan/tasks` 读任务板 →
  资格闸 `completed_count < repeat_count` 且类型可上报（`DUAL_LOGIN` / 邀请 / 续费类永远跳过，
  额度不明一律不猜）→ `growth-plan/task/complete` 上报（该端点本身即发奖）→
  `growth-plan/draw/status` 读剩余次数 → `growth-plan/draw` 抽完。有界：上报 ≤10、代答 ≤3、抽奖 ≤10。
- 风控心跳（`risk_beacon`）：`GET h2tcbox.baidu.com/ztbox?action=zpblog&...`，载荷是官方
  `open_app` 抓包结构（cateid 99 / id 20201 / ext.device_id），每账号每小时至多一轮、单次 8s、失败静默。
- 签到：`GET /api/dumate/points/loginBonusInfo` → `POST /api/dumate/points/loginBonus` →
  再读一次，用前后 `totalPoints` 增量作为本次所得（不读接口返回值猜积分），返回
  `{outcome, credit, streak, message}`，当天重复调用是幂等的。

## 插件选项

| provider | 选项 | 默认 | 作用 |
|---|---|---|---|
| `dumate` | `auto_checkin` 自动签到 | 开 | 关掉后插件不自动签到，只保留宿主的手动按钮 |
| `dumate` | `auto_tasks` 自动做任务 | 开 | 签到后过一遍成长计划任务板，北京日界每天一次 |
| `dumate` | `auto_task_chat` 任务代答 | 开 | QUERY_INPUT 类任务用 `deepseek-v41-flash` 代问一句，每天最多 3 条 |
| `dumate` | `auto_draw` 自动抽奖 | 开 | 按服务端 `remaining_draws` 抽，单日上限 10 次 |
| `dumate` | `risk_beacon` 风控心跳 | 开 | 每账号每小时至多一次 `h2tcbox` 设备活跃上报；关掉零出站 |

## 聊天传输

- 个人版：直连 `gateway/apis/v1/chat/completions`（Bearer token + 账户头）。
- 企业版：**纯直连**，不依赖官方客户端。

  `glm-54`、`ernie-v55-flash-preview` 这类新模型要求请求带一个**已登记的设备号**
  （`x-dumate-device-id: 1|windows.<64 hex>`），否则网关回 400 `required headers invalid`。
  插件自己登记：

  ```
  POST {企业域}/api/dumate-enterprise/app/v1/asc/identity/register   {"vmid":"windows.<64 hex>"}
  ```

  `vmid` 由「tenantId|userId|accountId」做 SHA-256 派生，天然稳定、登记幂等；首次聊天时懒登记，
  之后每次请求都带上这个设备号。登录流程（密码 / 短信 / 邮箱 / 浏览器）成功时也会顺带登记并写进 auth。

## 致谢与参考

本插件是在下面两个社区插件的基础上做的，协议细节、浏览器登录与个人版目录都参考了它们的实现：

- **[magpie-dumate-enterprise](https://github.com/niyoh120/magpie-dumate-enterprise)** —— 企业版协议基线
  （租户 `user_token`、`ais-v2` 网关、`X-Dumate-Prd-Source` / `X-Dumate-Tenant-Id` 头、
  桌面端 auth.json 解密复用）。本插件的企业版模型列表与聊天是在它的思路上改成运行时读取，
  并补上 Agent Identity 登录与浏览器登录。
- **[magpie-dumate-plus](https://github.com/MYCF711/magpie-dumate-plus)** —— 个人版协议与工程实践来源
  （`gateway/apis/v1`、`console.bce.baidu.com/api/dumate/app/token/get`、`/api/dumate/user/info`、
  `x-dumate-*` 请求头、桌面端档案选择、Chromium + CDP 的浏览器登录思路）。
- **[magpie-comate-auth](https://github.com/PengJunchen/magpie-comate-auth)**（MIT）——
  Comate（文心快码）供应商整个模块原样收录在 `comate/` 目录（`ComateAuthPlugin` 再导出），
  版权见 `comate/LICENSE`；本插件只做集成，不改它的协议实现。
- 登录交互（先发码、再让宿主问一次验证码；风控时引导去浏览器登录）参考了 magpie 社区插件
  [mobook](https://github.com/magpie-community/plugins/tree/main/packages/mobook) 与
  `magpie-plugin-loomy-auth` 的做法。

两个上游插件的协议与配置格式分别以 MIT 发布；本项目同样以 MIT 发布，保留各自的 LICENSE 归属。

图标：插件的整体图标是百度商标（`du` 熊掌，取自 baidu.com 官方站点图标），供应商列表里每个
provider 用各自产品的图标 —— `dumate` / `dumate-enterprise` 取 `icon-dumate.png`，`comate` 取
`icon-comate.png`（comate.baidu.com 站点图标）。这些图标**仅用于标识所连接的服务**，
商标版权归百度所有，与本项目的 MIT 代码许可无关。

## 安装

```bash
magpie plugin add github:<你的账号>/magpie-bdmate-ojbk
magpie plugin login dumate
magpie plugin login dumate-enterprise
```

## 安全

- 密码只在内存里用于一次登录，不落盘、不写日志。
- 登录态只用 Cookie 表示，存在 magpie 的 auth 存储里；插件不写桌面端任何文件。
- 所有错误信息脱敏后再返回给 magpie。

## 测试

```bash
npm test        # node --test test/
```
