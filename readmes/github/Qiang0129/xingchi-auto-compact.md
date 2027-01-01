# 星驰自动压缩（xingchi-auto-compact）

Magpie 异步网关钩子插件：针对星驰系供应商，在单会话接近 **100 轮模型回复上限** 时，自动把较早的上下文压成结构化交接摘要，保留最近的原生工具链，让 Codex / DSH 的长会话继续跑，不再报：

> 当前会话模型已回复 N 轮，达到上限。Codex 请输入 /compact 压缩上下文后继续，或输入 /new 新开会话。

## 为什么不是现有插件

- `xingchi-session-keeper` 把旧记录归档为 JSON 文本（不省 token），并轮换 `prompt_cache_key`（破坏缓存），且默认只对 `xingchi` / `keyruo-2` 生效，没有覆盖 `weily`。
- `magpie-advanced-provider` 的「星驰 · 自动压缩」按消息条数触发，且配置中 `maxMessages: 0` 时压缩实际关闭；模型压缩失败时还会把会话卡住。
- 本插件按**星驰真正计数的对象**（请求体里的 assistant 消息 + reasoning + 工具调用）触发；只在其上做压缩，不动 `instructions`、`tools`、`prompt_cache_key`、`stream` 等字段。

## 如何判定星驰：按上游 Base URL，而不是 provider 名

Magpie 的异步钩子 `onRequest(body, ctx)` 只提供 `protocol`、`model`、`stream`、`path`、`origin`、`key`、`agent`、`caller`、`session`、`cwd`、`query`、`kind`、`options`、`state`、`signal`、`report`。其中 `origin` 是 `local` / `magpie-key` / `gateway-key` / `remote` 的来源分类，**不是请求地址**；钩子拿不到上游 URL。

因此插件按下面的方式做 URL 判定：

1. 从 `ctx.model` 取 provider 前缀，例如 `1009/gpt-6.3-astra` → provider `1009`。
2. 读取 Magpie 配置目录下的 `providers.json`（自定义供应商）和 `plugin-providers.json`（供应商插件），取该 provider 配置的 Base URL（`chat` / `responses` / `anthropic` / `gemini` / `api` / `url` 等，以及插件模型的 `url`）。
3. 用 Base URL 的 host 匹配 `xingchiUrls`（默认 `["xingchiapi.com", "gmffdx.fast1.fly"]`）。例如 provider `1009` 的 `https://api.xingchiapi.com/v1` 命中 `xingchiapi.com`。
4. 如果 provider 在配置里没有任何 URL，才回退到旧的 `providers` 名字前缀匹配；如果 URL 已明确配置但不匹配，**不会**因为名字像 `xingchi` 而误判。

`matchBy` 控制这个行为：

- `"url"`（默认）：URL 优先，只有 URL 未知时才回退名字；
- `"url-only"`：只按 URL，URL 未知不处理；
- `"provider"`：完全沿用旧的 provider 名前缀匹配。

**摘要模型**：默认 `workbuddy-ai/deepseek-v4.1-flash`。现在也允许把 `summary.model` 设为星驰系模型（例如 `weily/gpt-6.1-sol`）：插件不再以“星驰模型”为由退回本地摘录，而会通过本机网关调用该模型；星驰系摘要模型自动走 `/v1/responses` 流式协议，并带 `codex_cli_rs` 的 User-Agent（否则星驰会 403 拒绝非官方客户端）。只有超时/HTTP 失败/输出为空时才退回本地摘录。注意让星驰模型做摘要会消耗星驰额度，并可能影响其账号缓存命中率。

**轮换会话标识（`rotateSessionKey`，默认关闭）**：星驰会拒绝“同一会话历史被改写”的代理请求（`session history turn regression` / `前缀滑窗篡改`）。开启后，每当压缩后的前缀真的变化（首次压缩、锚点前移、摘要文本变化）时，插件给本次发往星驰的请求换一个新的 `prompt_cache_key`（`xac-<随机>`），让星驰按新会话处理；同一锚点内复用同一个 key，前缀保持追加，正常命中缓存。Codex 客户端自己的会话 ID 不变，插件状态仍按原会话保存。**注意**：星驰公告把“轮换 key / 去掉 session id”列为自动封号行为，Magpie 也会显示 Ban risk 提示；默认保持关闭，开启前请自行评估账号风险。

**限制**：路由组（`group/*`、`auto/*`）和裸模型 id 在钩子阶段无法解析到最终 provider URL，因此不生效；请使用直连 `provider/model`（如 `1009/gpt-6.3-astra`）。如果本地 Magpie 通过另一台 Magpie 再调星驰，插件应装在真正直连星驰的那台 Magpie 上；前置 Magpie 只看到远程 URL，不会误压缩。

## 如何工作

- 在 Magpie 的 Bun 插件宿主里运行（`magpie.hooks`，`onRequest` / `onResponse`），不是 moejs 中间件，因此可以 `await` 模型摘要和读写状态文件。
- 每次请求：
  1. 按上面的 URL 规则匹配模型；不匹配或协议不支持则原样放行。
  2. 统计请求体里的模型项 `M`（保守，只高估）。
  3. `M < triggerTurns`（默认 95）不处理。
  4. 达到阈值时按锚点公式选切点：`A = floor((M - keepRecent) / step) * step`，默认 `keepRecent=25`、`step=20`；安全切点不会拆开任何 `call_id` 的工具调用/结果对、`item_reference` 目标、Anthropic 的 `tool_use`/`tool_result`、Chat 的 `tool_calls`/`tool` 消息。
  5. 把前 `A` 个模型项（及其间的工具结果、用户消息等）压成一份摘要，插入一条 `user` 消息；最近的原生尾部保持不变；`instructions`、`tools`、`prompt_cache_key` 等一律不动。
  6. 摘要优先由 `summary.model`（默认 `workbuddy-ai/deepseek-v4.1-flash`）经本机 Magpie 网关生成；星驰系摘要模型同样允许（例如 `weily/gpt-6.1-sol`）；失败、超时或模型不可用时，退回确定性的本地摘录。

**缓存友好**：同一锚点内（例如默认 95 下 M=95..104 使用 anchor=60）摘要文本、保留的原生前缀和切点完全不变，新条目只追加在末尾，因此上游前缀缓存继续命中；只有锚点前移（M=105、125…）时摘要更新一次。默认摘要模型 `workbuddy-ai/deepseek-v4.1-flash` 不经过星驰；如果你把 `summary.model` 设为星驰系模型，摘要请求也会走星驰，从而消耗其额度并可能影响账号缓存命中率（星驰对 GPT 账号有近期缓存命中率低于 45%～55% 就暂停调度的策略）。

**错误学习**：如果仍然撞上星驰轮次上限，插件会读 `<Magpie 配置目录>/usage.jsonl` 里该会话最近的错误，解析 N，下一次按更深的 `deepKeepRecent` / `deepStep` 压缩；成功后恢复正常。错误记录优先按当前 provider、`host` 是否命中 `xingchiUrls` 匹配，再回退到名字；非轮次错误（429、503、校验错误）不会触发深度压缩。

**Codex `/compact`**：Codex 本地压缩请求如果走 `/v1/responses` 也会经过本插件，插件会用更浅的尾部（默认保留 8 个模型项）保证压缩请求本身不撞上限；成功后（`onResponse`）清空该会话状态，因为 Codex 会用摘要替换历史。

## 晚触发 vs 报错后再压

默认 `triggerTurns=95`：前 **94** 个模型项原样发给星驰，第 **95** 个模型项到达时在发往星驰前压缩，保留 5 轮安全垫。这样既比旧的 65 多用了 30 轮原生上下文，又不会先吃一次「已回复 100 轮，达到上限」的 400 错误。

- **推荐 95**：94 轮原生 + 5 轮安全垫，适合日常使用，尤其是 Responses（Codex / DSH 走 `/v1/responses`）。
- **极限 100**：99 轮原生 + 0 轮安全垫，只在确认该 provider/protocol 的计数与插件一致时使用；如果上游多计了 1 个模型项，就会直接撞墙。插件允许把 `triggerTurns` 设到 100，但默认不启用。
- **不采用“报错后再压”**：reactive 最多也只能原生用到 99 轮，但必然先产生一次 400 错误并需要重试；而主动触发设到 100 同样能用 99 轮且不报错（前提是计数准确），所以 reactive 严格更差。现有错误学习仍作为兜底：万一撞墙，下一次重试会自动进入 deep 模式并学习 cap。
- **协议提醒**：95 主要按 Responses 的计数验证；Anthropic / Chat 协议如果上游把 `tool_use` / `tool_calls` 单独计数，建议用更保守的值（如 90）或先验证。插件的 Responses 计数覆盖 reasoning、各类 tool call、`item_reference` 等，偏保守。
- **代价提醒**：延后触发会让首次压缩前的输入更长，可能更早越过星驰 272k tokens 的双倍计费线。如果介意成本，可以把 `triggerTurns` 设回 90，或后续再加 token 阈值；当前仍按你之前的选择只按轮数触发。

## 星驰拒绝历史改写时：`onlyCompaction` 模式

星驰目前会对“同一会话历史被改写”的请求返回 400：`检测到会话历史回退或前缀滑窗篡改…不支持历史改写代理`。在普通请求上自动压缩会触发它（即使模型项只有 90，远未到 100 轮）；把摘要模型换成星驰模型也不能避免。

开启 `onlyCompaction: true` 后：

- 普通请求**原样放行**，不压缩、不改写历史；星驰看到的只是追加，不会触发该 400；
- 只有 Codex 的 compaction 请求（`/compact` 或自动压缩，正文含 compaction 提示）才会被压缩，因此即使当时已经 100+ 轮，`/compact` 仍能通过；
- 代价：普通请求不再自动压缩，需要你在接近 100 轮前执行 `/compact` 或 `/new`；也可以把 Codex 的 `model_auto_compact_token_limit` 调低，让 Codex 自动发起 compaction。
- 与 `rotateSessionKey` 不同，这个模式不改会话标识，不涉及轮换 key 的封号风险。

## 安装与配置

### 可视化设置页（推荐）

插件带一个设置页：安装后，Magpie 窗口左侧的「插件」分组里会出现 **星驰自动压缩设置** 标签（也可从 插件 → 已安装 → 星驰自动压缩 的页面入口打开）。页面把常用选项做成表单：启用开关、触发轮数、保留模型项、步长、匹配方式、星驰 URL、摘要模型/超时等，点「保存设置」即写入插件 options，下一个请求起生效。

- 设置页通过 Magpie 的 `magpie.page` 机制运行（`page/index.html` + `page/app.js` + `page/style.css`），用 `_magpie/bridge.js` 的 `magpie.options.get()/set()` 读写本插件自己的 options。
- 它与「选项」按钮里的 JSON 是同一份数据；「选项」的 JSON 对话框是 Magpie 内置的，插件无法改它，设置页是官方支持的替代入口。
- 页面在 Magpie 的沙盒里运行，只能加载自己的文件，不能联网；它读取的只有本插件的 options。
- **摘要模型可下拉选择**：设置页的「摘要模型」会读取本机 Magpie 的 `providers.json` 中已启用的供应商和已选模型，按 `供应商名（id）→ provider/model` 分组列出；也可以继续手动输入。模型目录由插件宿主在加载时写入 `page/models-data.local.js`（已 .gitignore），页面用同目录脚本加载（页面沙盒没有网络，只能读自己的文件）。
- 设置页有「填入推荐默认」和「重新载入」；高级设置（协议、compaction 参数、深度模式、状态清理、网关超时等）折叠在「高级设置」里。

### 从 GitHub 安装（推荐）

```powershell
magpie plugin add github:Qiang0129/xingchi-auto-compact
```

GitHub 仓库带 `magpie-plugin` topic，也会出现在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」里。

### 从本地目录安装

```powershell
magpie plugin add <xingchi-auto-compact 的绝对路径>
```

### 配置

```powershell
magpie plugin options xingchi-auto-compact '{"matchBy":"url","xingchiUrls":["xingchiapi.com","gmffdx.fast1.fly"],"triggerTurns":95,"keepRecent":25,"step":20,"log":true,"gatewayTimeoutMs":30000,"summary":{"mode":"model","model":"workbuddy-ai/deepseek-v4.1-flash","prefetch":true,"timeoutMs":25000}}'
```

- `gatewayTimeoutMs` 必须出现在保存的 options 里（Magpie 钩子默认只有 1 秒，摘要需要更长）。建议 30000，内部摘要超时 `summary.timeoutMs` 应小于它。
- 如果同时启用了 `xingchi-session-keeper` 且它对 `xingchi` 开启，请把它改成只保留 `keyruo-2`，避免两个插件同时改写同一请求：

```powershell
magpie plugin options xingchi-session-keeper '{"dropReasoning":true,"keepRecent":24,"mark":"both","maxRequests":90,"maxTurns":80,"providers":{"keyruo-2":true,"xingchi":false},"sessionFields":"replace"}'
```

### 摘要器与网关密钥

- `summary.baseURL` / `summary.apiKey` 留空时，插件自动读 Magpie 配置目录的 `gateway.json`（网关地址，`[::]` / `0.0.0.0` 会归一化为 `127.0.0.1`）和 `settings.json` 的 `lanKey`。
- 摘要请求发往本机回环网关时不需要网关密钥（Docker 容器内也一样）；如果 `summary.baseURL` 指向远程 Magpie，则必须提供 `summary.apiKey`（或 `lanKey`），否则自动退回本地摘录。
- 如果摘要模型暂不可用（例如尚未添加/登录 `workbuddy-ai`），插件仍会正常压缩，只是摘要改用本地摘录；补齐模型后自动恢复模型摘要。

## 在甲骨文云 Magpie（Docker）中安装

适用于官方 Docker 镜像 `ghcr.io/yetone/magpie`（容器名按 `magpie` 示例），配置目录为容器内 `/config/magpie`。

前提：

- Magpie 版本支持异步网关钩子（当前 `v0.1.6651` 已验证具备 `onRequest` 钩子契约）。
- 已添加星驰供应商（例如 ID `1009`、Base URL `https://api.xingchiapi.com/v1`，接口类型选 **OpenAI Responses**）。
- 摘要模型 `workbuddy-ai/deepseek-v4.1-flash` 可用（已安装并登录 WorkBuddy AI 插件）。如果还没有，先在 Web 管理页 → 插件/供应商添加 WorkBuddy AI 并登录；回调到 `localhost` 时把浏览器地址栏完整 URL 粘贴回 Magpie 的「回调 URL」栏。
- 容器能访问 GitHub 与 bun.sh；首次使用插件宿主时 Magpie 会把 Bun 下载到 `/config/magpie/runtimes/bun`（如果之前装过 WorkBuddy 插件，通常已经存在）。

> **重要：`星驰1009` 必须使用 OpenAI Responses，不能使用 OpenAI 兼容（chat）。** 星驰已停用 `/v1/chat/completions`；如果看到 400「本站已停用 /v1/chat/completions 接口，请改用 /v1/responses」，请在 Web 管理页 → 供应商 → 星驰1009 → Base URL 选择「OpenAI Responses」并保存（Base URL 仍为 `https://api.xingchiapi.com/v1`）。插件按 URL 匹配，切到 Responses 后仍然命中；如果仍是 chat，请求会在到达压缩逻辑后仍被星驰拒绝。

安装与配置：

```bash
# 0) 确认现有供应商（应看到 workbuddy-ai 和 1009）
sudo docker exec magpie magpie providers

# 1) 安装插件
sudo docker exec magpie magpie plugin add github:Qiang0129/xingchi-auto-compact

# 2) 配置：URL 判定；摘要走 workbuddy-ai/deepseek-v4.1-flash
sudo docker exec magpie magpie plugin options xingchi-auto-compact '{"matchBy":"url","xingchiUrls":["xingchiapi.com","gmffdx.fast1.fly"],"triggerTurns":95,"keepRecent":25,"step":20,"log":true,"gatewayTimeoutMs":30000,"summary":{"mode":"model","model":"workbuddy-ai/deepseek-v4.1-flash","prefetch":true,"timeoutMs":25000}}'

# 3) 验证
sudo docker exec magpie magpie plugin
sudo docker exec magpie magpie plugin options xingchi-auto-compact
sudo docker logs --tail 100 magpie | grep xingchi-auto-compact
```

说明：

- provider `1009` 的 `https://api.xingchiapi.com/v1` 命中默认 `xingchiapi.com`，不需要把 `1009` 写进 `providers`。
- 真实请求达到 95 个模型项后，日志应出现 `provider=1009 via=url`（如 `xingchi-auto-compact: ... provider=1009 via=url M=95→... anchor=...`）。
- 不需要改 Nginx；钩子在 Magpie 进程内运行。状态文件在 `/config/magpie/plugin-data/xingchi-auto-compact/state.json`，随 `/config` 卷持久化。
- 如果 `workbuddy-ai` 登录失效或摘要模型不可用，插件仍会压缩，摘要自动退回本地摘录，主请求不受影响。
- 如果之前已安装 0.2.0 且 options 里还是 65，直接执行上面的 `magpie plugin options` 命令即可改为 95；要使用 100 需要升级到 0.2.1（重新 `plugin add` 或 `magpie plugin update`）。

如果 GitHub 安装失败（例如容器内网络受限），可在宿主机克隆后用路径安装：

```bash
sudo git clone https://github.com/Qiang0129/xingchi-auto-compact.git /opt/magpie/xingchi-auto-compact
sudo docker cp /opt/magpie/xingchi-auto-compact magpie:/config/magpie/plugin-src/xingchi-auto-compact
sudo docker exec magpie magpie plugin add /config/magpie/plugin-src/xingchi-auto-compact
```

然后同样执行上面的 `magpie plugin options` 和验证命令。

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `matchBy` | `"url"` | 判定方式：`url`（URL 优先，URL 未知回退名字）/ `url-only` / `provider` |
| `xingchiUrls` | `["xingchiapi.com","gmffdx.fast1.fly"]` | 星驰 Base URL 的 host 匹配模式；支持 host 后缀、完整 URL、`*.example.com`、`*` |
| `rotateSessionKey` | `false` | 前缀变化时轮换发往星驰的 `prompt_cache_key`，让星驰视为新会话（有星驰封号风险，默认关闭）；同一锚点内复用 |
| `onlyCompaction` | `false` | 只压缩 compaction（`/compact`）请求，普通请求完全不改写；用于规避星驰历史改写 400 |
| `providers` | `["weily","xingchiapi","xingchi","gmffdx-fast1"]` | 旧的 provider 名前缀列表；只在 URL 未知或 `matchBy:"provider"` 时使用 |
| `protocols` | `["responses","anthropic","chat"]` | 支持的请求协议 |
| `triggerTurns` | `95` | 模型项达到即压缩；允许 5–100，推荐 95（5 轮安全垫），100 仅 Responses 极限 |
| `keepRecent` | `25` | 保留最近的原生模型项 |
| `step` | `20` | 锚点对齐粒度（缓存稳定） |
| `maxTailModelItems` | `55` | 压缩后尾部模型项硬上限 |
| `compactKeepRecent` / `compactStep` | `8` / `10` | Codex compaction 请求 |
| `deepKeepRecent` / `deepStep` | `12` / `10` | 撞墙后的深度模式 |
| `userTurnTrigger` | `0` | 用户轮数阈值；0=关闭（某些星驰渠道有 20 轮用户上限时可设 15） |
| `summary.mode` | `"model"` | `model` 或 `local` |
| `summary.model` | `"workbuddy-ai/deepseek-v4.1-flash"` | 摘要模型；可设为星驰系模型（如 `weily/gpt-6.1-sol`）；仅异常时退回本地 |
| `summary.protocol` | `"auto"` | `auto`（星驰系摘要模型走 responses，其余走 chat）/ `responses` / `chat` |
| `summary.userAgent` | `"codex_cli_rs/0.180.0"` | 摘要请求的 User-Agent（星驰对非官方客户端 UA 返回 403）；同时带 `originator: codex_cli_rs` |
| `summary.baseURL` / `summary.apiKey` | 空 | 空则读本机网关地址 / `lanKey`；回环地址无需 key |
| `summary.timeoutMs` | `25000` | 单次摘要超时 |
| `summary.maxInputChars` | `400000` | 摘要输入上限 |
| `summary.maxOutputTokens` | `3000` | 摘要输出上限；摘要偏慢时可降到 1600~1800 |
| `summary.prefetch` | `true` | 接近下一锚点时后台预取摘要 |
| `summary.language` | `"auto"` | `auto` / `zh` / `en` |
| `preserveDeveloperMessages` | `true` | 保留前缀里的 system/developer 指令 |
| `stateTtlHours` / `stateMaxSessions` | `168` / `200` | 状态文件清理 |
| `log` | `true` | 每次压缩写一行 Magpie 日志 |
| `configDir` | `""` | 手动指定 Magpie 配置目录 |
| `gatewayTimeoutMs` | `30000` | Magpie 钩子超时（必须保存进 options） |

## 验证

```powershell
cd xingchi-auto-compact
node --test                      # 64 个单元测试（含 URL 判定、1009 场景、回环摘要、94/95 与 99/100 边界、设置页结构、模型目录、会话标识轮换、onlyCompaction）
node scripts/sandbox-check.mjs   # 隔离 Magpie + mock 星驰/mock 摘要的端到端测试
node scripts/preflight.mjs       # 检查本机网关 + workbuddy-ai 摘要模型（很小的请求）
node scripts/live-check.mjs      # 真实 weily：100 个模型项 + 标记回忆（消耗少量额度）
```

- `sandbox-check.mjs` 需要 Magpie CLI 和 Bun；可用 `MAGPIE_BIN` / `MAGPIE_BUN` 指定路径。脚本里用 `xingchiUrls: ["127.0.0.1"]` 验证 URL 匹配路径，并用 94/95/96/115 个模型项验证“94 个原生通过、95 才压缩”。
- `live-check.mjs` 预期结果：HTTP 200、回复包含随机标记 `XINGCHI-COMPACT-XXXX`、Magpie 日志出现 `xingchi-auto-compact: ... provider=weily via=url M=100→41 anchor=60(59) ...`。没有压缩时星驰会在 100 轮处返回 400。
- 星驰对 OpenAI 模型有客户端 UA 门禁；`live-check.mjs` 默认带 `codex_cli_rs/0.180.0` 的 UA 来模拟本机 Codex 请求。若星驰提高最低版本或你的 Codex 版本不同，可用 `XAC_UA` 环境变量覆盖（例如 `XAC_UA=codex_cli_rs/0.180.0-alpha.5.1`）。普通 Node UA 会收到 403「仅支持最新官方交互式编程客户端」。
- 历史实测（2026-12-28）：`live-check.mjs` 对真实 `weily/gpt-6.3-astra` 发送 100 个模型项，插件压缩到 41 个模型项并生成 561 字摘要，上游返回 200，模型回复标记；摘要请求走 `workbuddy-ai/deepseek-v4.1-flash`，不经过星驰。
- 晚触发 sandbox 实测（2026-12-29）：94 个模型项原样通过；95 个模型项压缩为 36 个；96 个复用摘要且前缀稳定；115 个锚点推进到 80。

观察日志与缓存：

```powershell
# Windows 本机
magpie log -n 50 | Select-String xingchi-auto-compact
magpie usage --csv --last 2h --provider 1009

# 甲骨文 Docker
sudo docker logs --tail 100 magpie | grep xingchi-auto-compact
```

## 限制与注意

- **只按轮数触发**：不按 token 触发。默认 95 会让首压前的输入更长，可能更早越过 272k tokens 的双倍计费线；如果介意成本，可把 `triggerTurns` 设回 90，或后续再加 token 阈值。
- **轮换会话标识会损失部分缓存**：`rotateSessionKey` 开启后，首次压缩/锚点前移/摘要变化时会换 `prompt_cache_key`，星驰不再复用该会话之前的前缀缓存；同一锚点内仍保持稳定。`step` 越大、锚点前移越少，缓存损失越少。
- **路由组不生效**：`group/*`、`auto/*` 在钩子阶段看不到最终 provider；请用直连模型 ID（如 `1009/gpt-6.3-astra`）。裸模型 id 同理。
- **远程 Magpie 套娃**：如果本地 Magpie 经另一台 Magpie 再调星驰，插件要装在真正直连星驰的那台 Magpie 上。
- **`/backend-api/codex` 原生 compaction 不经过钩子**：当前 Codex 用 `/v1` 自定义 provider，本地 compaction 走 `/v1/responses`，会被本插件处理；如果改为 ChatGPT 登录直连路径，需要另做。
- **状态文件**：`<Magpie 配置目录>/plugin-data/xingchi-auto-compact/state.json` 保存最近摘要（含对话内容），权限 0600，TTL 7 天；请保护本机账号。Docker 中位于 `/config/magpie/plugin-data/xingchi-auto-compact/state.json`，随 `/config` 卷持久化。
- **摘要外发**：模型摘要会把旧对话内容发给 `summary.model`（默认 `workbuddy-ai/deepseek-v4.1-flash`，也可为星驰系模型）；介意的话设 `"summary":{"mode":"local"}`。
- **封号风险**：星驰官方公告只允许官方 Codex CLI/Desktop 直连、禁止 Magpie/路由；是否使用由你自行判断并承担风险。
- **fail-open**：插件异常、摘要超时、网关不可用、`providers.json` 缺失/损坏都不阻塞请求；最坏退回本地摘要或原样发送。
- **URL 判定依赖配置**：provider 的 Base URL 必须能从 `providers.json` / `plugin-providers.json` 解析到；完全自定义且没有 URL 的 provider 会回退到 `providers` 名字列表，或可用 `matchBy:"url-only"` 关闭回退。

## 回滚

```powershell
magpie plugin off xingchi-auto-compact
# 或
magpie plugin rm xingchi-auto-compact
```

如需恢复旧 `xingchi-session-keeper` 对 `xingchi` 的处理，把它的 options 改回 `providers.xingchi=true`。

## 许可

MIT
