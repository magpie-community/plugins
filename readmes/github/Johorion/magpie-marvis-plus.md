<div align="center">

<img src="assets/icon.png" width="112" alt="腾讯 Marvis">

# 腾讯 Marvis for magpie

### QQ / 微信登录，本机 / 远程 uskey 签票；DeepSeek V4.1 Flash 1214 / 1017、DeepSeek V4 Flash 0731、HY4-Flash 与 Qwen 3.8 27B 五条模型直连 Marvis 网关。

[![version](https://img.shields.io/badge/version-0.5.0-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-Marvis%20gateway-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-9-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>magpie-marvis-plus · 保留本地五种登录方式 · 支持 Windows 本机与 NAS / Linux 远程签票 · 独立实现版</sub>

</div>

---

> 非官方插件，与腾讯 Marvis 没有隶属或合作关系。

把 [magpie](https://usemagpie.ai) 接到腾讯 Marvis：使用 marvis 账号登录，不粘贴 API Key；模型请求走 Marvis 模型网关，业务接口（钱包、用户资料、续期）走带签名的 `/v3/*`。

## 通道

- 推理入口：`POST https://yybadaccess.3g.qq.com/v1/chat/completions`（OpenAI 兼容）。
- 业务入口：`https://yybadaccess.3g.qq.com/v3/*`（查询串或请求体 + 时间戳 + accessKey + nonce 做 MD5 签名）。
- 模型请求使用 Marvis agent UA 与 `Ual-Access-*` 身份头；每次请求向本机常驻 worker 申请一张一次性 uskey 票据，随 `Ual-Access-MarvisExt` 发出。worker 加载厂商 SDK 动态库，票据按请求上下文现签现用。
- 请求体进入插件后统一做模型槽位归一：magpie 列表模型 ID、槽位名和旧数字下标都能落到上游槽位；工具 schema 与图片输入在转发前归一。
- 0.5.0 起直通：`system` / `tools` / `messages` / `stream` 原样发给上游（只做模型槽位归一、工具 schema 补 `type: "object"`、图片输入归一）。工具调用走后端原生 `tool_calls`（不再做文本桥接、不再改 system）。
- 账号端点三档（2027-01-02 起上游按账号放行）：`node scripts/probe-endpoint.mjs` 探测每个账号并写入 `marvis-plus-endpoint.json`：
  - 白号：`/v1/chat/completions` 200，所有模型可用；
  - 半黑号：chat 被 `4100406` 拒，但 `/v1/messages` 200（同一套头、OpenAI 形状 body、tools 原生；模型受限），插件自动改走 `/v1/messages`，`5104002` 时换内部槽位（`main-auto` 等）重发；请求过大（>150KB）时丢掉最早历史；
  - 黑号：两个端点都不通，只能换号；
  - 没有探针记录的账号按「非白号」处理（走 `/v1/messages`）；成功请求会把档位记回状态文件。
- 错误分流：`3000100` 上下文超限自动把 `max_tokens` 减半（封顶 8192）重试一次；`402` / `3000001` 额度耗尽 → 429 `quota_exhausted`；400 `3000101` → 503 可重试；模型级失败 → 404；登录态失效 → 401（带 `X-Magpie-Sign-In: expired`）；`4100404` 风控 → 503 + 本地冷却。
- 成功响应支持非流式 JSON 与 SSE：响应里的 `model` 字段会把已知假标签（`deepseek-v4-flash-202605`）或 TABLE 槽位名回显为 magpie 列表模型 ID（例如 `deepseek-v4-flash-official` → `deepseek-v4.1-flash-1214`）；其它模型值原样透传，不掩盖真实换模型。SSE 按行实时转换，保留 `[DONE]`、空行、LF/CRLF 与跨 chunk 切开的半行。
- 明确不可用名单（目前 `kimi-k2.5`）在本地返回 404，不发出网络请求。

## 模型目录

| 模型 id | 显示名 | 上游槽位 | 上下文 | 能力 |
|---|---|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-v4-flash-official` | 1M | 推理 / 工具 / 图片 |
| `hy4-flash` | HY4-Flash | `hy3-preview-agent-real` | 1M | 推理 / 工具 |
| `qwen3.8-27b` | Qwen 3.8 27B | `hunyuan-turbos-vision` | 32K | 图片 |
| `deepseek-v4.1-flash-1017` | DeepSeek V4.1 Flash 1017 | `deepseek-v4.1-flash-official` | 1M | 推理 / 工具 / 图片 |
| `deepseek-v4-flash-0731` | DeepSeek V4 Flash 0731 | `deepseek-v4-flash-volcengine` | 1M | 推理 / 工具 |
| `hy4` | hy4 | `hy4` | 1M | 推理 / 工具 / 图片 |
| `main-auto` | main-auto | `main-auto` | 200K | 推理 / 工具 |
| `hunyuan-2.0-instruct-20251111` | hunyuan-2.0-instruct | `hunyuan-2.0-instruct-20251111` | 200K | 推理 |
| `venus-vision-llm` | venus-vision-llm | `venus-vision-llm` | 200K | 推理 / 图片 |

- 模型原始表、槽位映射、旧别名、不可用名单集中在 `src/marvis/catalog.mjs`，`config` 与 `provider.models` 两个钩子都从这里生成，避免两套形状漂移。
- 槽位真实路由可用 `node scripts/probe-served.mjs` 自查（逐账号 × 逐槽位读响应体里的 `model`，`--json` 机器可读，发现快照被改返回退出码 2）。
- 上游响应体的 `model` 字段不可信，以指纹为准。2026-12-27 实测：`deepseek-v4-flash-official` 3/3 样本判 1214（`deepseek-v4.1-flash-1214`，p=0.9882）；`deepseek-v4.1-flash-official` 判 1017（p=0.9836）；`deepseek-v4-flash-volcengine` 判 0731（p=0.9981）。`deepseek-v4-pro-official`、`deepseek-v4.1-flash-external`、`deepseek-v4-pro-external` 实际都回 `deepseek-v4.1-flash-external`（1017），在 `SLOT_ALIASES` 里归到 `deepseek-v4.1-flash-official`。旧假标签是 `deepseek-v4-flash-202605`，插件把它和已知槽位名都映射回 magpie 模型 ID。
- 能力字段同时生成两套形状：`config` 用 `modalities` 数组与 `tool_call`，`provider.models` 用五键 `capabilities` 对象与 `toolcall`；改能力时只改目录一处。

## 登录与续期

`magpie plugin login marvis` 提供三条路：

1. QQ 授权登录：插件起隔离 Chromium 窗口，在回调请求阶段拦截 code，再带本次虚拟设备 guid 换取登录态。
2. 微信授权登录：同上，state 本身作为设备 guid 关联。
3. 从本机 Marvis 导入：客户端已登录时直接读取本机登录态，不依赖浏览器。

- 授权页也可以走手动粘贴回调地址：插件给出授权 URL，用户授权后把地址栏回调地址贴回。
- 续期走 `POST /marvis_client_login/marvis_refresh_token`，不是旧的 `GET /v3/marvis_refresh_token`；返回按合并语义只覆盖新字段，空 `refresh_token` 回退旧值；同账号并发续期按 openid 合并为一次请求，并短时回放成功结果。
- 账号显示名按登录方式格式化（`QQ·昵称` / `微信·昵称`）；昵称读取失败不阻塞登录。
- 登录态保存在 magpie 的插件凭据文件中，仓库与日志不保存明文 token。

## 多账号

- 每个通过 QQ / 微信 OAuth 登录的账号都会生成独立的 32 位虚拟设备 `guid`；token 与该 `guid` 绑定，账号之间不会互相顶下线。从本机 Marvis 导入的账号沿用客户端真实 `guid`。
- 续期锁按账号 `openid` 隔离；单个账号 401/403 只影响该次请求，其它账号继续可用。
- 自动并发额度：每账号最多 2 路（`maxConcurrency: 2`），同时最多启用 2 个账号（`maxAccounts: 2`），因此 provider 总并发上限是 4 路——与原来 2 个账号的容量一致；第 3 个账号作为替补，某个账号被限流/冷却时由 magpie 网关自动换上来。两个值都可在 magpie 的供应商设置里覆盖。
- 共享请求通道：同一插件的所有账号共用一条请求节奏和风控冷却（上游按设备 + 出口 IP 关联，同一设备上的账号会被一起限制）：
  - `MARVIS_MIN_INTERVAL_MS`：两次出站请求的最小间隔，默认 `250` 毫秒；
  - `MARVIS_MAX_IN_FLIGHT`：通道同时在途请求上限，默认 `4`（对应 2 个账号 × 每账号 2 路）；
  - `MARVIS_RISK_COOLDOWN_MS`：命中 `4100404` 风控后的首次本地冷却，默认 `60000` 毫秒（`Retry-After` 更长时按上游值延长，封顶 `MARVIS_RISK_COOLDOWN_MAX_MS`，默认 `600000`）；
  - 同一波并发请求同时命中风控只算一次，不会把冷却从 60 秒一路叠到 10 分钟；只有冷却后第一个试探请求再次命中才继续翻倍，并自动减半在途并发上限（之后按连续成功次数逐步恢复）。
- 冷却期间插件本地返回 429 `risk_blocked`（带 `Retry-After`），所有账号的请求都不发上游；冷却结束后的第一个请求会自动试探恢复。持续 `4100404` 仍应停手等待，不要靠切号绕过。
- 多账号自检：`npm run accounts:check` 只读输出账号数量、guid 是否唯一、令牌是否存在与到期时间，不输出令牌、openid 或 guid 明文。
- 使用建议：不要短时间连续加很多号；不要高并发压测或频繁来回切号；同一账号不要同时在官方客户端和插件里登录（refresh token 成对轮换会互相顶掉）。

## 额度

- 读取 `POST /v3/marvis_get_wallet` 的令牌钱包字段，上报「令牌用量」窗口与可选的「冻结中」文本窗口；额度按北京时间每天 0 点重置，由插件推算 `resetsAt`。
- 额度构造器把会静默破坏卡片或路由排序的写法变成明确错误：`amount` 与 `limit` 必须成对、`textOnly` 必须显式声明、`aside` 窗口不允许 `amount/limit`、时间统一转 ISO。
- 令牌钱包读取失败返回带 `error` 的空窗口，不影响插件其它功能。

## 插件选项

| 选项 | 作用 | 默认 |
|---|---|---|
| `first_line_fallback` | 被上游内容过滤返回 403 时，把 system 首行换成兜底句重试一次 | 开 |
| `first_line_always` | 每个请求都把 system 首行换成面板里填的句子 | 关 |

- 首行文本从 provider 面板 `panel/first-line.html` 配置；未填写时使用内置兜底句。
- 兼容旧配置形状：`{"text": "…"}` 与 `{"firstLine": {"text": "…"}}` 都会读取。

## 设备指纹 / 签票

- 本机有官方 SDK（`native/beacon_napi.node`）时，qimei36 由它生成，uskey 由 `local-uskey.mjs` 纯 JS 现签。
- 没有本机 SDK（NAS / Linux / 容器）时，`src/marvis/qimei-*.mjs` 会直接向 snowflake 现申请一枚 qimei36，再纯 JS 签 uskey——**不需要 Windows、Python 或远程签票服务**。`MARVIS_LOCAL_QIMEI=0` 可关闭。
- 仍可按环境变量 `MARVIS_QIMEI36` 指定固定 qimei36，或设置 `MARVIS_USKEY_URL` 走远程签票（优先级在纯 JS 之前）。

## NAS / Linux 远程签票

Linux 容器无法加载 Windows Beacon DLL。设置 `MARVIS_USKEY_URL=http://<Windows 签票机>:4617/uskey` 后，插件会自动改走远程签票服务（携带 `busid` / `businfo` / `common`，并缓存返回的 `qimei36`）；Windows 下继续使用本机 Python worker。`MARVIS_USKEY_FORCE_REMOTE=1` 可在 Windows 上强制走远程。

## 安装与测试

从 GitHub 安装：

```bash
magpie plugin add github:Johorion/magpie-marvis-plus
magpie plugin login marvis
```

本机开发时直接把 `<本机插件目录>` 换成本地插件目录：

```powershell
magpie plugin add <本机插件目录>
magpie plugin login marvis
```

仓库是公开的，克隆后即可使用；`native/` 动态库随仓库分发，插件在 worker 启动前核对 `native-manifest.json` 的 SHA-256，发现动态库缺失或损坏会给出明确提示。uskey 签票需要本机 Python 3（自动查找常见安装位置，也可用环境变量 `MARVIS_PYTHON` 指定 `python.exe`）。需要替换或修复动态库时再运行 `scripts/install-native.ps1 -SourceDir <本机资产目录>`。

```powershell
npm test
npm run check
npm run doctor
npm run accounts:check
```

CI 在 `.github/workflows/test.yml` 中运行语法检查与离线测试；真实链路烟测使用 `scripts/probe-live.mjs` 由人工按需触发，不在 CI 跑。常见问题见 [docs/FAQ.md](docs/FAQ.md)。

## 目录结构

```text
index.mjs                只做插件装配，导出一个插件函数
src/
  magpie/                magpie 宿主适配层（config/auth/models/usage/panel 装配）
  marvis/                Marvis 领域层（模型目录、协议、签票、登录、续期、额度、请求节奏/风控冷却）
  pipeline/              纯转换层（请求归一、错误映射、模型回显、SSE、图片）
  infra/                 错误类型、脱敏日志、超时与通用工具
panel/                   首行文本面板
scripts/                 install-native.ps1、check.mjs、check-accounts.mjs、探针（probe-endpoint / probe-served / probe-live）与体检
tests/                   unit / contract / fixtures / live
docs/                    架构、上游契约、模型目录、运维手册、私有资产说明与决策记录
```

## 已知限制

- 非官方插件，上游协议来自桌面端分析与本机实测，上游随时可能变更。
- 0.4.0 起内置纯 JS qimei36 申请与 uskey 本地签名：没有原生 DLL / Python / 签票机也能出票（NAS、容器直接可用）。本机 SDK 仍优先（qimei 更稳定）；`MARVIS_QIMEI36`、`MARVIS_USKEY_URL` 仍按原优先级生效。
- 上游响应 `model` 字段曾从假标签改成槽位名，未来可能再次变化；回显映射只认目录里列出的假标签与槽位名，其它值透传，由 magpie 的 swapped 提示暴露真实变化。
- 模型指纹结论来自 2026-12-16/17 的实测；上游路由变化后需要重新指纹验证。
- 真实链路烟测通过 `scripts/probe-live.mjs` 人工触发，未在 CI 覆盖；本版离线测试与语法检查已通过，真实链路验收见 CHANGELOG。

## 许可

MIT，见 [LICENSE](LICENSE)；Copyright (c) 2026 Johorion。资产与使用声明见 [NOTICE.md](NOTICE.md)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。
