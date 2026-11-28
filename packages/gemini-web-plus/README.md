# Gemini 网页版 Plus (Gemini web app)

**This is not Google's Gemini API.** It is the Gemini web app,
gemini.google.com, on your Google account (or on none), used the way the
app's own page uses it. Text only; the client's tools are asked for as
text. Unofficial: Google can change or stop it at any time.

Gemini 网页版 Plus is a hardened fork of `@magpie-community/opencode-gemini-web-auth`.
It keeps the same direct `StreamGenerate` transport, but fixes the failure
modes that made the original plugin confusing: slow model-name failures,
silent fallback model lists, degraded sessions, and paid-lock models that
were silently downgraded.

## What is different from the original plugin

1. **Fast local model validation.** Chat requests never fetch `/app` or the
   model RPC just to decide whether a model id exists. If the id is not in
   the locally confirmed list, the plugin returns HTTP 404 immediately and
   says whether that list is fresh, stale, or only the built-in fallback.
2. **Small safe fallback.** Before the account's real picker list has been
   read, only `gemini-auto` is accepted. Older hard-coded model names are
   not presented as if they were account-specific truth.
3. **Explicit session health.** When `otAQ7b` returns no usable models, the
   plugin forces a fresh `/app` token read and retries the catalog once.
   Confirmed sign-in failure is reported as “会话已失效，请重新登录”;
   a catalog that is still empty after the retry is reported as a catalog /
   degraded-session failure, not silently replaced by the fallback.
4. **Plan-aware locked-model handling.** The usage RPC (`jSf9Qc`) identifies
   the account's actual Google AI tier. Neon is hidden below AI Pro and
   Carbon below AI Ultra, matching Google's documented plan matrix. If a
   locked model is requested manually, the plugin returns a clear HTTP 403
   naming the required and current tier. If an unlocked Carbon request is
   silently downgraded upstream (for example to Hydrogen), the response
   fails with `paid_plan_required` instead of pretending the requested
   model answered.
5. **Thinking effort.** Thinking levels advertised by `otAQ7b` are exposed
   as `low` / `medium` / `high` variants. Request efforts such as
   `reasoningEffort: "high"` are mapped to Gemini Web's wire values
   (`low=1`, `medium=4`, `high=2`) with nearest-supported-level behavior.
6. **Real subscription and quota state.** The usage hook reads Gemini Web's
   own `jSf9Qc` usage RPC and reports the actual plan tier (Free, Plus, Pro,
   or Ultra), the five-hour and weekly usage windows with reset times, and
   AI credits when present. It also verifies whether the stored session is
   still signed in.

## How it works

1. **Sign in.** "在单独的浏览器窗口登录 Google 账号" opens Chrome (or Edge,
   Chromium, Brave) with a profile of the plugin's own, under
   `~/.config/magpie/gemini-web-plus-browser/<id>`
   (`%LOCALAPPDATA%\magpie\gemini-web-plus-browser` on Windows), at Google's
   sign-in page. You sign in there yourself; the plugin never sees your
   password. Once the profile holds Google's session cookies, the plugin
   reads the google.com cookies through that browser's DevTools endpoint on
   127.0.0.1 and closes the window. Your everyday browser is not touched.

   "不登录使用" needs no account: Google then serves the model it gives
   visitors.
2. **Each request** is one POST to the app's own `StreamGenerate` endpoint,
   with the whole request (system prompt, tools, every turn) inline as one
   message, in a temporary chat, so nothing is kept in your Gemini history.
   The reply is read as it streams and given back as an OpenAI chat
   completion (SSE or whole). Page tokens are cached for 15 minutes.
3. **Models** are read from the account's own picker RPC (`otAQ7b`) and
   cached for 10 minutes per account. A slow first read is raced so the
   provider hook answers within magpie's short model-list window; the read
   continues in the background and the next refresh uses the finished list.
   Newer picker rows are normalized from
   the public version label when present, so current rows such as
   `4 Hydrogen`, `4 Neon`, and `4 Carbon` become `gemini-4-hydrogen`,
   `gemini-4-neon`, and `gemini-4-carbon`.
4. **Tools** are asked for as `<tool_call>{"name": …, "arguments": …}</tool_call>`
   blocks and given back as `tool_calls`.
5. **Keeping the sign-in.** Cookies Google renews on its replies are saved
   back to the account. Every ten minutes the short-lived cookie is renewed
   the way the app's page does it (`RotateCookies`). When Google takes the
   cookies as signed out, the plugin renews them once more, and then opens
   the same profile again without a window, where Chrome renews them
   itself. Only when that fails too are you asked to sign in again.

## Limits

- Prompts over 600,000 characters are refused with HTTP 413 before they are
  sent.
- Two requests at a time per account.
- Text only: images and files in a request are left out.
- The model list cache is in memory. A restarted host again knows only
  `gemini-auto` until magpie refreshes the provider's model list.
- Paid-plan gating depends on the usage RPC. If that RPC fails while the
  model catalog succeeds, the catalog falls back to row-level lock evidence
  and Carbon silent-downgrade detection rather than exact tier gating.

## Settings

- `GEMINI_WEB_PLUS_BROWSER`: the browser to open, when it isn't found.
  `GEMINI_WEB_BROWSER` is also accepted as a legacy fallback.
- `GEMINI_WEB_PLUS_PROFILE`: where the plugin keeps its browser profiles.

## Live verification status

Live smoke tests passed on 2026-11-29. Unsigned `otAQ7b` parsed as
`gemini-auto`, and unsigned `StreamGenerate` returned `pong` from
`4 Hydrogen`. A signed-in Google AI Pro account exposed Auto, Hydrogen,
Neon and Carbon rows; `jSf9Qc` reported the Pro tier with current and
weekly usage windows, and a high-effort Hydrogen request returned `pong`
from `4 Hydrogen High`. Long-term cookie renewal still depends on Google's
current browser/session behavior.

---

## 中文

**这不是 Google 的 Gemini API**，而是 Gemini 网页版（gemini.google.com），按网页自己的方式调用。只支持文本，客户端的工具以文本方式调用。非官方，Google 随时可能改动。

本 Plus 版保留原插件“每个请求直接 POST `StreamGenerate`”的传输方式，但补上：

- 模型名先本地校验，未知模型立即 404，不再先花几十秒做网页准备；
- 未读到真实清单前只接受 `gemini-auto`，不用过时硬编码模型冒充账号清单；
- `otAQ7b` 为空时强制刷新 `/app` 会话并重试一次，明确区分“会话已失效，请重新登录”和“清单读取失败/网页改版”；
- 付费锁模型不出现在清单，手动调用会给 403；Carbon 被上游静默降级时会报 `paid_plan_required`；
- `low` / `medium` / `high` 思考档映射到 Gemini 网页版的线值 `1 / 4 / 2`；
- usage hook 通过 `jSf9Qc` 读取真实套餐（Free/Plus/Pro/Ultra）、5 小时与每周用量窗口、重置时间和 AI credits；按官方权益矩阵自动隐藏低于 Pro 的 Neon、低于 Ultra 的 Carbon，手动调用会说明当前与所需套餐。

登录浏览器配置与原插件分离，位于 `gemini-web-plus-browser`；不会读取或修改你日常浏览器。登录态续期、临时对话、流式工具调用和 60 万字符上限与原插件一致。2026-11-29 已完成实网冒烟：未登录 `otAQ7b` 可解析出 `gemini-auto`，未登录生成返回 `pong`；Google AI Pro 登录账号成功读取 Auto/Hydrogen/Neon/Carbon 目录、Pro 套餐与 5 小时/每周用量窗口，High 思考档 Hydrogen 返回 `4 Hydrogen High`。长期 cookie 续期仍取决于 Google 当前浏览器会话行为。
