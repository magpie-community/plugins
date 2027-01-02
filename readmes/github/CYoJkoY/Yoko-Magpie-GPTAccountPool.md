# GPTFree Account Pool for Magpie

GPTFree Account Pool combines an encrypted account dashboard with a native Magpie provider. Manage authorized account credentials, discover available models, and draw directly from Magpie. Codex drawing uses its dedicated Images API; ChatGPT web drawing uses a separate web session and conversation. Background maintenance is optional. **Source pool files are never modified.** Provider requests and enabled maintenance contact the account service; token refresh can rotate credentials.

当前源码版本 **1.15.1**。变更与升级兼容性见 [CHANGELOG](CHANGELOG.md)，安装来源、自动更新设置和旧版排查见 [更新与发布](docs/releases.md)。源码版本不表示 GitHub Release 或 npm 已发布；管理页标题下会显示实际运行版本。

## Provider model discovery

- The provider sign-in menu now includes **选择 TXT/JSON 文件导入账号（不覆盖已有凭据）**. This uses your system file picker and the same encrypted account registry as the dashboard; it does not depend on the dashboard's HTTP port. Official device authorization remains the first method. See [account onboarding and routing](docs/provider-accounts.md) for formats, permissions and troubleshooting.
- Model discovery combines the currently verified catalogs of multiple eligible accounts, rather than stopping at the first successful account. Requests prefer accounts already verified for the requested model and use that account's own instructions. Large pools are checked in bounded batches, so the displayed list can be partial; an absent model is not proof that every account lacks permission.
- Open **供应商状态** and select **重新接入并检查模型** to list each discovered model's ID, channel (Codex chat, Codex drawing or ChatGPT web drawing), accepted inputs, outputs and reasoning capability. Account pauses, credential changes, token expiry and maintenance eligibility changes invalidate the displayed check; refresh it after resolving the account state. Discovery does not send a generation request or verify remaining quota.
- Codex Responses requests preserve encrypted reasoning history for stateless multi-turn calls. The provider maps Magpie's `ultra` effort to Codex `max`, requests automatic reasoning summaries unless explicitly configured, and leaves `effort: "none"` disabled. Invalid reasoning/include configuration returns a local `invalid_request` error.
- Codex chat and **GPT Image 2** (`gpt-image-2`) use Codex OAuth. Drawing goes directly to `/backend-api/codex/images/generations` or `/images/edits`, independently of the chat catalog. It does not inherit a chat model name or its instructions.
- **ChatGPT 网页绘图** (`gpt-image-web`) uses isolated web credentials. It supports `webAccessToken`, session-cookie renewal and explicitly imported browser context (ChatGPT cookies, original User-Agent and `oai-did`). Discovery checks web identity and real image-feature information; it does not bind drawing to an arbitrary chat model. Generation prepares a `picture_v2` web conversation using `auto`, reads its events, waits for image results and downloads the generated file. It never forwards web credentials to Codex or OAuth refresh.
- Web-only accounts can draw through the web model without Codex authorization. They still cannot use Codex chat or Codex drawing. A web verification requirement returns `web_verification_required` and pauses that session, identifying required Turnstile, Arkose or browser security checks when supplied by the upstream. After completing verification in ChatGPT, click **重新接入并检查模型** in the management page to allow a fresh check before retrying generation. This clears the local pause, not the upstream verification requirement; update the web session if it has expired. Model discovery alone does not confirm drawing access. No CAPTCHA or security-challenge solver is included.
- Expired Codex credentials use their own supported OAuth refresh flow. Model permissions are rechecked per account and cached for 60 seconds. **Model discovery and mocked tests do not prove live drawing success.**

### 完整网页会话接入与验证边界

- 旧版只保留网页访问令牌，丢弃导入文件中的浏览器上下文；绘图也没有接通已有 `sessionToken` 的续期路径。现在管理页的 JSON 导入支持 `{email, userAgent, storageState: {cookies: [...]}}`，可同时包含官方会话 JSON 的 `user`、`accessToken`、`expires`、`account`。也支持 `credentials.webSession`，内容为 `{userAgent, cookies}` 对象或其 JSON 字符串。
- `userAgent` 必须来自该会话的原浏览器。`cookies` 使用浏览器存储导出的 Cookie 对象，只接受 `chatgpt.com` / `.chatgpt.com`，每项需要 `name`、`value`、`domain`、`path`、`expires`（会话 Cookie 为 `-1`）。不要导出其他网站的 Cookie，不要将这些登录资料贴进聊天、日志、Issue 或 PR。浏览器上下文与令牌一样加密保存，管理页摘要不返回内容；不读取电脑上其他浏览器的登录资料。
- Cookie-only 账号会先通过官方 `/api/auth/session` 换取临时网页令牌，并核对邮箱，再检查网页能力。临时令牌仅缓存在内存；已过期的网页令牌可由有效会话续期。浏览器 Cookie 的域、路径和有效期受到检查；外部图片下载地址不会收到网页登录资料。额度维护使用相同上下文，不会把完整网页会话误当作需要密码登录的账号。
- **旧导入记录丢失的浏览器 Cookie 和设备信息不能从访问令牌中恢复。** 导入账号成功、额度查询成功、模型发现成功，都不等于已获得绘图会话的验证许可。若官方要求网页验证，仍暂停，不绕过验证，也不会转用 Codex。
- 本次修复的回归包含完整会话导入、Cookie-only 出图流程、续期与身份不符拒绝、Cookie 作用域和验证暂停。它们是模拟协议测试；本地已有账号仍需通过 Magpie Image 实际返回图片才能验收，不能以回归通过宣称已恢复实际出图。

### yang0 网页绘图方案融合

- 以 [yang0/magpie-gptfree 的固定版本](https://github.com/yang0/magpie-gptfree/tree/0294592d77f4178bb07d17dcefc92769b64c93f9) 为迁移依据，将独立网络会话、首页初始化、`picture_v2` 会话准备、参考图上传确认、多模态消息、事件解析、结果等待与文件下载接入现有供应商。保留本项目的加密账号库、邮箱核对、并发限制、管理页恢复入口和 Codex/网页隔离，而非引入第二套账号保存或将网页令牌转给 Codex。上游许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 网页绘图使用已固定版本的 `curl_cffi` 私有 Python 环境；每次模型检查和绘图分别创建会话，同一次操作的各步骤共享会话，并在成功、失败或取消后关闭。需要 Python 3.10+；首次使用可能安装依赖。代理读取规则与额度检查一致：优先使用 `MAGPIE_GPTFREE_PROXY`，否则使用系统／环境的 HTTPS、HTTP、ALL 代理配置（Windows 含系统代理），不自动执行 PAC 脚本。无效配置会停止请求。网络错误经过脱敏，不返回工作进程诊断、Cookie 或令牌。
- 除兼容入口 `gpt-image-web` 外，提供 `web-gpt-image-2`、`web-gpt-image-2.6`、`web-gpt-image-2.6-flare` 和 `web-gpt-image-2.6-sunburst`。这些是独立网页路由的兼容配置名，不是已验证的上游模型版本承诺；实际统一走网页 `auto` + `picture_v2`，不继承对话模型名称或提示词，也不取代 Codex 的 `gpt-image-2`。
- 支持单张结果和最多十张 PNG、JPEG、WebP 内联参考图。参考图按分配文件、签名地址上传、确认上传的顺序处理，之后才提交多模态绘图消息。外部参考图地址、蒙版、标注、精确压缩、审核和输入保真控制明确拒绝；尺寸、质量、背景和格式只作为提示词建议，不保证逐项执行，也不宣称 GIF 支持。
- **不迁移自动验证求解或失败后重复生成。** 遇到官方要求手动验证时暂停，使用管理页的独立浏览器恢复入口处理。账号导入、额度可查、模型发现、回归测试通过都不能代替 Magpie Image 实际返回图片。

## 1.14.0 — bounded account-pool work and lower idle activity

- Serialize pool writes and decrypt the encrypted vault once per internal transaction, instead of doing a read/decrypt followed by a second read/decrypt. External dashboard revisions still reject stale writes.
- Coalesce simultaneous provider-usage records into one vault check and atomic statistics update. Preserve exact per-account success/failure counts; bound each batch to the vault's 1,000-account limit and keep later batches serialized.
- Avoid exceptions, split arrays, and temporary filtered arrays on ordinary absent/opaque JWT expiration checks; inspect JWT payload only when a token contains one.
- Scan routing candidates once without allocating eligible/matching/candidate arrays or sorting; preserve model filtering, fair oldest-use selection, active-call checks, and cooldowns.
- Stop optional 30-second dashboard polling while its document is hidden; resume a single timer when visible, keep existing heartbeat suspension, and do not change image/video/GPU rendering or increase concurrency.
- Differential five-sample Node 22 hot-path benchmark (1,000 usage records; 1,000-account snapshot; single-process CPU and peak RSS) showed 206.65× on empty-token expiration, 533.72× for burst usage recording, and 6.06× on ten repeated 1,000-account snapshot builds. Burst peak RSS fell from 55.71 to 44.40 MiB; snapshot peak RSS fell from 77.31 to 67.25 MiB. JWT expiration improved 1.34×. Serial-usage wall time improved 1.32× while peak RSS increased from 48.55 to 50.98 MiB in this synthetic benchmark. These are measured microbenchmarks, **not** a 100× whole-app, GPU, background-server, or every-workload guarantee. Results vary by host.
- UI stress measurements at 100, 500 and 1,000 accounts retain only 25 visible rows and 2,319 DOM nodes at each size; measured retained browser JS heaps were approximately 1.76, 1.97 and 2.20 MiB, respectively. This is a browser-specific measured workload, not a whole-process memory limit or GPU benchmark.
- A hidden dashboard now suspends optional polling entirely. No new GPU work is introduced; actual GPU utilization has not been measured and is not claimed as unchanged or reduced.
- Added concurrent usage, transaction lock, rotation, expiration, and background-timer regressions. Run `npm run bench:hotpaths -- --baseline <clean-1.13.2-checkout> --samples 5 --events 1000` for comparable CPU, peak RSS, and latency results. No compiler, polling worker, GPU task, or extra persistent cache is introduced.

## 1.13.2 — stop misclassifying normal password pages as verification challenges

- Fixed the login blocker behind password-only accounts: normal login pages can load background security scripts. Script URLs, script contents, styles, templates and comments no longer count as visible verification challenges.
- Actual visible challenge pages, `Cf-Mitigated: challenge` responses and official security errors still stop login. No challenge solver or verification bypass is included.
- A previously failing password-only account completed the real login flow, securely saved its web session and returned **25 remaining images**. No Codex OAuth authorization or image-generation request was needed.
- Full real-vault acceptance now returns numeric quotas for **45/100 accounts** (previously 1/100): **44 of the previously failing 99** are fixed. Four more accounts have working sessions but no numeric image limit in the response; 51 still cannot complete login. This is not a claim that all 99 accounts are fixed.
- Regression coverage exercises ordinary password/TOTP login with passive scripts and verifies that actual challenge responses stop before password submission. [Real-account acceptance results and limits](docs/upstream-bulk-quota.md#验证方法).

## 1.13.1 — route existing-token queries through the upstream transport

- **仅查已有会话** now uses the same `curl_cffi` transport and `conversation/init` protocol as bulk login for existing access tokens. Previously this button still used the older Node HTTP path. Session-cookie-only imports retain their existing session exchange.
- This action never submits passwords, performs OAuth refresh, or replaces credentials. Python dependencies are prepared only when an eligible access token needs querying, not for password-only or session-cookie-only records.
- Network queries remain bounded and concurrent; vault read/modify/write operations within each maintenance instance are queued to avoid self-contention during large batches. Cross-process revision checks and locks remain in place.
- A local production-path batch check processed 100 stored accounts: one existing token returned **5 remaining images**, while 99 accounts without logged-in sessions were skipped. No passwords or refresh tokens were attempted and credentials were unchanged. This verified one real account, not all 100 accounts. The password-page false positive discovered later is fixed in 1.13.2.

## 1.13.0 — explicit bulk web login and image quota

- Password/2FA imports can request bulk login without Codex OAuth: open **查生图额度**, then explicitly click **批量登录并查额度**. It uses the platform web-login and `conversation/init` quota endpoints verified in all three requested upstream projects. Accounts accepted by official login no longer need individual session imports; official verification can still prevent login.
- Python 3.10+ is required for token-based quota checks and explicit bulk login. The first eligible run prepares a private environment with pinned `curl_cffi`; no application installer is generated. Existing-token checks remain available as **仅查已有会话** and never attempt password login. Bulk password login never starts from scheduled maintenance.
- Web tokens are encrypted and saved before quota requests, separately from Codex credentials. At most two accounts run concurrently; progress, cancellation, cooldowns, `Retry-After` and safe per-account failures are supported. Quota-only actions never delete accounts or reset Codex authorization.
- Official verification, email codes and unsupported regions are reported honestly, not bypassed. Common region/proxy failures stop further bulk logins; unreported balances remain unknown rather than zero. A passing simulated protocol test is not proof of a real account balance.
- [Pinned upstream evidence, runtime configuration and validation limits](docs/upstream-bulk-quota.md).

## 1.12.4 — connect official web sessions without Codex OAuth

- **Saved passwords and 2FA secrets are not logged-in sessions.** Such records cannot query an authenticated quota endpoint until the user completes official web login. A login in a separate browser is not automatically shared with this plugin.
- Use **网页登录会话**, sign in to the intended account at `https://chatgpt.com/`, then open `https://chatgpt.com/api/auth/session` in the same browser. Paste the complete JSON into the local import dialog. Do not send it to chat, logs or issues. Empty, mismatched or invalid session records are rejected; expired sessions require a new official login. Multiple sessions can be imported as a JSON array or JSONL.
- Official session JSON is mapped to separately encrypted web credentials, keyed by its user email. Updating web credentials preserves existing passwords, 2FA and Codex credentials. Web credentials are never sent to the OAuth token endpoint or Codex; they are used only by the separate web drawing and quota paths. Quota checks still validate the token's account identity.
- The quota panel now explains missing web-login credentials and links directly to the web-session import workflow. It does not attempt password automation, capture unrelated browser cookies or bypass official verification.

## 1.12.3 — query quota without Codex OAuth

- ChatGPT web image-quota queries do **not** require Codex OAuth authorization. The Codex authorization badge describes OAuth state separately from provider eligibility and web quota availability.
- When an existing authorized web session returns a matching user email, query its image quota directly without requiring the separate `/backend-api/me` endpoint. Sessions without a user email still use the identity check; mismatched accounts and expired sessions remain rejected.
- Quota rows now describe the available web-session or access-token query path instead of claiming that missing Codex authorization prevents quota checks. A saved password or an unrelated browser login alone is not a usable web credential; import the account's valid authorized session or access token through credential import, never through chat or issues.
- Completed quota tasks refresh the account list immediately, including while the maintenance dialog remains open.

## 1.12.2 — image quota fixes

- Click **查生图额度** to query once without enabling automatic maintenance. **仅查额度** never rotates OAuth refresh tokens, removes, quarantines, or resumes accounts. Queries honor cooldowns and `Retry-After`; repeated clicks share the active task.
- Existing imported `sessionToken` credentials can obtain a temporary web access token through `https://chatgpt.com/api/auth/session`. The cookie is sent only to that endpoint, redirects are rejected, the account identity is checked before reading quota, and temporary credentials are not saved. This does not automatically grant Codex provider access.
- Workspace context is included in quota requests. Safe integer numeric strings and ISO/Unix reset times are supported. Missing, malformed, conflicting, denied, or unavailable balances remain **unknown**, not zero. Permission and verification diagnostics are shown separately.
- Manual quota checks use at most two in-flight account checks and avoid rereading the entire encrypted registry before every request. Progress includes known and unknown quota counts. Automatic maintenance remains sequential.
- Run `npm run bench:quota` for a reproducible **simulated**, network-free serial-versus-manual comparison. It is not a live upstream throughput or memory guarantee.

**Limit:** Codex device authorization does not guarantee access to ChatGPT's web image quota. With no valid authorized web session and no permission to the quota endpoint, this application cannot manufacture an image balance or bypass official verification. Complete required steps on the official website or supply a valid authorized session through the existing credential import. Do not paste credentials into chat or issues.

## Install in Magpie

Open **Plugins > Discover** in Magpie, paste the repository URL below, and install the plugin:

```text
https://github.com/CYoJkoY/Yoko-Magpie-GPTAccountPool
```

Open the GPTFree account management page in Magpie to get started. The plugin interface is currently in Chinese. The installed-plugin card, sidebar page, and native provider each declare their own icon in the format Magpie expects. Both SVG and PNG assets are included.

### Start from the management page

1. Choose **Add / reauthorize account**, then **Get official device code** (button names are translated here from the Chinese interface). The page displays the code and opens only `https://auth.openai.com/codex/device` when you click **Open official authorization page**. In Magpie, opening the browser uses the host's external-link bridge; no popup permission is required. If the browser does not open, type that exact address into your browser manually.
2. Complete authorization in the official browser page. Keep the management page open. It polls only its local authorization status; the existing OAuth flow performs the token exchange and encrypted save. No tokens or passwords are returned to the management page. Closing the dialog does not cancel the attempt: reopen it from the same page to check the result, or explicitly cancel it. Complete or cancel the attempt before reloading the entire page or updating the plugin.
3. The list refreshes automatically after successful authorization and requests native provider synchronization. Use **Provider status** to check the model catalog, then select a returned model in Magpie. Authorization preserves manually paused accounts; resume those records yourself when appropriate.

The readiness banner distinguishes stored records from accounts that meet local calling requirements. Importing email/password records alone does not create Codex authorization. The provider still needs a successful upstream model check; a local eligible count is not a guarantee of service availability. A transient list-read failure preserves the last visible results as read-only until a successful refresh instead of replacing them with an empty pool.

Management-page authorization is owned by the page that started it. Another page cannot read its device code or cancel it; it must wait for the active attempt to finish. Service shutdown cancels pending attempts. This is separate from the native sign-in flow below; avoid starting both at once.

### Connect the pool as a provider

1. In Magpie's provider sign-in options for the GPTFree account pool, choose the first option: **official device-code sign-in**. Open the displayed `https://auth.openai.com/codex/device` link, enter the device code shown by Magpie, and authorize your own account. Magpie waits for completion; no token copying or password submission to this plugin is required. If the official service asks you to enable device-code sign-in in your account's security settings, do that yourself before retrying. An account's available features and organization policy still apply.
2. When loaded inside Magpie, the plugin automatically synchronizes one local pool provider at startup and after relevant account changes. Accounts stay inside that pool instead of creating a provider for every email. No API key needs to be copied.
3. Open the dashboard's provider connection dialog. It distinguishes saved records, accounts eligible for a model check, local connection synchronization, and upstream model discovery. Use **Reconnect and check models** to restore a manually disconnected provider and request a fresh catalog. This does not send a generation request or guarantee a subsequent generation will succeed.
4. In **Settings > Providers**, refresh the pool's model list, then select a returned model in a conversation. The provider ID is `gptfree-manager-pool`. If the provider is missing after an upgrade, reload the plugin or restart Magpie.

The official authorization result is saved directly to the encrypted registry under the email returned by the token endpoint. It updates a matching account's authorization without losing its group, tags, or notes; a different identity creates a separate record rather than replacing another account. Existing pauses are preserved: resume the account manually before using it. Canceling before persistence, a rejected or expired authorization, an invalid token response, or a full registry does not import partial credentials. Authorization attempts expire locally after fifteen minutes; the official service may expire a device code sooner. Only one authorization attempt per plugin instance stays active; starting another cancels the previous attempt. Repeat the sign-in to add another account.

For accounts you have already authorized, importing a valid **Codex OAuth access token or refresh token** remains available. Existing valid **ChatGPT web access tokens** can be used for web image capability discovery and web image requests, not Codex requests. The separate connect-only option connects all existing records; it is not a sign-in flow and cannot turn email/password records into access tokens.

### Sequential official authorization

Select active records on the current page and choose **依次官方授权** to prepare a queue. Creating the queue makes no upstream sign-in request. The dialog shows the masked target and its short identifier, position, completion count, and skipped count. Paused records must be resumed explicitly before queuing. The API validates the selected IDs and registry revision; it accepts at most 500 distinct records, while the dashboard retains its visible-page-only selection rule.

For each target, request a device code, open the official page, and complete the official sign-in and approval there. The returned email must match the selected record before anything is saved. A different identity is rejected without changing the registry, and an account removed during authorization is not recreated. Existing metadata and manual pauses are preserved. Successful authorization saves encrypted credentials and requests provider synchronization, then waits for you to choose the next target. You can retry, cancel, or skip an unfinished target without restarting the queue. A skipped attempt may already have been approved upstream; refresh the account list if approval and cancellation occurred at the same time.

Queue state is held only in memory for the originating page session. Closing and reopening its dialog retains progress, but reloading the whole page requires preparing a new queue. This feature coordinates individual official approvals; it does not submit imported passwords or 2FA secrets, automate bulk account sign-in, bypass verification, or guarantee upstream availability.

Maintenance reports password/2FA-only records as awaiting authorization, separately from failed checks. Once classified, their dashboard quota is unknown rather than a historical value or zero. They are not quarantined or removed for lacking authorization. Supplying an OAuth token makes them eligible for the next scheduled maintenance check; a successful quota response restores the measured display.

The dashboard and provider share the same encrypted registry. There is no second credential store in Magpie: its provider entry stores only a local connection marker and an account-count label, not account tokens or email addresses. Synchronization failures leave imports intact, report a warning, and retry with bounded backoff. While the plugin host is running, a lightweight local reconciliation every minute also detects background credential updates and accounts leaving cooldown, without an open dashboard or upstream requests. Unchanged credentials do not trigger repeated authorization writes. A standalone dashboard cannot write a Magpie provider connection; open it through the loaded plugin instead. Provider initialization and requests do not depend on the dashboard's HTTP port, so a management-page port conflict does not remove the provider. Restarting the plugin or changing eligible accounts may reconnect this plugin-owned provider after a manual disconnect.

**Supported transport:** Codex conversations use Responses streaming, non-streaming aggregation and tool calls at the fixed `https://chatgpt.com/backend-api/codex` endpoint. Codex drawing uses the dedicated Images JSON API, JSON image-edit parameters, image-specific request identifiers and `data[].b64_json` results. ChatGPT web drawing uses the fixed `https://chatgpt.com/backend-api` web conversation endpoints, never Responses. Both image paths accept one non-streaming image per request and allow bounded failover only after explicit rejection, without changing the selected channel or model. Codex edits accept PNG, JPEG or WebP uploads and inline data URLs, including mask and markup; external reference-image URLs are rejected. Web drawing supports text-to-image and reference-image edits, with size, quality, background and format suggestions rather than exact API controls; see the yang0 integration section above for its limits. Use Codex drawing for mask, markup and exact encoding controls. Generated web files are downloaded only from the official ChatGPT origin or its image-storage hosts; session headers are never sent to external storage. The explicit connection check bypasses model caches. A chat request may check up to three accounts' model permissions before generation.

**If import succeeds but the provider is unusable:** inspect the per-account provider status and the connection dialog. An address-only record, missing Codex authorization, an expired access token without refresh, a pause, an identity mismatch, or a cooldown does not become usable just because it was saved. Choose the official device-code sign-in above when authorization is missing; the connect-only option deliberately does not sign in. Local eligibility means only that a model check can be attempted, not that upstream authorization has been verified. Model-discovery failures are shown separately from connection-sync failures. Do not repeatedly re-import a password or copy secrets into tags or notes. Having a model catalog is not a live conversation test.

**Codex conversation limitations:** web-session-only credentials cannot authorize Codex. Importing an email/password record does not turn it into a callable Codex authorization. Supply a valid authorization obtained through the account owner's supported sign-in flow; send complete message history rather than `previous_response_id` or item references. Server-stored conversation references and CAPTCHA or verification bypass are not supported. The separate web image and explicit bulk web-login flows are described above; they do not grant Codex access or promise features the account is not entitled to use.

The provider admits at most two simultaneous requests per plugin host, with at most one active request per account. Eligible accounts are selected in least-recently-used order; paused, removed, explicitly invalid, identity-mismatched, expired-without-refresh, and cooling accounts are excluded. Pausing or removing a record prevents new requests but cannot revoke one already sent. Responses generation POSTs are never automatically replayed. Image requests may try at most three distinct accounts, including the first, only after explicit rejection: Codex image HTTP 401/403/429 responses, or web authorization, verification, rate-limit, or unavailable-capability errors before generation is accepted. Network failures, timeouts, 5xx responses and post-acceptance polling, download or parsing failures never trigger automatic regeneration. Failover stays within the selected channel and model and does not guarantee success. Upstream failures are sanitized; rate-limit cooldowns respect `Retry-After`. Magpie may have its own retry/fallback policy, which must be configured separately.

Before a request, expiring tokens may be refreshed if the **refresh tokens** setting is enabled, even when the background schedule is disabled. Refresh and background maintenance share an inter-process lease, re-read the latest credentials, and persist rotated tokens before using them. Safe, read-only model discovery may retry once after a 401-triggered refresh; Responses generation is never replayed, and image requests follow the bounded rejection-only failover rules above. The OAuth client ID must match the authorization that issued the refresh token. Revoked authorization or an interactive verification requirement needs the account owner's action, not a password retry loop.

Do not run another token-renewing application against the same copied refresh token. A rotation can invalidate the old token stored elsewhere, even though this plugin never edits the other application's files.

Native provider call counters are kept separately in `provider-stats.json` using hashed account identifiers and no prompts, responses, emails, or tokens. They are combined with existing local usage statistics in the dashboard, do not change the account-edit revision, and are best-effort rather than billing records. Removing an account does not immediately erase its old counters; obsolete entries are pruned on a later statistics write. Delete this file separately if you need to erase those usage metadata.

### Updates and port conflicts

GitHub 安装由 Magpie 按分支/标签的提交变化检测更新，固定提交不会自动提示；非社区插件应按需启用 **Automatic updates**。更新后重新打开管理页，核对运行版本；具体步骤见 [升级与排查](docs/releases.md#升级与排查)。

**Upgrading from 1.1 or earlier?** Fully quit Magpie, including the tray app, and reopen it once. Older releases cannot respond to a handoff request. Closing the dashboard alone does not stop the old listener.

From 1.2 onward, replacement hosts under the same Magpie process and data directory coordinate through empty files in `.manager-hosts/`. Only the old dashboard listener closes; the shared host can finish other work. Changing ports starts the new listener first. If the new port is busy, the current listener stays available as long as its host is running.

- **Port in use:** Startup retries the assigned port for up to five seconds, then reports the conflict. It does not keep trying in the background or stop other programs. Close any standalone copy you started, or choose a free `port` in the plugin options and reload. Records stay in the same directory.
- **Page left open during an update:** Refresh the list to reconnect on the same port. After a port change, reopen the page from Magpie. If a save was interrupted, copy your draft before refreshing and check the current record before submitting again. Writes are never replayed automatically.

## Run locally

With Node.js 20 or later installed, run this command from the repository root:

```text
npm start
```

Open `http://127.0.0.1:37991/ui` in your browser. The server listens only on the loopback address. Set `PORT` before starting the standalone server to use a different port.

## Manage account records

- **Add records.** Drop a file onto the dashboard to preview it, or open batch import to paste a list or choose a file. You can also sync new account records, including supported sign-in fields, from an authorized local encrypted account pool.
- **Find records.** Search by masked email address, account number, tag, or note. Filter by group, tag, health, quota freshness, and image-availability state. Sort by health score, image quota, last check, last use, or failed image calls.
- **Organize records.** Edit tags and notes, add or remove tags in bulk without replacing other account details, move records between groups, or pause and resume them in bulk. To remove a record, pause it first and confirm removal.
- **Review usage.** See remaining image credits, how many records have recent checked quotas, records needing review, and separate text- and image-call success rates. Per-account views distinguish usable, exhausted, blocked, stale, failed, unchecked, and paused states.
- **Refresh safely.** The optional 30-second background check reads this computer's local files only. It pauses while the page is hidden, a dialog is open, records are selected, or an action is in progress. When nothing has changed, it checks a snapshot identifier rather than downloading the account list again.
- **Review changes.** The local audit log retains up to 200 recent actions. It records the action type and number of affected records without storing email addresses, tags, or notes. Duplicate email entries skipped during import are counted.

### Restore web image access through a browser

If imported accounts cannot draw because ChatGPT requires a web login or browser verification, select **one enabled account** in the manager and click **网页登录并恢复绘图**. Choose an installed Microsoft Edge or Google Chrome, then click **打开独立浏览器**. The plugin includes the browser-control component, but does not download a browser.

Log in to that account on the official ChatGPT page and complete any verification yourself. Return to the manager and click **保存会话并检查**. The email must match the selected account. The plugin captures only the ChatGPT session from this newly opened, isolated browser context after that confirmation, validates its expiry and renewable cookies, and encrypts the token, scoped cookies, and original User-Agent in the existing local vault. It does not open an existing browser profile, read other browser sessions, enter passwords, or solve verification challenges. Codex credentials remain separate.

Cancel, timeout after 15 minutes, or closing the manager service closes the isolated browser without saving a pending login. Saving also closes it. An identity mismatch leaves it open so you can switch to the correct account; a concurrent credential update is not overwritten. Only the management page that started the login can save or cancel it. The audit log records the operation count, not the email or browser secrets.

After saving, the plugin rechecks that account's web identity and image capabilities and refreshes the pool connection to clear the earlier verification pause. A saved session and a successful capability check are separate results; neither proves an image was generated. Return to **Magpie Image** for the actual image test. If verification is requested again, complete it on the official website; imported cookies do not guarantee that a separate upstream request will be accepted.

### Batch import

The dialog detects the format as you type. The preview counts unique valid addresses by group, duplicates within the batch, and errors. Expand the sample to check the first five unique valid entries with masked addresses, or open the duplicate list to see which source line is retained. The first valid occurrence wins. Existing groups, tags, notes, and sign-in fields are not overwritten by default. If you explicitly enable **Update sign-in fields for existing records**, only non-empty sign-in fields in the batch replace their matching stored fields; all other record fields remain unchanged. Dropping a new file over a draft requires confirmation before replacement. An optional batch tag is added to every new record in that import.

- **TXT:** Use one email per line or mix spaces, tabs, commas, semicolons and vertical bars. Full-width separators, bullet lists, numbered lists, `Email:` labels, `mailto:` links and angle brackets are supported. Blank lines and lines starting with `#` or `//` are ignored. If part of a line is not an address, the whole line is flagged instead of guessing the meaning of the other fields.
- **CSV or TSV:** Include an `email` header. Optional columns are `group`, `tags`, `note`, `password`, `totp`, `access_token`, `refresh_token`, and `mail_url`, in any order. English and Chinese headers are supported, including aliases such as `E-mail Address`, `Group Name`, `Labels`, `Remarks`, and `2FA`. Choose one delimiter per table: comma, semicolon, vertical bar or tab. A spreadsheet `sep=;` directive is also recognized. Quote fields containing the delimiter or a newline, and double any embedded quotes.
- **Dash-separated table:** Use two to four hyphens between columns and include the same headers. Empty cells are preserved, so a row can omit optional values without shifting later fields.
- **Labeled text:** Put a field name before each value, such as `Email: alex@example.org | Group: normal | Tags: review`. The supported field names are the same as table headers.
- **Headerless seller list:** Use two to four hyphens consistently, for example `alex@example.org----password----totp----access_token----refresh_token----mail_url`. The first two fields are email and password. Optional fields are identified as a Base32 or TOTP URI secret, a JWT access token, a refresh token, or an HTTP(S) mailbox URL. The 2FA field can be omitted or left empty. A refresh token must have an `rt_` or `rt-` prefix, follow an access token, or immediately precede one. Duplicate field types and unrecognized values are rejected instead of being silently discarded. Use headers for opaque access tokens, values containing the delimiter, and other ambiguous layouts.
- **Markdown:** Use a pipe table with the same headers and a divider row, such as `| --- | --- |`.
- **JSON:** Use an array of addresses or records, one record, or an object with a single array named `accounts`, `records`, `emails`, `data` or `items`.
- **JSONL / NDJSON:** Put one JSON record on each line.

```csv
email,group,tags,note
alex@example.org,normal,"work,design","Review on Friday"
lee@example.org,burner,,
```

```json
[{"email":"alex@example.org","tags":["work","design"],"note":"Review on Friday"}]
```

Blank or omitted groups use the group selected in the dialog. Each record supports up to 12 tags of 24 characters each and a 240-character note. Sign-in fields are optional. They are validated, encrypted in the local registry, and never shown in previews, lists, audit entries, or error messages. The import itself does not sign in, validate the account, refresh a token, or prove usability. If background maintenance is enabled, eligible imported records are checked in a subsequent sweep.

Use UTF-8 or UTF-16 with a byte order mark. Each batch can contain up to 500 records. The file, decoded UTF-8 text and encoded request must each fit within 256 KiB. The registry holds up to 1,000 records.

Click a line error to select its source text. JSON arrays report item numbers instead. Row errors block saving unless you explicitly choose to skip those rows. Structural errors, such as an unclosed CSV quote, must be fixed first. Only validated records are sent to the loopback service, which checks the batch again before writing it. Import only records you are authorized to manage.

When a pasted multi-column list has unsupported columns, the dialog can offer to keep only the first-column addresses. This is an explicit draft cleanup: it replaces the input with addresses only and does not import immediately. It is available only when every non-comment line starts with a valid address and no remaining column contains an address. Removed columns are not stored or sent to the local service.

### Local sync and connection

Local sync runs only when requested. It reads `pool.enc.json` with the matching `master.key` and imports email addresses, groups, and supported sign-in fields for new records. Imported sign-in fields are re-encrypted with the management registry key. Existing records are not overwritten. It never writes to the source files.

While the dashboard is visible, it checks the local service after 60 seconds without a successful refresh. This keeps the page session active without reading the registry. Checks pause in the background and resume when the page becomes visible. After a temporary disconnect, checks retry at increasing intervals from 1 to 30 seconds. Writes are never replayed. If a save was interrupted, keep a copy of your draft and check the registry before submitting again. This is separate from optional statistics refresh.

### Background account maintenance

Open **Automatic maintenance**, enable background maintenance and save. This is separate from the page heartbeat and optional local statistics refresh. For a non-destructive one-shot image quota query, use **查生图额度** instead; automatic maintenance can remain disabled. Enabled maintenance continues with the dashboard closed while Magpie or the standalone server remains running. It is off until explicitly enabled, persists across restarts, checks eligible accounts sequentially, and uses one task per registry even during service updates.

The dashboard separates imported data from authorization. Filter records by authorization required, unverified, verified, renewal due, or authorization issues. An authorization summary exposes field names, the earliest known expiry, and whether a refresh token is present, never the credential values. "Verified" means a successful identity check within the last 24 hours; it does not guarantee model permissions or available quota. A successful identity check with unavailable quota data is not counted as a failed account check. Refresh-token presence alone does not prove that renewal will succeed.

Identity verification, image-quota access, and Codex provider access are separate checks. After identity verification succeeds, a quota endpoint rejection or temporary failure is reported as unknown quota with a specific safe diagnostic, not as a revoked authorization, an empty balance, or proof that the provider cannot work. Quota failures retain backoff and server retry delays, including when a manual scan is requested. Explicit account-deactivation responses from identity verification remain invalid-account signals. Missing or unsupported quota values are never guessed. A valid Codex authorization does not guarantee access to ChatGPT web image-quota information; the dashboard cannot manufacture permissions or a refresh token from a normal web page.

The maintenance panel shows scan progress, successful checks, pending authorization, renewed tokens, failures, invalid records, quarantines, and removals, with timestamps for the last start, completion, and next scan. It reads status every two seconds during a scan and every ten seconds while idle, only while the panel is open and visible. Polls preserve unsaved settings; changes made by another service are flagged instead of silently overwriting the form. An expired page session stops automatic status retries.

With token renewal enabled, successful checks schedule the next check before the earliest expiry reported by the saved expiry date or token expiry claim, using a five-minute renewal window and a minimum one-minute interval. The worker scans for due work approximately every 30 seconds while the host runs. Expiry claims are scheduling hints, not signature verification. Network-error backoff and server retry delays still take precedence; this is not a guarantee of renewal while offline, rate-limited, suspended, or closed.

- **Keepalive and renewal:** Periodically validate saved access tokens. An expiring or rejected access token can be renewed using an authorized OAuth refresh token. Rotated tokens are saved to the encrypted registry before subsequent requests, including when a later quota query fails. The public client ID must match the refresh token's issuing client. An existing valid web session can be used for quota checks and the separate web image path; it does not authorize Codex requests. Password-only records, expired sessions, revoked grants, or interactive verification require official authorization or an updated authorized import; this is not a hidden password login flow. Records with password or 2FA data but no OAuth token or valid web session are marked as requiring official authorization and skipped by later maintenance sweeps until credentials are supplied.
- **Quota checks:** Read the latest image quota when the authenticated service provides a recognized response, and display its check time. Missing or incompatible quota data is unknown, never zero. This does not replenish credits, reset limits, or send model requests. A newer external statistics record can supersede the maintenance result.
- **Failure handling:** Network failures, timeouts, access blocks, rate limits and unrecognized responses do not count as invalid accounts. Checks use backoff and honor `Retry-After`, including manual checks. Identity mismatches are flagged instead of deleting either record. Manual pauses are respected.
- **Quarantine:** By default, at least three consecutive explicit invalid-grant or account-deactivated responses over a 24-hour observation period are required before automatic local suspension. Counts reset after any other outcome. Automatically quarantined accounts are checked again and restored only after successful identity validation. A manual pause takes ownership and prevents automatic restoration or removal.
- **Optional removal:** Select removal explicitly and acknowledge the warning. A record must first meet the invalidity threshold and observation period, remain in an automatically owned quarantine for the configured retention period (seven days by default), and receive a fresh explicit invalid response. Removal affects only this registry, is irreversible without a backup, and never deletes the remote account or source pool. Changing the policy or disabling maintenance prevents subsequent removals. Importing replacement credentials clears the old invalidity history; resume the record manually if it remains paused.

Authorization uses the official device-code flow at fixed `auth.openai.com` endpoints, the public Codex client ID, and the returned PKCE verifier to exchange the authorization code. Cross-origin redirects are rejected. Device codes and authorization codes stay in memory, not in the registry, audit log, or Magpie's saved connection. Tokens are checked for usable expiry and a consistent email/account identity before persistence; decoding token claims here is not independent cryptographic signature verification. Their source must be the official HTTPS token response. Never share device codes or enter them on a different site.

The maintenance client uses fixed HTTPS destinations: refresh tokens go only to `auth.openai.com/oauth/token`; access tokens go only to `chatgpt.com`. The native provider keeps Codex model discovery, Responses and Images separate from web identity, capability checks and conversations. Web images may be downloaded from signed official image-storage URLs without account credentials. No custom upstream URL, automatic password submission, or verification bypass is included. Upstream endpoints and token permissions can change; a blocked or unsupported response is reported rather than worked around. Protocol references: [Magpie drawing](https://github.com/yetone/magpie/blob/main/internal/gateway/draw.go) and [9router web image flow](https://github.com/decolua/9router/blob/main/open-sse/executors/chatgpt-web/imageGenHttp.js). Live acceptance requires an actual image returned through Magpie Image for each path; test success alone is insufficient.

## Local storage and security

By default, the plugin stores its data in `.magpie-gptfree` under your home directory. To change the location, set `MAGPIE_GPTFREE_HOME` before starting the plugin.

| File | Purpose |
| --- | --- |
| `manager.enc.json` | Email addresses, groups, tags, notes, optional sign-in fields, and account-maintenance results encrypted with AES-256-GCM. |
| `manager.key` | The local key required to decrypt the registry. |
| `account-audit.jsonl` | A plaintext log of recent actions. |
| `pool-stats.json` | Optional statistics that the plugin reads but does not modify or encrypt. |
| `provider-stats.json` | Best-effort native-provider call counters with hashed account identifiers; not encrypted. |
| `maintenance-settings.json` | Non-secret background-maintenance settings and their revision. |
| `.maintenance.lock` | A temporary ownership marker preventing overlapping refreshes across service instances. |

**Back up both the registry and its matching key.** Without the key, you cannot recover the registry. Restrict access to the data directory and backups. Never put passwords, verification codes, or tokens in tags, notes, the repository, or public backups. Anyone who can read both files can recover the stored sign-in fields.

The local API masks email addresses, checks request origins, and limits request body size. The server keeps page session keys in memory only.

### If a file cannot be read

- **Registry (8 MiB) or source pool (32 MiB):** Check the file size and matching key. If the registry cannot be read, the dashboard retains the previous list as read-only (or shows an error on first load) until you refresh successfully. A failed sync leaves the registry unchanged.
- **Statistics (8 MiB):** The dashboard still shows your records. If only some entries are invalid, it shows the remaining statistics. Repair the file and refresh to update the figures.
- **Audit log (256 KiB):** If a save succeeds but logging fails, the dashboard warns you. Do not repeat the action. Check directory permissions and archive an oversized log before the next edit.

## Development and verification

```text
npm run check
npm test
npm run simulate
npm run bench
npm pack --dry-run
```

To include the optional browser test, make `playwright` and its Chromium browser available to Node and set `TEST_DASHBOARD=1` before running `npm test`. Set `BROWSER_CHANNEL=msedge` to use an installed Edge browser instead. The test opens the entry page in a scripts-only frame and exercises the editor, import-driven provider synchronization, fresh model checks, and maintenance settings against a temporary registry. Provider and maintenance tests use synthetic credentials and mocked upstream responses; they do not contact account services. They verify the plugin contract and transport behavior, not a live Magpie conversation with a real account.

`npm run simulate` runs a fully offline mixed-account maintenance simulation with 90 records. To choose 9–1,000 records, use `node scripts/simulate-maintenance.mjs --accounts=90`. It uses an isolated encrypted registry, the real maintenance worker, and a mock transport; real networking is disabled. Scenarios cover valid authorization, refresh-token rotation, exhausted quota, unknown quota, temporary failures, explicitly invalid grants, pending authorization, mismatched identity, and manual pauses. Assertions check safe counters, quarantine ownership, preserved manual pauses, and no unexpected deletion. The report contains counts and timings only, and temporary files are removed on completion. Synthetic protocol tests are not live authorization or endpoint-compatibility tests.

To run the optional native-host regression, set `TEST_HOST_RUNTIME` to the Magpie Bun executable and `TEST_MAGPIE_HOST` to a locally available Magpie plugin host source, then run `node --test test/native-provider.test.mjs`. It creates an isolated registry, blocks the dashboard port deliberately, starts the actual host with a mocked upstream, and verifies automatic connection, device-code authorization, cancellation, sanitized errors, persistence after a host restart, model discovery, loader options, and a complete response. Authorization tests use synthetic credentials only and never send device codes or tokens to a real service. The host source is not bundled. A live account authorization and conversation in the Magpie desktop app have not been verified.

`npm run bench` creates temporary datasets of 100 and 1,000 synthetic accounts. It reports median (p50) and 95th-percentile (p95) latency for snapshots, API reads, and bulk updates.

Performance measurements depend on the machine, runtime, and storage. The unchanged-snapshot HTTP check avoids returning an unchanged account list; it is not a speedup for cold starts, changed data, or disk-writing actions. Re-run the benchmark on your own system before comparing performance.

To measure dashboard search and layout, make Playwright and Chromium available to Node, then run `npm run bench:dashboard`. Set `BROWSER_CHANNEL=msedge` to use an installed Edge browser instead. The benchmark uses 1,000 synthetic records and times 180 search inputs through layout, not screen presentation or network requests.

## License

GPTFree Account Pool for Magpie is available under the [MIT License](LICENSE).
