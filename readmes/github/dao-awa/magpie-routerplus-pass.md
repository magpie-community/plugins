# magpie-routerplus-pass

**[English → README.en.md](README.en.md)**

将 **RouterPlus Pass** 接入 [magpie](https://github.com/yetone/magpie) 的 Provider 插件（Provider ID：`routerplus`）。

> 非官方社区插件，与 RouterPlus 无隶属关系。所有推理请求仅携带用户本人的虚拟 Key 与必要协议/会话亲和头，不伪造客户端指纹或 User-Agent。

## 核心特性

- **内置 Pass 模型目录**：写死 RouterPlus Pass 官方当前覆盖的模型 `deepseek/deepseek-v4.1-flash-1214`（1,040,000 上下文、943,718 最大输出、支持文本与图片输入、工具调用、以及 `none` / `low` / `medium` / `high` / `xhigh` / `max` 六档推理强度）。
- **三种登录方式（原生兼容 Clerk 新设备邮箱验证码）**：
  - `Email & Password (auto Pass key)`：直连 RouterPlus 的 Clerk 登录流程；触发新设备 **Client Trust 邮箱验证码** 时直接在 Magpie 内弹出验证码输入框（**不自动弹出浏览器**）。
  - `Browser session cookie (tm_s / Cookie)`：粘贴 `app.routerplus.com` 的 `Cookie` 请求头（或单独的 `tm_s` 值），适合 Google OAuth 账号或代理触发 Cloudflare 验证/Clerk 429 的场景。
  - `RouterPlus API key (no Pass quota)`：直接粘贴 `tm_vk_...` 虚拟 Key（可正常调用模型，但无法读取 Pass 月度额度，仅显示预充值余额）。
- **自动检测、二次读取与补建 `RouterPlus Pass` Key**：登录后自动检查控制台 Key 列表，复用已有启用且可复制的 `RouterPlus Pass` Key（优先 `Pass first`）；缺失、已禁用或为早期仅显示一次的旧 Key 时自动创建。
- **Pass 月度额度查询与静默续期**：通过控制台会话读取 `GET /console/pass` 与 `GET /api/me`，完整展示档位、已用/总额度（兼容 `Under $0.01`、小数与千分位）、首 24 小时开放额度标记（`marker`）、续费/到期日期与预充值余额（`aside: true`）。支持通过长效 `__Host-rp_clerk_client` Cookie 静默续期 7 天 `tm_s` 会话。
- **三协议互通**：同一把 `tm_vk_...` Key 支持 RouterPlus 的 OpenAI Chat Completions（`/v1/chat/completions`）、Responses（`/v1/responses`）和 Anthropic Messages（`/v1/messages`），统一计入 Pass 额度。
- **卡片快捷操作**：用量卡片内置 **同步 Pass Key（`Sync Pass key`）** 与 **打开 Pass 控制台（`Open Pass console`）** 按钮。
- **零运行时依赖**：纯 ES Modules（`.mjs`），无需构建步骤，兼容 Node `>=20` 与 Magpie 内置 Bun 运行时。

## 环境要求

- [magpie](https://github.com/yetone/magpie)（支持 OpenCode v1 Provider 插件格式与 `auth.usage` / `auth.refresh` / `auth.action` 扩展钩子）
- 已开通 **RouterPlus Pass** 的账号（Pass / Pass Plus / Pass Max）

## 安装与更新

```sh
# 方式 1：从 GitHub 安装（推荐，当前可直接使用）
magpie plugin add github:dao-awa/magpie-routerplus-pass

# 方式 2：从 npm 安装（发布到 npm 后可用）
magpie plugin add magpie-routerplus-pass

# 方式 3：从本地目录安装（开发调试）
magpie plugin add D:\project\mgapie插件\magpie-routerplus-pass
```

常用管理命令：

```sh
# 登录 / 重新登录
magpie plugin login routerplus

# 查看额度
magpie quota

# 实测连通性
magpie provider test routerplus

# 更新插件
magpie plugin update

# 退出登录 / 卸载
magpie plugin logout routerplus
magpie plugin rm magpie-routerplus-pass
```

## 登录方式说明

### 1. `Email & Password (auto Pass key)`（推荐）

1. 输入 RouterPlus 账号邮箱与密码。
2. 插件直连 `https://app.routerplus.com/__clerk/v1/client/sign_ins`。
   - 若账户无需二次验证，直接换取 `tm_s` 会话 Cookie 并同步/创建 Pass Key。
   - 若触发 Clerk 新设备验证（Client Trust / `needs_second_factor`），Magpie 会直接显示 6 位验证码输入框（不会自动打开浏览器），填入邮件收到的验证码即可完成登录。
3. 密码与一次性验证码仅用于本次请求，不会被写入磁盘。

> 提示：若使用共享代理节点（例如 `127.0.0.1:7899`），Clerk 对同一出口 IP 的登录限流较严，可能返回 `429 Too many requests`。可等待 1 分钟、切换代理节点或改用下方的 Cookie 登录方式。

### 2. `Browser session cookie (tm_s / Cookie)`

适合使用 **Google OAuth** 登录、或当前网络环境触发 Cloudflare 验证/Clerk 429 的用户：

1. 在浏览器打开并登录 `https://app.routerplus.com/console/pass`。
2. 打开开发者工具 → Network，任意点击一条 `app.routerplus.com` 同源请求（如 `/api/me` 或 `/console/pass`），复制请求头中的 `Cookie` 完整值。
   - 仅粘贴 `tm_s` 的值也可读取当前额度（约 7 天有效）；
   - 同时包含 `__Host-rp_clerk_client`（及完整的 Clerk Cookie）时，插件可在 `tm_s` 到期前自动静默续期。
3. 在 Magpie 中选择 `Browser session cookie (tm_s / Cookie)` 并粘贴保存。

### 3. `RouterPlus API key (no Pass quota)`

直接粘贴控制台生成的 `tm_vk_...` 虚拟 Key：

- 推理调用完全正常，与上述方式无区别；
- 由于未持有控制台会话，且公开 `GET /v1/usage` 不返回 Pass 额度，用量卡片仅展示预充值余额（`Prepaid credits`），并提示需要网页会话登录以查看 Pass 月度额度（`signIn: "kept"`，不影响推理路由）。

## Pass Key 自动读取与创建逻辑

登录完成后，或手动点击用量卡片上的 **同步 Pass Key** 按钮时，插件按以下顺序处理：

1. 请求 `GET /console/keys` 解析当前组织的所有 Key（兼容 DOM-free 环境），并尽量读取 `GET /console/pass` 中的计费优先表（`Pass first` / `Credit only`）。
2. 筛选条件：名称匹配 `keyName`（默认 `RouterPlus Pass`，不区分大小写）、状态为 `active`、支持二次读取（存在 `data-key-copy` / `/console/keys/copy` 表单）。
3. 排序优先级：`Pass first` > 未知 > `Credit only`；同优先级取最新创建的 Key。
4. 依次尝试 `POST /console/keys/copy` 获取完整 `tm_vk_...` Key；成功则直接复用，避免重复创建。
5. 若不存在满足条件的 Key、全部已禁用、为早期仅显示一次的旧 Key 或复制接口失败，则调用 `POST /console/keys`（`{ name: "RouterPlus Pass" }`）创建新 Key 并写入 Magpie 凭据存储。

## Pass 额度读取与会话续期

- **为什么不走公开 API**：RouterPlus 的公开 `GET /v1/usage` 仅返回预充值钱包余额（`balance_usd`、`credited_usd`、`spent_usd`），不包含 Pass 月度用量。
- **数据来源**：插件使用控制台会话并发请求 `GET /console/pass` 和 `GET /api/me`（遇到偶发 `502` / `503` / `504` 自动退避 400ms 重试 1 次）：
  - **Pass 档位**：`Pass`（$5/月，$125 用量）、`Pass Plus`（$10/月，$260 用量）、`Pass Max`（$50/月，$1,500 用量）。
  - **已用/总额度**：兼容 `$0 of $125 used`、`Under $0.01 of $125 used`、小数（`$12.34`）以及千分位（`$1,500`）。当控制台显示 `Under $0.01` 时，插件会省略 `amount`/`limit` 字段以防 Magpie 按两位小数四舍五入显示成 `0 / 125 USD`，直接原样显示 `Under $0.01 / $125.00`；用量达到 `≥ $0.01` 后恢复标准数值计数。
  - **首 24 小时开放额度**：解析 `$25 is open now...`，在进度条上绘制对应百分比刻度线（`marker`）并在显示文本中注明。
  - **续费与到期**：解析 `Renews <Month Day>` / `Ends <Month Day>` 并自动处理跨年（如 12 月查看 `January 29` 解析为次年 1 月 29 日）。
  - **预充值余额**：以 `aside: true` 窗口单独展示 `Prepaid credits`，因此余额为 `$0.00` 不会阻止 Pass 账号参与路由。
- **静默续期**：`auth.refresh` 提前 12 小时利用 `__Host-rp_clerk_client` 调用 `/__clerk/v1/client` → `/sessions/{id}/tokens` → `POST /auth/clerk/session` 换取新的 7 天 `tm_s`；在 `auth.usage` 中遇到 302 跳转 `/login` 时也会自动尝试续期一次并回写保存。
- **保护推理流量**：如果控制台会话过期且无法自动续期，插件在用量卡片报错时返回 `signIn: "kept"`，不会贸然把仍可正常推理的 `tm_vk_...` Key 标记为失效。

## 内置模型与并发

| 模型 ID | 显示名称 | 上下文 | 最大输出 | 输入模态 | 推理强度（`variants`） | 计费参考（峰值 / 1M tokens） |
| --- | --- | --- | --- | --- | --- | --- |
| `deepseek/deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 1,040,000 | 943,718 | `text`, `image` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | 输入 `$0.30` / 缓存读 `$0.006` / 输出 `$1.20` |

> 说明：模型默认不标记 `free: true`（调用会消耗付费 Pass 额度）。默认 `maxConcurrency: 5` 对应基础版 **Pass**（$5/月：5 并发、60 RPM、6M TPM）。如果你订阅的是 **Pass Plus**（10 并发 / 120 RPM）或 **Pass Max**（20 并发 / 300 RPM），可在 Magpie Provider 设置中自行调高并发上限。

## 可选配置

通过 `magpie plugin options routerplus '<json>'` 设置：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `providerId` | `routerplus` | 注册到 Magpie 的 Provider ID |
| `providerName` | `RouterPlus Pass` | 面板显示名称 |
| `keyName` | `RouterPlus Pass` | 自动查找/创建的 Key 名称 |
| `apiBase`（或 `baseUrl`） | `https://api.routerplus.com/v1` | 推理 API 基地址 |
| `consoleBase` | `https://app.routerplus.com` | 控制台与 Clerk 基地址 |
| `userAgent` | 空（不伪造） | 可选自定义请求 `User-Agent` |

示例：

```sh
magpie plugin options routerplus '{"keyName":"RouterPlus Pass"}'
```

## 隐私与安全

- 账号会话 Cookie（含 `tm_s` 与 Clerk 客户端 Cookie）和 `tm_vk_...` 虚拟 Key 仅保存在本机 Magpie 的 `plugin-auth.json`（权限 `600`）中，插件不会上传到任何第三方服务。
- 密码与邮箱验证码仅在登录瞬间提交给 `app.routerplus.com/__clerk`，不落盘、不写入日志。
- 发往 `api.routerplus.com` 的推理请求会剥离客户端 `user-agent`、`cookie`、`origin`、`x-magpie-*` 等无关头信息，仅保留协议必要头（`content-type`、`accept`、`anthropic-*`）、会话亲和头（`x-affinity`、`x-session-id`、`x-session-affinity`）以及 `Authorization: Bearer <key>`。
- Clerk 登录请求启用 `connection: close`、`keepalive: false` 和 `accept-language`，避免代理连接复用引发限流异常；遇到 `429` 或 Cloudflare 挑战时会明确输出 `retry-after` / `cf-ray` 与处理建议。

## 常见问题排查

- **账号密码登录提示 `Clerk sign-in failed (429): Too many requests`**：通常是共享代理出口 IP 触发了 Clerk 的登录限流（通常 `5 次 / 10 秒`）。等待 1 分钟、切换代理节点，或直接使用 `Browser session cookie` 方式登录。
- **提示 Cloudflare 验证挑战（Cloudflare verification challenge）**：请改用 `Browser session cookie` 方式从已通过验证的浏览器导入 Cookie。
- **控制台显示 `Under $0.01`，但没看到精确小数**：RouterPlus 网页端在总用量低于 `$0.01` 时只渲染 `Under $0.01`，插件会原样显示 `Under $0.01 / $125.00`；用量超过 `$0.01` 后会显示精确数值。
- **控制台里出现多个 `disabled` 状态的旧 Key**：RouterPlus 对 Key 仅支持软禁用（不可硬删除/恢复）。插件只会自动复用 `active` 且支持二次读取的 Key，不会使用 `disabled` 行。
- **切换 `Pay as you go` 为关后是否影响插件**：不影响。该开关只决定 Pass 耗尽后是否继续扣预充值余额；插件会正常读取 Pass 额度并在余额 `$0.00` 时保持 `aside: true`。

## 开发与测试

```sh
# Node 单元测试
npm test

# 使用 Magpie 内置 Bun 运行时测试（推荐在改动后一并验证）
bun test

# 查看 npm 打包内容
npm pack --dry-run
```

可选的真实环境联调脚本（凭据仅通过环境变量传入，绝不硬编码）：

```powershell
$env:RP_COOKIE = "tm_s=...; __Host-rp_clerk_client=..."
$env:RP_TEST_CHAT = "1"       # 可选：发送一次极短 chat/completions 校验 cost=0
# $env:RP_TEST_KEY_CYCLE = "1" # 注意：会创建 1 个临时 Key 并禁用；因平台仅支持软禁用，表格会保留 disabled 记录
npm run probe
```

## 项目结构

```text
index.mjs                 # Magpie / OpenCode v1 插件入口与 hooks（config / auth / provider.models / chat.headers）
src/constants.mjs         # 常量与默认配置
src/models.mjs            # 硬编码 Pass 模型目录
src/cookies.mjs           # 无依赖 Cookie Jar（兼容 Node 20+ 与 Bun）
src/auth-state.mjs        # auth.refresh 中的会话序列化/反序列化
src/http.mjs              # 请求头清洗、流式检测与控制台 HTTP 封装
src/clerk.mjs             # Clerk 登录、Client Trust OTP、会话交换与静默续期
src/console.mjs           # 无 DOM 的 HTML 解析、Pass Key 自动同步与额度转换
assets/icon.svg           # 插件图标
test/                     # 单元与集成测试（clerk / console / plugin）
scripts/live-probe.mjs    # 可选真实环境联调脚本
```

## 许可证

[MIT](LICENSE) © 2026 dao-awa
