# magpie 的 Infinall 插件

把 [Infinall](https://app.infinall.ai) 的七个前沿模型接进 magpie：

```
Claude Opus 5.5 · Claude Sonnet 5.5 · Claude Fable 5.2
GPT-6.2 Astra · GPT-6.2 Sol · GLM 5.3 · Kimi K3.1 Pro
```

**两种登录方式，选一个就能用：**

| 方式 | 你做什么 | 之后走哪条路 |
|---|---|---|
| **浏览器登录 Infinall**（推荐） | 卡片上点一下，弹出一个全新临时 profile 的 Chromium，你登录完窗口自己关 | 插件**直连** `app.infinall.ai`，不依赖任何外部服务 |
| **infinall-bridge key** | 自己跑 [infinall-bridge](https://github.com/keicodex/infinall-bridge)，把它的 `bridge_key` 粘进来 | 请求经本地桥（127.0.0.1:18612），桥负责 multipart→SSE 翻译与 tool-call shim |

## 装法

```bash
magpie plugin add Johorion/magpie-infinall     # 或本地目录 / npm 包
```

装完在 magpie 里加一个 Infinall 账号，点「浏览器登录 Infinall」，在打开的窗口里登录 `app.infinall.ai`（邮箱 + 验证码），窗口自动关闭后插件会验一次 token 再存。

## 它到底在说什么协议（逆向结论）

这不是猜的 —— 是从 `app.infinall.ai` 的 41 个 Next.js chunk 里还原、并和 `infinall-bridge` 的 `app.py` 对照过的：

```
① 认证   POST https://app.infinall.ai/api/v1/auth/refresh
         Cookie: refresh_token=<rt>          →  { data: { accessToken } }
         Set-Cookie: refresh_token=<新值>      ← 每次刷新都轮换，丢了就丢账号

② 发送   POST https://app.infinall.ai/api/v1/chat/api/chat   (multipart/form-data)
         Authorization: Bearer <access>      →  { run_id }
         字段: message, conversation_id, model, history(JSON), doc_ids,
               user_seq, brand_id, web_search, title, time_zone

③ 读流   GET  .../api/v1/chat/api/runs/<run_id>/events?after=<游标>
         text/event-stream；data: 行是 JSON —— 字符串是正文片段，对象是事件
```

上游的 22 种事件里，本插件消费这四个：

| 事件 | 拿来做什么 |
|---|---|
| 正文（字符串） | 直接当 delta 发出去 |
| `{type:"model"}` | 响应里的 `model` 换成**实际服务的那个**（上游有 fallback 链，这才是真的） |
| `{type:"context"}` | `{used}` → `usage.prompt_tokens` |
| `{type:"credits"}` | `{used}` → `usage.credits`（上游自己的账，非 OpenAI 字段） |
| `{type:"run_end"}` / `{type:"error"}` | 收尾 / 报错 |

**上下文是真传的**：`history` 是 multipart 字段，前端把历史一起发上去，所以 magpie 发多少它就看多少 —— 不像那些只吃最后一句话的平台。

## 局限（先读再决定用不用）

### 1 · 上下文窗口是**猜的**，不是上游给的

`GET /api/v1/chat/api/models` 返回的模型对象只有这些字段：

```json
{ "id":"claude-opus-5-5", "name":"Claude Opus 5.5", "provider":"Anthropic",
  "tag":"…", "fallbacks":[…], "locked":false }
```

**没有 `context`、没有 `max_tokens`。** 所以插件里声明的 200k / 256k / 128k 是按模型家族惯例填的**保守值**，不是实测、也不是上游承诺。

真实传输方式（从 bundle 里挖出来的）：前端**不截断** `history`，只过滤报错和空消息；超长对话靠服务端的 `summary` 事件压成摘要（`{type:"summary", text, through, hash}`）。所以「能塞多少」实际由模型自身窗口 + multipart 上传体积决定，插件这边不设限。

### 2 · 有两层限流，其中一层就是「风控」

| | 应用层 | CloudFront / WAF 层 |
|---|---|---|
| 证据 | `x-ratelimit-limit-expensive: 30`、`reset: 60` | `via: xxx.cloudfront.net`、`x-cache: Error from cloudfront`、**body 为空** |
| 影响 | 每分钟 30 次「贵」请求 | 连 `/api/settings` 这种只读接口都 429 |
| 冷却 | 60 秒 | 几分钟到十几分钟 |

插件默认开 **风控保护**：滑动窗口限速 **10 次/分钟**（不到上限三分之一）+ 每请求 0–400ms 随机抖动 + 补齐 `origin` / `referer` / `sec-ch-ua` / `sec-fetch-*` / `accept-language` 这些浏览器会带的头。关掉会快，但更容易被 WAF 拦。

**连着压测一定会撞墙**，这不是插件坏了。撞了等 2–3 分钟，别连续重试（重试只会把冷却拖长）。

### 3 · 没有原生工具调用

上游把 multipart 里的 `tools` 字段**静默忽略**（bridge 作者 2026-12-01 实测）。所以模型声明 `toolcall: false`：在 Claude Code / Codex 里它只能**用文字告诉你改什么**，不会自己动文件。

桥模式（粘 `bridge_key`）有 prompt 级 shim（模型吐 ` ```tool_call ` 块再翻成 OpenAI `tool_calls`），**浏览器登录的直连模式没有**。

### 4 · 不收图片 / 文件

`capabilities.input.image = false`，发图直接 400。

### 5 · 速度差得离谱

同一句话实测：`Opus 5.5` / `Sonnet 5.5` 6–11 秒，**`Fable 5.2` 24 秒**。选 Fable 前先想清楚是不是真要它。

### 6 · `refresh_token` 每次刷新都轮换

插件会把新值写回账号和磁盘缓存（`~/.cache/magpie/infinall-login.json`）。但如果你在别处也用同一个 refresh_token（比如自己在跑 `infinall-bridge`），两边会互相顶掉，表现就是莫名其妙掉登录。

### 7 · 额度只能看到「余额 + 授信」

- `GET /api/v1/credits/balance` → `{free_credits, pro_credits, total, is_negative}`（60 秒缓存）
- `GET /api/v1/credits/transactions` → 流水，用来算授信总额（`transaction_type=grant` 累加，10 分钟缓存）
- 进度条是 `used = 授信 - 余额`，**不是余额型窗口** —— 只给 `balance` 会被宿主归一化成 `text:true, aside:true`，卡片显示「暂时无法获取额度」且路由跳过这个号

### 8 · 登录会留一个 profile 在磁盘

`%TEMP%\infinall-login-profile`（存登录态，用于宿主超时后秒重试）。要清干净就删这个目录 + `~/.cache/magpie/infinall-login.json`。

### 9 · 桥只在 localhost

`infinall-bridge` 的设计就是绑 `127.0.0.1:18612`，别直接暴露到公网。要跨机用就自己在前面加反向代理 + 鉴权。

## 开发

```bash
node --test          # 416 项
node scripts/check.mjs   # 45 项契约检查
```

## 许可

MIT
