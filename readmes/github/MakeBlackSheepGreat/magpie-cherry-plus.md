# magpie-cherry-plus

让 **Magpie 直接使用你的 Cherry Plus 订阅** 的供应商插件。它不是把请求转回 Cherry Studio：插件会自己**拉起浏览器登录**，为 Magpie 创建一把全新的设备密钥和独立 Cherry Cloud 会话；之后自己生成 Ed25519 v2 请求签名、自己轮换令牌、自己读取模型目录与共享额度。

Magpie 是唯一需要运行的程序。Cherry Studio 不需要保持运行；浏览器登录完成后，Cherry Studio 可以关闭、退出甚至卸载。只有“导入已有 Cherry Studio 登录”的兼容路径才会接触官方客户端的 `cherry-account.json`。

 > 非官方社区插件，与 Cherry Studio、Cherry AI、Magpie 官方无隶属关系。`0.2.x` 是独立浏览器直连实现；`0.1.0` 的本机 `:23333` 网关桥接已被替代。

## 安装、拉起浏览器登录、使用

```powershell
magpie plugin add magpie-cherry-plus
magpie plugin login cherry-plus
```

也可以直接从 GitHub 安装：`magpie plugin add github:MakeBlackSheepGreat/magpie-cherry-plus`，或克隆后就地加载（见下）。

`magpie plugin login cherry-plus` 会让 Magpie 打开默认浏览器到 `accounts.cherryai.com.cn/desktop/authorize`。若浏览器已有 Cherry 登录，会自动确认；否则在浏览器里输入账号并确认授权。完成后浏览器显示“Cherry Plus 登录完成”，命令行输出：

```text
✓ signed in to Cherry Plus · its models are cherry-plus/<model>
```

在浏览器里可以确认这是独立授权，不需要先打开 Cherry Studio。CLI 若想自己打开链接，可加 `--no-open`，它会打印授权 URL；在 Magpie 图形界面的供应商登录按钮中则由 Magpie 直接打开浏览器。

从 `0.1.x` 升级：

```powershell
magpie plugin logout cherry-plus
magpie plugin add magpie-cherry-plus
magpie plugin login cherry-plus
```

也可以克隆后就地加载：

```powershell
git clone https://github.com/MakeBlackSheepGreat/magpie-cherry-plus.git
magpie plugin add .\magpie-cherry-plus
magpie plugin login cherry-plus
```

给 Agent 选模型（或在 Magpie Agent 页选择 Cherry Plus 下的模型）：

```powershell
magpie codex cherry-plus/deepseek-v4.1-flash
```

## 请求链

```text
Agent → Magpie 网关(:3425) → cherry-plus 插件
                              ├─ 自己生成的 Ed25519 设备密钥
                              ├─ 每个请求的 v2 签名 + 新 Idempotency-Key
                              ├─ 自己轮换 access / refresh（access 约 10 分钟）
                              └─ → https://cloud.cherryai.com.cn/v1/... → Cherry Plus

Cherry Studio 不在请求链中。
```

## 浏览器登录协议：插件自己做了什么

这一步完全复现了 Cherry Studio 首次登录的协议，而不是让用户手动复制 Token：

1. 插件生成新的 Ed25519 密钥对、随机 `state`、随机 PKCE `code_verifier` 及其 `SHA-256` challenge。
2. 从本机系统标识复算官方 `machineCode`（仅保存域分离 HMAC 派生值），只镜像不暴露硬件 UUID。
3. 在 `127.0.0.1` 随机端口启动一次性回环监听 `/cloud-auth/callback`，把端口放入 `POST /api/v1/desktop/authorizations` 请求。
4. 创建与兑换这两个**登录前握手**请求需要官方桌面客户端内置的客户端 HMAC。插件在需要浏览器登录时**从本机合法安装的官方 Cherry Studio 资源中只读提取该登录签名到内存**，不把它硬编码进本仓库、不写入日志、不保存到 Magpie auth。
   - 自动查找已安装的 `resources/app.asar`（Windows 常见安装位置、macOS `/Applications`、Linux `/opt`、`/usr/lib`）。
   - Windows 便携版自动在桌面/下载等常见目录找 `Cherry-Studio-*-portable.exe`。Windows 自带 `tar.exe` 只把 `resources/app.asar` 临时解到系统临时目录，12 秒左右读完主进程入口中的登录签名，随后立即删除临时目录。实测这条自动发现路径在本机成功。
   - 可以用 `CHERRY_STUDIO_APP_ASAR` 指向官方 `app.asar`；特殊环境下也可用 `CHERRY_STUDIO_CLIENT_SECRET` 传入本机已有的 64 位十六进制签名值。它只在登录过程中使用，绝不提交到 Git。
5. Magpie 打开 `authorization_url`。浏览器完成登录/确认后重定向回 `127.0.0.1:<随机端口>/cloud-auth/callback`，带 `authorization_id`、`state`、`handoff_code`。
6. 插件校验回环状态与 `state`，再向 `/api/v1/desktop/authorizations/{id}/exchange` 提交 `state`、`handoff_code`、`code_verifier`，兑换得到新设备的 access/refresh 对。
7. Magpie 把新会话保存到自己的私有 `plugin-auth.json`。它不与官方 Cherry Studio 共用设备密钥，也不共用 refresh token，因此两个程序可以各用各自的独立会话。

真实测试记录：`magpie plugin login cherry-plus` 自动拉起默认浏览器并完成授权；保存的登录记录 `hasCredentialPath=false`、有独立设备私钥与 refresh token；随后在 Cherry Studio 进程为 0 的情况下经 Magpie 推理成功，并真实触发了一次自动 refresh（新 refresh/access，有效期恢复到约 10 分钟）。

### 没有安装官方客户端时

浏览器登录的“创建授权/兑换”握手需要上述客户端签名。如果官方客户端资源完全不可用，但本机还有之前登录过的 `cherry-account.json`，`authorize` 会自动退回**导入已有会话模式**（见下节），仍能直连，不要求 Cherry Studio 运行。要纯浏览器首次登录且不提供 `CHERRY_STUDIO_APP_ASAR` / `CHERRY_STUDIO_CLIENT_SECRET`，请安装一次官方桌面版供读取其登录签名；不需要启动它。

### 可选兼容路径：导入已有会话

当无法解析客户端签名时，插件会尝试读取官方登录过的 `cherry-account.json`：

1. 校验 Ed25519 私钥派生公钥与保存的公钥一致、会话未过期。
2. 用已有设备会话调用 signed refresh，立即把新 refresh token 镜像回原文件，然后保存到 Magpie。
3. 发现顺序：`CHERRY_STUDIO_CREDENTIAL_FILE`（权威，写错不回退）→ `CHERRY_STUDIO_USER_DATA/Credentials/cherry-account.json` → 常见 `%APPDATA%\CherryStudio...` 和便携版 `data\Credentials\cherry-account.json` → macOS/Linux 对应位置。

导入模式是兼容/救急路径：它使用的是与 Cherry Studio 同一台的设备会话。Cherry Studio 只在启动时加载 refresh token 到内存，不协调外部轮换；长期使用时请保持 Cherry Studio 关闭，或优先使用插件独立的浏览器会话。浏览器模式创建的独立会话不受此限制。

## 账号显示名与真实额度

之前 Magpie 卡片只有 “Signed in”、没有账号名与额度。现在：

- **账号标签**：浏览器/导入回调读取 `/api/v1/account` 的 `display_name`。桌面 API 只给脱敏值（通常是掩码手机号）；可用下面的非敏感本地别名覆盖。插件把标签保存为 `auth.accountId` / `displayName`，Magpie 卡片、`magpie quota` 和 `/v1/magpie/accounts` 都会显示。
- **真实用量**：`auth.usage` 读取认证的 `/api/v1/account` 顶层 `quota_pools`，例如 `Plus 月度共享额度`、`limit_units=160000000`、`used_units=898`、`currency=CNY`、`next_recovery_at=2027-01-17T15:59:59Z`。插件按真实比值返回 Magpie window，卡片显示“剩余 100% · 覆盖 4 个模型”，套餐取权益 `plan_name= Cherry Plus`，到期日取 `expires_at`。没有数据时不编造数字。

自定义本机账号标签（只影响导入时保存到 Magpie 的记录，不进仓库/代码）：

```powershell
$env:CHERRY_PLUS_ACCOUNT_NAME = "我的 Cherry Plus"
magpie plugin login cherry-plus
Remove-Item Env:CHERRY_PLUS_ACCOUNT_NAME
```

或在 `plugins.json` 的条目加 `"options": {"accountLabel": "我的 Cherry Plus"}`。查看状态：`magpie quota cherry-plus`、`magpie plugin --json`（只筛选 `cherry-plus`，其他供应商可能含账号信息）。

## 模型目录（2026-12-17 实测）

认证请求 `/v1/models?limit=1000&catalog=full` 实际返回 8 项：4 个 Plus 付费模型、1 个独立免费模型、3 个尚未激活的 AMD 模型。插件按 `/api/v1/account` 权益过滤 `activation_required`，最终暴露 5 个可用模型：

| Magpie 模型键 | 线协议 `api.id` | 显示名 | 上下文 / 最大输出 | 工具 | 推理档位 | 图片输入 |
| --- | --- | --- | --- | --- | --- | --- |
| `deepseek-v4.1-flash` | `deepseek-v4.1-flash` | DeepSeek V4.1 Flash 1017 | 1,000,000 / 393,216 | 支持 | none、low、high、max | 支持 |
| `deepseek-v4.1-flash-1214` | `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 1,000,000 / 393,216 | 支持 | none、low、high、max | 支持 |
| `glm-5.3-flash` | `glm-5.3-flash` | GLM 5.3 Flash | 1,000,000 / 128,000 | 支持 | low、high、max | 支持 |
| `qwen3.8-flash` | `qwen3.8-flash` | Qwen 3.8 Flash | 1,000,000 / 128,000 | 支持 | — | 仅文本 |
| `deepseek-v4.1-flash-free` | `deepseek-v4.1-flash(free)` | DeepSeek V4.1 Flash 1214 Free | 1,000,000 / 384,000 | 支持 | none、low、high、max | 支持 |

实际 `endpoint_type` 为连字符 `openai-chat-completions` 或 `anthropic-messages`（也兼容下划线）。映射：OpenAI Chat → `@ai-sdk/openai-compatible`；Anthropic → `@ai-sdk/anthropic`。能力来自实时 `capabilities`；目录不携带推理档位，已观察模型的公开档位在 [src/core.mjs](src/core.mjs) 的 `KNOWN_MODELS` 补充，新未知模型先不带档位。Magpie host 会覆盖顶层模型 id，因此原始线协议 id 存在 `api.id`，括号 `(free)` 必须保留。

## 令牌生命周期

- access token 实测 `expires_in=600` 秒。`refreshLead=120` 秒，由 Magpie 在到期前调用插件 `auth.refresh` 并持久化。
- refresh 旋转 access 与 refresh；失败/网络断连/`409 REQUEST_REPLAYED` 在服务端短宽限内用新时间戳和请求 id 重签名重试。错误不带响应体或令牌。
- loader 每次请求都重新读取宿主当前的 auth；若携带旧 access 的请求返回 401，而宿主已轮换出不同的 access，会用同一请求体与幂等键重放一次。仍失败则把 401 原样返回，不循环重试。
- 插件对**浏览器创建的独立会话**不读写 Cherry Studio 凭证文件。`auth.refresh` 只更新 Magpie 私有登录记录。
- 对可选导入的会话才同步镜像回 `cherry-account.json`，并存在上述双客户端并发限制。
- 会话被服务端撤销/彻底过期时，重新运行 `magpie plugin login cherry-plus` 再做一次浏览器授权即可。

## 已运行验证

环境：Magpie 0.1.6649（Windows）、Cherry Studio 2.2.8 便携版仅用于测试客户端签名提取、Node 24.11.1（测试）。

- `npm test`：**21 项通过**，含 HMAC 测试向量、真实 Ed25519 verify、带模拟服务器的回环回调/PKCE 校验、客户端签名解析、令牌刷新重试、目录/额度映射、插件导入与浏览器回调钩子。
- 真实独立浏览器登录成功并自动保存新设备会话；Cherry Studio 进程 0 个、23333 无监听时，经 Magpie 调用 `cherry-plus/deepseek-v4.1-flash` 非流式 `HTTP 200`、`finish_reason: stop`、正文 `PONG`，usage 带 reasoning token 明细。
- 同一阶段 `stream: true` 返回 `text/event-stream`，增量内容 `1 2 3 4 5`、收到 `[DONE]`。
- 真实强制到期测试：`magpie quota cherry-plus` 触发自动 refresh，refresh/access 指纹变化，有效期恢复约 600 秒；额度卡显示账号别名、`Cherry Plus`、`Plus 月度共享额度`、“剩余 100% · 覆盖 4 个模型”。

## 隐私、安全与网络约束

- 仓库从不包含真实凭证、token、个人昵称/手机号、设备 UUID、机器码、HAR、截图或厂商内置签名密钥值；测试只用临时生成的密钥与 `Tester` 等合成数据。
- 运行时敏感数据：浏览器模式的独立会话与设备私钥只保存在 Magpie 私有 `plugin-auth.json`。导入模式另外同步官方 `cherry-account.json`。保护用户目录。
- 从官方客户端提取的客户端 HMAC 签名只在一次浏览器登录的内存闭包中使用；不输出、不落盘到仓库或 auth。
- Cloud origin 严格白名单两个官方 HTTPS origin；请求不得换 origin、`redirect:"error"`。推理 loader 只允许 `POST /v1/chat/completions`、`/v1/messages`，每次新 `Idempotency-Key`，对实际发送字节签名/哈希，无固定总时长（流式可长跑，跟随 AbortSignal）。
- `cloudRequest` 总会清除调用方带来的 `Authorization`、proxy auth、`x-api-key`、`Cookie`、`Origin`、`Referer`、`x-magpie-*`、`cherry-*`、幂等键后再重建。
- 回环回调只监听 `127.0.0.1` 随机端口；校验 `state`、`authorization_id`、一次性 `handoff_code`；PKCE verifier 从不出现在 URL；授权 URL 仅接受官方 HTTPS 域名；超时/取消关闭监听。不回显令牌、不记录请求正文。
- 不绕过权益/额度/限流，429/QUOTA_EXHAUSTED 原样返回，不自动重放计费请求。

更多见 [SECURITY.md](SECURITY.md)、[AGENTS.md](AGENTS.md)、[docs/protocol.md](docs/protocol.md)。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 浏览器没有弹出 | 运行 `magpie plugin login cherry-plus --no-open`，手动打开打印的 `https://accounts.cherryai.com.cn/desktop/authorize?...`；确保该 URL 未被修改。 |
| 浏览器授权后超时/报窗口未登录 | 在打开的浏览器中登录或确认 Cherry Cloud；不要关闭浏览器标签，直到看到“Cherry Plus 登录完成”。重试登录会生成新的 `state` 与设备密钥。 |
| 首次解析签名耗时较长或失败 | Windows 便携版首次约 12 秒只读解包；确保 `%TEMP%` 有足够空间。安装版通常直接读 `app.asar` 更快。也可设 `CHERRY_STUDIO_APP_ASAR` 指向官方 `app.asar`。若本机已有 `cherry-account.json`，自动回退导入；若两者均无，则无法完成首次登录握手。 |
| 卡片没有账号名 / 暂无额度 | 旧版 `0.1.x` 占位记录没有账号与 usage。`magpie plugin logout cherry-plus` 后升级并重新 login。默认显示 Cloud 脱敏标签；用 `CHERRY_PLUS_ACCOUNT_NAME` 指定本地别名。 |
| 仍报 `23333` 连接失败 | 运行旧桥接代码或旧登录。确认更新到 `0.2.2`，`magpie plugin --json` 中 API 是 `https://cloud.cherryai.com.cn/v1`。 |
| HTTP 401 `AUTH_REQUIRED` / `SESSION_EXPIRED` | 轮换瞬间失效的在途请求会由 loader 自动用新 auth 重放一次；若仍失败或会话被撤销/过期，重跑 `magpie plugin login cherry-plus`。导入模式若原会话 revoked，需要重新在 Cherry Studio 登录后再导入。 |
| HTTP 429/QUOTA_EXHAUSTED | 服务端额度或限流决定；查看 Magpie 额度卡/Cherry 原页面，插件不重放计费请求。 |
| 模型返回 400 `Invalid model format` | 使用当前版本映射的 `api.id`；检查 `magpie plugin --json` 的 `apiId`。不要给原始 id 添加旧网关的 `cherryai-subscription:` 前缀。 |

## 开发

无运行时 npm 依赖，只用 Node/Bun 标准库；Node 22+ 用于测试，Magpie 自带 Bun 运行插件。

```powershell
npm test
npm run check
```

### 发布到 npm

包名是 `magpie-cherry-plus`，`publishConfig` 已指向 `https://registry.npmjs.org/` 且为 public。首次发布（尚无包时 OIDC 不可用）需要本机登录后手动执行：

```powershell
npm login --registry=https://registry.npmjs.org
npm publish
```

首次发布后，在 npmjs.com 的包设置里添加 Trusted Publisher（GitHub Actions / `MakeBlackSheepGreat` / `magpie-cherry-plus` / `publish.yml`），之后推送 `v*` tag 会由 `.github/workflows/publish.yml` 自动发布，不需要保存长期 token。

```text
index.mjs                唯一导出 CherryPlusPlugin；测试通过 ._internal 取辅助函数
src/cloud.mjs            机器码、Ed25519 v2 签名、凭证解析/镜像、refresh、受限 Cloud 请求
src/browser-login.mjs    浏览器授权、回环回调、PKCE/HMAC、官方签名运行时提取
src/core.mjs             模型/能力/额度映射、Magpie/OpenCode 钩子与兼容导入
test/core.test.mjs       21 项单元/模拟集成测试
docs/protocol.md         协议逆向规格、真实字段与证据
AGENTS.md                给代码 Agent 的维护规则与验收清单
SECURITY.md              隐私与漏洞报告约定
```

本地开发先 `magpie plugin logout cherry-plus`，`magpie plugin add <仓库绝对路径>`，再 `magpie plugin login cherry-plus`。修改后桌面 Magpie 可能持有旧宿主，插件页关开或重新 CLI 登录。验收只做少量真实推理，避免消耗额度；敏感测试材料不写入仓库。

## 许可证

[MIT](LICENSE)。Cherry Studio、Cherry Plus、Magpie 及相关标识归各自权利人所有。
