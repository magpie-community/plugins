# Croli 免费模型 Croli Free Models for magpie

> 本项目基于 [MYCF711/magpie-croli](https://github.com/MYCF711/magpie-croli) 二次修改并维护，由 qaz139688 发布。原项目采用 MIT License，详见 [NOTICE.md](./NOTICE.md)。

> [!IMPORTANT]
> **2026-11-29 起，插件已支持 Croli 免费模型的设备签名，模型可以直接用（现已支持 Windows / macOS / Linux）。**
> `ds.croli.net` 的免费池从 2026-11-26 起要求官方客户端的设备身份（`x-croli-device-*` 四个头）。
> 插件读取本机 Croli 客户端注册在系统凭据存储（Windows 凭据管理器 / macOS 登录钥匙串 / Linux Secret Service）里的设备私钥，按网关规范对每条请求重新签名。
> 因此调用免费模型仍需要本机安装并登录过一次 Croli 官方客户端；换机器或客户端被移除设备后重新登录即可。
>
> 插件仍然保持账号相关能力：登录、积分、每日签到、每日首聊、邀请链接都不受影响。

**6 个在线模型，一把 API Key，0 个官方客户端进程，0 条注入提示词。**

把 Croli 网关变成 magpie 里的原生 OpenAI 兼容供应商；调用时不启动 Croli 进程、不经过 Agent，用本机设备凭据签名后直接请求。

```text
6 个在线模型（静态表 8 条，按上游目录实时过滤）
已实测模型通过图片输入验证
1 次导入，长期保存独立网关 Key，登录自动续期
0 条附加 system / developer / instructions
```

---

## 功能

- **原生 API Key** —— 直接粘贴 `csk_...`，或由本机登录态一次性换取，之后脱离官方客户端。
- **多模型直通** —— 展示 DeepSeek、GPT、Claude 的在线路由，不带入隐藏或已下架别名。
- **提示词零注入** —— 不添加 Croli 客户端提示词，也不增删调用方的 system、messages、tools 或 schema。
- **流式原样返回** —— SSE 交给 magpie 转发，支持 `[DONE]`、Token usage、思考内容与工具调用。
- **图片输入** —— 已实测的模型通过同一测试图识别验证。
- **错误正确分流** —— 登录失效、模型错误、限流、超时和上游不可用分别处理。
- **真实额度可选** —— 一次性导入时显示积分和每日试用额度；纯 API Key 模式不伪造额度读数。
- **自动签到与任务** —— 置顶开关控制每日签到和每日首聊，只有真实对话完成后才上报。
- **自动邀请链接** —— 置顶开关控制官方邀请链接展示；只缓存邀请码，不缓存或展示 token。
- **安全续期** —— 账户 JWT 由 Clerk 公共客户端续期；轮换后的会话原子写入按账号 `uid` 隔离的插件恢复文件（`~/.cache/magpie/croli-session__*.json`），对官方客户端 `Croli/auth.json` 全程只读，绝不覆写已切换的桌面账号。

---

## 模型

**DeepSeek / OpenAI / Anthropic** —— 静态表保留 8 条，插件按上游 `GET /v1/models` 实时过滤后展示 6 条；实际上游可能经 OpenRouter、OpenCode 或 Magpie 中转。
「当前状态」以 2026-11-30 实测为准；限流和上游故障会随上游恢复自动恢复。

| 发行商 | 模型 ID | 上下文 | 最大输出 | 文本 / 图片 | 当前状态 |
|---|---|---:|---:|---|---|
| DeepSeek | `DeepSeek-V4.1-Flash` | 1,048,576 | 384,000 | ✓ / ✓ | 可用 |
| OpenAI | `gpt-6.1-sol` | 1,050,000 | 128,000 | ✓ / 未测 | 可用 |
| OpenAI | `gpt-5.6-sol` | 1,000,000 | 128,000 | ✓ / 未测 | 上游 500（请求超时） |
| OpenAI | `gpt-5.6-luna` | 1,000,000 | 128,000 | ✓ / 未测 | 可用 |
| OpenAI | `gpt-6-luna` | 1,050,000 | 128,000 | ✓ / ✓ | 已下架（不在目录） |
| Anthropic | `claude-opus-5.5` | 1,000,000 | 128,000 | ✓ / ✓ | 上游 5 小时限额（15:50 后恢复） |
| Anthropic | `claude-sonnet-5-5` | 1,000,000 | 128,000 | ✓ / 未测 | 可用 |
| xAI | `grok-4.6` | 500,000 | 450,000 | ✓ / ✓ | 已下架（不在目录） |

声明 `low / medium / high` 思考档；调用方也可以直接传原生 `reasoning_effort`。试用额度用完后可能消耗 Croli 积分，因此插件不会把这些模型误标成永久免费。

---

## 签到 / 每日任务 / 邀请

- **每日签到**：每天 100 积分，连续签到另有奖励；由 Magpie 按北京时间调用，重复执行保持幂等。
- **每日首次对话**：每天 200 积分，非流式确认 choices 或 SSE 完整结束后才上报。
- **一次性导入会话**：首次导入本地会话 100 积分，只读取状态，不伪造导入。
- **邀请链接**：每个 Croli 账号一个稳定官方链接，可重复分享；插件只用 `rotate:false` 读取或首次生成，不自动轮换。
- **首选邀请源**：默认把 Magpie 首选账号排在下拉第一项，可选最新账号、指定账号或手动邀请码，并记住选择。关闭开关时自动使用最近首次见到的账号；手动预留码不被自动覆盖。

「首选账号作为邀请源」「自动签到与每日任务」「回传 Token 用量」都显示完整说明，暂位于模型下方，避开 Magpie 置顶容器与页头 `.top` 的 46px 限高冲突。账户功能需要一次性导入的 Clerk 凭证；纯 API Key 聊天不受影响。

---

## 安装

源码与版本 Release 托管于 [qaz139688/magpie-croli](https://github.com/qaz139688/magpie-croli)，未发布 npm 包。

```bash
magpie plugin add github:qaz139688/magpie-croli
```

然后四选一：

1. **一次性导入**：在 Croli 供应商卡片选择「从本机 Croli 登录态导入 API Key」。导入只发生一次，之后聊天只用独立网关 Key，不启动客户端进程；续期时会只读参考本机 `Croli/auth.json` 跟进同账号最新会话，并把轮换会话写入按账号隔离的插件恢复文件，绝不写回或覆写官方客户端登录态。设备签名只用系统凭据存储里的设备私钥。
2. **网页授权登录（浏览器可在其他设备）**：选择「网页授权登录（浏览器可在其他设备）」，自动打开 Clerk OAuth 2.0 + PKCE 授权页（支持 Google / GitHub）；如果浏览器和 magpie 不在同一台机器，登录后页面停在 `127.0.0.1` 回调地址时把完整地址粘回 magpie 即可完成。
3. **邀请注册**：选择「使用邀请链接注册并导入」，在 `inviteSource` 下拉中选择最新账号、指定账号或手动邀请码；默认首选账号并记住选择，仅新注册账号有效。插件会自动打开邀请页，完成注册后可在同一浏览器打开指引里的网页授权地址直接导入新账号（或登录桌面端等待自动检测新号），不会再误导入旧账号。
4. **手动粘贴**：选择「Croli 网关 API Key」，粘贴 `csk_...`。

**前提**：调用免费模型需要本机安装并登录过一次 Croli 官方客户端（由它向系统凭据存储注册设备私钥）。第 2 条网页授权登录本身不要求本机客户端里先登录该账号（适合多号、无浏览器或容器环境获取账号凭证），但发往网关的聊天/目录请求仍需本机存在已注册的设备私钥。
换机器、重装系统或在客户端里移除设备后，重新登录一次 Croli 即可；插件本身不需要客户端进程常驻。

### 设备私钥在哪

| 平台 | 位置 | 读取方式 |
|---|---|---|
| Windows | 凭据管理器 `secret:free-device-key.croli` | PowerShell Advapi32（PKCS#8 base64，UTF-16LE） |
| macOS | 登录钥匙串（`service=croli`，`account=secret:free-device-key`，回退 `free-device-key`） | `security find-generic-password` |
| Linux | Secret Service（gnome-keyring / KWallet，`service=croli`，`username=secret:free-device-key`） | `secret-tool lookup` |

**Linux / macOS 排障**：
- Linux 上 `secret-tool` 属于 `libsecret-tools`（如 `apt install libsecret-tools`），且需已解锁的 Secret Service 钥匙串与 `DBUS_SESSION_BUS_ADDRESS`；自检可用 `secret-tool lookup service croli username secret:free-device-key | head -c 20`（输出以 `M` 开头即成功）。
- macOS 首次读取钥匙串时若弹窗询问权限，请点击「允许 / 始终允许」访问 `croli` 条目。
- 无法自己生成 P-256 私钥冒充设备：服务端校验设备公钥是否已由官方客户端注册，未注册密钥会被拒。

也可使用命令行进入登录流程：

```bash
magpie plugin login croli
```

验证安装：

```bash
magpie plugin list
curl http://127.0.0.1:3425/v1/models
```

---

## 自检工具

`tools/` 下有三个本地核验工具，用来确认「这个名字背后现在到底是谁在服务」：

```bash
node tools/probe.mjs route        # 只读响应头里的上游模型名，1 次请求
node tools/probe.mjs fp           # 取一份数字指纹样本
python tools/probe-score.py <样本>   # 离线判归因，不联网
node tools/model-health.mjs       # 巡检在线模型是否真的能回话
```

`probe.mjs` 内置三条约束（单请求、10 分钟冷却、每天 4 次）。原因是 Croli 免费池对
短时间高密度请求会直接封账号——2026-12-03 实测约 30 次请求即触发
`403 User has been banned`。细节见 [`tools/README.md`](./tools/README.md)。

---

## 常见问题

**模型调用报「未找到 Croli 设备凭据」或「Croli 拒绝了本机设备签名」怎么办？**
说明本机没有可用的 Croli 设备凭据：没装客户端、没登录过、在 Croli 里把这台设备移除了，或系统钥匙串未解锁/未装 `secret-tool`。
打开官方 Croli 客户端登录一次即可（插件会按系统从 Windows 凭据管理器 / macOS 登录钥匙串 / Linux Secret Service 读取设备私钥并自动重签）。
这条错误是模型级 `404`（`type: croli_device_gate`）或 400 缺凭据提示，不会把账号误标成登录失效，渠道组也能落到下一个供应商。

**设备签名会不会碰到账号密码？**
不会。插件只读取本机 Croli 客户端注册的 ECDSA P-256 私钥，用它给每次请求签一个短时签名；
不读取、不保存账号密码，也不修改 Croli 客户端。

**运行时还需要打开 Croli 吗？** 不需要进程常驻。设备私钥只在本机凭据管理器里，插件直接读取并签名；
只有换机器、重装或设备被移除后，才需要打开客户端重新登录一次。

**会不会把官方客户端的系统提示词带给模型？** 不会。调用链不经过客户端；插件自己也不添加或改写提示词。

**会不会删除 DSH 或其他调用方的 system prompt？** 不会。零注入不等于删除调用方上下文，原有 messages 和 tools 会原样保留。

**纯 API Key 为什么看不到积分、签到和邀请？** 这些账户接口使用另一套 Clerk JWT。插件会明确提示，而不是编造读数；重新一次性导入即可启用。

**邀请链接会泄露 token 吗？** 不会。链接只包含可公开分享的邀请码；JWT、refresh token 和网关 Key 不会进入链接、邀请缓存或验证报告。

**Key 失效怎么办？** 账户 JWT 会自动续期；网关 Key 被吊销或轮换时重新一次性导入或更换即可。目录返回 401 时只会标记这个账号，不影响其他供应商。

**报 HTTP 530 / Cloudflare error 1033 怎么办？** 这是 Croli 网关自己的 Cloudflare Tunnel 暂时不可达（上游隧道掉线），不是你的 Key、设备签名或插件问题，通常几十秒到几分钟恢复；等一会儿重试即可，不用重新登录或改代理。

**这是官方直连吗？** 不是。它是 Croli 网关的独立客户端，网关还会连接上游服务商。

---

## 参考源

| 来源 | 用在哪 |
|---|---|
| [MYCF711/magpie-plugin-scaffold](https://github.com/MYCF711/magpie-plugin-scaffold)（MIT） | 仓库结构、九钩子、通用模块、检查器与测试契约 |
| [Croli 0.0.17](https://www.croli.net/) 本地解包与接口实测 | 网关地址、四个可用模型、鉴权与上游证据 |
| [DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing) | DeepSeek 版本与输出上限交叉核对 |
| [OpenCode Console Models](https://opencode.ai/docs/console/models/) / [OpenRouter Models](https://openrouter.ai/api/v1/models) | 模型 ID、上下文与能力交叉核对 |

实现与验证细节见 [`docs/internals.md`](./docs/internals.md)。

---

> 更新记录：[`CHANGELOG.md`](./CHANGELOG.md)

## 许可

MIT。

## 免责

本项目与 Croli（STARRYY PRIVATE LIMITED）无隶属关系，不是官方工具，也未获其授权或背书。
所有接口地址、请求头与模型名都来自公开可见的客户端行为与公开文档，上游随时可能变更。

代码按「现状」提供，不带任何明示或暗示的担保。因使用本插件或 `tools/` 下的工具
导致的账号限制、额度损耗或其他后果，由使用者自行承担。
