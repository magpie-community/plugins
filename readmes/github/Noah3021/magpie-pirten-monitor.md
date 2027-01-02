<div align="center">

# magpie-pirten-monitor

**Pirten 开发者计划的 Magpie 本地只读监控台与 85% 安全交接助手**

支持 **GPT (`gpt-6.3-astra`)** 与 **Gemini (`gemini-4-neon-high`)** 双模型规格 · 零第三方依赖 · 严格旁路只读

[![Version](https://img.shields.io/badge/version-v0.2.0-2563eb?style=flat-square)](https://github.com/Noah3021/magpie-pirten-monitor/releases/tag/v0.2.0)
[![License](https://img.shields.io/badge/license-MIT-16a34a?style=flat-square)](./LICENSE)
[![Tests](https://img.shields.io/badge/tests-50%20passing-16a34a?style=flat-square)](#开发与验证)
[![Dependencies](https://img.shields.io/badge/runtime%20deps-0-0f766e?style=flat-square)](#开发与验证)
[![Magpie](https://img.shields.io/badge/Magpie-%3E%3D%200.1.1273-7c3aed?style=flat-square)](https://usemagpie.ai)

[快速安装](#快速安装) · [双模型阈值](#双模型规格与-85-交接规则) · [核心能力](#核心能力) · [工作原理](#工作原理) · [配置参考](#配置参考) · [数据与校正](#本地数据与历史校正) · [更新日志](./CHANGELOG.md)

</div>

---

> [!IMPORTANT]
> **零干扰合规承诺**：插件仅在 Magpie 异步旁路钩子中执行只读观测，`onRequest` 与 `onResponse` 永远返回 `undefined`——**不改写请求体、不篡改推理密文、不折叠历史、不中途换模型、不落盘源码与明文密钥**。
>
> 本地计数与风险提示仅用于辅助交接与避坑，**不替代** Pirten 官方的质量判卷、通过率、冷静期与采用结果。

---

## 为什么需要它？

在 Pirten 开发者计划（不启用上下文压缩）下进行长任务开发时，很容易踩中「单会话调用/轮次/上下文触顶」「短会话拉低通过率」「误触发 `codex-auto-review`」「并行工具调用误判轮数」或「错过单场榜单 +10% 加分区」等隐性坑。

**`magpie-pirten-monitor`** 直接挂载在本地 [Magpie](https://usemagpie.ai) 网关上，为你提供：

- **双模型自适应监控**：自动识别 GPT（`/v1/responses`、`/v1/chat/completions`）与 Gemini（`/v1beta`），按模型套用各自上限与 85% 预警线。
- **官方口径对齐**：历史助手轮次不含本次回复且**工具调用不另加轮数**；请求尝试含 `429`/`503` 重试、中断与在途预占；优先联动服务端 `X-Pirten-Handoff-Status` 响应头。
- **一键无缝交接**：内置符合最新官网规范的 `HANDOFF.md` 催写指令、无占位符开场白模板与最新版 `AGENTS.md`，到达 85% 自动桌面弹窗提醒。

---

## 双模型规格与 85% 交接规则

插件根据会话所属模型自动套用对应限额，**调用次数、有效助手轮次、输入上下文**三线独立计数，任一先达 85%（或收到服务端交接响应头）即触发提醒：

| 维度 | GPT (`gpt-6.3-astra`) | Gemini (`gemini-4-neon-high`) |
| :--- | :---: | :---: |
| **协议支持** | `/v1/responses` · `/v1/chat/completions` | `/v1beta` (`contents` / `candidates` / `usageMetadata`) |
| **单会话硬上限** | `100` 次调用 · `100` 轮助手 · `250K` tokens | `140` 次调用 · `140` 轮助手 · `1M` tokens |
| **85% 交接预警线** | `85` 次调用 · `85` 轮助手 · `212.5K` tokens | `119` 次调用 · `119` 轮助手 · `850K` tokens |
| **紧急红线（默认）** | `93` 次调用 · `93` 轮助手 · `230K` tokens | `130` 次调用 · `130` 轮助手 · `920K` tokens |
| **本地合格参考门槛** | 用户 `≥ 2` 轮 + 助手 `≥ 15` 轮 | 助手 `≥ 15` 轮（有配对工具结果时用户 `≥ 1` 轮即可） |
| **单场榜单 +10% 加分区** | **`75–100` 轮** | **`85–140` 轮** |
| **服务端交接响应头** | `X-Pirten-Handoff-Status: warn` → 预警 · `rotate_required` → 立即换新会话 | 同左 |

---

## 核心能力

### 1. 双视图实时监控面板
- **侧边栏完整监控台**（「Pirten 监控台」）：展示今日统计账本、85% 交接工具条、会话预算航道尺、三项精确读数格子、加分区/响应头状态徽章、子代理明细与历史归档表。
- **供应商详情摘要卡片**：直接嵌入 Magpie 的 `pirten` 供应商详情页，快速查看最近活动会话与一键复制交接指令。
- **原生体验与严苛安全**：自动同步 Magpie 深浅色主题，严格遵守沙箱 CSP（无内联脚本、无内联样式、无外链请求、无 `fetch`/`XHR`）。

### 2. 精准计数与严格隔离
- **提供商严格隔离**：以网关上下文或带前缀路由为准，同名模型、其他提供商及无法确认提供商的裸模型请求不会被混入 Pirten 统计。
- **智能剥离系统包装**：自动过滤 Codex CLI / Desktop 注入的 `AGENTS.md`、`<environment_context>`、`<permissions instructions>`、`<turn_aborted>` 等包装块，还原真实用户轮数与脱敏任务标题。
- **后台任务分区**：按任务特征自动分离后台记忆任务（如 rollout 汇总），不污染用户会话进度与闲置提醒。
- **子代理归并管理**：仅在携带明确父会话 ID 时自动归并（支持嵌套子代理），也支持在面板手动归并/拆分为独立窗口，并在途响应随所属分支准确迁移。

### 3. 全链路避坑与风控雷达

| 雷达项 | 监控机制与提醒策略 |
| :--- | :--- |
| **服务端交接头** | 捕获 `X-Pirten-Handoff-Status: warn` / `rotate_required`，即使在错误响应中也会即时升级交接状态并弹窗 |
| **上下文压缩** | 仅依据结构化 `compaction` 条目或独立 `/compact` 指令报警，不因历史自然变短误报 |
| **模型路由变化** | 拦截 `codex-auto-review`（提示配置 `approvals_reviewer = "user"`）、非目标模型及同会话中途跨模型切换 |
| **重复派发检测** | 通过不可逆二元分词短哈希比对近 24 小时新会话，自动豁免各类 `HANDOFF.md` 续接开场白 |
| **明文凭证防泄露** | 内存中扫描常见 API Key、GitHub Token、AWS Key、PEM 私钥等格式，**仅记录脱敏类型，绝不落盘原文** |
| **上游限流与安全拒绝** | 区分提示 `429`（繁忙优先续聊、新会话退避）与 `503`；追踪 10 分钟内上游安全拒绝（满 3 次提示暂挂风险，禁止原样重发） |
| **请求体体积预警** | 监测单次请求体接近或超过 `32 MiB` 网关上限，防止超长日志或大附件导致拒收 |
| **未达标闲置抢救** | 尚未满足本地门槛的活跃会话闲置超设定分钟数（默认 15 分钟）时高亮待跟进提醒 |

---

## 工作原理

```mermaid
flowchart LR
    Client["Codex CLI / Desktop / OpenCode"] --> Gateway["Magpie 本地网关"]
    Gateway -->|"原样透传（零修改）"| Pirten["Pirten API (/v1 · /v1beta)"]
    Gateway -.->|"旁路只读钩子<br/>onRequest / onResponse"| Hooks["pirten.hooks.mjs"]
    Hooks --> Analyzer["src/analyzer.mjs<br/>双模型计数 · 雷达 · 响应头"]
    Analyzer --> State["data/state.json<br/>脱敏本地统计"]
    Analyzer --> Snap["ui/live-state.js<br/>同源 CSP 快照"]
    Analyzer --> Toast["src/notifier.mjs<br/>系统桌面弹窗"]
    Snap --> UI["侧边栏监控台 & 供应商摘要卡片"]
```

---

## 快速安装

> **前置要求**：已安装 [Magpie](https://usemagpie.ai) `>= 0.1.1273`（推荐 `0.1.3086+`）。

### 方式一：直接从 GitHub 安装（推荐）

```powershell
magpie plugin add github:Noah3021/magpie-pirten-monitor
```

### 方式二：克隆到本地安装（便于自定制或调试）

```powershell
git clone https://github.com/Noah3021/magpie-pirten-monitor.git
magpie plugin add ./magpie-pirten-monitor
```

### 日常使用

1. 安装启用后，在 Magpie 左侧栏打开 **「Pirten 监控台」**，或在 **Pirten 供应商详情页**查看实时摘要。
2. 首次使用建议点击工具条上的 **「复制最新 AGENTS.md 规范」**，放入项目根目录配合执行。
3. 当会话接近 85% 预警线或触发桌面弹窗时，点击 **「复制催写 5 小节 HANDOFF.md 指令」** 粘贴到客户端收尾，再使用助手生成的具体开场白开启新会话无缝续接。

---

## 配置参考

可在监控台右上角 **「阈值与提醒设置」** 面板直接调整，或使用 CLI：`magpie plugin options <插件标识>`。

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `providerId` | `pirten` | 目标供应商标识 |
| `targetModel` | `gpt-6.3-astra` | GPT 目标模型名 |
| `geminiModel` | `gemini-4-neon-high` | Gemini 目标模型名（自动套用 140 次 / 140 轮 / 1M 上限与 85% 预警） |
| `warnCalls` / `dangerCalls` / `maxCalls` | `85` / `93` / `100` | GPT 请求尝试 85% 预警线、紧急红线与上限 |
| `warnTurns` / `dangerTurns` / `maxTurns` | `85` / `93` / `100` | GPT 有效助手轮次 85% 预警线、紧急红线与上限（工具不另加轮数） |
| `warnTokens` / `dangerTokens` / `maxTokens` | `212500` / `230000` / `250000` | GPT 输入上下文峰值 85% 预警线、紧急红线与上限 |
| `minUserTurns` / `minQualifyRounds` | `2` / `15` | 本地用户消息与助手回复参考门槛（Gemini 有配对工具结果时用户 `≥ 1`） |
| `idleRescueMinutes` | `15` | 尚未满足本地门槛的会话闲置提醒时间（分钟） |
| `desktopNotifications` | `true` | 开启系统原生桌面弹窗提醒（Windows Toast / macOS / Linux） |
| `autoMergeSubagents` | `true` | 依据明确父会话 ID 自动归并子代理统计 |

> [!TIP]
> 从 `v0.1.x` 升级的用户，如先前手动保存过旧阈值（`78` / `180000`），请在设置抽屉中点击一次 **「恢复默认值」** 以切换至新版 85% 官网预警线。

---

## 本地数据与历史校正

- **`data/state.json`**：仅保存脱敏短标题（自动抹除路径用户名、邮箱与密钥片段）、计数字段、不可逆短指纹与告警枚举；完整提示词与代码绝不落盘。
- **`ui/live-state.js`**：供 Magpie 严格 CSP 沙箱页面轮询的同源快照脚本。两者均已加入 `.gitignore`。
- **`lastRequestShape`**：仅记录最近请求的协议、条目数量与是否增量请求，便于排查计数差异。

<details>
<summary><strong>点击展开：历史计数校正与提供商范围清理工具</strong></summary>

#### 1. 从本机 Codex 记录校正旧计数
先等待进行中的请求结束并暂停插件，再执行：

```powershell
node scripts/repair-session-counts.mjs
```

脚本会先自动备份 `data/state.json`，依据匹配到的 Codex 客户端记录校正标题与消息/轮次计数，保留请求尝试、token、归档及关联关系；完成后重新启用插件。

#### 2. 清理历史中误收的其他提供商记录
若旧版本记录混入了其他提供商会话，先暂停插件，再依据本机 Magpie 网关日志核对并清理：

```powershell
node scripts/repair-provider-scope.mjs pirten
```

脚本先备份原文件，仅移除日志能够明确证明完全属于其他提供商的记录；混合来源会话会按网关日志重建当前提供商请求数并将轮次标为待核对。

</details>

---

## 目录结构

```text
magpie-pirten-monitor/
├── pirten.hooks.mjs               # Magpie 旁路只读钩子入口 (onRequest / onResponse)
├── src/
│   ├── analyzer.mjs               # 核心纯函数分析引擎（双模型计数、响应头、避坑雷达）
│   ├── store.mjs                  # 脱敏状态原子持久化与同源快照生成
│   ├── notifier.mjs               # 跨平台非阻塞原生桌面通知器
│   ├── reconcile.mjs              # 客户端历史与网关日志校正引擎
│   └── templates.mjs              # 最新官网 AGENTS.md 与 HANDOFF.md 指令模板库
├── ui/
│   ├── index.html                 # 侧边栏完整监控台页面
│   ├── provider-panel.html        # Pirten 供应商详情摘要卡片
│   ├── app.js / provider-panel.js # 面板渲染与交互逻辑
│   ├── shared-ui.js               # Magpie 桥接、主题同步、CSP 轮询与状态投影
│   └── styles.css                 # 深浅主题自适应样式表
├── scripts/                       # 本地历史校正与提供商清理维护脚本
├── tests/                         # Node.js 内置单元测试与端到端 / CSP 审计套件
├── DESIGN.md                      # 架构与数据流设计文档
└── CHANGELOG.md                   # 版本更新记录
```

---

## 开发与验证

本项目**零第三方运行时依赖**，直接使用 Node.js 内置测试运行器验证全部逻辑：

```powershell
npm test
```

当前包含 **50 项自动化测试**，覆盖：
- GPT / Gemini 双模型计数、工具调用不另加轮数、85% 预警与 +10% 加分区间
- `X-Pirten-Handoff-Status` 响应头、`429`/`503`、10 分钟 3 次安全拒绝、32 MiB 请求体预警
- Codex 包装剥离、增量请求重试、后台记忆分区、嵌套子代理归并与拆分
- 状态文件损坏保护、历史校正脚本、前后端投影一致性与 Magpie 沙箱 CSP 合规审计

---

## 已知边界

- 本地进度门槛不等同于 Pirten 服务端最终判卷、采用或分档结果，官方状态请以 Pirten 页面为准。
- 用户消息条数无法证明交流有效性，应在同一会话内完成真实端到端开发与验证反馈。
- 后台记忆任务按已知任务特征识别；归档卡片或合并本地统计不会改变已发往上游的 session ID。
- 无匹配客户端记录的旧会话显示为「待校正」，后续完整请求会自动重新校准。

---

## 文档与许可

- 设计细节请参阅 [DESIGN.md](./DESIGN.md)
- 完整变更历史请参阅 [CHANGELOG.md](./CHANGELOG.md)
- 本项目基于 [MIT License](./LICENSE) 开源
