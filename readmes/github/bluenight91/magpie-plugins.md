# RouterPlus（支持 RouterPlus Pass）

Magpie / OpenCode 供应商插件，将 [RouterPlus](https://app.routerplus.com) 网关（默认 `https://api.routerplus.com/v1`，Provider ID：`routerplus`）接入 Magpie，优先支持 **[RouterPlus Pass](https://app.routerplus.com/pass)**（`deepseek/deepseek-v4.1-flash-1214`），支持通过控制台 Web 会话精确同步 Pass 月度额度，同时支持动态调用 RouterPlus 目录中的其他对话模型。无 npm 运行时依赖。

## 登录方式

执行 `magpie plugin login routerplus` 或在 Magpie 界面登录，支持五种方式：

1. **API key**：直接粘贴 RouterPlus 控制台签发的 `tm_vk_…` 密钥（纯 API key 模式，不托管控制台 Cookie，兼容所有区域）。
2. **浏览器 OAuth 2.0 PKCE（`S256`）**：通过本地回环回调自动完成浏览器授权并签发密钥。
3. **控制台邮箱登录（密码可选 / 邮箱验证码）**：用于读取准确 RouterPlus Pass 月度额度。填写密码时支持新设备邮箱验证码 / TOTP 二次验证；留空密码时尝试无密码邮箱验证码（需账号在 Clerk 侧支持）。
4. **控制台浏览器会话 Cookie（`tm_s` / `Cookie`）**：粘贴已登录 `app.routerplus.com` 的请求头 `Cookie`（推荐同时包含 `tm_s` 与 `__Host-rp_clerk_client` 以支持自动续期），适用于 Google/GitHub 第三方登录、Cloudflare 人机质询或代理 IP 触发登录限流场景。
5. **自定义区域 / 网关 URL**：配合 `tm_vk_…` 密钥接入独立区域网关（如 `https://api-in.routerplus.com/v1`）。

### 已有账号原地升级

此前使用 API key 登录的账号无需删除或改动 `plugins.json`、`settings.json` 与路由组配置：

- 直接继续使用没有任何破坏性变化（纯 API key 模式下已移除误导性的 `剩余 100%` 满格进度条，并修复 `/v1/limits` 限流读取）。
- 如需精确显示 Pass 月度额度，在 Magpie 中对该账号点击 **重新登录**（或执行 `magpie plugin login routerplus --account "<账号显示名>"`），选择任一控制台登录方式即可原地升级：插件会保留原有 `tm_vk_…` 密钥与自定义网关地址，不会新建重复密钥或重复账号。

## 凭据存储与隐私

- API key 与可选的控制台会话 Cookie 仅交由 Magpie 自身的 `plugin-auth.json`（`0600`）管理，插件不自行落盘保存凭据。
- 控制台 Cookie 权限高于纯推理 API key（可访问控制台账单与密钥页）；不希望托管控制台会话时可继续使用纯 API key 登录方式。
- 插件不内置任何 API key 或 OAuth 凭据，不添加自定义遥测或请求内容日志。
- 请求发往上游前会自动剥离内部 `x-magpie-*` 请求头；对话及工具内容按 Magpie 与 RouterPlus 隐私政策处理。

## 支持模型、计价与用量

- **置顶主模型**：`routerplus/deepseek/deepseek-v4.1-flash-1214`（标记 `Pass`，上下文 `1,040,000`，默认输出上限 `163,840`，流式总超时 `1,830s`）。
- **动态模型发现与多协议透传**：并行拉取 `GET /v1/models` 与 `GET /api/models.json`（缓存 10 分钟），过滤 `rp-*` 别名及非对话模型，按模型原生 dialect 设主协议（`/v1/messages`、`/v1/responses`、`/v1/chat/completions`），并通过 Magpie `model.also` 声明其余可用协议，使 Alma / Codex / Claude Code / OpenCode 的请求按原协议直发 RouterPlus。
- **可选开关**：
  - `pass_only`（默认 `false`）：仅暴露 `deepseek/deepseek-v4.1-flash-1214` 并在本地拦截发往其他模型的请求，避免误扣预付余额；同时将该模型静态计价切换为 **RouterPlus Pass 峰值牌价**（输入 `$0.30`、缓存读取 `$0.006`、输出 `$1.20` / 1M tokens），与控制台 Pass 扣减口径一致。
  - `disable_auto_cache`（默认 `false`）：发送 `x-tm-auto-cache: off`，关闭 Claude 路由上的自动提示词缓存。
  - `passthrough_responses`（默认 `true`）：将非 OpenAI 模型（如 DeepSeek、Claude）的 `/v1/responses` 请求原样透传给 RouterPlus（Preview）；关闭后改由 Magpie 本地转译为 Chat/Messages（OpenAI 原生模型与 `tm/*` Optimize 端点不受影响）。
- **精确 Pass 用量与限流**：公开网关 `GET /v1/usage` 仅返回预付余额与最近 20 条请求，不包含 Pass 累计消耗与套餐上限；`GET /v1/limits` 仅返回 Credit / Gateway 限流（未购预付余额时为 `20 RPM` 试用限流），与 Pass 独立限流不同。绑定控制台会话后，插件读取 `/api/me`、`/console/pass` 与 `/console/limits`，展示与控制台一致的 `$已用 / $总额`、百分比、续费日、首日 24h 解锁上限标记（`marker`）及 `Limits (Pass)`（如 `60 RPM · 6M TPM · 5x`）；`pass_only: true` 仅展示 `Limits (Pass)`，`pass_only: false` 同时展示 `Limits (Pass)` 与 `Limits (Credit)`。检测到当前密钥为 `Credit only` 时会切换为 `Limits (Credit)` 并提示风险；Pass 激活且使用可用密钥时，`$0` 预付余额窗口会被省略以保持卡片紧凑（顶层 `balance` 字段仍保留给 CLI / JSON，余额 `> $0`、Pass 未激活或 `Credit only` 时照常显示），且始终保持 `aside: true`，确保 `$0` 余额不会误判 Pass 账号耗尽。
- **静默续期与降级**：`tm_s` Cookie（7 天有效期）会在临近过期时通过 `__Host-rp_clerk_client` 静默续期（使用 Magpie `auth.refresh` 与 `client.auth.lock`）。若会话失效且无法续期，自动降级至 `/v1/usage` 并返回 `signIn: "kept"`，绝不中断推理。
- **RouterPlus Pass 注意事项**：使用 Pass 的 API key 不能开启 **Use credit only**，也不能绑定 routing policy；付费 server tools 与 batch 请求始终走预付余额（插件默认不附加 `x-tm-tools`）。
- **其他特性**：三层超时保护（首包 `60s`、SSE 空闲 `90s`、普通请求 `630s` / Pass 流式 `1,830s`）、客户端取消透传、上游透传 `401` 重映射为 `502`、Cloudflare 非 JSON `502`/`504` 错误规范化与安全重试。

## 安装与使用

### 直达链接

在浏览器打开即可唤起 Magpie 插件详情弹窗（需用户手动确认安装）：

- <https://usemagpie.ai/p/github/bluenight91/magpie-plugins>

### 命令行安装

```sh
magpie plugin add github:bluenight91/magpie-plugins
```

登录、开启仅 RouterPlus Pass 模式并测试：

```sh
# 登录（可选 API key / 浏览器 OAuth / 控制台邮箱 / 控制台 Cookie / 自定义区域 URL）
magpie plugin login routerplus

# 可选：仅启用 RouterPlus Pass 模型（使用峰值牌价并避免误扣预付余额）
magpie plugin options magpie-plugins '{"pass_only": true}'

# 测试模型连通性
magpie provider test routerplus deepseek/deepseek-v4.1-flash-1214

# 查看额度与限额
magpie quota
```

## 更新

推送新提交后，在 Magpie 里运行：

```sh
magpie plugin update
```

或在插件页选择更新。

## 目录

```text
index.mjs                   Magpie 远程安装入口
package.json                Magpie 远程安装清单
LICENSE                     MIT 许可证
opencode-routerplus-auth/   RouterPlus 插件实现、测试与中英文文档
```

## 详细文档与许可证

- 中文文档：[opencode-routerplus-auth/README.md](opencode-routerplus-auth/README.md)
- English：[opencode-routerplus-auth/README.en.md](opencode-routerplus-auth/README.en.md)
- 来源与合规：[opencode-routerplus-auth/NOTICE.md](opencode-routerplus-auth/NOTICE.md)
- 许可证：[MIT LICENSE](LICENSE)
