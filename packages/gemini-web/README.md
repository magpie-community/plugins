# Gemini 网页版 (Gemini web app)

**This is not Google's Gemini API.** It is the Gemini web app,
gemini.google.com, on your Google account (or on none), used the way the
app's own page uses it. Text only, but for a Google Workspace account; the
client's tools are asked for as text. Unofficial: Google can change or stop it at any time.

## How it works

1. **Sign in.** "在单独的浏览器窗口登录 Google 账号" opens Chrome (or Edge,
   Chromium, Brave, Thorium) with a profile of the plugin's own, under
   `~/.config/magpie/gemini-web-browser/<id>` (`%LOCALAPPDATA%\magpie\gemini-web-browser`
   on Windows), at Google's sign-in page. The browsers are found in their
   standard install locations (on Windows: Chrome, Edge, Brave and Thorium; on macOS
   and Linux: all of them). When two or more are installed, the plugin asks
   which to open; the list starts with **自动选择** (automatic), which keeps
   following the default configuration and browser. A browser picked from
   the list is saved with the account and used for its renewal. With one
   browser, or none, the window opens or the missing-browser error appears
   straight away. Sign in yourself in the dedicated window and follow any
   Google prompts until Gemini shows you are signed in. Then **quit that
   browser instance completely** within the sign-in timeout (eight minutes
   by default). On macOS, press **Cmd+Q** in the dedicated browser because
   closing the last window can leave its process running.

   The manual sign-in runs without a DevTools connection. After the browser
   exits cleanly, the plugin reopens the same executable and profile headlessly
   with startup tabs suppressed. It reads the stored Google session cookies
   through DevTools on `127.0.0.1`, closes the headless browser, and verifies
   the session with Gemini before saving the account. A timeout, cancellation,
   browser crash, or missing or rejected session ends the attempt without
   saving an account.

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
   that need the page at the same time share one read. If the picker drops
   to Auto alone during a page refresh, the plugin checks it once more with
   the refreshed tokens before replacing a list that had other models.
   On Node, if `/app` exceeds the response header limit, the plugin reads
   it again with a larger limit and uses that limit for later page reads.
   A POST whose response headers overflow fails without resending the prompt.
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
   itself. Only when that fails too are you asked to sign in again. If the
   browser picked at sign-in was removed or is no longer executable, renewal
   reports that path and asks you to sign in again instead of opening another
   browser with the same profile.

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

A model the picker gives more than one thinking level has them as its
efforts: `low`, `medium` and `high`. `none` and `minimal` are asked as `low`,
`xhigh` and `max` as `high`. A request that names no level, or one the model
doesn't list, goes out as `low`, as every request did before 0.2.24. Neon asked
through `GEMINI_WEB_NEON_CDP` isn't given a level: the page sends the request.

## Workspace accounts (enterprise.gemini.google.com)

A Google Workspace account is not served by `gemini.google.com/app`: after
sign-in Google answers `/app` with a 302 to `enterprise.gemini.google.com`
(the Gemini Enterprise app). The plugin follows that redirect when it reads
the page's tokens, so sign-in is accepted for these accounts as well. That
page HTML also carries the account's `projectNumber` and its model list
(`modelConfigInfo.resolvedModels`): on a Teams account `gemini-auto` (Auto),
`gemini-helium`, `gemini-4-neon`, `gemini-4-hydrogen-fast` and
`gemini-4-carbon`. No `otAQ7b` list is fetched for these accounts.

Enterprise replies are not the consumer `StreamGenerate` POST. The app uses
`aiplatform.clients6.google.com` `TaskService/CreateTaskBidiStream`, a Google
WebChannel v8 bidi stream. The plugin speaks it directly with the account's
cookies, signed with SAPISIDHASH and carrying the same headers the page
sends: a `count=0` handshake returns a WebChannel session, the `CreateTask`
protobuf carries the flattened prompt, the chosen model, effort and timezone,
and a long-poll `GET RID=rpc` streams task events whose base64 protobuf
payloads hold the thought, narration and answer text until the task settles.
The default agent id comes from the assistant's `listAvailableAgentViews`.
No browser is opened for a reply. Consequences:

- one request at a time per account (serialised per account lane), with a
  short gap between turns (`GEMINI_WEB_ENTERPRISE_MIN_GAP_MS`, default 250);
  a prompt over 1,500,000 characters is refused before it is sent, and what
  fits below that depends on the content (see below);
- a 429/5xx before any text is shown is retried at most twice with backoff
  (`GEMINI_WEB_ENTERPRISE_RETRY_BACKOFF_MS`, default `1500,4000`); a 401/403
  is a signed-out error (`signIn`) so the app can ask to sign in again;
- after a successful turn the task is archived (`labels.archived = "true"`,
  best-effort) so it does not pile up in the Enterprise history;
- the cookies rotate through `RotateCookies` every 10 minutes (the same call
  the consumer path makes inside `generate()`);
- requests carry the page's `x-server-token` (read from the page HTML) and
  the browser's client hints; CreateTask also sends the workspace environment
  (skill sources, unauthorized tools) and the a2ui catalog list, read from an
  older page-created task's `spec.scope` and cached for 6 hours;
- frames the task sends as narration (role `model`, usage all zero) are not
  the answer; only real answer text is returned;
- the answer deadline is 1200 s, and the long poll is opened again whenever
  the server closes it (about once a minute) or the socket dies mid-
  generation, telling the server which event was read last (`AID`); measured
  completions reach 43,255 tokens in 854 s (about 50 tokens/s). An answer the
  deadline cuts ends with `finish_reason: "length"`;
- when the agent runs past its own limits the server ends the run and writes
  `Error: Agent execution terminated due to error.` where the answer goes;
  that is reported as `context_length_exceeded`, not as a reply;
- sizes measured here: 1,520,000 characters of English filler were read in
  full as 317,960 prompt tokens and 1,545,000 were refused, while a dense
  Chinese prompt was refused at 600,000 characters, so the ceiling follows
  the content (about 320k tokens). The model limits a Workspace account is
  given keep headroom (262,144 context, 40,000 output); a consumer account
  keeps 128,000 and 32,768;
- an image or a file sent as a data URL (`image_url`, `input_image`,
  `file_data`) is uploaded into a task workspace first (`{task}:upload` with
  the resumable `X-Goog-Upload-*` headers, then a `PUT`), once however often
  the conversation repeats it, and the prompt has
  `[Task file: /workspace/userdata/<name>]` where it stood. That task is
  archived after the answer. A consumer account's models read text only;
- the model list is normally read from the page HTML; the `enterpriseModels`
  picker menu read stays only as a fallback.

## Why it is faster than going through a local backend

There is no second process, no file upload and no retry sleep: one HTTPS
request per chat request, streamed straight back. Measured on 2026-11-19:
the first text came about 3.5 s after the request signed in (in the app's
own page), and 7 to 8 s as a visitor through this plugin (14 s for the
first request, which also reads the page). Most of that is Google's own
time to start answering.

## Limits

- Prompts over 600,000 characters (1,500,000 on a Workspace account) are
  refused with HTTP 413 before they are sent. Measured: 315K characters were answered in full, 900K came back but
  ignored the request, and 1.8M was refused by Google (error 3).
- Google's refusal (error 3) also comes back when the model is not on your
  plan or requests come too fast; the message says so.
- When Gemini fails to answer, it writes a fixed text as the reply ("I
  encountered an error doing what you asked. Could you try again?" and
  others) with HTTP 200, or an error code in the reply (1030 busy, 1031
  storage full, 1033 verification, 1037 usage limit, 1052 model
  unavailable, 1060 network blocked, 1061 model not on the account).
  Either goes back as an HTTP error that says which, never as the model's
  text. Only 1037 says a usage limit. Auto is the exception for 1061: if
  Google refuses a signed-in account's Auto request before any output, the
  plugin sends it once more without the field that asks for Gemini 4, and
  Google may answer with an older model.
- Two requests at a time per account.
- Text only on a consumer account: images and files in a request are left
  out. A Workspace account reads them (see Gemini Enterprise above).

## Not tried

- A real Google account sign-in through the two-stage local flow. Google can
  refuse sign-in in a browser controlled by software automation ("This browser
  or app may not be secure"). Local manual sign-in now runs with DevTools
  disabled. The warning can still apply to a dedicated external CDP browser.
  [Google sign-in guidance](https://support.google.com/accounts/answer/7675428)
- Whether the browser's device-bound sessions (DBSC) stop `RotateCookies`; the
  windowless renewal is there for that case.
- Thinking output.
- How Google answers a free signed-in account's request with the field that
  asks for Gemini 4. The second try for Auto (see Limits) is there for that.

## Monthly Gemini API credits

In magpie versions with account card actions, select **AI Studio API credits**
on a signed-in Gemini Web card. Confirm to open [Google's instructions](https://aistudio.google.com/docs/google-ai-plans)
in your default browser. Check that the browser is signed in as the primary
Google AI Pro or Ultra subscriber. It may use a different account from the
plugin's separate browser profile. The button shows no eligibility or balance.

When you enable Magpie check-in, local browser accounts reopen their own profile
headlessly to read the [AI Studio billing page](https://aistudio.google.com/billing).
A matching account, session and enabled monthly claim control yield **Needs your
action** (Magpie v0.1.6366 or later; older hosts show the same message under
`inactive`). An unrecognized page is reported as unconfirmed. Visitor and
external CDP accounts skip the check. Magpie schedules checks; **Check in now**
reads the page again. The plugin never clicks a claim or accepts terms.

In AI Studio, select **Claim monthly credits** or **Redeem**. For the first
claim, choose the project and billing account, review the terms and redeem.
New Prepay accounts require a minimum $5 deposit.
Leave **Auto-apply future Google Developer Program credits to this billing account**
checked so Google applies future monthly grants automatically.

To use the credits for code generation, enter the project's paid AI Studio key
in magpie's **Google Gemini** preset (`google`). Usage beyond the credits may
incur charges. Requests to `gemini-web` still use the web app.

## External Chromium over loopback CDP (Docker / SSH)

When Magpie runs in a container or on a headless Linux host, point
`GEMINI_WEB_BROWSER_CDP` at a user-managed dedicated Chromium instance on
loopback (`http://127.0.0.1:9222`) instead of bundling a browser or VNC into
the container. Never expose the CDP port to a public interface.

- Start a dedicated visible Chromium on the host or your local machine with a
  separate profile and loopback debugging:
  ```sh
  chromium --user-data-dir="$HOME/.config/magpie/gemini-cdp" \
    --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222
  ```
- On a remote Linux server running the [stock Magpie Compose example](docker/compose.yaml)
  (`network_mode: host`, Web UI bound to `127.0.0.1:3430`, gateway bound to
  `127.0.0.1:3425`), forward Magpie Web locally and reverse-forward your
  machine's loopback CDP port over SSH:
  ```sh
  ssh -N -L 3430:127.0.0.1:3430 -R 9222:127.0.0.1:9222 user@server
  ```
- Start stock Magpie with:
  ```sh
  docker compose -f packages/gemini-web/docker/compose.yaml up -d
  ```
- If Chromium starts on demand, set `GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS=18000`
  in Magpie's environment to allow 18 seconds for connection retries during
  sign-in and renewal. This leaves the individual CDP timeouts and the time
  Magpie waits for a model list unchanged.
- Each CDP sign-in creates an isolated `BrowserContext`
  (`Target.createBrowserContext`), never reads cookies from the browser's
  default context, and tracks only the login tab it opened (`Target.getTargets`).
  Closing that tab cancels sign-in immediately. The sign-in window defaults
  to 8 minutes (`GEMINI_WEB_LOGIN_TIMEOUT_MIN`, 1–60).
- If the external Chromium process restarts, its in-memory `BrowserContext` IDs
  are lost; silent renewal brings the account's saved cookies into a fresh
  isolated one and recovers on its own, never falling back to the default
  context. Recovery fails and asks you to sign in again only when the saved
  session is no longer accepted (expired, or a device-bound session the new
  context cannot reuse). Unsetting `GEMINI_WEB_BROWSER_CDP` never launches a
  local browser for a CDP account.

## Optional browser generation for 4 Neon

If direct requests return generic failures, set `GEMINI_WEB_NEON_CDP=http://127.0.0.1:9223`
in the plugin host. Leave it unset for the normal request path. This setting
is separate from `GEMINI_WEB_BROWSER_CDP` and applies only to signed-in Neon requests.

Start a dedicated Chromium with a persistent profile and sign in to Gemini
with the same account you registered in the plugin. For example, on Linux:

```sh
chromium --user-data-dir="$HOME/.config/magpie/neon-profile" \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9223
```

Keep this browser running independently of the gateway. Reuse the same OS
user and profile after restarts. Google can still require sign-in. CDP grants
control of the browser. Never use a personal browsing profile or expose the port.

The plugin runs one browser request at a time per process. Each request
opens a new tab in the browser's **default profile**, checks the
account, enables Temporary Chat and selects Neon. The plugin closes its own tab
and releases one plain-text update only after response details confirm 4 Neon.
It fails without a direct retry if verification fails. The UI selectors cover
English, Traditional Chinese and Simplified Chinese. Changes to the page can break them.

## Settings

- `GEMINI_WEB_BROWSER`: explicit browser binary path for local sign-in (an invalid path is reported in the error).
- `GEMINI_WEB_PROFILE`: directory where the plugin keeps local browser profiles.
- `GEMINI_WEB_BROWSER_CDP`: loopback/external CDP endpoint (`http(s)://` or `ws(s)://`, without embedded credentials) of a user-managed Chromium instance.
- `GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS` sets the retry window for connecting to `GEMINI_WEB_BROWSER_CDP`. Use an integer from 500 to 60000 ms. Missing or invalid values use 5000 ms.
- `GEMINI_WEB_LOGIN_TIMEOUT_MIN` sets the time to finish signing in, in minutes (1 to 60, default 8).

---

## 中文

**这不是 Google 的 Gemini API**，而是 Gemini 网页版（gemini.google.com），按网页自己的方式调用。只支持文本，客户端的工具以文本方式调用。非官方，Google 随时可能改动。

消费版账号刷新页面令牌时，如果模型列表从多个选项变成只剩 Auto，插件会用刷新后的令牌再查一次。若仍然只有 Auto，就按新列表显示。

### Google Workspace 账号（enterprise.gemini.google.com）

Google Workspace 账号登录后，Google 会把 `gemini.google.com/app` 以 302 跳到 `enterprise.gemini.google.com`（Gemini Enterprise 应用），而不是消费版页面。插件在读取页面令牌时会跟随这个跳转，所以这类账号也能完成登录。同一个页面 HTML 里还带着该账号的 `projectNumber` 和模型列表（`modelConfigInfo.resolvedModels`）：Teams 账号上是 `gemini-auto`（Auto）、`gemini-helium`、`gemini-4-neon`、`gemini-4-hydrogen-fast`、`gemini-4-carbon`。这类账号不读消费版的 `otAQ7b`。

Enterprise 的回答不走消费版的 `StreamGenerate` 表单 POST，而是 `aiplatform.clients6.google.com` 的 `TaskService/CreateTaskBidiStream`（Google WebChannel v8 双向流）。插件用该账号自己的 cookies，照页面的 headers 加 SAPISIDHASH 签名，直接说这套协议：`count=0` 握手拿到 WebChannel 会话，`CreateTask` protobuf 里放压平的提示词、所选模型、effort 和时区，`GET RID=rpc` 长轮询持续推回 task 事件，其 base64 protobuf 里是思考、说明和回答文本，直到 task 结束。默认 agent 的 id 从 assistant 的 `listAvailableAgentViews` 取得。回答不需要开浏览器。因此：

- 每个账号同时只处理一个请求（按账号车道串行），两轮之间留最小间隔（`GEMINI_WEB_ENTERPRISE_MIN_GAP_MS`，默认 250）；超过 150 万字符的提示词不会发出，低于它时能不能放下要看内容（见下）；
- 还没有任何文本输出时遇到 429/5xx 最多重试两次并退避（`GEMINI_WEB_ENTERPRISE_RETRY_BACKOFF_MS`，默认 `1500,4000`）；401/403 是带 `signIn` 的未登录错误，应用可以引导重新登录；
- 成功后把这次 task 归档（`labels.archived = "true"`，尽力而为），不留在 Enterprise 历史里堆着；
- cookies 每 10 分钟经 `RotateCookies` 轮换一次（和消费版 `generate()` 里的调用一样）；
- 请求带上页面 HTML 里的 `x-server-token` 和浏览器的 client hints；CreateTask 也会带上工作区环境（skill 源、unauthorizedTools）和 a2ui catalog 列表，来自一个较早的页面创建的 task 的 `spec.scope`（缓存 6 小时）；
- 带 role `model` 但 usage 全为 0 的帧是说明（narration），不是答案；只返回真正的回答文本；
- 回答时限 1200 秒；服务端大约每分钟关掉一次长轮询、或者生成中途 socket 断开时，都会重新打开继续收，并用 `AID` 告诉服务端读到了哪一条；实测 43,255 tokens 用了 854 秒（约 50 tokens/秒）。被时限截断的回答以 `finish_reason: "length"` 结束；
- agent 超出自己的上限时，服务端会把 `Error: Agent execution terminated due to error.` 写在答案的位置；插件把它报成 `context_length_exceeded`，不当成回答；
- 这里实测的尺寸：英文填充 152 万字符能完整读完（317,960 prompt tokens）、154.5 万字符被拒，而中文密集文本 60 万字符就被拒，所以天花板跟内容走（约 32 万 tokens）。Workspace 账号的模型限额留了余量（上下文 262,144、输出 40,000）；消费版账号仍是 128,000 和 32,768；
- 以 data URL 发来的图片或文件（`image_url`、`input_image`、`file_data`）会先上传进任务 workspace（`{task}:upload` 带可续传 `X-Goog-Upload-*` 头，然后 `PUT`），同一份内容在对话里重复多少次都只传一次，提示词里它原来的位置写着 `[Task file: /workspace/userdata/<名字>]`；回答完成后这个任务会归档。消费版账号的模型只读文字；
- 模型列表正常从页面 HTML 读；`enterpriseModels` 读选择器菜单只留作回退。
### 可选的 4 Neon 浏览器生成

设置 `GEMINI_WEB_NEON_CDP=http://127.0.0.1:9223` 可让已登录的 Neon 请求使用独立 Chromium 的默认配置目录。请使用专用的持久化目录，以同一账号登录，保持浏览器独立运行并仅监听回环地址。切勿使用日常浏览器。此选项与 `GEMINI_WEB_BROWSER_CDP` 相互独立。插件在新标签页中开启临时对话，核对回覆详情中的 4 Neon 后才一次性返回纯文本。适配简体中文、繁体中文和英文界面。Google 仍可能要求重新登录。

### 外部专用 Chromium（Docker / 回环 CDP）

当 Magpie 运行在容器或无桌面 Linux 主机上时，不需要在容器内打包浏览器或 VNC，可直接通过 `GEMINI_WEB_BROWSER_CDP` 连接你本机或宿主机上自己可见的专用 Chromium（仅限回环地址，切勿将 CDP 端口暴露到公网）：

- 启动专用 Chromium（独立配置目录 + 仅监听 `127.0.0.1:9222`）：
  ```sh
  chromium --user-data-dir="$HOME/.config/magpie/gemini-cdp" \
    --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222
  ```
- 在 Linux 服务器上使用[精简官方 Magpie Compose 示例](docker/compose.yaml)（`network_mode: host`，Web UI 与网关均显式绑定 `127.0.0.1`），并通过 SSH 同时转发 Web UI 并反向转发本机回环 CDP：
  ```sh
  ssh -N -L 3430:127.0.0.1:3430 -R 9222:127.0.0.1:9222 user@server
  ```
- 启动官方 Magpie 镜像：
  ```sh
  docker compose -f packages/gemini-web/docker/compose.yaml up -d
  ```
- 如果 Chromium 按需启动，可在 Magpie 环境中设置 `GEMINI_WEB_CDP_CONNECT_TIMEOUT_MS=18000`，让登录和续期时连接 `GEMINI_WEB_BROWSER_CDP` 的重试窗口延长到 18 秒。取值为 500 到 60000 的整数，单位为毫秒，未设置或无效时使用 5000。单次 CDP 超时和 Magpie 获取模型列表的等待时间保持不变。
- 每次 CDP 登录都会创建独立的 `BrowserContext`（`Target.createBrowserContext`），绝不读取默认上下文的登录态，且仅跟踪本次创建的登录标签页（关闭即取消，默认等待 8 分钟，留在 magpie 的 10 分钟登录等待之内，可通过 `GEMINI_WEB_LOGIN_TIMEOUT_MIN` 设为 1–60 分钟）。外部 Chromium 重启后原上下文会消失，静默续期会把账号已保存的 Cookie 注入一个新的独立上下文中自动恢复登录，绝不回退读取默认上下文；仅当已保存的会话不再被 Google 接受（已过期，或新上下文无法复用的设备绑定会话）时恢复失败，才需在 Magpie 中重新登录。取消 `GEMINI_WEB_BROWSER_CDP` 后也不会对 CDP 账号误开本地浏览器。

- **本机登录**：在插件打开的专用浏览器窗口中登录 Google 账号，按提示继续，确认 Gemini 已显示登录状态，然后在默认 8 分钟的登录时限内完全退出这个浏览器实例。macOS 请按 **Cmd+Q**，仅关闭最后一个窗口可能不会结束进程。手动登录阶段不启用 DevTools，插件不接触密码。浏览器正常退出后，插件才使用同一浏览器和同一独立配置无头启动，禁止恢复标签页，通过 `127.0.0.1` 上的 DevTools 读取已保存的 Google 会话 Cookie，并在 Gemini 验证成功后保存账号。超时、取消、浏览器崩溃、找不到会话或验证失败均不会保存账号。装了两个及以上浏览器时可选“自动选择”或指定 Chrome、Edge、Chromium、Brave。指定的浏览器会随账号保存，用于续期。也可使用访客模式（目前是 3.5 Flash-Lite）。
- **请求**：每个请求是对网页版 `StreamGenerate` 的一次 POST，整段请求放进一条消息，用临时对话；Google 仍会把部分临时对话列进 Gemini 历史（打不开的一条），所以回复结束后插件会用网页自己的删除（`GzXR5e`）删掉这次请求建的那条对话，删除失败不影响请求。边生成边返回。页面令牌读一次后留着，不会每次请求都去取；过了 15 分钟仍照用（最多六小时），同时在后台重新读 `/app`，所以停了一阵后的请求不用等页面；Google 不认的令牌会换新的再发一次。同时需要页面的请求和模型列表共用一次读取。没有本地后端、没有文件上传、没有重试等待。
- **保持登录**：Google 回复里更新的 Cookie 会存回账号；每十分钟按网页的方式续期；失效时先续期，再无窗口地打开同一个配置让浏览器自己续期，都不行才请你重新登录。登录时选定的浏览器被卸载或不可执行时，续期会指出该路径并要求重新登录，不会改用其他浏览器打开同一个配置。
- **工具**：4 Neon 在工具循环里会回"本轮可用工具调用次数已耗尽"而不发下一个调用，把客户端的工具当成了网页版自带、有次数限制的工具。提示词里写明这些工具没有次数限制；仍这样回、又没有调用的短回复，会带上纠正再请求一次，不会显示出来。为此带工具的回复前 240 个字符会先留住，确认不是这句再发出。
- **模型**：登录后读取你账号自己的模型选择器（`otAQ7b`）。读不到时，插件认识的模型（内置三个和 `gemini-neon`、`gemini-carbon`）照常发给 Google，由 Google 决定；其他模型会被拒绝，并说明列表为什么没读到。
- **限制**：超过 60 万字符（Workspace 账号是 150 万）的请求直接返回 413；每个账号同时两个请求；消费版账号的图片和文件不会发出，Workspace 账号可以。
- **出错时**：Gemini 没生成出回答时会用固定文字当回复（如 "I encountered an error doing what you asked. Could you try again?"，HTTP 200），或在回复里带错误码（1030 服务器繁忙、1031 存储已满、1033 需要验证、1037 用量到顶、1052 模型不可用、1060 出口被限、1061 账号不支持该模型）；插件都按 HTTP 错误返回并说明原因，不会当成模型的回答。只有 1037 是用量到顶。1061 对 Auto 有一处例外：已登录账号的 Auto 请求在输出前收到 1061 时，插件会去掉请求里要求 Gemini 4 的字段再发一次，这时 Google 可能用较旧的模型回答。
- **尚未验证**：通过本机两阶段流程登录真实 Google 账号、DBSC 对续期的影响、思考输出，以及免费账号登录后 Google 如何回应带有 Gemini 4 字段的请求（Auto 的再发一次就是为此准备的）。Google 可能拒绝在由软件自动化控制的浏览器中登录（“此浏览器或应用可能不安全”）。本机手动登录阶段已停用 DevTools，外部 CDP 浏览器仍可能遇到此提示。[Google 登录说明](https://support.google.com/accounts/answer/7675428)

### 每月 Gemini API 抵扣金

在支持账号卡片操作的 magpie 中，点击已登录的 Gemini 网页版账号卡片上的 **AI Studio API 抵扣金**，确认后在默认浏览器打开 [Google 领取说明](https://aistudio.google.com/docs/google-ai-plans)。默认浏览器与插件的独立浏览器可能登录了不同账号，请核对当前账号是否为 Google AI Pro 或 Ultra 主订阅账号。按钮不显示领取资格或余额。

启用 Magpie 签到后，插件会用已登录账号的本机浏览器配置无头打开 [AI Studio 账单页](https://aistudio.google.com/billing)。账号、会话和可用的月度领取控件均匹配时，Magpie v0.1.6366 起显示「需用户操作」，旧版在 `inactive` 下显示相同说明。无法识别页面时报告无法确认。访客和外部 CDP 账号跳过检查。检查由 Magpie 调度，点击「立即签到」可重新检查。插件不点击领取按钮或接受条款。

首次领取时，在 AI Studio 中选择 **Claim monthly credits** 或 **Redeem**，再选择项目和结算账号，阅读条款并自行确认领取。新建 Prepay 结算账号至少需要预付 5 美元。保留 **Auto-apply future Google Developer Program credits to this billing account** 选项，Google 会自动将后续每月的抵扣金计入该结算账号。

要用抵扣金生成代码，请在 magpie 内置的 **Google Gemini**（`google`）中填入该项目的付费 API Key。超出抵扣金的用量可能产生费用。`gemini-web` 仍使用网页版额度。
