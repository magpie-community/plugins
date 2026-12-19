# maas-antdigital — Maas AntDigital（蚂蚁数科 MaaS）

基于 [SnarkyGhost/maas-antdigital](https://github.com/SnarkyGhost/maas-antdigital) 复刻改造，重点将登录逻辑升级为**系统默认浏览器优先**（不再硬编码强制拉起 Google Chrome）。

OpenCode / Magpie 供应商插件：为 **AntDigital MaaS（蚂蚁数科 DTMaaS）** 提供模型推理入口，并把 **Token Plan for Agent 的 Credits 额度** 与 **按量付费账户余额** 显示为 Magpie 额度卡片。

- provider id：`maas-antdigital`
- 显示名：`Maas AntDigital`
- 包名：`maas-antdigital`（MIT，零依赖，无构建步骤）
- 图标：蚂蚁集团（AntGroup）官方 SVG 图标（来自 `maas.antdigital.com` favicon，内嵌为 data URI，无外部图片请求；商标与图形版权归蚂蚁集团/蚂蚁数科所有）

## 功能

- 登录一次（API Key + 控制台登录态）即可同时用于聊天模型推理与额度查询；支持 **系统默认浏览器登录（推荐）** 与 **手动粘贴 Cookie（备用）** 两种登录方式。
- **智能默认浏览器适配**：
  - 当系统默认浏览器为支持 CDP 的 Chromium 系浏览器（如 Edge、Chrome、Chromium、Brave、Vivaldi、Opera）时，使用**你的系统默认浏览器**弹出临时隔离窗口自动读取 Cookie 并关闭窗口。
  - 当系统默认浏览器为非 Chromium 浏览器（如 **Safari、Firefox、Arc、Zen、Orion** 等）时，**绝不强行启动 Google Chrome**，而是直接通过系统默认浏览器打开控制台页面，复用已有会话或登录后复制 Cookie 粘贴即可完成校验。
- Magpie「额度」页显示 **Credits** 窗口（已用百分比、已用/总额、剩余、最早到期时间）与 **Balance** 窗口（按量付费余额）。
- 模型列表自动从 MaaS 接口拉取并过滤非对话模型（embedding / rerank / tts / asr / 图像 / 视频等）。
- 聊天走 OpenAI 兼容 Chat Completions（`@ai-sdk/openai-compatible`）。
- Cookie 失效时返回 `signIn: "expired"`，在 Magpie 中提示重新登录。
- 不做自动签到（该供应商没有签到功能），不做 AK/SK OpenAPI 查询。

## 安装

**GitHub 安装（推荐）**：

```bash
magpie plugin add github:xiyingruyi/maas-antdigital
```

- 仓库：`https://github.com/xiyingruyi/maas-antdigital`
- Magpie 插件页分享链接：`https://usemagpie.ai/p/github/xiyingruyi/maas-antdigital`
- 也可以 `git clone` 后从本地文件夹安装：`magpie plugin add ./maas-antdigital`（或直接给绝对路径）。
- 仓库带有 `magpie-plugin` topic，可在 Magpie「插件 → 发现 → 非官方插件 · GitHub」中搜索或通过上方链接直接打开详情。

安装后 Magpie 会加载插件入口 `opencode.mjs`（`package.json` 的 `main` 字段）。

## 登录

插件提供两种登录方式（同一个供应商，二选一即可）。在输入 API Key 时，Magpie 也会在输入框旁提供「获取密钥 ↗」入口，用系统默认浏览器直达 `https://maas.antdigital.com/console/apiKey`。

### 方式 A（推荐）：API Key + 默认浏览器登录控制台

1. 到控制台 **API Key** 页面复制一把 API Key（推理用），记为 `<apiKey>`。
2. 在 Magpie 界面登录 `Maas AntDigital`，或执行 `magpie plugin login maas-antdigital`，选择 **“API Key + 默认浏览器登录控制台（推荐）”**，按提示粘贴 `<apiKey>`。
3. 插件会自动检测你当前系统的默认浏览器：
   - **默认浏览器为 Chromium 系（Edge / Chrome / Chromium / Brave / Vivaldi / Opera）**：使用你的系统默认浏览器打开一个**临时隔离窗口**前往 `https://maas.antdigital.com/console/apiKey`。完成登录（支付宝扫码 / 账号密码 / 短信均可）后，插件通过浏览器调试协议自动读取 `antdigital.com` 域下的 Cookie，校验 `tenantId` 与额度可用后自动关闭窗口并清理临时配置。
   - **默认浏览器为 Safari / Firefox / Arc 等非 Chromium 浏览器**：直接调用你的**系统默认浏览器**打开 `https://maas.antdigital.com/console/apiKey`（不会强行弹出 Chrome）。在默认浏览器中完成登录（已登录可直接复用），打开开发者工具 → 网络（Network）复制任意控制台请求的完整 `Cookie` 请求头并粘贴到 Magpie 输入框，自动校验后保存。
4. 登录后查看额度卡片：

```bash
magpie quota
```

- 只读 Cookie、不读账号密码；使用 Chromium 自动捕获时，临时 profile 在结束后删除，不读取日常浏览器数据；使用非 Chromium 默认浏览器时，不越权访问浏览器本地数据库。
- Chromium 自动捕获窗口最长等待 5 分钟；中途关窗或超时会失败，重试即可。

### 方式 B（备用）：API Key + 手动粘贴 Cookie

适用于没有图形界面，或已经复制好当前浏览器会话 Cookie 的场景：

1. 在已登录 `https://maas.antdigital.com` 的浏览器里，打开开发者工具 → Network → 任选一个已登录后的控制台请求 → Request Headers → 复制**完整的** `Cookie` 请求头（应包含 `authorization=hmac%20…`、`ALIPAYJSESSIONID` 等多项；单独只贴 `ALIPAYJSESSIONID` 无法通过控制台校验），记为 `<cookie>`。
2. 登录时选择 **“AntDigital MaaS (API Key + 手动粘贴 Cookie，备用)”**，按提示粘贴 `<apiKey>` 与 `<cookie>`。

两种方式登录时都会先校验 API Key（请求模型列表），再校验 Cookie 并自动读取 `tenantId`；任何失败都会给出明确原因且不会回显凭据。

## 数据与隐私

- 凭据只保存在本机 Magpie 的 `plugin-auth.json`（`~/.config/magpie/plugin-auth.json`，权限 600），由 Magpie 负责读写：`key` 字段存 API Key，`metadata` 保存 `cookie`、`tenantId` 及可选的掩码用户名。
- 使用 Chromium 默认浏览器自动捕获时，仅使用位于系统临时目录的一次性临时 profile，不会读取你日常浏览器的数据，也不读取账号密码；登录成功/失败/取消后都会关闭浏览器并尽力删除该临时 profile。
- 使用 Safari / Firefox 等非 Chromium 默认浏览器时，仅打开官方控制台 URL，绝不读取浏览器本地 Cookie 数据库或系统钥匙串。
- **Cookie 只发往 `maas.antdigital.com`**（控制台站点接口）；`maas-api.antdigital.com` 的请求只携带 API Key，绝不携带 Cookie。
- 图标为蚂蚁集团（AntGroup）官方 SVG 内嵌 data URI（无外部图片请求）；商标与图形版权归蚂蚁集团/蚂蚁数科所有。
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
- 推理统一走 OpenAI 兼容 Chat Completions：base `https://maas-api.antdigital.com/v1`。
- 可在 Magpie 中手动禁用不想看到的模型。

## 故障排查

- **默认浏览器是 Safari / Firefox 时为什么需要复制 Cookie**：Safari 和 Firefox 不支持 Chromium CDP 自动抓取 Cookie，为了不越权读取系统 Cookie 数据库、也不强制启动 Google Chrome，插件直接用你的默认浏览器打开控制台，复制粘贴一次完整 Cookie 即可。
- **浏览器登录窗口被关闭 / 超时（5 分钟）**：重新登录并重试，或改用“手动粘贴 Cookie”（方式 B）。
- **浏览器登录后显示未取得有效登录态**：确认在浏览器里已登录成功并能看到控制台 API Key 页面，再重试。
- **Cookie 过期/失效**：控制台返回 403（`errorCode: 10002`、`Forbidden`、`verifyUserSession failed`）时，额度卡片会提示登录失效（`signIn: "expired"`）。重新在默认浏览器登录 `maas.antdigital.com` 并更新登录即可。
- **API Key 被拒**：模型列表请求返回 401/403 时会提示 API Key 被拒绝（并标记需要重新登录）。请确认粘贴的是控制台 API Key 页面生成的 Key，且没有多余空格。
- **只贴了 ALIPAYJSESSIONID**：控制台校验需要完整 Cookie 请求头（含 `authorization=hmac%20…` 等），单独一个会话 Cookie 无效。
- **模型列表为空**：确认 API Key 有效且网络可达 `maas-api.antdigital.com`；若接口失败，插件会保留 Magpie 里已有的原始模型列表（不覆盖）。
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
4. 确认无误后，在 Magpie 界面中手动禁用或删除旧供应商 `maas-antdigital` 以外的旧自定义供应商 `maas-api-antdigital`。

## 兼容性

- Magpie：插件实现 `config`、`auth`（`provider`、`icon`、`keysUrl`、`methods`、`loader`、`usage`）与 `provider.models` 钩子；`auth.usage` 仅 Magpie 使用，OpenCode 会忽略。
- OpenCode 1.x：`opencode.mjs` 作为 `main` 入口，只导出插件函数，兼容 OpenCode 1.x 插件加载。
- OpenCode 2.x：尚未适配。
- 运行时：Node 20.10+ 或较新的 Bun（零运行时依赖）。Chromium 默认浏览器自动抓 Cookie 需要全局 WebSocket（Magpie 自带 Bun 或 Node 22+）；非 Chromium 默认浏览器打开方式与手动粘贴方式在 Node 20.10+ 即可运行。

## 开发与测试

```bash
node --test
node --check index.mjs && node --check opencode.mjs && node --check browser-login.mjs && node --check icon.mjs
```

- 实现集中在 `index.mjs`（常量、纯函数、钩子与 `_internal` 导出）、`browser-login.mjs`（跨平台默认浏览器检测与临时 profile CDP 登录流程）、`icon.mjs`（蚂蚁集团官方 SVG data URI）；`opencode.mjs` 只做 re-export。
- 测试使用 Node 内置测试运行器，全部通过 `globalThis.fetch` stub、系统探针桩与合成数据，不访问真实网络，不启动真实浏览器。

## 许可证与致谢

MIT License（见 `LICENSE`）。

- 原项目与控制台接口实测整理：[SnarkyGhost/maas-antdigital](https://github.com/SnarkyGhost/maas-antdigital)（MIT License）。
- 插件图标来自 `maas.antdigital.com` 官方 favicon（AntGroup 标识，SVG），版权归蚂蚁集团/蚂蚁数科所有，仅用于标识该供应商。
