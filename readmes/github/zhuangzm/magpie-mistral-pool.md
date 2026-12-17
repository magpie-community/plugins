# magpie-mistral-pool

[![CI](https://github.com/zhuangzm/magpie-mistral-pool/actions/workflows/ci.yml/badge.svg)](https://github.com/zhuangzm/magpie-mistral-pool/actions/workflows/ci.yml)

**[English → README.en.md](README.en.md)**

把 **Mistral 账号的 Vibe 额度**接进 [magpie](https://github.com/yetone/magpie)。同一个插件提供三种引擎，默认 `auto`：先走官方 ACP 消耗套餐的 **$300 Vibe 池**，用尽或本机不可用时自动回落到诚实直连的 **$30 API 池**。

> 非官方插件，与 Mistral AI 无隶属关系。不伪造客户端指纹、不模拟官方客户端 User-Agent——直连引擎就是一个规矩的 OpenAI 兼容 provider。

## 两个引擎的差别

| 引擎 | 请求由谁发出 | 扣哪本账 |
| --- | --- | --- |
| `auto`（默认） | 先试官方 `vibe-acp` 子进程，不行再交插件直连 | 能用就吃 **$300 Monthly Vibe**，用满/不可用时回落 **$30 Platform API 额度** |
| `acp` | 官方 `vibe-acp` 子进程（ACP + 本机 MCP 回桥） | 官方产品路径，计 **$300 Monthly Vibe 额度** |
| `direct` | 插件自己，走 OpenAI Chat Completions | 2026-12-01 起，非 Mistral 产品的调用计 **$30 Platform API 额度** |

三者暴露同一份 Vibe surface 模型表，并在用量卡里同时展示计划的两本账。插件会在自己返回的响应上标注 `x-magpie-engine: acp`\|`direct`，**但经 Magpie 网关调用时这个头会被重建丢弃**，客户端只看得到 `x-magpie-model` 与 `x-magpie-provider`。判断某轮谁付钱只能看 `app.log`（仅对 `auto` 引擎的 `/chat/completions` 对话请求有效；模型列表/探测不参与，显式 `engine: "direct"`/`"acp"` 也不打 `engine auto:` 日志），且按 API key 去重、线路切换时才新增一条：

- `info: engine auto: serving via acp (Monthly Vibe)`：本轮走 `vibe-acp` 的 **$300 Vibe 池**。打开 `acp_debug` 后，一条 ACP 流成功读完还会补一条 `served by vibe-acp`，中途失败则不会。
- `info: engine auto: serving via direct (Platform API credits; reason=…)` 或 `warn: engine auto: … using Platform API credits`：本轮走 **$30 Platform API 额度**。`acp-unavailable` 时另有一次 `warn`，提示可用 `options.vibeAcpPath` 指定 CLI。
- `warn: acp stream failed route=acp phase=… elapsed=… bytes=… chunks=… firstChunkMs=… code=… kind=… fatal=…`：ACP 流中途断开（响应头已发出 200，客户端看到 mid-reply）；用它区分首字前/流中失败，以及 `upstream-disconnect`/`timeout`/`context-window` 等原因。调用方主动取消不会打这条。

再配合用量卡两本账的增量即可交叉确认。

Provider id：`mistral-vibe`，与 Magpie 内置的 `mistral` API key provider 相互独立。

## 双入口并存（$300 主路 + $30 兜底）

同一份插件可以加载两次，各自独立 id：

```jsonc
[
  { "spec": "github:zhuangzm/magpie-mistral-pool",
    "options": { "engine": "acp" } },
  { "spec": "github:zhuangzm/magpie-mistral-pool",
    "options": { "engine": "direct", "providerId": "mistral-vibe-api" } }
]
```

第二个入口的 provider 名是 **Mistral Vibe (API)**；`providerId` 留空则回落 `mistral-vibe`。宿主按 providerId 隔离凭证、配置与用量，两个入口不会共用同一个 key 槽。

插件管理列表里，两条 entry 都会显示 `package.json` 的插件名 **Mistral Vibe (honest)**——那张卡读的是插件包名，插件自己改不了，所以看到两张同名卡是预期行为。区分入口请进 Provider 视图或用量卡，那里按 `config()` 显示 `Mistral Vibe (ACP · $300)` 与 `Mistral Vibe (API)`；想换标题就设 `providerName`。

改完 `engine` / `providerId` 后要重载插件宿主（或重启 Magpie），运行中的 UI 可能还缓存着旧的 provider 对象。

## 安装

三种方式任选其一：

```sh
# 1) GitHub
magpie plugin add github:zhuangzm/magpie-mistral-pool

# 2) 本地目录（改代码时用）
magpie plugin add <本仓库路径>

# 3) npm 包（可选，尚未发布；流程见 docs/publish.md）
# magpie plugin add @solary/magpie-mistral-pool
```

然后登录：

```sh
magpie plugin login mistral-vibe
```

## 引擎 acp：官方 CLI（$300 Vibe 池）

需要跑 Magpie 插件宿主的这台机器上有官方 CLI：

```sh
uv tool install --python 3.14 mistral-vibe
vibe-acp --version
```

`vibe-acp` 需要 **3.2.0 或更新**。低于下限的隐式副本（`PATH` 上或 `uv tool` 默认位置）会被跳过并打一条 warn，插件随后找下一个候选；`options.vibeAcpPath` / `VIBE_ACP_CMD` 指定的副本不会被替换，只 warn 一次，旧副本的模型目录可能过期、模型会报 `Unknown model`。3.2.0 把 `PromptResponse.usage` 改成单回合增量，插件按流式累计 `_meta` 记账并兼容两种口径，升级 CLI 后不需要改配置。

不手动装也行：在 Magpie 里给这个 provider 点「安装」时，插件会先下载**钉死版本（v3.2.0）且逐个平台校验 SHA-256** 的官方 `vibe-acp` 构建，解包到插件自己的数据目录（`~/.magpie-mistral-pool/vibe-acp/...`，不写进系统 PATH），校验失败绝不落盘、绝不执行；下载失败才回退到 `uv tool install`。你自己用 `uv tool install` 装过、或用 `options.vibeAcpPath` 指定的副本**永远优先**，插件自装的那份只作最后兜底。

在 `plugins.json` 里选择它：

```jsonc
{
  "spec": "github:zhuangzm/magpie-mistral-pool",
  "options": { "engine": "acp" }
}
```

此时 provider 名为 **Mistral Vibe (ACP · $300)**。代理默认自动跟随系统代理，要固定端口时再写 `proxyUrl`（见「代理」）。

桥接怎么做的：

- 每个会话一个 `vibe-acp` 子进程，各自独立的临时 `VIBE_HOME` 与 `config.toml`；会话存储根则按 API key 固定（默认 `~/.magpie-mistral-pool/<keyId>/sessions`，见下一条）。
- 前缀缓存（[#1](https://github.com/zhuangzm/magpie-mistral-pool/issues/1)）：`vibe-acp` 会把会话存储根派生出的插件路径写进系统提示词，随机路径会让每个新子进程的前缀哈希都变、prompt cache 全 miss。插件按 key 哈希固定 `save_dir`，桥的 MCP server 名同样按 key 派生，跨子进程完全一致；想换成自己的位置就填 `options.sessionsDir`，它是基目录，实际存储根按 key 派生为 `<基目录>/<keyId>/sessions`，多账号互不混用（改了它缓存前缀会换一次，属预期）。
- Magpie 的工具通过回环 Streamable-HTTP MCP server 暴露给 ACP；工具调用以普通 OpenAI `tool_calls` 回到 Magpie，下一条 `role: tool` 消息送回同一个 ACP 会话。
- 内置 Vibe 工具（例如 `bash`）一律拒绝，只放行 `run_typescript`、`search_tool_functions` 与会话自身的 MCP 工具。
- 工具耗时超过 `relayAfterMs` 时，桥先回一条 `[MAGPIE_RELAY]` 提示并暴露 `magpie_await_result`，模型等待而不用重跑工具。
- 请求里的 `tool_choice`（`none` / `required` / 指定工具）会作为一段 `<magpie_tool_choice>` 指令块追加到提示词末尾转发。这是 prompt 级引导，不是协议强制——模型可能不遵守，插件也不据此改变错误语义或引入重试。
- vibe 3.2.x 把「套餐额度耗尽」也用 `-31001` 上报；当错误带 `data.reason: usage_limit` 时，插件把它映射为 402（含 `resetAt` 明细）。这个映射与能力位、引擎门控无关——纯 `engine: "acp"` 的客户端同样会从 429 变成 402，便于上层按额度语义处理。

## 选项

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `engine` | `auto` | `auto` / `acp` / `direct`；`auto` = 优先官方 ACP，402/未装 CLI/API key 自动回落直连 |
| `providerId` | `mistral-vibe` | provider id，双入口时用它区分 |
| `providerName` | 按引擎推导 | 面板上显示的名字 |
| `proxyUrl` | 空（自动探测） | 出站代理：URL / `system` / `none`，同时下发给 ACP 子进程 |
| `noProxy` | 空（读 `NO_PROXY`） | 直连例外，逗号分隔，支持 `*`、`.domain`、CIDR；显式填写时覆盖宿主 `NO_PROXY`/`no_proxy`，并同步下发 ACP 子进程 |
| `vibeAcpPath` | 走 `PATH`（`PATHEXT` 优先，Windows 再回落 `where.exe`） | 显式指定 `vibe-acp` |
| `vibeAcpArgs` | `[]` | 仅供测试用包装器，需与 `vibeAcpPath` 一起用；`.cmd`/`.bat` 包装器下，含空格或 `; , =` 等元字符、以及空参数的实参会整段加引号 |
| `maxSessions` | 8 | 单个桥里并发的 ACP 会话上限（4 个窗口并发 + 压缩会占第 5 槽，故默认给到 8） |
| `maxBridges` | 4 | 按 key 区分的桥实例上限，LRU 回收空闲桥 |
| `bridgeTtlMs` | 1800000 | 空闲桥整体回收阈值：无活跃请求/会话且闲置超过该时长即销毁（0 或 false 关闭） |
| `relayAfterMs` | 45000 | 多久后转为 relay 提示 |
| `sessionTtlMs` | 600000 | 会话空闲多久回收 |
| `parkedTtlMs` | 1800000 | 等待客户端工具结果的最长时间；超过后回收子进程 |
| `parkedEvictAfterMs` | 300000 | 槽位全满且没有空闲会话时，可淘汰等待超过该时长的最老工具会话 |
| `orphanTurnMs` | 600000 | 客户端断开但取消未传导时，未结算 turn 若长时间没有任何流式进度（chunk、usage、工具事件）则回收；未产生首 token 的 turn 还会等到 `firstOutputMs + 60s`，避免抢在首字超时前误杀 |
| `sweepIntervalMs` | 60000 | 会话回收扫描间隔 |
| `sessionsDir` | 按 key 哈希派生 | ACP 会话存储基目录，实际存储根为 `<基目录>/<keyId>/sessions`（默认 `~/.magpie-mistral-pool/<keyId>/sessions`）；它决定系统提示词里的插件路径，运行期间保持稳定 |
| `sessionRetentionDays` | 30 | 会话存储按 mtime 清理超过 N 天的历史条目（0 关闭） |
| `maxSavedSessions` | 200 | 会话存储最多保留最新 N 条记录（0 关闭） |
| `maxReplayBytes` | 随模型窗口（262K / 1M 均为 4194304） | 冷重建时允许回放的历史字节预算，默认 `min(8 MiB, max(4 MiB, 窗口上下文 × 4))`：两档已知模型仍是 4 MiB，更宽的窗口才按线性放大、最多 8 MiB；显式设置优先，但封顶 12 MiB；超过就返回 413 让客户端压缩后重试，绝不静默截断 |
| `maxImages` | 20 | 单次请求允许携带的内联图片张数；超限直接 413，让 Magpie 网关剥图后重试 |
| `maxImageBytes` | 8388608 | 单次请求全部内联图片的 base64 累计字节上限（8 MiB）；超限同样 413，绝不静默丢图 |
| `maxTotalBytes` | 随重放预算派生（4 MiB 时 12582912 + 65536） | 文本重放与图片合计的硬上限，默认 `maxReplayBytes + maxImageBytes + 64 KiB`，所以文本预算随窗口放大时上限一起放大；显式设置优先且不随窗口缩放；无图片时跳过该项，避免纯文本卡在边界 |
| `firstOutputMs` | 720000 | 首字节预算 |
| `catalogWaitMs` | 15000 | `session/new` 未提供 thinking 档位时，等待 vibe-acp 下载账号模型目录的窗口；`session/update` 推送档位或目录缓存落盘即提前结束，超时静默沿用静态档位表（不报错、不重试）；`0` 表示不等待，负数或非法值回落默认 |
| `idleMs` | 300000 | 流式 chunk 之间的空闲预算 |
| `includeApiSurface` | `false` | 是否放出 `codestral` / `ministral` / `pixtral`；也可在 Magpie 面板的 `Show API-surface models` 开关实时切换 |
| `contextShaping` | `true` | `auto` / `acp` 向宿主公布 Vibe 压缩阈值减 16K（小窗口按 10% 封顶）后的窗口；`direct` 始终用原始窗口，设 `false` 可整体回退 |

等待工具结果的计时从工具调用交给客户端时开始，独立于 `sessionTtlMs`。
优先淘汰空闲会话；没有空闲会话时，才回收超过宽限期的工具会话。
工具可能运行超过 5 分钟时，可调大 `parkedEvictAfterMs`；超过 30 分钟时，也需调大 `parkedTtlMs`。
晚到的工具结果会随历史重放到新子进程，无法保留原子进程的温热状态。

`auto` / `acp` 报给宿主的上下文窗口是 `min(max_context_length, round(0.9 × max)) - min(16384, round(0.1 × max))`：1M 模型显示约 927K，262K 模型显示约 220K，16K 的小模型约 13K（固定减 16K 会把小窗口压成 1）。上游 `/v1/models` 的别名（如 `mistral-large-4`）按规范 id 的窗口计算。这样宿主会先于 Vibe 自己压缩，避免历史在子进程里静默丢失；`engine: "direct"` 仍报原始窗口。显示值变小是预期行为，不是 bug；遇到客户端异常可用 `contextShaping: false` 回退。

环境变量：`VIBE_ACP_CMD` 覆盖 `vibe-acp` 命令；`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` 参与下面的代理自动探测。

### 高级选项

下列选项只在特定场景需要，写法同上，直接放进同一条 entry 的 `options`：

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `debug` | `false` | 打印 `vibe-acp` stderr、重放/取消原因与 `auto` 每轮的路由结果（等价于面板「输出 ACP 调试日志」`acp_debug` 开关） |
| `disableAcpFallback` | `false` | `auto` 专用：永不回落直连，ACP 不可用（未装 CLI / 402 / 额度冷却）或请求体超过 32 MiB 不可回放时直接报错，绝不消耗 `$30` API 额度（面板同名开关实时生效） |
| `acpFallbackCooldownMs` | 300000 | `auto` 下 ACP 报 402 后的基础冷却；后台计费核对会把冷却延长到 `min(reset_at, 6 h)` |
| `defaultModel` | `mistral-medium-latest` | 请求没带 `model` 时的兜底模型（`acp` 引擎） |
| `cancelSettleMs` | 5000 | 客户端取消后等待上游收尾的时长，超时就重建子进程 |
| `sourceVibeHome` | 用户目录 | 复制配置的源 `VIBE_HOME`；主要给测试夹具用 |
| `baseUrl` | `https://api.mistral.ai/v1` | 上游 API 基址 |
| `consoleBase` | `https://console.mistral.ai` | 控制面基址（`whoami` / 登录 / 计费） |
| `whoamiTimeoutMs` | 5000 | `whoami` 超时 |
| `billingTimeoutMs` | 8000 | 计费查询超时 |
| `modelsTimeoutMs` | 15000 | 模型目录查询超时 |
| `whoamiRetryMs` | 15000 | `whoami` 非 2xx 后的短缓存时长 |
| `userAgent` | 官方 CLI 标识 | 控制面（登录 / `whoami` / 计费）的 `User-Agent`；聊天请求一律不带 UA |
| `keepAliveInitialDelayMs` | 30000 | TCP keepalive 首包延迟 |
| `maxRetriesBeforeFirstByte` | 0 | 首字节前的网络重置重试次数；默认关闭，避免重复扣费 |
| `pollEveryMs` | 3000 | 浏览器登录的轮询间隔 |

`fetch` / `proxyProbe` / `undiciLoader` / `log` 是测试注入点，正常使用不需要配。

## 登录

- **浏览器（PKCE）**：与官方 CLI 同一流程——`POST console.mistral.ai/api/vibe/sign-in`，打开返回的页面，轮询，再把 token 换成 API key；key 存在 Magpie 的 auth store 里。
- **Vibe API key**：粘贴 console 里 *Code > Vibe Code CLI* 生成的 key。

`whoami` 的读取以 console 的 origin 为根：基址末尾的 `/v1`（或 `/api/v1`）会先被剥掉再拼 `/api/vibe/whoami`，所以永远不会打到 `/v1/api/vibe/whoami`。

登录地址会先校验再跳转：浏览器拿到的 `sign_in_url` 必须与 console **同源**，轮询地址必须落在 console 的 `/api` 路径下，否则直接拒登——避免把登录 token 送到第三方域。改 `options.consoleBase` 时同样按此规则校验。

## 计费：两本账

用账号的 bearer key 读 `GET /billing/subscription` 与 `GET /billing/budget`：`vibe_budget` 显示为 **Monthly Vibe**，`api_budget` 显示为 **Platform API credits**。key 实际扣的那本账参与路由判定，另一本标 `aside`。

- **2026-12-01 起**，非 Mistral 产品的直连 API 调用计 **$30 API 额度**，不再吃 **$300 Vibe 额度**。
- `acp` 引擎跑官方 CLI，计 **$300 Monthly Vibe**；`$30` 池用尽时它照常可用。
- `direct` 引擎不会伪装 Vibe 客户端去够 `$300` 池。
- `auto` 引擎先吃 **$300 Monthly Vibe**，只在 ACP 不可用（402、没装 CLI、key 属于纯 API、请求的是 API-surface 模型）时才回落 **$30 API 额度**；402 后先冷却 5 min，再由后台计费核对把冷却延长到 `min(reset_at, 6 h)`，额度恢复（重置或开 PAYG）会自动解除。本地原因是 413（含 `REPLAY_OVERFLOW`）、429、400 这类带状态码的错误一律原样返回，既不算额度问题也不回落。
- 用量卡在 `auto` 下按「这轮实际会扣哪本账」置顶：ACP 可用时是 Vibe，不可用或禁用回落时才翻到 API；`disable_acp_fallback` 打开时始终按 Vibe 计。
- 非 `auto` 引擎的用量卡按实际扣账标注：`direct` 条目计 **Platform API credits**，`acp` 条目计 **Monthly Vibe**。
- `/billing/budget` 对缺少 `see_org_inference_usage` 权限的成员可能返回 403；此时降级为只显示套餐，用量卡不会坏。

## 模型

优先用账号实时的 `GET /model-catalog?surface=vibe-code`，失败回落 `GET /models`，再回落内置的 Vibe surface 列表。Vibe（或身份未知）的 key 看不到 `codestral`、`ministral`、`pixtral`（它们走 API surface）；API key 只有在 `options.includeApiSurface: true` 时才看得到。

从 v0.2.6 起，两个实时端点都失败时还会读一份 **Vibe CLI 自己缓存的模型目录**（`<VIBE_HOME>/model_catalog_cache.json`：按账号 map、30 天 TTL、按 id 去重）作为**最后兜底**。它只顶替静态表、绝不覆盖实时结果，命中时同样标 `fellBack`；缓存不存在、半写入或损坏都静默回退到静态表，不影响启动。

从 v0.2.10 起，`auto` / `acp` 引擎的列表还会按**运行中的 CLI 实际提供的模型**收窄：插件把这份列表的 id 签名交给子进程，子进程报告自己的目录时冻结当时的签名，并按 key 落盘到 `<sessionsDir>/<keyId16>/offered-models.json`。只有三条同时成立才收窄——引擎条件选中了这份列表、落盘签名等于刚才算出的签名、列表本身不是回落列表——否则原样返回。收窄后不再列出该账号跑不了的模型（`mistral-vibe-cli-fast` 恒留，`mistral-vibe-cli-latest` / `-with-tools` 随 Medium 进出）；持久化的旧快照不会影响直连引擎。不带 `model` 的请求优先用 offered 里的当前模型，其次 offered 里的第一个，最后才回落到内置默认。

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
- 三个出口共用同一份解析结果：控制面（`whoami` / `billing`）、API 传输、`vibe-acp` 子进程。子进程的 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 由它写入；`NO_PROXY` 与插件直连规则保持一致——显式 `noProxy` 会覆盖宿主 `NO_PROXY` / `no_proxy`，未显式设置时沿用环境变量与系统例外表，并始终并上回环地址。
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
同一个温热子进程，前缀缓存与进程都保持热态；超过重放预算（v0.2.10 起随模型窗口缩放，两档已知模型仍是 4 MiB）会显式返回 413
REPLAY_OVERFLOW，不再静默截断把模型留在残缺上下文里。

从 v0.1.5 起，两个残留边界也收口：温热子进程自身上下文顶满（上游返回
CONTEXT_WINDOW / -31004）时自动冷重建干净的子进程，不再在满载会话上反复重试陷入
死循环；增量续跑路径里放不进同一重放预算的单条超长消息同样返回 413
REPLAY_OVERFLOW 拒收，与重放路径口径一致，不再静默截断。

从 v0.1.6 起，修复了会让客户端在约 90% 上下文附近反复 60 s 压缩的死循环。`prompt_tokens`
改为按**单回合增量**核算（扣除会话累计基线，并对非累计 mock 保持兼容），不再把 `vibe-acp`
的整条会话账单当成单次请求，虚报撞破客户端的 `auto_compact_token_limit`；同时 `tools: []`
的无工具请求（如 Codex 的 `kind=compact`）走独立 `plain` 会话车道，压缩不再杀掉温热的主
`vibe-acp` 子进程，压缩后回到主车道时 v0.1.4 的温热重放得以真正命中。本版还补齐了完整生命周期
（子进程临时目录退出/异常清理、会话存储自动轮换、空闲桥 TTL 回收）、宿主 `AbortSignal`
全链路透传，以及 Magpie 原生 `auth.options` 开关、`auth.cli` 检测/安装引导与静态模型回退标记。

从 v0.1.7 起，新桥的首次巡检会立即执行会话存储轮换，不再先等一小时；
计费接口返回 401 时也会立刻清空 `whoami` 缓存并销毁对应 ACP 桥，避免死 key 继续
命中旧缓存。累计用量快照没有推进时按真实零增量返回，不再回显上一轮 token；
空闲桥 LRU 淘汰复用统一清理路径，CLI 安装失败时也不会遗留 abort 监听。

从 v0.1.8 起，宿主缓存的 ACP loader 不再持有已回收桥的静态引用：每次 chat 请求都会
按需取得当前桥，空闲 TTL、LRU 或 401 回收后会自动新建桥，不会永久返回 500。
`maxSessions` 在子进程 `initialize` 期间用 `opening` 预占并发槽，避免并发首开越过上限；
`spawn` 前也会检查取消信号，已取消的请求不会先拉起子进程再强杀。

从 v0.1.10 起，新增默认引擎 `auto`：一次请求先交官方 ACP（$300 Vibe），只有 402、“没装 CLI”、
纯 API key 或 API-surface 模型才回落直连（$30）。回落复用同一份已缓冲请求体，不会二次消费流；
超过 32 MiB 的请求体不缓冲、只走直连且不重放。ACP 401 不冷却，而是清 `whoami` 缓存并销毁旧桥；
`auth.cli` 里装好 CLI 后会立刻清掉“不可用”冷却与 PATH 探测缓存。控制面（登录 / `whoami` / 计费）
默认带官方 CLI 的 UA，聊天请求仍然不带任何 UA。合并了两处工程卫生问题：ACP 桥现在随插件 `close()`
一并回收，“CLI 起不来”的空桥会被就地淘汰，测试套件不再泄漏子进程与回环端口。

从 v0.1.11 / v0.1.12 起，`auto` 的回落判定不再被报错文案骗到：`REPLAY_OVERFLOW`、`CONTEXT_WINDOW`、
`REFUSAL`、`RATE_LIMIT`、`TIMEOUT` 等已经带状态码的错误一律原样返回客户端（不冷却、不回落），
所以“replay budget 超了”不会再被当成额度耗尽去扣 `$30`。冷重建的历史预算从 1 MiB 提到 4 MiB，
可用 `maxReplayBytes` 调整；`disable_acp_fallback` 覆盖 402、缺 CLI 与超 32 MiB 不可回放三种情况；
`maxSessions` 默认从 4 提到 8，四个窗口加一次压缩不再撞 `503 MAX_SESSIONS`。

从 v0.2.0 起，内联图片有了明确预算：`maxImages`（默认 20 张）与 `maxImageBytes`
（全部内联图片 base64 累计默认 8 MiB）超限直接返回 **413 `IMAGE_BUDGET_EXCEEDED`**，既不静默丢图、也不重建子进程；
`auto` 会把它原样透传（不冷却、不回落），由 Magpie 网关剥图后在同一温热会话上重试。
同一版还把入口与运行时拆成 `src/signin.mjs` / `src/auto.mjs` / `src/acp/pool.mjs` 与
`src/acp/turn.mjs` / `src/acp/cleanup.mjs`（纯搬移，`export default` 与 `_internal` 契约不变），
代理只解析一次（插件直连与子进程严格同源）、Windows `.cmd`/`.bat` 统一经 `ComSpec` 启动（含空格、`; , =` 等元字符与空参数的实参会整段加引号），
计费单边失败只写诊断而不再误标 `signIn: "expired"`。

从 v0.2.6 起：回环 MCP listener 对畸形请求目标（`//[`、`//%5B` 等会让 `new URL` 抛错的写法）不再崩宿主进程，一律回 400 并保持服务可用；没有 `vibe-acp` 时可自动下载钉版本官方构建（见「引擎 acp」，校验失败不落盘、不执行，已装副本优先）；登录 URL 增加同源/路径校验（见「登录」）；模型列表在两个实时端点都失败时多一层 Vibe 目录缓存兜底（见「模型」）。`magpie.maxConcurrency` 维持 4（桥内 `maxSessions` 已是 8），等真实多窗口宿主数据再决定是否对齐。

## 排错

| 现象 | 处理 |
| --- | --- |
| `direct` 模式 402 | `$30` API 池用尽；改 `engine: "acp"`（并装好 `vibe-acp`）去吃 `$300` Vibe 池 |
| `acp` 模式 402 | `$300` Vibe 池用尽，或子进程用的账号没有 Vibe 权益；插件原样返回上游错误，不自作重试或冷却 |
| `MAX_SESSIONS` | 默认 8 个并发 ACP 子进程；客户端窗口更多时可调大 `maxSessions`，或调整 `parkedTtlMs` / `parkedEvictAfterMs` 回收遗弃的工具会话；普通空闲会话仍用 `sessionTtlMs` |
| `/billing/budget` 403 | 缺少组织用量权限时的预期行为，卡片只显示套餐 |
| 429 | 走 Magpie 自己的重试语义，插件不发明冷却 |
| 499 / 会话中断 | 客户端主动取消或其自身超时（网关日志里多数 <200ms 撤回，上游看不到原因）；v0.1.3 起不再杀 ACP 子进程，重试在温热会话上续跑 |
| 413 REPLAY_OVERFLOW | 客户端压缩后的历史超过 `maxReplayBytes`（默认 4 MiB，v0.2.10 起随窗口最多放大到 8 MiB），或增量路径单条消息放不进同一预算；在客户端侧进一步精简后重试，子进程与缓存保持热态。`auto` 不会把它当额度耗尽去动用 `$30` 池 |
| 413 IMAGE_BUDGET_EXCEEDED | 单轮内联图片超过 `maxImages`（默认 20 张）或全部图片 base64 累计超过 `maxImageBytes`（默认 8 MiB）；让网关剥掉历史图或换小图后重试，同样不会动用 `$30` 池 |
| 超时 | 调大 `firstOutputMs` / `idleMs`；首字节前超时是 `TRANSPORT_TIMEOUT_FIRST_OUTPUT`，流卡住是 `TRANSPORT_TIMEOUT_IDLE`；也要确认代理可达 |
| 代理没生效 | 先看日志里的 `proxy: <source> <url>`，只有 `option` / `environment` / `windows` 才算命中；只配了 PAC 的系统代理不解析，会按直连处理，不确定就直接填 `proxyUrl`。Node 下还需要装 `undici` |
| 面板还是旧额度 | GUI 缓存，重开设置页或重启 Magpie 插件宿主 |

## 安全与边界

- 不伪造 User-Agent、不模拟客户端指纹、不做多 key 轮换；多账号与轮换交给 Magpie 原生能力。
- 出站请求头走白名单清洗，只保留必要字段，不透传宿主的杂项头。
- 只读 `billing` / `whoami`，不在本地落额度缓存。
- 回环 MCP listener 在鉴权之前先做 URL 解析，畸形请求目标会让 `new URL` 抛错；v0.2.6 起捕获并回 400，避免本机任意进程无需 Bearer 就能打崩宿主。
- ACP 子进程的运行时临时目录（`VIBE_HOME` / runner）在退出、异常重置与下次启动时清理（Windows 走 `taskkill /T` 兜底，并清扫超过 24 h 的孤立目录）；会话存储根按 key 隔离在 `~/.magpie-mistral-pool/<keyId>/sessions`，只含 CLI 自身的会话记录、不含凭证，并按 `sessionRetentionDays` / `maxSavedSessions` 自动轮换。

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
| `index.mjs` | 插件入口：provider 定义、auth、billing、chat，装配三个引擎 |
| `src/auto.mjs` | `auto` 引擎：ACP 优先、402/缺 CLI 回落、冷却与透传码表 |
| `src/signin.mjs` | 登录：浏览器 sign-in、poll、exchange 与控制面 UA |
| `src/core.mjs` | 常量、Vibe surface 模型表、key 类型判定、请求头清洗 |
| `src/billing.mjs` | subscription / budget 读取，映射成 Magpie 的用量窗口 |
| `src/thinking.mjs` | 把历史思考字段改写成 Mistral 接受的 typed content part |
| `src/proxy.mjs` | 代理解析：选项 / 环境变量 / Windows 系统代理、NO_PROXY 例外匹配 |
| `src/transport.mjs` | 720 s / 300 s 双层看门狗、代理、重试边界 |
| `src/acp/` | ACP 运行时（`runtime` / `turn` / `cleanup` / `pool`）、JSON-RPC、MCP server、OpenAI 映射、子进程配置 |
| `test/` | `node --test` 单元与契约测试 |
| `scripts/` | 真实联网冒烟与双池余额探针 |

## License

MIT，见 [LICENSE](LICENSE)。Mistral、Vibe 等名称与商标归 Mistral AI 所有。

