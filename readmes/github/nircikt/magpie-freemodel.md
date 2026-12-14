# FreeModel（精简版）

把 **freemodel.in** 接进 magpie：登录、`/v1` 反代、额度卡片、签到回读。

精简版只做 provider：**不导出 tool 钩子**，所以 magpie 不会把它挂成 MCP 工具服务器，
agent 的工具列表里不会多出 `status` / `unlock` / `usage` / `referral` / `keys` / `register`。

> 站点：https://freemodel.in · API：`https://freemodel.in/v1`（OpenAI 兼容）
> 插件 id：`freemodel` · provider 名：FreeModel

---

## 它能干什么

| 能力 | 说明 |
|---|---|
| **四种登录** | ① 粘贴 `fm_` API Key（最快）② 浏览器授权（Google 登录 / 已登录会话导入）③ 邮箱 + 密码（**自动解滑片拼图**）④ 直接注册新号（同样自动解拼图，注册完自动拿到 Default API Key） |
| **模型反代** | `/v1/chat/completions`（含 SSE 流）、`/v1/models` 原样透传；错误面翻译成可执行提示 |
| **1M 免费额度** | `auth.usage` 读 `/api/telegram/status`，额度卡片显示 allowance / used / 剩余；未解锁时给出 Telegram 验证深链 |
| **签到 hook** | 站点没有每日领取端点，这里**不造假签到**：只回读「本月剩余额度 / 未解锁提醒 / 30 天刷新」 |
| **动态模型目录** | `provider.models` 走 `/v1/models`，失败回退静态表（10 分钟 TTL） |

---

## 逆向出来的接口契约（2026-12-07 实测，真实注册账号跑通）

```
GET  /login | /register               HTML，含 name="_token"（Laravel CSRF）
GET  /captcha/new                     {id,bg,piece,y,w,h,size}；服务端不给缺口 x
POST /captcha/verify                  {id,x,trail:[[ms,px]…]} -> {ok:true,token}
POST /register                        _token,name,phone,email,password,password_confirmation,captcha_token
POST /login                           _token,email,password,remember,captcha_token
GET  /dashboard/api-keys              HTML 内联 keys 数组（含 fm_ 明文，注册即自动生成 Default API Key）
GET  /api/telegram/status             {success,verified,stage,tokens_allowance,tokens_used}
GET  /dashboard/usage/data?range=7d   {series:[{t,label,requests,tokens,input,output,cached,reasoning,cost,errors}]}
GET  /dashboard/usage/logs?range=&page=
GET  /dashboard/referral              HTML，含 register?ref=FM-xxxxxx
POST /dashboard/referral/claim        {code}
POST /logout
```

**拼图求解**：`/captcha/new` 只给缺口 y 与块尺寸，x 要自己算。缺口比周围更暗，
左边界竖直梯度最大：

```
score(x) = |grad(x)| + 3 * max(0, mean(left 12 cols) - mean(right 12 cols))
```

纯 JS 实现（`src/png.mjs` 手写 PNG 解码 + `src/captcha.mjs` 求解），**实测多次 100% 命中**，
提交时带拟人轨迹 `trail`。

**免费档硬约束**（官网 /docs/free-plan）：1,000,000 tokens / 30 天、30 RPM、400K TPM、
并发 3、单请求 prompt ≤128K、**必须先做一次 Telegram 验证**。免费模型（2026-12-10 复核 `/v1/models`）：
`gpt-6.2-astra`（1.5× 计费）、`claude-haiku-5.5`、`glm-5.3-flash`、
`deepseek-v4.1-flash-1017`、`grok-4.7`。
（`gpt-6-luna` 已于 2026-12-10 被站点下线，静态兜底表已同步；真实目录始终以 `/v1/models` 为准。）

---

## 安装

```bash
magpie plugin add github:nircikt/magpie-freemodel
magpie provider on freemodel
```

或者本地目录：

```bash
magpie plugin add "D:\\path\\to\\magpie-freemodel"
magpie provider on freemodel
```

## 登录

magpie → Providers → FreeModel → 四选一：

1. **粘贴 `fm_` API Key**：仪表盘 → API keys 复制，最快，不用密码。
2. **浏览器授权（Google 登录 / 已登录会话导入）**：在浏览器走 `https://freemodel.in/auth/google/redirect`，
   登完把 `PHPSESSID=…; fm_remember=…` 这整行会话 Cookie 贴进来，插件自动取出 Default API Key + Telegram 状态。
   （会话识别只认 `PHPSESSID` 与 `fm_remember` 这两个；站点另发的 `fm_td` 不是会话凭据，贴了也不会被采用。）
   适合 Google 注册的号，也适合任何已在浏览器登录的号。
3. **邮箱 + 密码**：插件自动解拼图、建会话、读出 Default API Key。
4. **注册新账号**：给邮箱 + 密码（+ 可选显示名），插件自动注册并登录。

> **站点没有 Telegram 登录**（实测：`/auth/telegram` → 302 `/login?auth=telegram`，登录页只渲染
> `/auth/google/redirect`；`/auth/telegram/redirect` 是 404）。Telegram 在该站只做「验证解锁 1M」和通知，
> 所以「用 Telegram 登录」这条路在上游就不存在；要接入 Google 注册的号，用第 2 种方式。
>
> 站点会拒一次性邮箱域（mailinator 之类直接报 `Temporary or disposable email domains are strictly not allowed`）。

## 解锁 1M 免费额度（唯一的“活动”）

登录后额度卡片会显示 Telegram 验证状态；未解锁时签到 hook 会给出
`https://t.me/FreeModels_bbot?start=verify_fm_<uid>_<hash>` 深链。
在 Telegram 打开 → 点 Start → bot 回 Verified。验证归 bot 那一侧，插件替不了你，
但验证完额度卡片与签到立刻能看到 `allowance=1,000,000`。

**实测状态（2026-12-10）**：验证后 `verified:true / allowance=1,000,000`，
`claude-haiku-5.5`、`glm-5.3-flash` 非流式 200（约 2.5–3.2 s），流式 200 正常分块；
目录实读 5 个模型（`gpt-6-luna` 已下线）。

## 错误码翻译

| 上游 | 插件返回 | 含义 |
|---|---|---|
| `401` | `session_expired` | Key 被吊销/轮换，重新登录 |
| `403 telegram_verification_required` | `429 telegram_verification_required` | 先在 Telegram 验证解锁 |
| `403 upgrade_required` | `429 upgrade_required` | 该模型不在免费档 |
| `429` | `429 rate_limited` | 30 RPM / 400K TPM / 3 并发 |
| `402` | `429 rate_limited` | 额度不足 |

## 自检

```bash
node scripts/check.mjs                       # 交付前契约自检（29 项：manifest/图标/单工厂/模型声明/无 tool 钩子/无本机路径/无明文密钥）
node --test tests/*.test.mjs                 # 95 条回归单测（relay 错误映射、max_tokens 兜底、目录缓存、usage 缓存、登录链路）
node scripts/live-check.mjs <session.json>   # 真实站点跑：拼图→登录→Key→额度钩子，再真跑 relay /v1/models 与 /v1/chat/completions
```

> `scripts/check.mjs` 的「无明文密钥」与「无本机路径」两条是按真实 key 形态（`fm_<hex>`，无 `live_`/`test_`
> 中缀）和任意盘符配的正则，别为了图省事改回去——改窄了就变成假通过，反而给后续改动放行。

**已知上游行为**（实测，已固化进代码）：

- 推理型模型（GLM 等）`max_tokens` 给小了会 `200 + empty_answer`；插件自动抬到 256 重试一次。
- 上游挂起：非流式 300 s 整包超时、流式 120 s 空闲看门狗，都会主动断开并给明确错误码。
- `POST /chat/completions` **只在 `empty_answer`（上游明确未产出）时重试一次**，连接失败/5xx/超时一律不重发（避免双倍计费）。

## 免责声明

非官方插件，与 freemodel.in 无关联。免费额度、模型名单、限速以站点为准，随时可能变；
密钥只存在本机 `~/.config/magpie/`，请勿把带密钥的配置文件提交到仓库。

## License

MIT
