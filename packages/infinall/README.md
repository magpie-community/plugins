# magpie-infinall

Use your own [Infinall](https://app.infinall.ai) chat account as a magpie / OpenCode provider.

This plugin translates OpenAI-compatible `/v1/chat/completions` requests into Infinall's private web chat protocol:

- `POST /api/v1/chat/api/chat` multipart/form-data starts a run.
- `GET /api/v1/chat/api/runs/{run_id}/events?after=...` streams SSE.
- String `data:` frames become OpenAI `content` deltas.

## Install

Use this folder as a local magpie plugin package:

```text
outputs/magpie-infinall
```

## 登录 / Sign-in

### 复制地址/token：最接近 AWS Quick

插件的第一项是 **登录后粘贴地址/token（最接近 AWS Quick）**：

1. 插件会在你的默认浏览器打开 `https://app.infinall.ai/?login=true`；如果不是 Chrome，把这个链接复制到 Chrome。
2. 登录 Infinall。
3. 如果地址栏出现带 `handoff=` 的完整地址，复制整段地址粘贴回 magpie；也可以直接粘贴 `accessToken` / `Bearer token`。

插件能识别完整 URL、query string、JSON 或纯 token，例如：

```text
https://app.infinall.ai/home?handoff=...
handoff=...
Bearer ...
```

必须说明一个限制：当前 Infinall 网页前端只消费 `?handoff=`，但没有公开入口会在登录后主动生成这种地址；而且 `handoff` 本身是 accessToken，不是 refresh/session token。所以这个方式 UX 最接近 AWS Quick，但 token 过期后仍要重新粘贴。想自动续期、不复制，用下一种方式。

### 自动续期：当前 Chrome 登录态

1. 插件登录方式选 **当前 Chrome 登录态（自动续期）**。
2. magpie 会在你当前 Chrome 打开 Infinall；如果你已经登录，什么都不用做。
3. 插件读取本机 Chrome Cookie 数据库里的 HttpOnly `infinall_session`，再调用 `/api/v1/auth/refresh` 换取临时 accessToken。

不需要打开 DevTools，不需要复制 Cookie，也不需要把邮箱验证码贴给插件。

macOS 第一次会阻止读取 Chrome Cookie 数据库或 `Chrome Safe Storage` 钥匙串；这是系统安全边界。按弹窗允许/始终允许，或到 **系统设置 → 隐私与安全性 → 完全磁盘访问权限/文件与文件夹** 给运行 magpie 的终端/Codex 授权后重试。授权一次后就不需要再复制任何东西。

### 兜底：独立浏览器登录（不用复制）

如果你不想授权读取当前 Chrome 数据，可以选 **独立浏览器登录（兜底，不用复制）**。magpie 会打开一个独立的 Chrome/Edge 登录窗口；你在里面正常登录，插件通过该窗口自己的 DevTools Cookie 接口读取 `infinall_session` 并自动关闭窗口。这个方式仍不需要复制，但要重新登录一次。

### 备选：Google 一键登录（手动粘贴）

如果你能拿到 Google Identity Services 返回的 `credential` / `idToken`，可以选 **Google 一键登录（手动粘贴）**，把该字符串或包含它的 JSON 粘贴进去。插件会调用 `/api/v1/auth/google` 换取 Infinall 会话。

### 备选：邮箱验证码登录

1. 插件登录方式选 **邮箱验证码登录（备用）**。
2. 输入 Infinall 注册邮箱；插件会调用 `/api/v1/auth/identify` 发送验证码。
3. 打开邮箱，复制验证码。
4. 粘贴到 magpie 弹出的输入框里。插件会调用 `/api/v1/auth/verify` 完成登录。

如果服务端只返回临时 `accessToken`，这个登录会在 token 过期后要求重新登录；如果服务端同时种下 `infinall_session` Cookie，插件会自动用 `/api/v1/auth/refresh` 续期。

### 兜底：粘贴 Cookie

仅在验证码登录不可用时使用：

1. Open `https://app.infinall.ai` in Chrome and sign in.
2. Open DevTools → Application → Cookies → `https://app.infinall.ai`.
3. Copy the cookie header, or at least `infinall_session=...`.

“完整 Cookie 头”指的是形如：

```text
infinall_session=...; infinall_auth_flag=...; auth_status=...
```

粘贴时不需要带 `Cookie:` 前缀，带了插件也会自动剥掉。

### 临时：粘贴 accessToken

如果你已经从网页里复制了 `accessToken`，可以用 **粘贴 accessToken**。它不能自动刷新；过期后需要重新粘贴。

## Options

Optional plugin options (`magpie plugin options infinall '{...}'`):

- `apiOrigin`: API origin, default `https://api.infinall.ai`
- `appOrigin`: web app origin, default `https://app.infinall.ai`
- `chatOrigin`: full chat API base, default `<appOrigin>/api/v1/chat`
- `workspaceId`: fixed workspace id
- `userAgent`: HTTP user agent
- `timezone`: value sent as `time_zone`, default `America/Los_Angeles`
- `webSearch`: set `false` to disable `web_search=true`, default `true`

## Notes

- This uses Infinall's private web interface, not an official public API.
- Requests count against the account's own Infinall credits/quota.
- If Infinall changes the frontend protocol or adds stricter WAF checks, the plugin may need updating.
