# magpie-freecode

<p align="center"><img src="./assets/logo.svg" width="88" height="88" alt="freecode logo" /></p>

把 [freecode.sh](https://freecode.sh) 的每日免费云端模型接进 [magpie](https://usemagpie.ai) / OpenCode。
不依赖网页工具，直接对接 freecode 桌面端的 Anthropic Messages 推理接口。

```
登录      浏览器设备码（OAuth device flow）+ DPoP 自证，无需 API Key / Cookie
多账号    每个账号独立 DPoP 密钥 + 独立设备盐生成的强虚拟设备身份，互不关联、不共享设备限流桶
协议      Anthropic Messages（流式 / 工具调用 / 1M 上下文 / 会话前缀缓存）
模型      free / gemini-neon / muse-ember / gpt-astra / ergo（目录实时拉取）
额度      今日额度 + 推广额度 + 并发槽位；每日模型凭证（checkin）自动领取
```

## 特性

- **设备码登录**：`magpie plugin login freecode` 打开浏览器确认设备码即可，token 每小时自动续期（refresh token 轮换）。
- **按账号设备身份**：复刻桌面端 `calculateMachineIdentity` 指纹算法；每个账号用独立 `deviceSalt` 生成
  稳定的强虚拟设备快照（机器码 / 硬件 UUID / 序列号 / hostname / MAC / 安装号），`quality: strong`。
  设备身份不依赖宿主机硬件，同一账号在本地、远端服务器或容器中保持一致。
- **多账号**：重复登录不同账号即可；同账号重复登录按 `accountId + uid` 自动去重。也支持从文件批量导入。
- **实时模型目录**：按账号调用 `/api/workspace/funded-models`，保留已知模型的实测上下文/输出上限。
- **用量卡片**：今日额度（`usedRatio` → 百分比 + 重置时间）、推广额度、并发槽位（旁路文本）、近 30 天 tokens。
- **每日凭证**：自动读取 `ergoVoucher` 并领取当日模型凭证（`auth.checkin`）。
- **会话亲和**：把 magpie `sessionID` 映射为上游 `x-freecode-conversation` 与创建时间，命中会话级前缀缓存。
- **自动自愈**：401 刷新 token 重试、403 `device_verification_required` 自动登记设备后重试。
- **扩展位**：`src/extensions/` 预留请求头、推理体变换、额外额度窗口、卡片按钮、登录后回调等钩子。
- **已实测**（2026-12-26）：设备码登录、设备登记、非流式/流式推理、工具调用（`tool_calls`）、
  `thinking` 参数、refresh token 轮换、用量卡片（今日额度 / 推广额度 / 并发槽位）全部通过 magpie 网关验证。

## 模型

目录随账号实时拉取，常见模型：

| 模型 | magpie 模型 id | 上游 id | 上下文 / 输出 | 思考等级（models.dev） | 说明 |
|---|---|---|---|---|---|
| DeepSeek 4.1 Flash 12-14 | `deepseek-v4.1-flash` | `free` | 1,000,000 / 32,768 | `none` / `low` / `high` / `max` | 默认每日免费模型，界面显示 1M |
| Gemini Helium | `gemini-helium` | `gemini-neon` | 200,000 / 32,768 | `minimal` / `low` / `medium` / `high` / `xhigh` | 限时推广额度 |
| Muse Ember 1.1 | `muse-ember` | `muse-ember` | 200,000 / 32,768 | 未确认 | 账号有权限时由目录返回；当前账号返回 403 `unsupported_model_route` |
| GPT-6.3 Astra | `gpt-astra` | `gpt-astra` | 200,000 / 32,768 | 未确认 | 账号有权限时由目录返回；当前账号返回 403 `unsupported_model_route` |
| Ergo | `ergo` | `ergo` | 200,000 / 32,768 | 未确认 | 需 Premium Week / 每日凭证；当前账号返回 409 `ergo_voucher_required` |

全量以 `magpie models` 与应用内模型列表为准。插件用规范展示 id 作为 magpie 模型 key
（如 `freecode/deepseek-v4.1-flash`、`freecode/gemini-helium`），原始上游 id 放在
`model.api.id`，网关请求自动映射回 `free` / `gemini-neon`。这样模型设置界面里
id、等同于、列为三处保持一致，无需手动调整。

思考等级来自 models.dev 的模型自身目录（上游目录不声明等级）：`magpie models` 默认提供
DeepSeek `low/high/max` 与 Gemini `low/medium/high/xhigh`；上游实测接受
`thinking.budget_tokens` 与 `output_config.effort` 并返回 200，但响应只返回文本块，
不含 thinking 块或 reasoning_tokens（是否内部生效未确认）。

## 安装与登录

```bash
# 1. 安装插件（本地目录 / GitHub）
magpie plugin add /path/to/freecode
# 或：magpie plugin add github:CodarZ/freecode

# 2. 登录第一个账号（打开浏览器确认设备码）
magpie plugin login freecode

# 3. 再登录一个账号（多账号）
magpie plugin login freecode

# 4. 检查
magpie plugin list
magpie providers
magpie models
magpie quota
```

在 magpie 应用里：**Plugins → Add a plugin** 选择目录或填 GitHub 地址，然后在 freecode 供应商点登录。

### 从文件导入多账号

magpie 的「Import accounts from a file…」支持导入 JSON：

```json
{
  "accounts": [
    { "refreshToken": "fc_rt_…", "dpopJwk": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…", "d": "…" } },
    { "accessToken": "…" }
  ]
}
```

也兼容 `refresh_token` / `jwk` 字段（FreeCode2API 风格）。

## 使用

任何 agent（Claude Code、Codex、Gemini CLI、OpenCode 等）选择 `freecode/free`、`freecode/gemini-neon` 等模型即可。
Claude Code 走 `passthrough: true` 原样透传请求体与 `anthropic-beta` 头；其他协议由 magpie 自动翻译成 Anthropic Messages。

## 目录结构

```text
freecode/
├── assets/logo.svg          freecode 官方图标（取自 freecode.sh/icon.svg，同时内嵌在 package.json 与 src/constants.ts）
├── src/
│   ├── index.ts             插件入口（只导出一个插件函数）
│   ├── constants.ts         端点、客户端版本、已知模型、图标
│   ├── types.ts             magpie 契约与协议类型
│   ├── core/
│   │   ├── dpop.ts          P-256 DPoP proof（RFC 9449）
│   │   ├── identity.ts      机器指纹 + 按账号设备盐派生
│   │   ├── device-flow.ts   设备码 / token 兑换 / refresh 轮换
│   │   ├── errors.ts        上游错误解析与语义
│   │   └── client.ts        DPoP 请求层（401/403 自愈、目录缓存、推理头清洗）
│   ├── features/
│   │   ├── auth.ts          登录方式、refresh、loader
│   │   ├── credentials.ts   凭据构造与导入
│   │   ├── models.ts        静态兜底 + 实时模型目录
│   │   ├── usage.ts         额度卡片（今日 / 推广 / 槽位 / 扩展）
│   │   ├── checkin.ts       每日模型凭证
│   │   ├── headers.ts       会话亲和头
│   │   └── import.ts        文件批量导入
│   └── extensions/index.ts  扩展点注册表（预留位）
├── tests/                   离线单测（42 项）+ 实机冒烟
└── docs/
    ├── PROTOCOL.md          协议取证与实现对照
    └── EXTENDING.md         扩展位与升级指南
```

## 常见问题

- **为什么用 TypeScript 而不是 Go / Rust？**
  magpie 插件宿主是 Bun，原生执行 TypeScript；DPoP 走 WebCrypto、指纹按盐缓存、推理流零拷贝透传，
  没有需要原生进程的性能热点。引入旁路二进制只会增加安装与维护成本。详见 [docs/EXTENDING.md](./docs/EXTENDING.md)。
- **会不会多个账号共用本机指纹被限流？**
  不会。每个账号有独立 `deviceSalt`，生成的机器码 / UUID / 序列号 / hostname / MAC / 安装号各不相同，也不读取本机真实硬件。
- **远端部署的 magpie 为什么也能用同一份凭据？**
  设备身份由凭据里的 `deviceSalt` 确定性生成（`quality: strong`），不依赖宿主机硬件。服务器或容器缺少 `machine-id` / DMI 时不会降级为 weak/medium；跨机器同步凭据后首次请求若需重新登记设备，插件会自动调 `get-session` 并重试。
- **提示 `client_update_required`（409）？**
  上游提高了桌面端最低版本，更新 `src/constants.ts` 的 `CLIENT_VERSION` 即可（来源 `releases.freecode.sh`）。
- **提示 `desktop_client_required`（403）？**
  上游推理端点要求 `User-Agent` 为桌面端内嵌 OpenCode 引擎标识（当前 `opencode/latest/2.5.1/cli`）且携带有效会话头；插件已自动处理。若桌面端更新后再次出现，按 `rc.json` 的 `version` / `engineVersion` 同步 `CLIENT_VERSION` 与 `ENGINE_VERSION`。
- **提示 `device_verification_required`（403）？**
  上游要求 `quality: strong` 且与已登记设备身份一致；插件已用 `deviceSalt` 生成稳定的强虚拟设备身份，并在收到该 403 时自动调 `get-session` 重新登记后重试一次。若仍失败，确认远端已加载新版插件、账号未被风控或网络出口未被封禁。
- **提示 `529 overloaded_error` / `model_capacity_unavailable`？**
  不是封号，是 FreeCode 上游模型容量暂时不足（常发生在 Gemini Helium 高峰）。magpie 会自动短暂冷却并提示 `overloaded: not asked again before ...`。等待冷却后重试，或给该模型配置备用路由（如把 `auto-gemini-helium` 或自定义分组加入 `freecode/deepseek-v4.1-flash` / `t-magpie/deepseek-v4.1-flash`）；插件已把单账号并发设为 1，避免同时请求触发 `429 All runs are busy`。
- **提示 `ECONNRESET` / `502`？**
  多为代理出口切换或长连接被中断。保持固定、稳定的美国节点，避免请求进行中切换节点。
- **提示 `account_blocked` / `vpn_blocked` / 401？**
  前者是账号风控，后者是出口或登录失效；按提示重新登录或更换出口，不要高频切换 IP。
- **额度用完了？**
  等卡片显示的重置时间，或到 freecode.sh 的 Account → Rewards 领 Usage reset；多账号可路由到其它账号。

## 参考仓库

以下仓库是协议与实现参考（非竞品），迭代较快；上游协议或客户端版本变化时，优先对照它们跟进：

| 仓库 | 参考内容 |
|---|---|
| `2951461586/FreeCode2API` | 桌面端 `local/runtime.mjs` 逆向：设备流、DPoP、机器指纹算法、请求头与端点 |
| `wjn6/opencode-freecode-auth` | 模型上下文/输出上限实测、`account-slots` 与 `/usage` 区分、DPoP `ath` 与设备登记顺序 |
| `lhr0820/magpie-freecode` | 网页工作区路径的行为对照（本插件不采用） |

本仓库为独立实现（MIT），未复制上述项目的代码；插件图标取自 freecode.sh 官方 `/icon.svg`。

> 更新记录：[CHANGELOG.md](./CHANGELOG.md)

MIT
