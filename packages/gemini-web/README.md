# Gemini 网页版 (Gemini web app)

**This is not Google's Gemini API.** It is the Gemini web app,
gemini.google.com, on your Google account (or on none), used the way the
app's own page uses it. Text only; the client's tools are asked for as
text. Unofficial: Google can change or stop it at any time.

## Docker

The stock Magpie image has no browser. The [Compose example](docker/compose.yaml)
adds Chromium and a private noVNC desktop. It also applies
[`docker/chromium-seccomp.json`](docker/chromium-seccomp.json): Docker's default
seccomp profile blocks the namespace calls Chromium's sandbox makes. The profile
is Docker's default plus those calls. Regenerate it from your Docker's default
profile if a later Chromium fails to start. The desktop controls the container's browser, so restrict it to one
trusted operator. Keep the ports on loopback. The desktop traffic is unencrypted.

For an existing deployment, stop the old container and set `MAGPIE_VOLUME`
to its named `/config` volume (default: `magpie`). For a bind mount, keep
that mount in Compose instead. Retain your gateway settings.

```sh
cd packages/gemini-web
export GEMINI_VNC_PASSWORD="$(openssl rand -base64 6)"
docker compose -f docker/compose.yaml up -d --build
docker compose -f docker/compose.yaml logs magpie
```

On a remote host, forward the two UI ports from your computer:

```sh
ssh -N -L 3430:127.0.0.1:3430 -L 6080:127.0.0.1:6080 user@server
```

1. Open the Magpie Web link from the logs using `127.0.0.1:3430`. Keep its access key private.
2. Install or update Gemini Web to 0.2.2. Select **在容器的 Chromium 窗口登录 Google 账号**.
3. Open the link. Use the value of `GEMINI_VNC_PASSWORD` to connect to the desktop, then sign in to Google in Chromium. The window stays open for 15 minutes; on a slow link, set `GEMINI_WEB_LOGIN_TIMEOUT_MIN` (1 to 60).
4. When the window closes, return to Magpie and send a message. The browser profile persists under `/config/magpie/gemini-web-browser` for automatic renewal.

**Live check (optional):** Before `up`, with the same environment and SSH
tunnel, run this from `packages/gemini-web`. It needs port 6080 free. Open
the printed link and sign in. The check uses a temporary profile, reads the
account's model picker and spends one request to check for a `pong` reply.

```sh
docker compose -f docker/compose.yaml run --rm --build \
  -p 127.0.0.1:6080:6080 -e NODE_OPTIONS=--max-http-header-size=65536 \
  -v "$PWD:/plugin:ro" magpie node /plugin/docker/verify.mjs
```

The mount gives the check the plugin's own files. Without it the container
reports `Cannot find module '/plugin/docker/verify.mjs'`.

`NODE_OPTIONS` is needed because Gemini answers with about 26 KB of headers,
above Node's 16 KB limit. Magpie itself runs plugins on Bun, which has no such
limit.

## How it works

1. **Sign in.** "在单独的浏览器窗口登录 Google 账号" opens Chrome (or Edge,
   Chromium, Brave) with a profile of the plugin's own, under
   `~/.config/magpie/gemini-web-browser/<id>` (`%LOCALAPPDATA%\magpie\gemini-web-browser`
   on Windows), at Google's sign-in page. The browsers are found in their
   standard install locations (on Windows: Chrome, Edge and Brave; on macOS
   and Linux: all four); when two or more are installed, the plugin asks
   which to open. You sign in there yourself; the plugin never sees your
   password. The window stays open through the
   pages Google may show after the password (recovery options, passkeys,
   consent) until a tab is on gemini.google.com and the profile holds
   Google's session cookies (`__Secure-1PSID`, `__Secure-1PSIDTS`). The
   plugin reads the google.com cookies through that browser's DevTools
   endpoint on 127.0.0.1 (and the tabs' addresses from its target list,
   attaching to none), reads Gemini's page with them, and closes the window
   once Gemini takes them as signed in. A window closed early still gets
   that one read. Your everyday browser is not touched.

   "不登录使用" needs no account: Google then serves the model it gives
   visitors (3.5 Flash-Lite on 2026-11-19).
2. **Each request** is one POST to the app's own `StreamGenerate`
   endpoint, with the whole request (system prompt, tools, every turn)
   inline as one message, in a temporary chat. Google still lists some
   temporary chats in your Gemini history, as an entry that won't open, so
   once the reply has ended the plugin deletes the chat it made, the way
   the app's own Delete does (`GzXR5e`); a delete that fails never fails
   the request. The reply is read as it streams and given back as an
   OpenAI chat completion (SSE or whole). The page's tokens (`SNlM0e`,
   `cfb2h`, `FdrFJe`) are read from `/app` once and kept, not fetched
   before every request. After 15 minutes they are still sent, for up to
   six hours, while `/app` is read again in the background, so a request
   after a pause doesn't wait for the page; a token Google refuses is
   replaced and the request sent once more. Requests, and the model list,
   that need the page at the same time share one read.
3. **Tools** are asked for as `<tool_call>{"name": …, "arguments": …}</tool_call>`
   blocks and given back as `tool_calls`. In a tool loop 4 Neon has
   answered "本轮可用工具调用次数已耗尽" (tool calls used up this turn)
   instead of the next call, taking the client's tools for the web app's
   own, which have limits. The prompt says they have none, and a short
   reply that says so anyway, with no call, is asked for once more with a
   correction; it is never shown. To tell, the first 240 characters of a
   reply with tools are held until they are known not to say it.
4. **Keeping the sign-in.** Cookies Google renews on its replies are saved
   back to the account. Every ten minutes the short-lived cookie is renewed
   the way the app's page does it (`RotateCookies`). When Google takes the
   cookies as signed out, the plugin renews them once more, and then opens
   the same profile again without a window, where that browser renews them
   itself. Only when that fails too are you asked to sign in again.

## Models

Signed in, the list is your account's own model picker (the `otAQ7b` call
the page makes), named `gemini-` plus the picker's name: `gemini-auto`,
`gemini-3.6-flash`, `gemini-3.1-pro`, and whatever your plan shows. Before
it has been read the plugin offers Auto, 3.6 Flash and 3.1 Pro. While the
list can't be read, a request for a model the plugin knows (those three,
`gemini-neon` and `gemini-carbon`) is sent and Google decides; any other
model is refused with why the list wasn't read. A visitor gets
`gemini-auto` only.

Google decides what is served: on a free account Auto was served as
"4 Hydrogen" whichever model was asked for.

## Why it is faster than going through a local backend

There is no second process, no file upload and no retry sleep: one HTTPS
request per chat request, streamed straight back. Measured on 2026-11-19:
the first text came about 3.5 s after the request signed in (in the app's
own page), and 7 to 8 s as a visitor through this plugin (14 s for the
first request, which also reads the page). Most of that is Google's own
time to start answering.

## Limits

- Prompts over 600,000 characters are refused with HTTP 413 before they are
  sent. Measured: 315K characters were answered in full, 900K came back but
  ignored the request, and 1.8M was refused by Google (error 3).
- Google's refusal (error 3) also comes back when the model is not on your
  plan or requests come too fast; the message says so.
- When Gemini fails to answer, it writes a fixed text as the reply ("I
  encountered an error doing what you asked. Could you try again?" and
  others) with HTTP 200, or an error code in the reply (1030 busy, 1031
  storage full, 1033 verification, 1037 usage limit, 1052 model
  unavailable, 1060 network blocked, 1061 model not on the account).
  Either goes back as an HTTP error that says which, never as the model's
  text. Only 1037 says a usage limit.
- Two requests at a time per account.
- Text only: images and files in a request are left out.

## Not tried

- A real Google sign-in through the plugin's window. The flow, the cookie
  read and the request are tested with Google's real replies; a sign-in
  itself was not made, and Google may refuse to sign in a browser that
  has a DevTools port open ("This browser or app may not be secure"). If
  it does, say so in an issue.
- Whether the browser's device-bound sessions (DBSC) stop `RotateCookies`; the
  windowless renewal is there for that case.
- Thinking output and paid-plan models (4 Carbon, 4 Neon).
- The delete after each reply against a real account: its request is the
  one the app and gemini-webapi send, and was not sent from here.

## Monthly Gemini API credits

In magpie versions with account card actions, select **AI Studio API credits**
on a signed-in Gemini Web card. Confirm to open [Google's instructions](https://aistudio.google.com/docs/google-ai-plans)
in your default browser. Check that the browser is signed in as the primary
Google AI Pro or Ultra subscriber. It may use a different account from the
plugin's separate browser profile. The button shows no eligibility or balance.

In AI Studio, select **Claim monthly credits** or **Redeem**. For the first
claim, choose the project and billing account, review the terms and redeem.
New Prepay accounts require a minimum $5 deposit.
Leave **Auto-apply future Google Developer Program credits to this billing account**
checked so Google applies future monthly grants automatically.

To use the credits for code generation, enter the project's paid AI Studio key
in magpie's **Google Gemini** preset (`google`). Usage beyond the credits may
incur charges. Requests to `gemini-web` still use the web app.

## Settings

- `GEMINI_WEB_BROWSER`: the browser to open, when it isn't found.
- `GEMINI_WEB_PROFILE`: where the plugin keeps its browser profiles.
- `GEMINI_WEB_DESKTOP_URL`: the private page displaying the same desktop
  as Chromium. Use HTTPS or HTTP on loopback. The example image sets this.
- `GEMINI_WEB_LOGIN_TIMEOUT_MIN`: minutes the sign-in window waits for the
  account. 1 to 60; 15 with a remote desktop, 5 otherwise.

---

## 中文

**这不是 Google 的 Gemini API**，而是 Gemini 网页版（gemini.google.com），按网页自己的方式调用。只支持文本，客户端的工具以文本方式调用。非官方，Google 随时可能改动。

### Docker

官方 Magpie 镜像没有浏览器。[Docker Compose 示例](docker/compose.yaml) 在官方镜像上安装 Chromium 和 noVNC，并应用 [`docker/chromium-seccomp.json`](docker/chromium-seccomp.json)：Docker 默认的 seccomp 配置会拦截 Chromium 沙箱创建命名空间的调用，该文件是在默认配置上补充这些调用。Chromium 升级后若无法启动，请以所用 Docker 的默认配置为基准重新生成。远程桌面能操作容器内的浏览器，仅供受信任的管理员单独使用。桌面流量未经加密，请保持端口仅绑定回环地址。

迁移已有部署时，先停止旧容器。将 `MAGPIE_VOLUME` 设为原来挂载到 `/config` 的卷名（默认 `magpie`）。如果原来挂载的是宿主机目录，请在 Compose 中沿用原挂载和网关配置。

```sh
cd packages/gemini-web
export GEMINI_VNC_PASSWORD="$(openssl rand -base64 6)"
docker compose -f docker/compose.yaml up -d --build
docker compose -f docker/compose.yaml logs magpie
```

远程部署时，在自己的电脑上建立 SSH 隧道：

```sh
ssh -N -L 3430:127.0.0.1:3430 -L 6080:127.0.0.1:6080 user@server
```

1. 打开日志中的 Magpie Web 链接，地址使用 `127.0.0.1:3430`。请妥善保管链接中的访问密钥。
2. 将 Gemini 网页版插件安装或更新到 0.2.2，选择“在容器的 Chromium 窗口登录 Google 账号”。
3. 打开登录链接，用 `GEMINI_VNC_PASSWORD` 的值连接远程桌面，在 Chromium 中登录 Google 账号。无需复制 Cookie。窗口默认等待 15 分钟；网络较慢时用 `GEMINI_WEB_LOGIN_TIMEOUT_MIN` 调整（1 到 60 分钟）。
4. 窗口自动关闭后，返回 Magpie 发送消息。插件在 `/config/magpie/gemini-web-browser` 保留浏览器配置，供后台续期使用。

**真实账号验收（可选）**：在 `up` 之前设置上述环境变量和 SSH 隧道，确认 6080 端口空闲。在 `packages/gemini-web` 目录执行以下命令，打开输出的链接并登录。验收使用临时浏览器配置，读取账号模型列表，再消耗一次请求检查是否收到 `pong` 回复。

```sh
docker compose -f docker/compose.yaml run --rm --build \
  -p 127.0.0.1:6080:6080 -e NODE_OPTIONS=--max-http-header-size=65536 \
  -v "$PWD:/plugin:ro" magpie node /plugin/docker/verify.mjs
```


Gemini 的响应头约 26 KB，超过 Node 默认的 16 KB 上限，所以需要 `NODE_OPTIONS`。Magpie 自己用 Bun 运行插件，没有这个限制。

挂载把插件自身的文件提供给验收脚本，缺少挂载时容器会报 `Cannot find module '/plugin/docker/verify.mjs'`。

### 登录与请求

- **登录**：在插件自己的浏览器配置（Chrome / Edge / Chromium / Brave，不影响你平时的浏览器；装了两个及以上时先问用哪个）里，由你自己登录 Google 账号；插件不接触密码，登录后通过本机 127.0.0.1 的 DevTools 读取 google.com 的 Cookie 并关闭窗口。也可以不登录，以访客使用（目前是 3.5 Flash-Lite）。
- **请求**：每个请求是对网页版 `StreamGenerate` 的一次 POST，整段请求放进一条消息，用临时对话；Google 仍会把部分临时对话列进 Gemini 历史（打不开的一条），所以回复结束后插件会用网页自己的删除（`GzXR5e`）删掉这次请求建的那条对话，删除失败不影响请求。边生成边返回。页面令牌读一次后留着，不会每次请求都去取；过了 15 分钟仍照用（最多六小时），同时在后台重新读 `/app`，所以停了一阵后的请求不用等页面；Google 不认的令牌会换新的再发一次。同时需要页面的请求和模型列表共用一次读取。没有本地后端、没有文件上传、没有重试等待。
- **保持登录**：Google 回复里更新的 Cookie 会存回账号；每十分钟按网页的方式续期；失效时先续期，再无窗口地打开同一个配置让浏览器自己续期，都不行才请你重新登录。
- **工具**：4 Neon 在工具循环里会回"本轮可用工具调用次数已耗尽"而不发下一个调用，把客户端的工具当成了网页版自带、有次数限制的工具。提示词里写明这些工具没有次数限制；仍这样回、又没有调用的短回复，会带上纠正再请求一次，不会显示出来。为此带工具的回复前 240 个字符会先留住，确认不是这句再发出。
- **模型**：登录后读取你账号自己的模型选择器（`otAQ7b`）。读不到时，插件认识的模型（内置三个和 `gemini-neon`、`gemini-carbon`）照常发给 Google，由 Google 决定；其他模型会被拒绝，并说明列表为什么没读到。
- **限制**：超过 60 万字符的请求直接返回 413；每个账号同时两个请求；图片和文件不会发出。
- **出错时**：Gemini 没生成出回答时会用固定文字当回复（如 "I encountered an error doing what you asked. Could you try again?"，HTTP 200），或在回复里带错误码（1030 服务器繁忙、1031 存储已满、1033 需要验证、1037 用量到顶、1052 模型不可用、1060 出口被限、1061 账号不支持该模型）；插件都按 HTTP 错误返回并说明原因，不会当成模型的回答。只有 1037 是用量到顶。
- **没试过**：用插件的窗口真实登录 Google（Google 可能拒绝开着 DevTools 端口的浏览器登录，遇到请提 issue）；DBSC 是否会挡住续期；思考输出和付费模型。

### 每月 Gemini API 抵扣金

在支持账号卡片操作的 magpie 中，点击已登录的 Gemini 网页版账号卡片上的 **AI Studio API 抵扣金**，确认后在默认浏览器打开 [Google 领取说明](https://aistudio.google.com/docs/google-ai-plans)。默认浏览器与插件的独立浏览器可能登录了不同账号，请核对当前账号是否为 Google AI Pro 或 Ultra 主订阅账号。按钮不显示领取资格或余额。

首次领取时，在 AI Studio 中选择 **Claim monthly credits** 或 **Redeem**，再选择项目和结算账号，阅读条款并自行确认领取。新建 Prepay 结算账号至少需要预付 5 美元。保留 **Auto-apply future Google Developer Program credits to this billing account** 选项，Google 会自动将后续每月的抵扣金计入该结算账号。

要用抵扣金生成代码，请在 magpie 内置的 **Google Gemini**（`google`）中填入该项目的付费 API Key。超出抵扣金的用量可能产生费用。`gemini-web` 仍使用网页版额度。
