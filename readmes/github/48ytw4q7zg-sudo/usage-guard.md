# Usage Guard · 用量守护（Magpie 插件）

[![CI](https://github.com/48ytw4q7zg-sudo/magpie-usage-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/48ytw4q7zg-sudo/magpie-usage-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Topics: magpie-plugin](https://img.shields.io/badge/topic-magpie--plugin-purple)](https://github.com/topics/magpie-plugin)

**[English README](README.en.md)** · [安装说明](INSTALLATION.md) · [完整 108 条路线图映射](ROADMAP.md) · [架构说明](docs/ARCHITECTURE.md) · [测试与压测报告](docs/TEST_REPORT.md) · [更新日志](CHANGELOG.md)

> **一句话定位**：在 Magpie **外部的独立目录**实时抄录并永久保全用量账本（带 SHA-256 校验、fsync 的 WAL；状态 JSON 使用 fsync + 原子替换写入），即使卸载 Claude Code / Claude Desktop / Codex 或直接删除 Agent 会话文件，用量也不会丢；需要补回 Magpie 时，通过五层判重漏斗 + 金额熔断 + 幂等批次安全、可审计地写回。

- **零外部 npm 运行时依赖**（纯 Node 内置模块，同时兼容 Magpie 宿主 **Bun 1.5** 与 **Node 20/22**；市场安装时无需额外安装运行库）
- **市场一键安装**：仓库使用 GitHub Topic `magpie-plugin`；安装后首次打开页面自动运行包完整性和依赖检查并启动本机服务
- **`magpie.permissions: []`**（插件沙箱权限声明为空数组）
- **只绑定 `127.0.0.1`**，所有 API 强制本机 Token 鉴权 + CSRF / Origin 校验
- **`autoRestore` 默认关闭**：只自动抄录与归档，绝不未经确认向 Magpie 写数据

---

## 界面预览（真实 Chromium 渲染，合成数据）

| 浅色主题（顶部护栏 + 趋势 + 双口径 + 判重漏斗） | 深色主题 |
| --- | --- |
| ![浅色截图](docs/screenshots/dashboard-light.png) | ![深色截图](docs/screenshots/dashboard-dark.png) |

---

## 1. 为什么卸载 Agent 后 Magpie 里的直连用量会消失？

经本机实测 Magpie 的账本实现（游标接口 `/v1/magpie/usage/requests`）：

| 来源 `origin` | Magpie 存储方式 | 卸载 Agent / 直接删除会话文件后会怎样 |
| --- | --- | --- |
| `gateway`（经 Magpie 网关转发） | 落盘在 Magpie 自有网关日志中 | **不丢**，仍在 Magpie 账本内 |
| `reported`（插件/程序调用上报接口） | 落盘在 `~/.config/magpie/usage.jsonl` | **不丢**，已持久化在 `usage.jsonl` |
| `session`（从 Agent 本地会话日志实时读取，如 Claude Code 的 `~/.claude/projects/*.jsonl`） | **不落盘到 `usage.jsonl`**，由 Magpie 在查询时从会话源文件实时读取 | **直接消失**：源 JSONL 被删/卸载清理后，Magpie 查不到源文件；自动备份 bundle、WebDAV/GitHub 同步也不包含这类实时 session 行 |

补充细节：Magpie 的 `kept-calls` 机制仅在「通过 Magpie 内部删除会话到回收站」时保护对应行；在操作系统层面卸载 Agent、清空配置目录或直接删 JSONL **不会触发 `kept-calls`**。这就是“删了 Claude Code，Magpie 里本周/上周 Opus 直连用量一起没了”的根因。

**Usage Guard 的解决思路**：
1. **事前/实时抄录**：游标增量分页 + SSE 实时唤醒（SSE 失败自动降级稳定轮询），把每条行写入**独立于 Magpie、Agent、插件目录之外**的外部归档（默认 `~/MagpieUsageArchive`，Windows 即 `%USERPROFILE%\MagpieUsageArchive`）。
2. **永不物理删除**：行从 Magpie 消失时，只在归档里打 `removedAt` 标记，归档副本永远保留。
3. **可选补回**：用户明确预览、核对漏斗与金额并二次确认后，才通过 Magpie **官方上报接口** `POST /v1/magpie/usage/requests` 写回（按 `rid` 幂等，来源记为 `reported`，一旦写入便持久化在 `usage.jsonl` 不再随源文件消失）。

> 补回口径提醒：上报接口写入的 `cost` 是 Magpie 账本归档时的 USD 成本口径，插件**不会**自行乘以任何节日/活动倍率（例如 Holiday 2x 的额度折算属于订阅额度侧规则，不等于账本 USD 金额翻倍）。补回行在 Magpie 中 `origin` 为 `reported`，与原生 `session` 区分。

---

## 2. 架构总览

```
 ┌──────────────────────  Magpie (正式网关 + 账本 API)  ──────────────────────┐
 │   GET /v1/magpie/usage/requests?cursor=...&limit=...   (游标/SSE，只带游标参数) │
 │   POST /v1/magpie/usage/requests                        (官方上报接口，rid幂等) │
 └───────────────────────▲───────────────────────────────┬────────────────────┘
           SSE / 轮询游标 │                               │ 仅经用户确认（或用户主动开启 autoRestore）
                         │                               ▼
        ┌────────────────┴──────────────────────────────────────────────┐
        │  magpie-usage-guard 本机服务（Bun 宿主运行，仅监听 127.0.0.1:3498） │
        │  ┌──────────┐  ┌─────────────┐  ┌───────────────────────────┐   │
        │  │ guard    │  │ reconcile   │  │ server (Token/CSRF/限流)  │   │
        │  │ 游标/SSE │→ │ 5层判重/漏斗│→ │ 恢复护栏/幂等/熔断/回执   │   │
        │  └────┬─────┘  └─────────────┘  └───────────────────────────┘   │
        │       │ 先 WAL fsync，后推进游标                                  │
        └───────┼─────────────────────────────────────────────────────────┘
                ▼
   ~/MagpieUsageArchive/            （在 Magpie、Agent、插件目录之外；位置自检强保护）
   ├── manifest.json               快照 SHA-256 与元数据
   ├── snapshot-*.ndjson           全量原子快照（v0.1 扁平快照也可直接读入）
   ├── journal.ndjson              带 SHA-256 的 WAL（坏行/半截行进 quarantine/）
   ├── quarantine/                 隔离区（绝不静默丢弃损坏行）
   ├── state.json / summary.json   游标、心跳、汇总（含双口径）
   ├── guard-settings.json         本地护栏设置（不含 Token）
   ├── audit/                      审计事件流（脱敏）
   ├── meta/cursor-fetches.ndjson  游标分页响应头与页元数据（超 24 MiB 轮转）
   ├── restore-batches/<id>.json   每次补回完整回执（幂等键持久化）
   ├── last-restore-report.json    最近一次补回报告
   ├── heartbeat.json              每 15s 心跳（供外部看门狗监控）
   ├── logs/guard-YYYY-MM-DD.ndjson 每日结构化日志（保留 7 天，脱敏）
   ├── exports/                    CSV / JSONL / summary.csv / rejected.ndjson / .gz / bundles/*.zip
   └── .usage-guard.lock           防双开锁（含死锁 PID 自动回收）
```

核心引擎（`lib/store.mjs`、`lib/reconcile.mjs`、`lib/transport.mjs`）与 HTTP 服务和 UI 解耦，支持脱离 Magpie 用无头 CLI 离线查看归档（见第 7 节）。

---

## 3. 从 Magpie 插件市场安装、升级与卸载

> 当前 main 版本：`0.2.9`。仓库已带 GitHub Topic `magpie-plugin`，可通过 Magpie 的非官方插件发现入口安装。

### 普通用户：插件市场一键安装（推荐）

1. 打开 Magpie → **插件（Plugins）→ 发现（Discover）→ 非官方（Unofficial）**。
2. 搜索 `Usage Guard`、`用量守护` 或 `magpie-usage-guard`。
3. 打开由仓库作者发布的插件详情，点击 **Install / 安装**。
4. 安装结束后打开 Magpie 左侧的 **用量守护（Usage Guard）** 页面。宿主会自动启动本机服务并初始化独立归档，不需要再运行安装命令。

非官方目录表示由 GitHub Topic 自动发现，不表示 Magpie 官方审核或背书。若刚添加 Topic 或市场缓存尚未更新，可稍后刷新 Discover 页面。

### 命令行安装（同样直接从 GitHub 获取 main）

```powershell
magpie plugin add github:48ytw4q7zg-sudo/magpie-usage-guard
```

Magpie 原生支持 `github:owner/repo` Git 安装规格；无需先下载 ZIP、解压或手动指定本机目录。也可以从 [Releases](https://github.com/48ytw4q7zg-sudo/magpie-usage-guard/releases) 下载旧版 `v0.2.0` ZIP，再按下面的本地目录方式安装；市场安装是获取当前 main 的推荐方式。

### 自动依赖安装与首次启动到底做什么

- **安装插件包：**Magpie 使用自带 Bun 解析插件清单，并安装 `package.json` 声明的依赖；Magpie 会禁用 npm 生命周期脚本，因此本项目不依赖 `postinstall`。
- **本项目依赖：**Usage Guard 当前没有外部 npm 运行时依赖，只使用 Node/Bun 内置模块。正常市场安装不需要额外下载 Node.js、Python、npm 包或模型。
- **启动自检：**首次打开插件页面时，Magpie 加载 `index.mjs`。插件自动检查版本、入口、页面资源、服务端口、运行时版本，以及清单中依赖是否可解析；检查失败会给出重装提示，不会静默进入不完整状态。
- **自动初始化：**自检通过后宿主自动启动本机服务（默认 `127.0.0.1:3498`），初始化 Token、外部归档目录与 WAL。默认归档目录为 `~/MagpieUsageArchive`（Windows 为用户目录下的 `MagpieUsageArchive`）。
- **打开控制台：**插件页面通过 Magpie 的 `magpie.service` 桥接本机服务；不需要手动访问带 Token 的 URL。

**不需要**单独执行 `npm install`、`pip install`、下载 Bun/Node 或运行安装脚本。首次初始化归档需要 Magpie 可用；同步账本时仍需本机 Magpie 网关处于可访问状态。注意：Usage Guard 是账本归档插件，不会下载大模型，也不会使用 `magpie-privacy-ensemble` 的 Python/CUDA 安装配置。

### 前置要求

- Magpie 桌面端 `>= 0.1.7926`（与 `package.json` 中的最低兼容版本一致）。
- 普通用户不需要自行安装 Node.js；Magpie 使用它自带的 Bun 宿主。Node.js 20+ 或 Bun 仅用于开发、测试和离线 CLI。
- 插件只声明 `magpie.permissions: []`，本机 HTTP 服务只绑定 `127.0.0.1`。

### 旧版 ZIP / 本地目录安装（备用）

```powershell
# 将 v0.2.0 ZIP 解压到固定目录，确保目录内直接有 package.json 与 index.mjs
magpie plugin add --yes "C:\\Tools\\magpie-usage-guard\\magpie-usage-guard"
magpie plugin on "C:\\Tools\\magpie-usage-guard\\magpie-usage-guard"
```

### 升级与卸载

从旧版本（如 `0.1.x`）升级到 `0.2.x` 不需要迁移外部归档；v0.2 可直接读取 v0.1 的扁平快照和旧 journal。使用市场安装的插件请通过 Magpie 的已安装插件更新入口更新；本地目录安装的插件可按原路径重新添加：

```powershell
magpie plugin off "<your-plugin-dir>"
magpie plugin add --yes "<your-plugin-dir>"
magpie plugin on "<your-plugin-dir>"
```

可运行只读生命周期回归（需要 PowerShell 7+；不会向 Magpie 上报测试用量）：

```powershell
pwsh -NoProfile -File scripts/lifecycle-test.ps1 -PluginDir "<your-plugin-dir>"
```

卸载插件：

```powershell
magpie plugin rm "<your-plugin-dir-or-name>"
```

**关闭或卸载 Usage Guard 不会删除外部归档目录 `~/MagpieUsageArchive`。** 卸载 Claude Code 等 Agent 之前，可先在 UI 生成「卸载前保护包」并核对其中的 `SHA256SUMS.txt`。

## 4. 配置项说明

可在 Magpie 插件选项（`package.json` 的 `magpie.options`）或插件 UI 的「护栏与同步设置」中调整（UI 保存到归档目录 `guard-settings.json`）：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `3498` | 本机 HTTP 服务端口（仅监听 `127.0.0.1`）。冲突时请改端口并重启插件。 |
| `archiveDir` | `~/MagpieUsageArchive` | 外部归档根目录。**严禁**设到 Magpie 配置目录、Agent 数据目录或插件源码目录内（自检不通过会自动冻结补回并显示红条）。 |
| `autoSave` | `true` | 自动抄录与归档（主功能，默认开启）。 |
| `autoRestore` | `false` | 自动补回（**默认关闭**，建议始终保持关闭、人工预览确认）。即使开启，也会受冻结、位置不安全、宽限期与指纹策略约束。 |
| `restoreScope` | `"session"` | 自动补回范围（默认只补直连 `session`）。手动预览可选 `session` / `session+reported` / `all`。 |
| `pollSeconds` | `10` | 游标增量轮询间隔（秒）；SSE 正常时 SSE 唤醒会提前触发增量拉取。 |
| `useSSE` | `true` | 订阅游标 SSE 推送；连续 6 次失败自动降级 `degraded` 稳定轮询 5 分钟。 |
| `restoreDelaySeconds` | `120` | `session` 行宽限期/冷却（秒），刚消失的 session 行观察一段时间再允许补回，防误判。 |
| `settleGatewaySeconds` | `300` | `gateway` 行分级宽限期（秒）。 |
| `settleReportedSeconds` | `300` | `reported` 行分级宽限期（秒）。 |
| `fingerprintPolicy` | `"strict"` | 纯指纹判重策略：`strict`（置信度 ≥80 跳过）、`review`（进入 `reviewPending` 待审池，**绝不自动补回**，在 UI 单列展示）、`off`（关闭纯指纹跳过）。 |
| `amountBreakerUSD` | `50` | **金额熔断阈值**（USD）：单次补回预估金额超过它时必须输入确认码 `confirmCode`。 |
| `maxSingleCostUSD` | `200` | 单条记录异常高价告警阈值（标记 `priceOutlier`；硬上限 `cost>5000` 直接跳过）。 |
| `reconcileHours` | `12` | 后台定时全量对账周期（小时，0 关闭）：按上次全量完成时间顺延执行 `fullSync` 深度核对与自动镜像同步，不重置于插件重启；日常重启走「快照+游标」秒级增量续传。 |
| `mirrorDirs` | `[]` | 次级镜像目录（最多 4 个），每次全量对账后自动把快照+汇总+元数据镜像过去并做 SHA-256 校验。不能等于或位于主归档目录内部。 |
| `maxRemovalSpikeAbs` | `2000` | 单次全量对账消失条数异常突增阈值基数：`max(此值, 上次活跃数*0.3)` 超限即触发自动冻结。 |

其他安全参数（代码内默认开启）：本机服务 Token 存放于 `%USERPROFILE%/.config/magpie/service-token.json`（64 位随机十六进制，文件权限收紧），前端与 API 均通过 `x-usage-guard-token` 请求头校验。

---

## 5. 安全边界与防误补设计（必读）

1. **永不静默补回**：`autoRestore` 默认 `false`。手动补回强制 `POST /api/restore` 携带 `confirm: true`。
2. **五层判重漏斗**（UI 可视化）：
   - 第 0 层（基准）：符合 `scope`（默认 `session`）的归档行（剔除范围外、非删除/未超期行前先按条件过滤）；
   - 第 1 层 **仍在 Magpie 活跃**（`stillInMagpie`）：从 `live` 索引中剔除仍存在的行；
   - 第 2 层 **失败/拒绝/空用量/无效时间/超出日期或模型过滤**（`rejectedOrError`、`status >= 400`、`rejected: true`、空 token、时间异常、过滤条件外）；
   - 第 3 层 **分级冷却期与异常价格检查**（`settleDelay`、`abnormalPrice`）；
   - 第 4 层 **request_id / message_id / 队列去重**（`alreadyQueuedRestore`、`dupRequestId`、`dupMessageId`）；
   - 第 5 层 **指纹 / Token 近似置信度判重**（`dupFingerprint` 与待审 `reviewPending`）→ 最终安全候选 `candidates`。
3. **写回不可删除提醒**：Magpie 目前**没有公开的删除 `reported` 行的 API**。插件提供「本地逻辑撤销标记」（`revertedInArchive`），可切换双口径报表与 `nativeOnly` 导出，但**不会也不能去删 Magpie 里的行**。
4. **幂等与重试安全**：
   - Magpie 按 `rid` 永久幂等；补回时插件生成稳定的新 `rid` 并在归档记录 `restoredAt` / `restoredRid`，补回前先查 `liveRids` 防止重补；
   - `batchId` 幂等键：已完成的 `batchId` 再次提交直接返回历史回执（`idempotentReplay: true`），**零网络发包**；
   - `planHash` TOCTOU 锁定：预览后若归档/账本变了，`POST /api/restore` 返回 `409 plan_changed` 要求重新预览。
5. **API 契约漂移与异常跳变保护**：游标响应字段结构突变（缺 `rows` / `has_more` 等）立即暂停自动补回并标记 `contractDrift`；单轮消失突增超阈值触发 `autoFrozen` 冻结自动动作，数据抄录不中断。

---

## 6. HTTP API 一览（均需 `x-usage-guard-token` 请求头）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 版本、连接状态机、护栏、完整性、汇总、补回进度等完整状态 |
| GET | `/api/reconcile` | 不变量、跨源对齐矩阵、按 Agent 四元组、空洞检测、指标 |
| GET | `/api/trends?days=7\|30` | 每日新增归档 / 消失 / 补回趋势 |
| GET | `/api/metrics` 与 `/metrics` | JSON 指标 与 Prometheus/OpenMetrics 文本指标 |
| GET | `/api/logs` | 最近 60 条已脱敏结构化日志 |
| GET | `/api/records?filter=...&q=...&limit=50&offset=0` | 归档记录筛选/搜索（`all/removed/session/restored/cooling/reverted/active`） |
| GET | `/api/records/detail?id=...` | 单条归档详情（原始脱敏行、指纹哈希、与现存行匹配置信度） |
| GET | `/api/restore-preview?scope=...&from=...&to=...&models=...&limit=...` | 只读预览，返回 `plan`（含 6 层 `funnel`、跳过项、`planHash`、`amountBreaker`、待审与冷却样本） |
| POST | `/api/restore` | 执行补回（需 `confirm:true`；可选 `planHash`、`confirmCode`、`batchId`）。**202** 后台异步执行 |
| POST | `/api/revert-mark` | 本地逻辑撤销标记：`{confirm:true, ids:[...], reverted:true/false}` |
| POST | `/api/unfreeze` | 手动解除 `autoFrozen`（归档位置不安全时拒绝解冻） |
| POST | `/api/sync-now` / `/api/full-sync` | 手动增量拉取 / 后台全量对账（202） |
| POST | `/api/settings` | 更新护栏设置并持久化 |
| POST | `/api/export` | 流式导出 CSV/JSONL（支持 `granularity`、`from/to`、`redact`、`nativeOnly`、`month`） |
| GET | `/api/exports` 与 `/api/export-download?name=...` | 导出文件大小/时间/哈希校验列表 与 鉴权下载（严格 basename 白名单） |
| POST | `/api/compress-cold` | 压缩超过 N 天（默认 90）的旧导出文件为 `.gz` |
| POST | `/api/bundle` | 生成 ZIP：`{"kind":"audit"\|"pre-uninstall"\|"diagnostic", "month"?: "YYYY-MM"}` |
| GET | `/api/bundle-download?name=...` | 下载已生成的 ZIP（`.zip` 白名单 + basename 校验） |
| POST | `/api/mirror-sync` | 立即同步到配置的镜像目录 |
| POST | `/api/token/rotate` | `{confirm:true}` 轮换服务 Token，旧 Token 立即失效 |

安全约定：不带 `Sec-Fetch-Mode` 的本机脚本请求直接带 `x-usage-guard-token` 头即可；跨站浏览器表单/fetch 会被 `Origin` / `Sec-Fetch-Site` 拦截。

---

## 7. 离线只读 CLI（无需启动 Magpie 或插件服务）

`bin/cli.mjs` 直接加载解耦的归档引擎，在本地离线检查外部归档目录（**严格只读，绝不连接或写入 Magpie**）：

```bash
# 汇总与完整性报告（JSON）
node bin/cli.mjs summary --archive ~/MagpieUsageArchive

# 校验快照 SHA-256 与 journal 完整性（有损坏行返回退出码 2）
node bin/cli.mjs verify --archive ~/MagpieUsageArchive

# 查看单条归档记录
node bin/cli.mjs show --archive ~/MagpieUsageArchive --id "<rowId>"

# 离线导出 CSV/JSONL 到指定目录（可选 --redact 脱敏、--native-only 纯原生）
node bin/cli.mjs export --archive ~/MagpieUsageArchive --out ./my-export --redact
```

---

## 8. 测试、压测与真实验证

本仓库所有数字均来自实际执行，详情见 [`docs/TEST_REPORT.md`](docs/TEST_REPORT.md)：

| 验证项 | 实测结果 |
| --- | --- |
| Node 22 单元、集成与属性测试（3 个测试文件） | **16 项全部通过，0 失败**（4 项核心回归 + 11 项 v2 功能/故障注入 + 1 项 2,880 步属性测试） |
| Bun 1.5.0（Magpie 自带 Bun）全量测试 | **16 项全部通过，0 失败**（与 Node 22 完全同一套测试文件与断言） |
| 真实 Chrome Headless CDP E2E（`npm run test:e2e`） | **14 / 14 断言通过，0 未捕获异常**（含 computed `display:none` 视觉断言、漏斗、抽屉、模态框、对账矩阵、中英切换） |
| 20 万行压测（16,000 行模拟消失） | WAL+SHA-256+fsync **约 31,121 行/秒（6.43 s）**；1.6 万候选预览 **223 ms**；快照冷加载 **1.52 s**；按月流式导出 **1.86 s** |
| ZIP 格式交叉验证 | 自研流式 ZIP 生成物通过 Windows .NET `System.IO.Compression.ZipFile` 解压验证（含中文名 UTF-8） |
| 密钥与隐私泄漏扫描 | `node scripts/secret-scan.mjs`（含自测与本机真实 service-token 金丝雀检查）通过 |

运行测试：
```powershell
npm test              # Node 22 测试
npm run test:bun      # Bun 测试（或 bun test --timeout 120000 test/）
npm run test:e2e      # 真实 Chrome E2E（无 Chrome 时自动跳过）
npm run bench         # 20 万行压测（CI 中用 BENCH_ROWS=20000 冒烟）
npm run scan          # 密钥与运行时文件泄漏扫描
```

---

## 9. 108 条改进建议落地情况（诚实说明）

本插件按建议中的 **P1（双写校验 + 幂等批次 + 漏斗可视化）→ P2（增量索引/审计包/压测等）→ P3（社区分发与多实例治理）** 路线推进。**v0.2.0 并非声称 108 条 100% 全部完成**：其中大部分 P1/P2 与高价值 P3 已落地，少数重型外部依赖项（如 SQLite/DuckDB、Parquet、多实例 Profile 治理、OS 级只读冷分片封存、外部加密容器、正式提交社区注册表 PR）列为路线图或做了轻量替代。

- **逐条状态表（1–108 编号全覆盖，标明已实现 / 部分实现 / 未实现）**：见 [`ROADMAP.md`](ROADMAP.md)。
- **准备提交到社区插件仓库的材料草稿**（registry 条目、权限说明、PR 正文）：见 [`community/`](community/)。**尚未向官方/社区注册表提 PR**，具体 registry JSON schema 请以社区仓库当前模板为准核对后提交。

---

## License

[MIT](LICENSE) © 2026 qxw

> 免责声明：本插件为社区独立作品，与 Magpie 官方无隶属关系。Magpie 内部账本格式与行为若在未来版本变化，可能触发本插件的「API 契约漂移保护」暂停自动补回——这是有意设计的保护机制。补回写入前请务必先查看漏斗预览。
