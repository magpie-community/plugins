# Hindsight Memory (magpie-hindsight)

[中文](#中文) · [English](#english) · v0.2.0 · Apache-2.0

---

## 中文

### 这是干什么用的？

**一句话说清楚**：只要你的 AI 工具（Claude Code、Codex、OpenCode、Cursor、MiMoCode 等）流量走了 [Magpie](https://github.com/yetone/magpie) 网关，这个插件就能在**你每次提问前，自动从 [Hindsight](https://github.com/vectorize-io/hindsight) 找回相关历史记忆塞给模型**；如果你愿意，还能在**模型回答完后自动把对话存进记忆库**（写入默认关闭，需要你手动开）。

你为什么需要它？

- **不用给每个 AI 工具单独折腾记忆插件**：很多新工具根本没有官方 Hindsight 插件，走网关一次配好，所有工具共享同一份长期记忆。
- **不会和原生 Hindsight 打架**：自动识别 Hermes、DSH、Claude Code、Codex、OpenCode、Pi 等本机原生插件，原生已经接管的，网关会自动退让，避免重复塞记忆。
- **自带可视化工作台**：不用改 JSON，打开插件页就能配策略、做实测、看命中率和耗时图表、浏览记忆库全貌（包括心智模型、行为指令、知识页面和后台任务）。

---

### 快速上手（3 步）

**前提**：本机（或局域网/远端）已经跑着一个 Hindsight 服务，默认地址 `http://127.0.0.1:8888`，并且至少有一个现成的记忆库（默认用 `hermes`）。

1. **安装插件**
   在 Magpie 的插件市场安装，或者本地源码安装：
   ```sh
   magpie plugin add /path/to/magpie-hindsight
   ```
2. **打开工作台**
   在 Magpie 里点 **插件 → Hindsight Memory**，顶部先点一下 **「检查连接」**，确认 Hindsight 服务和记忆库都通了。
3. **选哪些工具走网关 & 顺手测一把**
   在 **Agents** 页给需要的工具把「召回」设为 **网关处理**（如果它已经装了原生插件，保持「自动」即可）。
   点开页面下方的 **「网关全链路实测」**，随便输入一句问题点「模拟召回」——不调大模型、不写库，当场就能看到网关耗时和实际会塞给模型的记忆内容。

---

### 主要功能

| 模块 | 能做什么 |
| --- | --- |
| **自动记忆召回** | 支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Gemini 四种协议。同轮工具循环自动复用缓存，不重复查库；超时或断连直接放行，绝不拖死对话。 |
| **按需写入记忆** | 默认关闭。打开总开关后，只在模型给出完整最终回答时异步提交给 Hindsight，自带幂等去重，后台追踪入库结果。 |
| **与原生 Hindsight 对齐** | 支持配置召回深度（`low`/`mid`/`high`）、事实类型过滤（观察总结/世界知识/经验事实）、标签匹配策略（`any_strict`/`all_strict`/`any`/`all`/`exact`）、优先观察总结（`prefer_observations`）及写入整理范围（`observation_scopes`）。 |
| **多 Agent 策略与分库** | 支持自动识别、手动指定和兼容旧名单三种模式；支持给每个 Agent 单独指定不同的已有记忆库；自动标注已装 Hindsight MCP 的工具。 |
| **记忆库浏览器（只读）** | 直接在工作台里查记忆列表、语义召回打分预览、**反思问答（Reflect）**、源文档下钻、**心智模型**、**行为指令**、**知识页面**与**后台任务队列**。 |
| **可视化活动统计** | 24 小时 / 7 天 / 30 天时间趋势图、各 Agent 命中率与平均耗时对比、累计注入体积、事件流水筛选。统计存本地 SQLite，**不保存任何对话正文**。 |
| **Windows 本机服务助手** | 一键启停本机 Hindsight Web 控制台（优先 9999，被占用自动切 19999）、检查并更新本机 API/Web，文件被锁时直接给出单行维护命令。 |

---

### 常用配置项

工作台里都能直接点选，下面是对应的底层字段说明：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `hindsight_api` | `http://127.0.0.1:8888` | Hindsight 服务根地址（不要带 `/v1`）。 |
| `bank` | `hermes` | 默认共享记忆库 ID（必须已存在，插件不会私自建库）。 |
| `agent_mode` | `auto` | `auto`（自动防重复）/ `manual`（全手动）/ `legacy`（兼容旧版 `agents` 名单）。 |
| `capture` | `false` | 网关自动写入总开关，默认关闭。 |
| `recall_max_tokens` | `1024` | 单次召回 Token 预算（`1–16384`）。 |
| `recall_budget` | `low` | 召回深度：`low`（快）/ `mid`（均衡）/ `high`（深度）。 |
| `recall_types` | `[]` | 限定召回的事实类型，留空为全部；可选 `observation`、`world`、`experience`。 |
| `recall_prefer_observations` | `false` | 为 `true` 时优先用整理后的观察总结，自动剔除已被总结覆盖的原始事实。 |
| `recall_tags` | `[]` | 可选标签过滤；填了之后，网关写入的新记忆也会自动带上这些标签。 |
| `recall_tags_match` | `any_strict` | 标签匹配方式：`any_strict` / `all_strict` / `any` / `all` / `exact`。 |
| `retain_observation_scopes` | `""` | 写入整理范围：留空跟随库默认，或选 `combined` / `per_tag` / `shared`。 |
| `injection_max_bytes` | `16384` | 单次请求允许附加的总记忆字节数（含历史轮次重放，`1024–131072`）。 |
| `gatewayTimeoutMs` | `5000` | 宿主给钩子的总等待时间（预留 200ms 给宿主，实际召回上限最多 8000ms）。 |
| `allowRemote` / `allowInsecureHttp` | `false` | 连接非本机地址需显式开启；远端明文 HTTP 需再开第二项。 |
| `api_key` | `""` | 远端 Hindsight 开启 `ApiKeyTenantExtension` 时填入：每个请求都带 `Authorization: Bearer <key>`（召回、写入、记忆库与工作台的检查共用同一个客户端）。留空则不带该头，本机无鉴权照旧。**不会写进日志或报错信息。** 也可在工作台「连接与召回设置」里填写。 |
| `port` | `3482` | 本地工作台服务端口，冲突时可在启动页直接换端口恢复。 |

<details>
<summary>常见问题与排障（Windows 端口 / 文件锁定 / 缓存与隐私）</summary>

- **为什么请求走了网关，但没触发记忆召回？**
  去 **Agents** 页看该工具的「召回」列：如果它显示「原生已启用，网关自动退让」，说明你本机装了原生 Hindsight 插件，网关故意不重复塞；如果显示「待确认」或「暂未接入原生检测」，手动改成「网关处理」并保存即可。
- **为什么 9999 端口起不来，跳到了 19999？**
  Windows 开启 Hyper-V / WinNAT 后经常会把 `9925–10024` 划成系统保留端口。用 19999 完全正常；想拿回 9999，可在管理员 PowerShell 重置动态端口范围：
  ```powershell
  netsh int ipv4 set dynamicport tcp start=49152 num=16384
  netsh int ipv6 set dynamicport tcp start=49152 num=16384
  net stop winnat; net start winnat
  ```
- **更新本机 Hindsight API 时提示 `hindsight-api.exe` 被锁定？**
  因为 8888 服务正在运行，Windows 不允许覆盖正在运行的 exe。工作台会自动生成一行 `maintain` 命令，复制后贴进管理员 PowerShell 跑一遍即可（会自动先查版本、停服、更新、重启并校验 `/health`）。
- **统计数据存哪？会泄露对话内容吗？**
  只存计数、耗时、字节数、状态码和 Agent/Bank ID，**绝不存对话和记忆正文**。SQLite 位于 `~/.cache/magpie/hindsight/activity.sqlite`（可用 `MAGPIE_HINDSIGHT_STATE_DIR` 改目录），自动保留约 31 天。
- **Hindsight 挂了会影响正常聊天吗？**
  不会。单次超时直接放行原始请求；连续失败 3 次（或触发 429 限流）自动进入 15 秒熔断冷却，期间不再等待。

</details>

---

### 本地开发与测试

需要 Node.js >= 22（SQLite 持久化测试需 Bun >= 1.3.8）：

```sh
npm test
npm run check
bun test test/observability.test.mjs
```

---

## English

### What is this?

**Hindsight Memory (`magpie-hindsight`)** connects any AI coding tool routed through the [Magpie](https://github.com/yetone/magpie) gateway to your [Hindsight](https://github.com/vectorize-io/hindsight) long-term memory server.

Before each prompt reaches the model, it recalls relevant memories and attaches them cleanly to the user turn. If you opt in (`capture: true`, **off by default**), it asynchronously saves completed turns back to Hindsight. It also ships a local visual workbench for per-agent routing, live gateway simulation, memory exploration, and usage analytics.

### Why use it?

- **One setup for every tool**: Give long-term memory to tools that don't have a native Hindsight integration.
- **No double-injection**: Auto-detects native integrations (Hermes, DSH, Claude Code, Codex, OpenCode, Pi, etc.) and steps aside when native hooks are active.
- **Full Hindsight 1.3 visibility**: Inspect memories, semantic recall scores, Reflect synthesis, source documents, mental models, directives, knowledge pages, and background operations right inside Magpie.

### Quick Start

Make sure a Hindsight server is running (default `http://127.0.0.1:8888`) with an existing bank (default `hermes`).

1. Install from Magpie's plugin marketplace, or from a local checkout:
   ```sh
   magpie plugin add /path/to/magpie-hindsight
   ```
2. Open **Plugins → Hindsight Memory** in Magpie and click **Check connection**.
3. Pick which agents should use the gateway in the **Agents** tab, and use the built-in **Gateway Simulator** to test a live recall without calling an LLM or writing to your bank.

### Key Capabilities

- **4 wire formats**: OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and Gemini.
- **Safe & fast runtime**: Per-turn LRU cache with tool-loop replay, byte-bounded injection, short failure cooldown (circuit breaker), and fail-open behavior so Hindsight outages never block chat.
- **Native parameter parity**: Supports `recall_budget` (`low`/`mid`/`high`), `recall_types` (`observation`/`world`/`experience`), `recall_prefer_observations`, `recall_tags` + `recall_tags_match` (`any_strict`/`all_strict`/`any`/`all`/`exact`), and `retain_observation_scopes` (`combined`/`per_tag`/`shared`).
- **Visual analytics**: 24h / 7d / 30d trend chart, per-agent hit rate and average latency breakdown, injected byte totals, and filterable event logs stored locally in SQLite (counts & metadata only—never conversation text).
- **Read-only Memory Explorer**: Browse memories, semantic recall preview, Reflect Q&A, documents, mental models, directives, knowledge pages, and async operations queue.
- **Windows local service controls**: Start/stop the Hindsight Web console (port 9999 with automatic 19999 fallback) and run safe preflighted updates with one-line maintenance fallback when `hindsight-api.exe` is locked.

### Development

Requires Node.js >= 22 and Bun >= 1.3.8 (for `bun:sqlite` persistence tests):

```sh
npm test
npm run check
bun test test/observability.test.mjs
```

### AI Disclosure / AI 参与声明

This plugin was developed with AI assistance. Review settings and data flow before enabling remote Hindsight URLs or conversation capture on sensitive chats.

本项目在 AI 协助下开发与迭代。开启远端服务地址或对话写入前，请确认相关隐私与安全选项。

[Apache-2.0](LICENSE) · © 2024-2026 Sam-Dancing™
