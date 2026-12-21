# maas-antdigital — Maas AntDigital（蚂蚁数科 MaaS）

作者：SnarkyGhost

当前版本：**v0.4.3**。在 0.2.4 基础上集成了 [xiyingruyi](https://github.com/xiyingruyi/magpie-maas-antdigital) 的修补：登录逻辑升级为**系统默认浏览器优先**（不再硬编码强制拉起 Google Chrome）。

OpenCode / Magpie 供应商插件：为 **AntDigital MaaS（蚂蚁数科 DTMaaS）** 提供模型推理入口，并把 **Token Plan for Agent 的 Credits 额度** 与 **按量付费账户余额** 显示为 Magpie 额度卡片。

- provider id：`maas-antdigital`
- 显示名：`Maas AntDigital`
- 包名：`maas-antdigital`（MIT，零依赖，无构建步骤）
- 图标：`maas.antdigital.com` 官方 favicon（AntGroup SVG，内嵌为 data URI；版权归蚂蚁数科所有）

## 功能

- 登录一次（API Key + 控制台登录态）即可同时用于聊天模型推理与额度查询；支持 **系统默认浏览器登录（推荐）** 与 **手动粘贴 Cookie（备用）** 两种登录方式。
- **智能默认浏览器适配（全内核自动读取 Cookie，零 Chrome 强依赖）**：
  - **Chromium 系默认浏览器**（Edge / Chrome / Chromium / Brave / Vivaldi / Opera / **ego lite** 及其他任意 Chromium 衍生浏览器）：自动识别内核并使用你的系统默认浏览器弹出临时隔离窗口，通过 `--remote-debugging-pipe`（stdio 管道，无调试端口）使用 CDP 自动读取 Cookie 并关闭窗口。
  - **Firefox 系默认浏览器**（Firefox / Zen / LibreWolf / Waterfox 及其他任意 Gecko 衍生浏览器）：使用你的系统默认浏览器弹出临时隔离窗口，通过 W3C WebDriver BiDi（`storage.getCookies`）自动读取 Cookie 并关闭窗口。
  - **macOS Safari / Safari Technology Preview / Orion**：通过 macOS 系统自带 `WKWebView`（与 Safari 同源 WebKit 内核、纯内存无痕会话）弹出原生登录窗口，通过 `WKHTTPCookieStore` 自动读取包含 `HttpOnly` 在内的控制台 Cookie 并自动关闭窗口；**不需要启动 Google Chrome，也不需要 `safaridriver --enable`**。
  - **其他不支持自动隔离捕获的浏览器**（如 Arc / Dia 等）：直接调用系统默认浏览器打开控制台并引导粘贴 Cookie，绝不强行切到 Google Chrome。
- Magpie「额度」页显示 **Credits** 窗口（已用百分比、已用/总额、剩余、最早到期时间）与 **Balance** 窗口（按量付费余额）。
- 模型列表自动从 MaaS 接口拉取并过滤非对话模型（embedding / rerank / tts / asr / 图像 / 视频等）。
- 聊天走 OpenAI 兼容 Chat Completions（`@ai-sdk/openai-compatible`）。
- Cookie 失效时返回 `signIn: "expired"`，在 Magpie 中提示重新登录。
- 不做自动签到（该供应商没有签到功能），不做 AK/SK OpenAPI 查询。

## 安装

**npm（推荐）**：

```bash
magpie plugin add maas-antdigital
```

npm 页面：`https://www.npmjs.com/package/maas-antdigital`

> 原 npm 包名 `opencode-antdigital-maas-auth` 已迁到 `maas-antdigital`（旧包已 deprecated）。

**GitHub（同样可用，不打 npm 也能装）**：

```bash
magpie plugin add github:SnarkyGhost/maas-antdigital
```

- 仓库：`https://github.com/SnarkyGhost/maas-antdigital`
- Magpie 插件页分享链接：`https://usemagpie.ai/p/maas-antdigital`（GitHub 链接：`https://usemagpie.ai/p/github/SnarkyGhost/maas-antdigital`）
- 也可以 `git clone` 后从本地文件夹安装：`magpie plugin add ./maas-antdigital`（或直接给绝对路径）。
- 在 Magpie「插件」页搜索 `antdigital` / `maas-antdigital` 即可找到（keywords 含 `magpie`、`magpie-plugin`、`opencode`、`opencode-plugin`、`antdigital`）；在「插件 → 发现 → 非官方插件 · GitHub」里按 Star 排序，0 Star 时位置靠后，可用上面链接直接打开详情或滑到底部。

安装后 Magpie 会加载插件入口 `opencode.mjs`（`package.json` 的 `main` 字段）。

## 登录

插件提供两种登录方式（同一个供应商，二选一即可）。在输入 API Key 时，Magpie 也会在输入框旁提供「获取密钥 ↗」入口，用系统默认浏览器直达 `https://maas.antdigital.com/console/apiKey`。

### 方式 A（推荐）：API Key + 默认浏览器登录控制台

1. 到控制台 **API Key** 页面复制一把 API Key（推理用），记为 `<apiKey>`。
2. 在 Magpie 界面登录 `Maas AntDigital`，或执行 `magpie plugin login maas-antdigital`，选择 **“API Key + 默认浏览器登录控制台（推荐）”**，按提示粘贴 `<apiKey>`。
3. 插件会自动检测你当前系统的默认浏览器并匹配对应登录引擎：
   - **默认浏览器为 Chromium 系（Edge / Chrome / Chromium / Brave / Vivaldi / Opera / ego lite 及其他 Chromium 内核浏览器）**：使用你的系统默认浏览器打开临时隔离窗口前往 `https://maas.antdigital.com/console/apiKey`，登录后通过 CDP 自动读取 `antdigital.com` 域下 Cookie、校验 `tenantId` 与额度可用后自动关闭窗口并清理临时配置。
   - **默认浏览器为 Firefox 系（Firefox / Zen / LibreWolf / Waterfox，需 Firefox 124+ 内核）**：使用你的系统默认浏览器打开临时隔离窗口，登录后通过 W3C WebDriver BiDi 自动读取 Cookie、校验后自动关闭窗口并清理临时配置。
   - **默认浏览器为 macOS Safari / Safari Technology Preview / Orion**：弹出 macOS 原生 WebKit 无痕登录窗口（与 Safari 同源内核，纯内存会话，不启动 Chrome），登录后通过 `WKHTTPCookieStore` 自动读取 Cookie（含 `HttpOnly`）并自动关闭窗口。
   - **其他不支持自动隔离捕获的默认浏览器（如 Arc / Dia）**：直接调用你的系统默认浏览器打开 `https://maas.antdigital.com/console/apiKey`，在默认浏览器中登录并复制完整 `Cookie` 请求头粘贴到 Magpie 输入框完成校验。
4. 登录后查看额度卡片：

```bash
magpie quota
```

- 只读 `antdigital.com` 域下 Cookie、不读账号密码；Chromium/Firefox 临时 profile 在结束后删除，macOS WebKit 使用纯内存 `nonPersistentDataStore`（零磁盘写入），绝不读取日常浏览器数据。
- 自动捕获窗口最长等待 5 分钟；中途关窗或超时会失败，重试即可。

### 方式 B（备用）：API Key + 手动粘贴 Cookie

适用于没有图形界面，或已经复制好当前浏览器会话 Cookie 的场景：

1. 在已登录 `https://maas.antdigital.com` 的浏览器里，打开开发者工具 → Network → 任选一个已登录后的控制台请求 → Request Headers → 复制**完整的** `Cookie` 请求头（应包含 `authorization=hmac%20…`、`ALIPAYJSESSIONID` 等多项；单独只贴 `ALIPAYJSESSIONID` 无法通过控制台校验），记为 `<cookie>`。
2. 登录时选择 **“AntDigital MaaS (API Key + 手动粘贴 Cookie，备用)”**，按提示粘贴 `<apiKey>` 与 `<cookie>`。

两种方式登录时都会先校验 API Key（请求模型列表），再校验 Cookie 并自动读取 `tenantId`；任何失败都会给出明确原因且不会回显凭据。

## 数据与隐私

- 凭据只保存在本机 Magpie 的 `plugin-auth.json`（`~/.config/magpie/plugin-auth.json`，权限 600），由 Magpie 负责读写：`key` 字段存 API Key；`accountId` 保存稳定的脱敏账号标识（优先 `email`，其次 `alipayLogonId` / `logonId` / `mobile` / `phone` / `phoneNumber` 等稳定字段，找不到才退回掩码昵称或 `tenantId` 兜底，让 Magpie 显示可读账号名而不是 API Key）；`metadata.email` 仅在取得 `email` 字段时写入脱敏邮箱；`uid` 保存 `tenantId`（同一账号重新登录时自动替换）；`metadata` 另外保存 `cookie`、`tenantId` 及可选的 `user` 展示昵称。
- **从旧版本升级（账号标识变更）**：本版把 `accountId` 从优先昵称改为优先稳定脱敏标识（邮箱 / 登录名 / 手机 → 昵称 → tenant 兜底）。如果旧版已登录过，旧账号条目里的 `accountId` 仍可能是昵称或缺失：升级后首次额度刷新会 best-effort 给缺 `accountId` 的旧记录补齐身份（不新增网络请求，也不会把昵称写进 `metadata.email`）；但重登录时新旧 `accountId` 不一致，Magpie 可能按规则生成一个新的账号条目并列显示。出现重复时在 Magpie 账号列表里删除旧条目（或把相关配置迁到新条目）即可，这是一次性操作；旧记录里历史写入的 `metadata.email` 不再改写。
- 使用 Chromium / Firefox 默认浏览器自动捕获时，仅使用位于系统临时目录的一次性临时 profile，不会读取你日常浏览器的数据，也不读取账号密码；登录成功/失败/取消后都会关闭浏览器并清理该临时 profile（校验目录消失、多次重试；进程未及时退出时 Windows 用 `taskkill /T /F` 结束进程树；上次异常残留的自有前缀目录会在下次登录时清理超过 1 小时的目录）。
- **调试端口说明**：Chromium 系自动捕获通过 `--remote-debugging-pipe`（stdio 管道）通信，**不打开任何本地调试端口**；Firefox 系因 Mozilla Remote Agent 只提供 loopback WebSocket（`127.0.0.1` + 随机端口、无认证、协议无 pipe/UDS），仅在登录窗口存续期间（最长 5 分钟）监听，BiDi 会话为单客户端独占；登录完成/取消/失败会立即 `Browser.close` 并清理临时 profile。请仅在可信本机使用 Firefox 自动登录。
- 使用 macOS Safari 默认浏览器时，通过系统自带 `WKWebView` 的纯内存无痕会话（`nonPersistentDataStore`）完成登录，不写临时文件、绝不读取日常 Safari Cookie 数据库或系统钥匙串。
- **Cookie 只发往 `maas.antdigital.com`**（控制台站点接口）；`maas-api.antdigital.com` 的请求只携带 API Key，绝不携带 Cookie。
- 图标为 `maas.antdigital.com` 官方 favicon 的 SVG 内嵌 data URI（无外部图片请求）；AntGroup 标识版权归蚂蚁数科所有。
- 插件不发送遥测、不写日志文件、不调用任何第三方域名；错误信息会对 Cookie / API Key / tenantId 做脱敏并截断。
- 用户名只以掩码形式展示（如 `a***@example.com`）；`tenantId` 不显示在额度卡片中。
- 卸载插件即不再使用这些本地保存的凭据；如需彻底清理，可在 Magpie 中删除该账号或手工删除 `plugin-auth.json` 中对应条目。
- 本插件不包含任何真实账号、Cookie、密钥或机器特定配置；README 示例均为 `<apiKey>`、`<cookie>`、`<tenantId>`、`<model>` 之类占位符。

## 额度说明

额度页会显示两个窗口：

- **Credits**（Token Plan for Agent）：读取控制台 `credit/plan/overview` 与 `credit/plan/packages`。
  - `used`：已用 Credits 百分比（`used = 已用 / 总额`，超用时可超过 100，不封顶；不会为负）。
  - `amount` / `limit`：已用 Credits / 总额（`unit: "credits"`）。
  - `display`：剩余 / 总额文本，例如 `875 / 1000 credits left`。
  - `runsOutAt` / `runsOut`：最早到期的套餐剩余 Credits 及其到期时间（优先级：套餐包 `expireTime` → 活跃套餐 `expireDays` → `nearestExpireDays`）。
  - 当总额为 0 时不显示 `used`/`amount`/`limit`，避免把未知当作 0。
- **Balance**（按量付费余额）：读取控制台 `balance` 接口。
  - 以 `balanceText` 显示金额（`156` → `¥` / `CNY`，`840` → `$` / `USD`，未知币种码原样显示），`aside: true`（只展示、不参与路由或停用账号判断）。

顶层 `until` 取 Credits 的最早到期时间（与 `runsOutAt` 一致）；`plan` 取当前套餐名（缺省 `Token Plan for Agent`）。

## 模型

- 模型列表来自 `https://maas-api.antdigital.com/v1/models?limit=100`（带 `display_name`、`max_input_tokens`、`max_tokens` 等字段；若 `has_more` 为 true 会使用 `after_id` 继续翻页，最多 10 页并按 id 去重）。
- 非对话模型会被过滤：id 含 `embed`、`rerank`、`tts`、`asr`、`audio`、`image`、`video`、`t2i`、`t2v`、`i2v`、`r2v`、`decision`，或以 `happyhorse`、`wan` 数字、`agentar_` 开头的模型。
- 未给出限额的模型使用默认值：上下文 `128000`，输出 `32000`。
- id 中带 `-vl` / `_vl` / `.vl` 分隔段的模型标记为支持图片输入（启发式）。
- 推理统一走 OpenAI 兼容 Chat Completions：base `https://maas-api.antdigital.com/v1`。该供应商同时提供 Anthropic 兼容 root `https://maas-api.antdigital.com` 与 Responses 兼容 base `https://maas-api.antdigital.com/v1`，本插件不强制使用。
- 可在 Magpie 中手动禁用不想看到的模型。

## 故障排查

- **默认浏览器是 Arc / Dia 等为什么需要复制 Cookie**：这类浏览器不支持独立的临时 profile 调试端口，为了不越权读取日常浏览器数据、也不强制启动 Google Chrome，插件会直接用你的默认浏览器打开控制台，复制粘贴一次完整 Cookie 即可。
- **默认浏览器探测失败 / 自动登录走了回退**：Windows 注册表读不到默认浏览器、Linux 缺 `xdg-settings` / `xdg-mime` 或 macOS plist 不可读时，插件会优先尝试已安装的 Chromium 系浏览器（Edge / Chrome / Chromium / Brave / Vivaldi / Opera）用隔离临时窗口自动读取 Cookie；找不到可用 Chromium 系浏览器时，才直接用系统默认浏览器打开控制台并引导手动粘贴完整 Cookie，不会强拉 Google Chrome。探测到的默认浏览器明确不支持隔离捕获（如 Arc / Dia）时仍直接走手动粘贴。
- **macOS Safari 自动登录窗口无法弹出**：确认 `/usr/bin/osascript` 可正常执行，或改用“手动粘贴 Cookie”（方式 B）。
- **Firefox 自动登录提示未开启调试端口**：WebDriver BiDi `storage.getCookies` 需要 Firefox 124 及以上版本；旧版 Firefox 请升级或改用方式 B。
- **浏览器登录窗口被关闭 / 超时（5 分钟）**：Chromium / Firefox 会话会检测窗口/页面目标消失（连续 2 次空页面约 1.8 秒内判定）并立即取消登录，不再等满 5 分钟；超时后重新登录并重试，或改用“手动粘贴 Cookie”（方式 B）。
- **浏览器登录后显示未取得有效登录态**：确认在浏览器里已登录成功并能看到控制台 API Key 页面，再重试。
- **Cookie 过期/失效**：控制台返回 403（`errorCode: 10002`、`Forbidden`、`verifyUserSession failed`）时，额度卡片会提示登录失效（`signIn: "expired"`）。重新在默认浏览器登录 `maas.antdigital.com` 并更新登录即可。
- **API Key 被拒**：模型列表请求返回 401/403 时会提示 API Key 被拒绝（并标记需要重新登录）。请确认粘贴的是控制台 API Key 页面生成的 Key，且没有多余空格。
- **只贴了 ALIPAYJSESSIONID**：控制台校验需要完整 Cookie 请求头（含 `authorization=hmac%20…` 等），单独一个会话 Cookie 无效。
- **模型列表为空**：确认 API Key 有效且网络可达 `maas-api.antdigital.com`；若接口失败，插件会保留 Magpie 里已有的原始模型列表（不覆盖）。
- **分页**：`/v1/models` 返回 `has_more: true` 且带 `last_id` 时插件会用 `after_id=<last_id>` 继续请求；没有 `last_id` 则停止。
- **TLS / 网络 / 代理**：插件不提供跳过 TLS 校验的开关；如遇证书或代理问题，请在系统/Magpie 层面配置可信网络。

## 从旧自定义供应商迁移

如果你之前在 Magpie 里手工加过自定义供应商 `maas-api-antdigital`，它与本插件的 provider id `maas-antdigital` 不同，可以并存，插件也不读取它的配置。迁移步骤：

1. 安装本插件并用**同一把 API Key** + 控制台登录完成 `Maas AntDigital` 登录。
2. 验证推理与额度：

```bash
magpie provider test maas-antdigital <model>
magpie quota
```

3. 把 Agent / 路由组中的模型引用从 `maas-api-antdigital/<model>` 改为 `maas-antdigital/<model>`。
4. 确认无误后，在 Magpie 界面中手动禁用或删除旧供应商 `maas-api-antdigital`。

注意：旧自定义供应商若有自定义 TLS 跳过选项，不会迁移到本插件。

## 兼容性

- Magpie：插件实现 `config`、`auth`（`provider`、`icon`、`keysUrl`、`methods`、`loader`、`usage`）与 `provider.models` 钩子；`auth.usage` 仅 Magpie 使用，OpenCode 会忽略。
- OpenCode 1.x：`opencode.mjs` 作为 `main` 入口，只导出插件函数，兼容 OpenCode 1.x 插件加载。
- OpenCode 2.x：尚未适配。
- 运行时：Node 20.10+ 或较新的 Bun（实现使用 `import … with { type: 'json' }` 导入属性读取 `package.json`，该语法需 Node 20.10+；其余仅使用标准 `fetch`、`Headers`、`URL`、`AbortSignal.timeout`）；零运行时依赖。**Chromium 系默认浏览器自动捕获**走 `--remote-debugging-pipe`（stdio fd 3/4），不需要全局 WebSocket，Node 20.10+/Bun 即可；**Firefox 系自动捕获**走 WebDriver BiDi 的 loopback WebSocket，需要带全局 WebSocket 的运行时（Magpie 自带 Bun 或 Node 22+/26）；macOS 原生 WebKit、非自动捕获的默认浏览器方式与手动粘贴 Cookie 方式在 Node 20.10+ 即可运行。

## 开发与测试

```bash
node --test
node --check index.mjs && node --check opencode.mjs && node --check browser-login.mjs && node --check icon.mjs
```

- 实现集中在 `index.mjs`（常量、纯函数、钩子与 `_internal` 导出）、`browser-login.mjs`（跨平台默认浏览器检测，CDP pipe / WebDriver BiDi / macOS WebKit 登录流程，窗口关闭检测、临时 profile 清理与进程树终止）、`icon.mjs`（官方 SVG data URI）；`opencode.mjs` 只做 re-export。
- 测试使用 Node 内置测试运行器，全部通过 `globalThis.fetch` stub、系统探针桩、管道/流桩与合成数据，不访问真实网络，不启动真实浏览器。CDP pipe 曾在开发机用 Edge 159 无头实测 `Browser.getVersion`（不纳入自动测试）。
- `_internal` 暴露纯函数（normalize、scrub、isExpired、findTenantId、maskedUserLabel、formatMoney、isNonChatModel、isVisionModel、modelFromRow、modelsFromList、buildUsage，以及 makeBrowserMethod/browserAuthorizeFlow）供单元测试使用。

## 许可证与致谢

MIT License（见 `LICENSE`）。

插件图标来自 `maas.antdigital.com` 官方 favicon（AntGroup 标识，SVG），版权归蚂蚁数科所有，仅用于标识该供应商。

真机经验参考：SnarkyGhost（AntDigital MaaS 控制台接口字段与登录流程的实测整理）。

默认浏览器优先登录（Chromium CDP / Firefox WebDriver BiDi / macOS 原生 WebKit）与账号显示名修复由 [xiyingruyi](https://github.com/xiyingruyi/magpie-maas-antdigital) 贡献。
