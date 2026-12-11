# magpie-mistral-vibe

[![CI](https://github.com/ShenGE0v0/magpie-mistral-vibe/actions/workflows/ci.yml/badge.svg)](https://github.com/ShenGE0v0/magpie-mistral-vibe/actions/workflows/ci.yml)

**[English → README.en.md](README.en.md)**

> **说明**：本仓库基于原仓库 [SammySnake-d/magpie-mistral-code](https://github.com/SammySnake-d/magpie-mistral-code)（及底层上游 [zhuangzm/magpie-mistral-pool](https://github.com/zhuangzm/magpie-mistral-pool)）继续维护。在原仓基础上额外包含：ACP 实时上下文用量与 `cached_tokens` 比例缩放/钳位、多步工具调用（`park`）按步推进用量基线修复 TPS/费用统计、历史压缩后重建 ACP 子进程、以及强化桥接提示词以保持客户端全权托管工具与权限。

把 **Mistral 账号的 Vibe 额度（$300 Plan + $30 API Credits）**接进 [magpie](https://github.com/yetone/magpie)。默认开启 **`engine: "auto"`**：自动优先消耗 **$300 Monthly Vibe**（官方 `vibe-acp`），用尽或不可用时自动无缝切换到 **$30 Platform API credits**（诚实直连），同时保留 OAuth 登录防 429 限流修复。

> 非官方插件，与 Mistral AI 无隶属关系。直连聊天请求不做客户端指纹或 User-Agent 伪装；仅在 OAuth 浏览器登录及 `console.mistral.ai` 身份接口请求上对齐官方 CLI 头并关闭 keep-alive 以规避 Cloudflare/Mistral 429。

## 三种引擎模式

| 引擎 | 请求由谁发出 | 扣哪本账 |
| --- | --- | --- |
| `auto`（默认） | 优先官方 `vibe-acp`，402 用尽 / 未装 CLI / API key 时自动切到直连 | 同时自动用满 **$300 Monthly Vibe** 与 **$30 Platform API credits** |
| `acp` | 仅走官方 `vibe-acp` 子进程（ACP + 本机 MCP 回桥） | 强制计 **$300 Monthly Vibe 额度** |
| `direct` | 仅走插件直连 OpenAI Chat Completions | 计 **$30 Platform API 额度** |

三种模式均暴露同一份 Vibe surface 模型表，并在用量卡里同时展示计划的两本账。

Provider id：`mistral-vibe`，与 Magpie 内置的 `mistral` API key provider 相互独立。

## 自动双池路由（`engine: "auto"`）怎么工作

1. **优先 Plan（$300 / ACP）**：本机有 `vibe-acp` 且账号为 Vibe/未知类型时，直接走官方 `vibe-acp` 桥接，消耗 Monthly Vibe 池。
2. **无缝兜底 Credits（$30 / Direct）**：
   - 当 `vibe-acp` 返回 **402**（Monthly Vibe 额度用尽）时，**当次请求立即回落到直连**继续完成，不报错中断，并在冷却期内（默认 5 分钟）直接走直连。
   - 当本机未安装 `vibe-acp`（或启动返回 `ENOENT`）、账号为纯 `API` key、或请求 `codestral` / `ministral` / `pixtral` 等 API surface 模型时，自动走直连。
   - 当月度额度重置后，`auth.usage()` 检测到 `vibe_budget` 未耗尽会自动清除冷却并切回 ACP。
3. **不乱烧 API 额度**：仅在 **402 额度耗尽** 或 **`vibe-acp` 不可用** 时回落直连；遇到 **429 限流** 或 **499 客户端取消** 时绝不回落，直接返回给 Magpie 重试语义处理。
4. **用量卡自动切换主计数池**：`auto` 模式下，Monthly Vibe 未用尽时主计数为 Monthly Vibe；当 Monthly Vibe 用尽且 Platform API credits 仍有余量时，主计数自动切换为 Platform API credits，避免 Magpie 因其中一个池归零而提前停用账号。

如需把两个池拆成两个独立入口，也可以显式指定 `engine: "acp"` 与 `engine: "direct"` + `providerId: "mistral-vibe-api"`：

```jsonc
[
  { "spec": "github:ShenGE0v0/magpie-mistral-vibe",
    "options": { "engine": "acp" } },
  { "spec": "github:ShenGE0v0/magpie-mistral-vibe",
    "options": { "engine": "direct", "providerId": "mistral-vibe-api" } }
]
```

改完 `engine` / `providerId` 后要重载插件宿主（或重启 Magpie），运行中的 UI 可能还缓存着旧的 provider 对象。

## 安装

```sh
# 1) GitHub
magpie plugin add github:ShenGE0v0/magpie-mistral-vibe

# 2) 本地目录（改代码时用）
magpie plugin add <本仓库路径>
```

然后登录：

```sh
magpie plugin login mistral-vibe
```

## 引擎 acp / auto：官方 CLI（$300 Vibe 池）

需要跑 Magpie 插件宿主的这台机器上有官方 CLI（未安装时 `auto` 会自动降级到直连 `$30` 池）：

```sh
uv tool install --python 3.14 mistral-vibe
vibe-acp --version
```

插件会自动从 `PATH` 以及 `~/.local/bin/vibe-acp`、`/opt/homebrew/bin/vibe-acp`、`/usr/local/bin/vibe-acp` 查找 `vibe-acp`（macOS GUI 进程未继承 shell `PATH` 时也能找到）。默认 provider 名为 **Mistral Vibe (Auto)**，显式 `engine: "acp"` 时为 **Mistral Vibe (ACP · $300)**，显式 `engine: "direct"` 时为 **Mistral Vibe**。

桥接怎么做的：

- 每个会话一个 `vibe-acp` 子进程，各自独立的临时 `VIBE_HOME` 与 `config.toml`；会话存储根则按 API key 固定（默认 `~/.magpie-mistral-pool/<keyId>/sessions`，见下一条）。
- 前缀缓存（[#1](https://github.com/zhuangzm/magpie-mistral-pool/issues/1)）：`vibe-acp` 会把会话存储根派生出的插件路径写进系统提示词，随机路径会让每个新子进程的前缀哈希都变、prompt cache 全 miss。插件按 key 哈希固定 `save_dir`，桥的 MCP server 名同样按 key 派生，跨子进程完全一致；想换成自己的位置就填 `options.sessionsDir`，它是基目录，实际存储根按 key 派生为 `<基目录>/<keyId>/sessions`，多账号互不混用（改了它缓存前缀会换一次，属预期）。
- Magpie 的工具通过回环 Streamable-HTTP MCP server 暴露给 ACP；工具调用以普通 OpenAI `tool_calls` 回到 Magpie，下一条 `role: tool` 消息送回同一个 ACP 会话。
- 内置 Vibe 工具（例如 `bash`）一律拒绝，只放行 `run_typescript`、`search_tool_functions` 与会话自身的 MCP 工具，由客户端全权托管工具与权限。
- 工具耗时超过 `relayAfterMs` 时，桥先回一条 `[MAGPIE_RELAY]` 提示并暴露 `magpie_await_result`，模型等待而不用重跑工具。
- 用量上报取 `usage_update.used` 作为当前上下文大小，输出与缓存按单轮增量计算（当缓存增量超过当前上下文时按比例缩放/钳位，保证 `cached_tokens <= prompt_tokens`）；客户端压缩或改写历史后重建 `vibe-acp` 子进程并清零旧基线，避免旧历史残留引发重复压缩。

## 选项

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `engine` | `auto` | `auto`（优先 ACP，402/无 CLI 自动回落 direct）/ `acp` / `direct` |
| `providerId` | `mistral-vibe` | provider id，双入口时用它区分 |
| `providerName` | 按引擎推导 | 面板上显示的名字 |
| `acpFallbackCooldownMs` | `300000` | `auto` 模式下 ACP 402 或不可用后回落 direct 的冷却时间（毫秒） |
| `proxyUrl` | 空（自动探测） | 出站代理：URL / `system` / `none`，同时下发给 ACP 子进程 |
| `noProxy` | 空（读 `NO_PROXY`） | 额外的直连例外，逗号分隔，支持 `*`、`.domain`、CIDR |
| `vibeAcpPath` | 自动查找 `PATH` 与 `~/.local/bin` | 显式指定 `vibe-acp` |
| `vibeAcpArgs` | `[]` | 仅供测试用包装器，需与 `vibeAcpPath` 一起用 |
| `maxSessions` | 4 | 单个桥里并发的 ACP 会话上限 |
| `maxBridges` | 4 | 按 key 区分的桥实例上限，LRU 回收空闲桥 |
| `relayAfterMs` | 45000 | 多久后转为 relay 提示 |
| `sessionTtlMs` | 600000 | 会话空闲多久回收 |
| `sessionsDir` | 按 key 哈希派生 | ACP 会话存储基目录，实际存储根为 `<基目录>/<keyId>/sessions`（默认 `~/.magpie-mistral-pool/<keyId>/sessions`）；它决定系统提示词里的插件路径，运行期间保持稳定 |
| `firstOutputMs` | 720000 | 首字节预算 |
| `idleMs` | 300000 | 流式 chunk 之间的空闲预算 |
| `maxReplayBytes` | 按上下文缩放（256k→1 MiB，1M→4 MiB） | ACP 重放与增量提示的字节预算上限 |
| `includeApiSurface` | `false` | 是否放出 `codestral` / `ministral` / `pixtral` |

环境变量：`VIBE_ACP_CMD` 覆盖 `vibe-acp` 命令；`MISTRAL_VIBE_UA` 覆盖 OAuth 登录与 `whoami` 的 User-Agent（默认 `mistral-client-python/Mistral-Vibe/3.1.3`）；`MISTRAL_VIBE_POLL_MS` 覆盖登录轮询间隔；`MISTRAL_VIBE_API_BASE` / `MISTRAL_VIBE_CONSOLE_API` 覆盖 API/Console 基址；`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` 参与代理自动探测。

## 登录与 OAuth 429 防护

- **浏览器（PKCE）**：与官方 CLI 同一流程——`POST console.mistral.ai/api/vibe/sign-in`，打开返回的页面，轮询，再把 token 换成 API key；key 存在 Magpie 的 auth store 里。
- **Vibe API key**：粘贴 console 里 *Code > Vibe Code CLI* 生成的 key。
- **OAuth 429 修复（源自 `magpie-mistral-code` v0.2.1–v0.2.2）**：
  - 对 `/api/vibe/sign-in`、`/poll`、`/exchange` 以及 `console.mistral.ai/api/vibe/whoami` 默认携带官方客户端 UA（`mistral-client-python/Mistral-Vibe/3.1.3`），避免宿主默认 `Bun/*` / `undici` UA 触发 Cloudflare/Mistral 429。
  - 登录与 `whoami` 请求强制 `connection: close` 与 `keepalive: false`，防止复用连接被限流牵连。
  - `poll` / `exchange` 遇到 429 时解析 `Retry-After` 并做带上限（30s）的指数退避与最多 6 次重试，记录 `cf-ray` 诊断日志；`startSignIn` 遇到 429 则不盲目连点重试，直接给出明确提示。
  - 直连 `/v1/chat/completions` 保持诚实，不写入伪造的 User-Agent（除非用户显式配置 `options.userAgent`）。

`whoami` 的读取以 console 的 origin 为根：基址末尾的 `/v1`（或 `/api/v1`）会先被剥掉再拼 `/api/vibe/whoami`，所以永远不会打到 `/v1/api/vibe/whoami`。

## 计费：两本账

用账号的 bearer key 读 `GET /billing/subscription` 与 `GET /billing/budget`：`vibe_budget` 显示为 **Monthly Vibe**，`api_budget` 显示为 **Platform API credits**。key 实际扣的那本账参与路由判定，另一本标 `aside`。

- **2026-12-01 起**，非 Mistral 产品的直连 API 调用计 **$30 API 额度**，不再吃 **$300 Vibe 额度**。
- `acp` 引擎跑官方 CLI，计 **$300 Monthly Vibe**；`$30` 池用尽时它照常可用。
- `direct` 引擎不会伪装 Vibe 客户端去够 `$300` 池。
- `/billing/budget` 对缺少 `see_org_inference_usage` 权限的成员可能返回 403；此时降级为只显示套餐，用量卡不会坏。

## 模型

优先用账号实时的 `GET /model-catalog?surface=vibe-code`，失败回落 `GET /models`，再回落内置的 Vibe surface 列表。Vibe（或身份未知）的 key 看不到 `codestral`、`ministral`、`pixtral`（它们走 API surface）；API key 只有在 `options.includeApiSurface: true` 时才看得到。

## 传输

- 首字节：**720 s**（`options.firstOutputMs`），直连与 ACP 桥一致。
- 流式 chunk 之间的空闲：**300 s**（`options.idleMs`），两个引擎一致。
- 装了 `undici` 时开 TCP keepalive；在 Magpie 的 Bun 宿主里改用宿主 `fetch`，由宿主按请求应用已解析的代理并持有连接设置。
- 没有 60 s 的 header 超时：那会在深度思考的首字节到达前就掐断请求。
- SSE 逐块透传并带背压，不缓冲整段补全。

## 代理

默认自动跟随系统代理，不用手填端口。解析顺序：

1. `options.proxyUrl` 里写的 URL——显式指定永远优先；
2. `"none"`（也认 `off` / `direct` / `disabled`）强制直连；
3. `"system"`（也认 `auto` / `windows` / `default`）强制做一次系统探测；
4. 环境变量 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`（大小写都认）；
5. Windows 的 WinINET 系统代理：`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 下的 `ProxyEnable` / `ProxyServer`，`http=…;https=…` 写法与 `ProxyOverride` 例外表都读；
6. 都没有就直连。

所以 `proxyUrl` 留空就是「自动」：Clash 换端口、换客户端、开 TUN 都不用改配置。

```jsonc
{ "proxyUrl": "system" }                 // 与留空等价：环境变量 → 系统代理 → 直连
{ "proxyUrl": "http://127.0.0.1:1080" }  // 指定端口
{ "proxyUrl": "none" }                   // 强制直连
```

- 回环地址（`127.*`、`::1`、`localhost`）永远直连，插件自己的冒烟测试与本地端点不受影响。
- 只读系统代理的静态设置，不执行 PAC 脚本；系统只配了 PAC 而没有静态端口时按直连处理——TUN 模式下本来就该这样。
- 三个出口共用同一份解析结果：控制面（`whoami` / `billing`）、API 传输、`vibe-acp` 子进程。子进程的 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 由它写入，`NO_PROXY` 会合并选项、`noProxy`、系统例外表与回环地址。
- Node 下走代理需要 `undici`（可选依赖），插件建 `ProxyAgent`；Magpie 的 Bun 宿主下插件完全不加载 `undici`（那会绕开宿主 fetch），而是把解析出的代理作为 Bun 的按请求 `proxy` 选项传给宿主 `fetch`，宿主的代理与 CA 设置照常生效。
- undici agent 的 `headersTimeout` / `bodyTimeout` 是故意关掉的：默认 300 s 会在首字节晚到的请求上先动手，把 720 s 的预算废掉；首字节与空闲分别由插件的 720 s / 300 s 看门狗接管。

## 会话粘性

`chat.headers` 会从 Magpie 的 session id 写入 `x-affinity` 与 `x-session-id`，且只对本 provider 生效。要让整个会话固定在一个账号上：

```sh
magpie group set <group> stays=session
```

从 v0.1.3 起，客户端取消（499）与上游瞬时错误（429、超时、限流等）不再杀掉 ACP
子进程：被放弃的回合只回滚本地游标，重试会在同一个温热会话上续跑，不再冷启动并重放全部上下文。

从 v0.1.4 起，客户端在 context 高位（90%+）触发的压缩改写也不会冷启动：桥接器识别
"fingerprint 未变、仅历史 digest 变化"的改写，把改写后的全量历史带一段说明回放进
同一个温热子进程，前缀缓存与进程都保持热态；超过 1 MiB 的重放会显式返回 413
REPLAY_OVERFLOW，不再静默截断把模型留在残缺上下文里。

从 v0.1.5 起，两个残留边界也收口：温热子进程自身上下文顶满（上游返回
CONTEXT_WINDOW / -31004）时自动冷重建干净的子进程，不再在满载会话上反复重试陷入
死循环；增量续跑路径里放不进 1 MiB 提示预算的单条超长消息同样返回 413
REPLAY_OVERFLOW 拒收，与重放路径口径一致，不再静默截断。

## 排错

| 现象 | 处理 |
| --- | --- |
| `direct` 模式 402 | `$30` API 池用尽；改 `engine: "acp"`（并装好 `vibe-acp`）去吃 `$300` Vibe 池 |
| `acp` 模式 402 | `$300` Vibe 池用尽，或子进程用的账号没有 Vibe 权益；插件原样返回上游错误，不自作重试或冷却 |
| `MAX_SESSIONS` | 默认 4 个并发 ACP 子进程；调小 `maxSessions`，或靠 `sessionTtlMs` 让空闲会话过期 |
| `/billing/budget` 403 | 缺少组织用量权限时的预期行为，卡片只显示套餐 |
| 429 | 走 Magpie 自己的重试语义，插件不发明冷却 |
| 499 / 会话中断 | 客户端主动取消或其自身超时（网关日志里多数 <200ms 撤回，上游看不到原因）；v0.1.3 起不再杀 ACP 子进程，重试在温热会话上续跑 |
| 413 REPLAY_OVERFLOW | 重放历史或增量单条消息超过当前模型的字节预算（256k 模型默认 1 MiB，1M 模型默认 4 MiB，可用 `maxReplayBytes` 调大）；在客户端侧进一步精简后重试，子进程与缓存保持热态 |
| 超时 | 调大 `firstOutputMs` / `idleMs`；首字节前超时是 `TRANSPORT_TIMEOUT_FIRST_OUTPUT`，流卡住是 `TRANSPORT_TIMEOUT_IDLE`；也要确认代理可达 |
| 代理没生效 | 先看日志里的 `proxy: <source> <url>`，只有 `option` / `environment` / `windows` 才算命中；只配了 PAC 的系统代理不解析，会按直连处理，不确定就直接填 `proxyUrl`。Node 下还需要装 `undici` |
| 面板还是旧额度 | GUI 缓存，重开设置页或重启 Magpie 插件宿主 |

## 安全与边界

- 直连聊天请求不伪造 User-Agent、不模拟客户端指纹、不做多 key 轮换；多账号与轮换交给 Magpie 原生能力。（仅 OAuth 登录及 `console.mistral.ai/api/vibe/whoami` 携带官方 CLI UA 并关闭 keep-alive 以防 429。）
- 出站请求头走白名单清洗，只保留必要字段，不透传宿主的杂项头。
- 只读 `billing` / `whoami`，不在本地落额度缓存。
- ACP 子进程的运行时 `VIBE_HOME` 退出即清理（Windows 走 `taskkill /T` 兜底）；会话存储根是持久的，按 key 隔离在 `~/.magpie-mistral-pool/<keyId>/sessions`，只含 CLI 自身的会话记录，不含凭证。

## 致谢

- 原维护仓库（本仓基于其继续维护）：[SammySnake-d/magpie-mistral-code](https://github.com/SammySnake-d/magpie-mistral-code)
- 上游基础：[zhuangzm/magpie-mistral-pool](https://github.com/zhuangzm/magpie-mistral-pool)
- 早期上游与 OAuth/计费/思考适配：[hxquan-q/magpie-mistral-code](https://github.com/hxquan-q/magpie-mistral-code)、[songlairui/magpie-mistral-code](https://github.com/songlairui/magpie-mistral-code)

## 测试

```sh
npm test                                   # 单元 + 契约测试，全部打本地 mock
node scripts/acp-smoke.mjs                 # 真实 ACP 文本流（需要 key）
node scripts/acp-tool-smoke.mjs            # 真实 MCP 工具往返（需要 key）
node scripts/billing-probe.mjs snapshot    # 双池余额快照
```

CI（`.github/workflows/ci.yml`）在 ubuntu / windows / macos × node 20/22/24 跑 `node --test` 与 `npm pack --dry-run`。`scripts/*.mjs` 是真实联网冒烟，只在本地跑，不进 CI。

## 目录

| 路径 | 内容 |
| --- | --- |
| `index.mjs` | 插件入口：provider 定义、auth、billing、chat |
| `src/core.mjs` | 常量、Vibe surface 模型表、key 类型判定、请求头清洗 |
| `src/billing.mjs` | subscription / budget 读取，映射成 Magpie 的用量窗口 |
| `src/thinking.mjs` | 把历史思考字段改写成 Mistral 接受的 typed content part |
| `src/proxy.mjs` | 代理解析：选项 / 环境变量 / Windows 系统代理、NO_PROXY 例外匹配 |
| `src/transport.mjs` | 720 s / 300 s 双层看门狗、代理、重试边界 |
| `src/acp/` | ACP 运行时、JSON-RPC、MCP server、OpenAI 映射、子进程配置 |
| `test/` | `node --test` 单元与契约测试 |
| `scripts/` | 真实联网冒烟与双池余额探针 |

## License

MIT，见 [LICENSE](LICENSE)。Mistral、Vibe 等名称与商标归 Mistral AI 所有。

