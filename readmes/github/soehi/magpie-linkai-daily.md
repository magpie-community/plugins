# magpie-linkai-daily

Magpie 页面插件：给 **LinkAI**（`https://token.cdn01.us`，LinkAI / sub2api 系 AI API 网关）做两件事——

1. **简化登录**：在插件页面保存一次账号（或粘贴 `access_token`），以后一键把系统默认浏览器带到**已登录的 `/keys` 页面**；令牌过期自动用 `refresh_token` 续期，续期失败用保存的密码重登。
2. **每日自动签到**：插件自带的本机服务每 30 秒检查一次，北京时间过了设定时间且今天还没签，就调 `GET /api/v1/user/checkin` → `POST /api/v1/user/checkin`，并记录每天的结果、奖励与余额；失败按 30 分钟 → 2 小时 → 6 小时 → 12 小时退避，每天最多 5 次自动尝试。

零运行时依赖（只用 Node 20+ 内置模块），只监听 `127.0.0.1`。

---

## 一、原理与机制

### 1. 为什么不是“浏览器扩展”

Magpie 的插件是 npm 包 + `package.json` 的 `magpie` 字段；它没有 Chrome content-script 那种注入目标站点的能力。
官方给出的“页面 + 本机服务”两层模型（见 `@magpie-community/page-usage-board`）：

```
magpie 窗口
  └─ page/index.html + page/boot.js     ← 带路页（CSP connect-src 'none'，只做跳转）
        └─ window.magpie.service / http://127.0.0.1:3499/
              └─ lib/server.mjs（本插件自带，127.0.0.1 回环）
                    ├─ /            管理页（HTML，服务端注入 window.__KEY__）
                    ├─ /api/*       页面 JS 调用（x-linkai-key 头 = 本次启动随机口令）
                    ├─ lib/linkai.mjs   站点 API 客户端（信封解包、错误归一）
                    ├─ lib/checkin.mjs  账号会话 + 签到 + 调度规则
                    └─ 每 30s 的签到定时器（Asia/Shanghai 自然日）
```

magpie 的 Bun 宿主加载 `index.mjs` 并调用 `plugin.server(input, options)`，服务 **await 到真正监听** 后才返回；
桌面窗口没有 `window.magpie.service`，带路页回退到 `http://127.0.0.1:<options.port>/`（默认 **3499**）。

### 2. 站点 API（从站点前端分包 `index-Mv5-xfI-.js` 等实测）

| 用途 | 方法与路径（base = `<site>/api/v1`） | 请求体 / 返回 |
|---|---|---|
| 登录 | `POST /auth/login` | 请求 `{ email, password }`（可选验证码头）；返回 `{ access_token, refresh_token, expires_in, user }`，2FA 时返回 `requires_2fa: true` |
| 刷新 | `POST /auth/refresh` | `{ refresh_token }` → 新的 `access_token` / `refresh_token` / `expires_in` |
| 当前用户 | `GET /auth/me` | `user`（含 `id`、`email`、`balance`、`frozen_balance`） |
| 签到状态 | `GET /user/checkin` | `{ checked_in_today, reward_today, min_reward, max_reward }` |
| 执行签到 | `POST /user/checkin` | `{ reward }`；已签到 → HTTP 409 或 `code: "ALREADY_CHECKED_IN"` / 文案含「今日已签到」 |
| 密钥列表 | `GET /keys?page=1&page_size=10` | `{ items, total, pages }` |

信封与请求头（与站点 axios 实例一致）：

- 成功 `{ "code": 0, "data": ... }` → 解包为 `data`；失败 `{ "code": 401, "message": "...", "reason": "INVALID_CREDENTIALS" }` → `LinkaiError(status, code, reason, message)`。
- `Authorization: Bearer <access_token>`；`Accept-Language: zh-CN`；GET 自动带 `timezone=Asia/Shanghai`；用户侧路径带 `X-User-UI-Request: 1`。

### 3. “一键已登录 /keys” 的机制：走站点自身的 OAuth 回调页

站点前端路由 `/auth/callback`（`OAuthCallbackView-ogpLGrGQ.js`）挂在 `onMounted`：
它从 **URL hash** 读取 `access_token`、`refresh_token`、`expires_in`、`token_type`、`redirect`，然后调用
`store.setToken(access_token)` → 写 `localStorage.auth_token` → `await refreshUser()`（`/auth/me` 写 `auth_user`）
→ `router.replace(redirect || "/dashboard")`。`redirect` 只接受站内绝对路径，否则回退 `/dashboard`。

因此插件生成并交给系统浏览器的链接形如：

```
https://token.cdn01.us/auth/callback#access_token=[TOKEN]&refresh_token=[REFRESH]&expires_in=3600&token_type=Bearer&redirect=/keys
```

浏览器打开后由站点自己的代码完成登录并 `replace` 到 `/keys`——不依赖任何浏览器扩展、不注入站点、不经过第三方。
hash 不进服务器访问日志，但**链接本身等于登录凭据**（页面上「复制登录链接」会提醒），不要发给别人。
注：站点当前没有 2FA、没有验证码，登录只要 `{ email, password }`。

### 4. 每日自动签到的判定规则（`lib/checkin.mjs` → `runScheduledTick`）

- 时区固定 `Asia/Shanghai`，自然日 `YYYY-MM-DD`。
- `settings.autoCheckin === false` → 不跑（`auto-off`）。
- 没有保存账号 → 不跑（`no-account`）。
- 今天 `checkins[day]` 已是 `claimed` / `already` → 不跑（`done-today`）。
- 当前 `HH:MM` **早于** `settings.checkinTime`（默认 `00:05`）→ 不跑（`not-due`）；**过了设定时间就立即补签今天**。
- 今日自动尝试次数 ≥ 5 → 不再自动重试（`gave-up-today`）；两次尝试之间按 `[0, 30min, 2h, 6h, 12h]` 退避（`backoff`）。
- 每次 `performCheckin`：`GET /user/checkin` → 若 `checked_in_today` 直接返回 `already` → 否则 `POST /user/checkin`；401 时强制刷新令牌重试一次；409 / `ALREADY_CHECKED_IN` / 「今日已签到」归为 `already`。
- 成功 `claimed` 后异步刷新 `/auth/me` 更新余额。
- 手动「立即签到」也会写入今日 `checkins`，但**不占用**自动重试次数。

### 5. 安全模型

- 绑定 `127.0.0.1`（`HOST` 可改，页面只对回环 `Host` 返回，见 `serveStatic`）。
- 拒绝非回环 `Host`（防 DNS rebinding）与非本机 `Origin`（跨源 403）；沙盒 frame 的 `Origin: null` 允许并给 `Access-Control-Allow-Origin: null`，口令走 `x-linkai-key` 自定义头（无 cookie）。
- `/api/*` 全部要求 `x-linkai-key`，其值 = 每次启动随机的 24 字节 base64url（`LINKAI_DAILY_KEY` 可固定），只注入到返回的 HTML `window.__KEY__`，不进 URL/日志/磁盘。
- 状态文件 `~/.config/magpie/linkai-daily.json` 以 `0600` 写入（Windows 上 chmod 无效但可换目录）；损坏时先备份 `.corrupt.bak` 再以空状态继续；密码只在勾选「记住密码」时保存（用于令牌失效后自动重登）。
- HTML 的 `Content-Security-Policy` 显式列出本进程监听口（`http://127.0.0.1:<port> http://localhost:<port>`），否则沙盒 frame 的 opaque origin 会把 `'self'` 当成 opaque，`/app.js` 与同源 fetch 会被拦（官方 page-usage-board 的实测结论）。

---

## 二、组件与文件

```
magpie-linkai-daily/
├─ package.json         npm 包 + magpie 清单（page.service.port=3499, options, titles…）
├─ index.mjs            Magpie/OpenCode v1 插件入口：default { id, server }
├─ lib/
│  ├─ linkai.mjs        站点客户端、信封解包、buildLoginUrl、isAlreadyCheckedIn、tokensFromResponse
│  ├─ checkin.mjs       AccountSession（刷新/重登单飞）+ performCheckin + runScheduledTick + recordCheckin
│  ├─ store.mjs         状态文件 StateStore、magpieConfigDir、zonedDayAndTime、normalizeTime、hmToMinutes
│  └─ server.mjs        本机 HTTP 服务：/、/api/*、安全头、调度器、端口复用、startServer()
├─ page/
│  ├─ index.html        Magpie 带路页（自动加载 _magpie/bridge.js）
│  ├─ boot.js           读 magpie.ready/options/service → 跳转到本机服务（8 秒 meta refresh 兜底）
│  └─ icon.svg          插件图标
├─ web/
│  ├─ index.html        管理页（登录 / 令牌 / 签到 / 设置 / 历史）
│  ├─ app.js            管理页逻辑（全部 fetch 同源 /api/*，带 x-linkai-key）
│  └─ style.css         样式（跟随 prefers-color-scheme）
├─ test/
│  ├─ core.test.mjs     纯逻辑单测（假站点 + 时区 + 重试退避 + 状态损坏）
│  └─ http.test.mjs     HTTP 层测试（鉴权、登录、签到、/api/open、Host/Origin/CSP/预检、端口复用）
├─ README.md
└─ LICENSE (MIT)
```

依赖：**零 npm 依赖**；Node ≥ 20 或 Bun。开发/测试用 Node 内置 `node --test`。

状态文件：`<magpie 配置目录>/linkai-daily.json`
（配置目录顺序：`MAGPIE_CONFIG_DIR` → 当前目录含 `plugins.json`/`usage.jsonl`/`providers.json` 时用当前目录 → `XDG_CONFIG_HOME/magpie` → `~/.config/magpie`）。
`LINKAI_DAILY_STATE` 可显式指定文件路径；`LINKAI_DAILY_NO_SCHEDULE=1` 关掉定时器。

---

## 三、安装与使用流程

### 安装（三种任选）

**A. 本地目录（开发/自用，立即生效）**

```powershell
& "E:\apps\magpie\magpie.exe" plugin add "D:\Code\Claude\magpie-linkai-daily"
```

**B. 从 GitHub 安装**

```powershell
& "E:\apps\magpie\magpie.exe" plugin add "github:soehi/magpie-linkai-daily"
```

**C. 发布到 npm 后**

```powershell
& "E:\apps\magpie\magpie.exe" plugin add "magpie-linkai-daily"
```

安装后在 magpie 的 Plugins 页面能看到 **LinkAI 每日签到**（一个 page 插件，提示 `runs a local service that can read local files…`）。
仓库已打 `magpie-plugin` topic，magpie 的 Plugins 页「Unofficial, on GitHub」里也能搜到（`gh repo edit --add-topic magpie-plugin`）。

### 使用

1. 在 magpie 窗口打开插件页 **LinkAI 每日签到**（带路页 0.35 秒后跳到 `http://127.0.0.1:3499/`）。
2. 填邮箱 + 密码 → 「登录并保存」。可选勾「记住密码」（令牌过期且 refresh 失败时用密码重登）。
   或者展开「直接粘贴令牌」填 `access_token`（会调 `/auth/me` 校验）。
3. 点 **打开已登录的 /keys**：用系统默认浏览器打开机 `…/auth/callback#…&redirect=/keys`，站点自动登录并落到 `/keys`。
   （如果系统里没有可用的浏览器处理器，用「复制登录链接」手动粘贴。）
4. 签到区：点 **立即签到** 会立刻 `GET/POST /user/checkin`，显示「签到成功，获得 ¥x.xx 余额」或「今日已签到」。
5. 设置里可改「每天自动签到」开关、时间（默认 `00:05`，北京时间）、站点地址；「保存设置」即写入状态文件。
6. 「刷新余额 / 资料」会调 `/auth/me` 更新可用余额；「退出并清除本机账号」会删除保存的账号与令牌。

### 每日自动签到什么时候跑

- 只要本机服务活着就会跑：**magpie 打开时**（magpie 加载插件即启动服务）或你手动跑 `node D:\Code\Claude\magpie-linkai-daily\index.mjs`。
- 启动后约 3 秒先跑一次（补签今天错过的），之后每 30 秒检查一次。
- magpie 没开且没人手动 `node index.mjs` 时不会签——这是“本机服务”模型的边界；需要 7×24 就把 magpie 设为开机自启（`magpie autostart on`）或给 `node index.mjs` 建计划任务。

---

## 四、参数、命令与判定标准

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | 监听地址；非回环绑定不提供页面（`serveStatic` 拒绝非回环 Host） |
| `PORT` | `3499` | 端口；被同构建实例占用则静默复用（响应头 `X-Linkai-Daily: 0.1.0` 判定） |
| `LINKAI_DAILY_KEY` | 每次启动随机 24B | `/api/*` 口令（脚本调用时放 `x-linkai-key` 头） |
| `LINKAI_DAILY_STATE` | `~/.config/magpie/linkai-daily.json` | 状态文件路径 |
| `LINKAI_DAILY_NO_SCHEDULE` | 未设 | `1` = 不启动 30s 定时器（测试用） |

### API（`http://127.0.0.1:3499`，全部需 `x-linkai-key` 头）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 账号概要、设置、今日/历史签到、调度器最近一次 tick |
| POST | `/api/login` | `{ email, password, remember? }` → 调站点登录并保存令牌 |
| POST | `/api/token` | `{ accessToken, refreshToken?, email? }` → 调 `/auth/me` 校验后保存 |
| POST | `/api/logout` | 清除本机账号 |
| POST | `/api/refresh` | 调 `/auth/me` 刷新余额/资料 |
| POST | `/api/checkin` | 立即签到（`claimed` / `already`）并记入历史 |
| POST | `/api/login-url` | 返回已登录链接（不打开） |
| POST | `/api/open` | `{ plain?: true }` → 用系统浏览器打开已登录 `/keys`（`plain:true` 只开站点） |
| POST | `/api/settings` | `{ autoCheckin?, checkinTime?, siteUrl? }` |

### 验证命令

```powershell
# 1) 语法 + 全部测试（应为 16 pass / 0 fail）
cd D:\Code\Claude\magpie-linkai-daily; node --check lib\server.mjs; node --test
```

```powershell
# 2) 手动起一个独立实例（随机端口、独立状态文件）验证接口
$env:LINKAI_DAILY_STATE="$env:TEMP\linkai-state.json"; $env:LINKAI_DAILY_KEY="dev-key"; $env:PORT="3499"
node D:\Code\Claude\magpie-linkai-daily\index.mjs
# 另开一个窗口：
curl.exe -s -H "x-linkai-key: dev-key" http://127.0.0.1:3499/api/status
```

判定标准：无口令 `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:3499/api/status` 返回 `401`；带口令返回 `200` 且 `"settings":{"autoCheckin":true,"checkinTime":"00:05",...}`；`curl.exe -s http://127.0.0.1:3499/ | Select-String "__KEY__"` 能匹配到随机口令。

```powershell
# 3) 在 magpie 里真实加载（已验证：plugin add 后日志出现 listening on http://127.0.0.1:3499/）
& "E:\apps\magpie\magpie.exe" plugin add "D:\Code\Claude\magpie-linkai-daily"
& "E:\apps\magpie\magpie.exe" plugin list | Select-String -Context 0,1 "magpie-linkai-daily"
```

真实站点错误信封实测（只读、无凭据）：

```text
login-bad    -> LinkaiError 401 401 INVALID_CREDENTIALS | invalid email or password
checkin-get  -> 401 INVALID_TOKEN | Invalid token
me-bad       -> 401 INVALID_TOKEN | Invalid token
```

---

## 五、回滚

1. 卸载插件：`& "E:\apps\magpie\magpie.exe" plugin rm "D:\Code\Claude\magpie-linkai-daily"`（若用 github 规格安装则 `plugin rm github:soehi/magpie-linkai-daily`）。
2. 删除状态文件：`Remove-Item "$env:USERPROFILE\.config\magpie\linkai-daily.json" -ErrorAction SilentlyContinue`。
3. 如安装时插件列表被改动，可从备份恢复：`Copy-Item D:\Code\Claude\_backup-magpie-config\plugins.json "$env:USERPROFILE\.config\magpie\plugins.json" -Force`（同一备份目录还有 `plugins.yml`）。
4. 项目目录本身：`Remove-Item -Recurse -Force D:\Code\Claude\magpie-linkai-daily`。
5. 停止手动起的服务：结束对应 `node` 进程，或直接关 magpie。

## 许可

MIT，见 [LICENSE](LICENSE)。本项目与 LinkAI / token.cdn01.us 官方无关，仅调用其公开前端使用的 API。
