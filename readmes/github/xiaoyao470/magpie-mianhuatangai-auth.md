# 棉花糖（mianhuatangai.com）Magpie 供应商插件

把棉花糖中转站接入 Magpie：账号密码登录，自动取 API 令牌，用量卡显示余额与每日签到窗口，宿主每天自动签到。

## 签入什么

- 服务：棉花糖（https://mianhuatangai.com），OpenAI 兼容中转站
- provider id：`mianhuatangai`
- 模型：动态从 `/v1/models` 拉取（静态表兜底 19 个），如 DeepSeek V4.1 Flash 1214、Kimi K3.1 Pro、Qwen3.8 Max、Qwen4 Max 等

## 安装

把本目录放到任意位置（例：`C:\magpie-plugins\magpie-mianhuatangai-auth`），然后在终端运行：

```powershell
magpie plugin add C:\magpie-plugins\magpie-mianhuatangai-auth
```

卸载：

```powershell
magpie plugin rm C:\magpie-plugins\magpie-mianhuatangai-auth
```

## 怎么登录

1. 添加供应商 → 棉花糖 → 选「棉花糖 账号登录（邮箱 + 密码，自动签到）」
2. 填棉花糖账号（邮箱）和密码；**API Key 一栏留空**即可（登录后自动创建）
3. 插件用账号密码登录，读取系统访问令牌，并自动创建/复用名为 `magpie-pool` 的 API 令牌（`sk-…`）作为该账号的 key
4. 可重复登录多个账号 —— Magpie 把它们当账号池路由（`magpie provider set mianhuatangai routing=usage`）

### 邀请注册入口（可选）

登录方式里还有一条「**注册棉花糖（邀请链接，浏览器打开）**」：

- 点它 → Magpie 用**系统默认浏览器**打开棉花糖注册页
- 想挂自己的邀请码（个人中心 → 邀请）二选一：
  - 设置环境变量 `MIANHUATANGAI_AFF=你的邀请码` 后重启 Magpie
  - 或在插件目录放一个 `invite-code.local`（一行纯文本，已被 `.gitignore` 排除，不会进仓库/发布包）
- 没设邀请码时打开的是普通注册页（`https://mianhuatangai.com/sign-up`，不带 `aff`）
- 打开后界面停在「已在浏览器打开注册页」的等待状态（**不会马上弹「重试」**）；注册完回来点「取消」关掉即可
- 这条路不产出登录凭据；注册完成后用「棉花糖 账号登录（邮箱 + 密码，自动签到）」登录即可

```js
// index.mjs 顶部
const INVITE_CODE = String(process.env.MIANHUATANGAI_AFF || localInviteCode() || "").trim()
const INVITE_URL = INVITE_CODE ? `${SITE}/sign-up?aff=${encodeURIComponent(INVITE_CODE)}` : `${SITE}/sign-up`
```

## 登录态存在哪

- `~/.config/magpie/plugin-auth.json`：`type: "api"`，`key` 是 `sk-…`，`metadata` 里是 `username` / `password` / `deviceKey` / `systemToken` / `tokenId`
- 插件自己不写文件；签到记录由 Magpie 写在 `~/.config/magpie/plugin-checkin.json`（键 `mianhuatangai|<account>`）

## 用量卡（余额写在下面）

示例（数字仅作示意）：

```
余额 12.34 USD (今日已签 +$0.20 · 连签 3 天)
棉花糖 · 每日签到   今日已签到 · 连签 3 天 · 今日奖励 $0.20   ↻ 23:59
棉花糖 · 钱包       12.34 USD（已用 1.20）
棉花糖 · 返佣       可转余额 0.50 USD · 累计 2.00 USD · 已邀 2 人
```

- `balance`：`<余额> USD (今日已签/可签 +$x · 连签 N 天)`，与千问办公卡片的「余额 … (monthly … · long-term …)」同一位置
- 「每日签到」窗口：`resetsAt` = 站点换天时间（北京时间 00:00），显示 `↻` 倒计时
- 「钱包」窗口：只有 `balance` 没有 `used`，Magpie 按余额识别账号（余额多的排前面，可参与路由）
- 「返佣」窗口：可转余额 / 累计返佣 / 已邀人数

## 签到

- `auth.checkin`：`GET /api/user/checkin` 查状态；今天没签则 `POST /api/user/checkin {"device_key": …}`
- `device_key` 由账号名 `sha256("mianhuatangai:" + 账号)` 固定生成（站点规则：同一网络/设备每天只有一个账号能领奖励，其他账号照常签到、连签照算）
- 宿主按北京时间每天自动调用一次，失败当天稍后重试；也可以在用量卡点「立即签到」
- 站点若开启 Turnstile 验证码，插件返回 `captcha` 并提示到官网手动签到

### 路由页的签到区块（宿主自动绘制）

插件实现 `auth.checkin` 后，Magpie 会在「添加供应商 → 棉花糖 → 路由」里自动画出整组签到设置（和秒悟 Meoo 的一样）：

- **签到**：`棉花糖 · 每日自动签到`（关闭 / 开启）→ `settings.json` 的 `pluginCheckins.mianhuatangai`（默认关，需手动开启）
- **所有供应商的签到时间**：新一天开始 / 指定时间（`checkinAt`）
- **此供应商的签到时间**：跟随所有供应商 / 单独时间（`checkinAtOf["plugin:mianhuatangai"]`）
- **参与「全部签到」**：关闭 / 开启（`checkinAllOffBy`）
- **立即签到**：立即调用一次 `auth.checkin`

## 命令行

```powershell
magpie plugin login mianhuatangai     # 登录（或再加一个账号）
magpie plugin logout mianhuatangai    # 退出（删掉所有账号）
magpie provider mianhuatangai         # 看模型与账号
magpie quota mianhuatangai            # 看余额 / 签到窗口
```
