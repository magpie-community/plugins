# Gemini 网页版与 AI Studio (Gemini web app and AI Studio)

**This is not Google's Gemini API.** It is the Gemini web app,
gemini.google.com, on your Google account (or on none), used the way the
app's own page uses it. Text only; the client's tools are asked for as
text. Unofficial: Google can change or stop it at any time.

The same package also serves **Google AI Studio** as provider `ai-studio`,
with a pasted API key, through the Gemini API's OpenAI-compatible endpoint
(`generativelanguage.googleapis.com/v1beta/openai`). Its daily check-in
claims the monthly API credits a Google AI plan includes, through AI
Studio's own claim dialog. See [AI Studio](#ai-studio) and
[Monthly API credits](#monthly-api-credits).

## How it works

1. **Sign in.** "在单独的浏览器窗口登录 Google 账号" opens Chrome (or Edge,
   Chromium, Brave) with a profile of the plugin's own, under
   `~/.config/magpie/gemini-web-browser/<id>` (`%LOCALAPPDATA%\magpie\gemini-web-browser`
   on Windows), at Google's sign-in page. The browsers are found in their
   standard install locations (on Windows: Chrome, Edge and Brave; on macOS
   and Linux: all four); when two or more are installed, the plugin asks
   which to open first (one browser, or none, opens or fails straight away
   as before). You sign in there yourself; the plugin never sees your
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
- The credit claim against a real account: its page, the Redeem button and
  the confirmation text could not be observed without a Google AI plan.
  The request is the dialog's own click, and a dialog that asks for billing
  is reported rather than completed.

## AI Studio

Provider `ai-studio` is Google's own Gemini API, reached with an API key
from [AI Studio](https://aistudio.google.com/api-keys). Chat and streaming
go to the OpenAI-compatible endpoint documented under
[OpenAI compatibility](https://aistudio.google.com/docs/openai); the
account's model list comes from `GET /v1beta/models`, keeping only models
that generate text. Models a Google AI plan includes, such as
`gemini-4-carbon`, `gemini-4-neon` and `gemini-4-hydrogen`, are offered
when that list can't be read, and magpie says why. The key is sent only to
`generativelanguage.googleapis.com`.

### Monthly API credits

Google AI Pro and Ultra plans include monthly Google Cloud credits for the
Gemini API. They are claimed through AI Studio's guided dialog, and Google
publishes no API for it. With the daily check-in on, the plugin opens
`https://aistudio.google.com/prompts/new_chat?dialog=gdp-claim-credits` in
the signed-in account's own browser profile, presses the dialog's Redeem,
and reports what the dialog answered. It never sets up billing and never
pays the $5 prepay deposit: if the dialog asks for them, the check-in stops
and says so. After each look, the next one waits a day plus a random 0–6
hours, so a monthly grant is taken within the day it appears without many
accounts pressing Google at once. A failed look (for example an expired
sign-in) waits six hours plus the same spread rather than the host's
30-minute check-in retry, since every look starts a browser. The window is
opened with the browser the sign-in used. Claimed credits apply to the API
key linked in AI Studio, which `ai-studio` uses.

## Settings

- `GEMINI_WEB_BROWSER`: the browser to open, when it isn't found.
- `GEMINI_WEB_PROFILE`: where the plugin keeps its browser profiles.
- `GEMINI_WEB_CREDITS`: the check-in's ledger (default
  `~/.config/magpie/gemini-web-credits.json`).

---

## 中文

**这不是 Google 的 Gemini API**，而是 Gemini 网页版（gemini.google.com），按网页自己的方式调用。只支持文本，客户端的工具以文本方式调用。非官方，Google 随时可能改动。

同一个插件还提供 `ai-studio`：用粘贴的 API Key 接入 Google AI Studio，走 Gemini API 的 OpenAI 兼容端点（`generativelanguage.googleapis.com/v1beta/openai`）；每日签到会通过 AI Studio 自己的领取界面领取 Google AI 套餐附带的月度 API 抵扣金。见下文「AI Studio」与「月度 API 抵扣金」。

- **登录**：在插件自己的浏览器配置（Chrome / Edge / Chromium / Brave，不影响你平时的浏览器；装了两个及以上时先问用哪个）里，由你自己登录 Google 账号；插件不接触密码，登录后通过本机 127.0.0.1 的 DevTools 读取 google.com 的 Cookie 并关闭窗口。也可以不登录，以访客使用（目前是 3.5 Flash-Lite）。
- **请求**：每个请求是对网页版 `StreamGenerate` 的一次 POST，整段请求放进一条消息，用临时对话；Google 仍会把部分临时对话列进 Gemini 历史（打不开的一条），所以回复结束后插件会用网页自己的删除（`GzXR5e`）删掉这次请求建的那条对话，删除失败不影响请求。边生成边返回。页面令牌读一次后留着，不会每次请求都去取；过了 15 分钟仍照用（最多六小时），同时在后台重新读 `/app`，所以停了一阵后的请求不用等页面；Google 不认的令牌会换新的再发一次。同时需要页面的请求和模型列表共用一次读取。没有本地后端、没有文件上传、没有重试等待。
- **保持登录**：Google 回复里更新的 Cookie 会存回账号；每十分钟按网页的方式续期；失效时先续期，再无窗口地打开同一个配置让浏览器自己续期，都不行才请你重新登录。
- **工具**：4 Neon 在工具循环里会回"本轮可用工具调用次数已耗尽"而不发下一个调用，把客户端的工具当成了网页版自带、有次数限制的工具。提示词里写明这些工具没有次数限制；仍这样回、又没有调用的短回复，会带上纠正再请求一次，不会显示出来。为此带工具的回复前 240 个字符会先留住，确认不是这句再发出。
- **模型**：登录后读取你账号自己的模型选择器（`otAQ7b`）。读不到时，插件认识的模型（内置三个和 `gemini-neon`、`gemini-carbon`）照常发给 Google，由 Google 决定；其他模型会被拒绝，并说明列表为什么没读到。
- **限制**：超过 60 万字符的请求直接返回 413；每个账号同时两个请求；图片和文件不会发出。
- **出错时**：Gemini 没生成出回答时会用固定文字当回复（如 "I encountered an error doing what you asked. Could you try again?"，HTTP 200），或在回复里带错误码（1030 服务器繁忙、1031 存储已满、1033 需要验证、1037 用量到顶、1052 模型不可用、1060 出口被限、1061 账号不支持该模型）；插件都按 HTTP 错误返回并说明原因，不会当成模型的回答。只有 1037 是用量到顶。
- **没试过**：用插件的窗口真实登录 Google（Google 可能拒绝开着 DevTools 端口的浏览器登录，遇到请提 issue）；DBSC 是否会挡住续期；思考输出和付费模型；以及用真实套餐领取抵扣金（没有套餐账号，领取页、Redeem 按钮和确认文字都未能观察。插件点击的是界面自己的按钮；界面要求结算设置时只报告，不代为完成）。

### 中文：AI Studio

`ai-studio` 是 Google 自己的 Gemini API，凭 [AI Studio](https://aistudio.google.com/api-keys) 的 API Key 使用。对话与流式返回走文档里的 [OpenAI 兼容端点](https://aistudio.google.com/docs/openai)；账号的模型列表取自 `GET /v1beta/models`，只保留能生成文本的模型。列表读不到时，提供 Google AI 套餐文档里的 `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`，并在 magpie 里说明原因。Key 只发往 `generativelanguage.googleapis.com`。

**月度 API 抵扣金**：Google AI Pro 与 Ultra 套餐包含每月用于 Gemini API 的 Google Cloud 抵扣金，领取走 AI Studio 的引导界面，Google 没有公开 API。打开每日签到后，插件在已登录账号自己的浏览器配置里打开 `https://aistudio.google.com/prompts/new_chat?dialog=gdp-claim-credits`，点击界面上的 Redeem，并把界面的结果如实报告。插件不设置结算、不支付 $5 预付款；界面要求这些步骤时，签到停在报告上。每次查看后，下一次在一天再加随机 0–6 小时后，因此当月抵扣金在出现当天就会被领取，又不会让多个账号同时请求 Google。领取失败时（例如登录已失效）下一次等待六小时再加同样的随机间隔，不按宿主的 30 分钟签到重试，因为每次查看都会启动浏览器。窗口使用登录时选的那个浏览器。领到的抵扣金作用于 AI Studio 里绑定的 API Key，也就是 `ai-studio` 使用的 Key。
