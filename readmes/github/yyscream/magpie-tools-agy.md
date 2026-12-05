# magpie-tools-agy

[![CI](https://github.com/yyscream/magpie-tools-agy/actions/workflows/ci.yml/badge.svg)](https://github.com/yyscream/magpie-tools-agy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](package.json)

一个**零外部依赖**、**100% 遵守 Google Antigravity 最新服务条款（ToS）**的 [Magpie](https://usemagpie.ai) Tools 插件 + 独立 MCP stdio Server。

定位：**重要方案复核、复杂代码审查、第二模型意见与持续 `agy` 会话**——重点保障**调用可追溯、上下文完整交接、审查结果可核验、并行会话不串线**。

本仓库**仅通过调用用户本机官方未修改的 `agy` CLI**（`agy -p` / `--input-format stream-json` / `--output-format stream-json` / 官方只读子命令）暴露子 Agent 与大脑能力：

- **绝不做模型反代**（不暴露 OpenAI/Anthropic 协议 HTTP 代理）
- **绝不读取或窃取 OAuth token / 凭据文件 / Keyring**（完全依赖用户自行完成官方 `agy` 登录）
- **零外部 npm 依赖**（纯 Node.js >= 20 原生 ESM，无需 `npm install` 即可直接运行与测试）

---

## 核心能力与 12 个 MCP 工具

`index.mjs` 严格遵守 Magpie 插件规范，**只导出一个 async 插件函数**（`export const AgyTools`），全部辅助逻辑位于 `lib/`。

### 1. 统一可追溯调用信息（全执行工具覆盖）

所有执行结果（`run`、`continue`、`plan`、`review`、`session_open`、`session_send`、`job_start`、`job_poll`）统一返回：

- `requestedModel`：调用方请求的模型（省略时为 `null`）
- `resolvedModel` / `resolvedModelLabel`：通过官方零消耗 `agy -p /model --output-format json`（与 `stream-json` `init` 事件）解析出的**实际生效模型**
- `resolvedEffort`：实际生效的推理强度（`low` / `medium` / `high` / `xhigh` / `max`）
- `conversationId`：精确会话 ID
- `executionSeconds` / `wallDurationMs`（后台任务另含 `queueDurationMs`）：区分模型执行耗时、排队耗时与端到端总耗时
- `usage`：token 消耗统计（热会话拆分本轮增量 `usage` / `turnUsage` 与累计 `cumulativeUsage`）
- `label` / `correlationId`：全链路贯穿结果、任务状态、事件与日志摘要的关联追踪标识
- 同时 `effective.model` 与 `effective.effort` 自动回填实际值，不再出现 `effective.model = null` 盲区。

### 2. 标准化 6 节上下文交接（`plan` / `review`）

`plan` 与 `review` 固定按以下 6 项结构组织自包含上下文，确保 `agy` 不依赖外层 Agent（DSH / Claude Code / Codex）的对话历史也能独立完成复核：

1. **目标与背景**（`task` / `goal` + `background` / `context`）
2. **工作目录 `cwd`**（自动注入绝对路径与 `addDirs`）
3. **相关文件或 diff**（`files` + `diff`）
4. **已知结论**（`knownConclusions`）
5. **约束与验收标准**（`constraints` + `acceptanceCriteria`）
6. **希望重点检查的内容**（`focus`）

### 3. 统一结构化“第二意见”代码审查（`review`）

`review` 强制 `--mode plan --sandbox` 只读，并通过 `--json-schema` 强制每项 P0/P1/P2 发现包含完整 7 要素：

- `severity`（`P0` / `P1` / `P2`）
- `file` 与 `line`（文件及行号）
- `mechanism` 与 `triggerCondition`（问题机制与触发条件）
- `evidence` 与 `impact`（证据与影响）
- `confidence`（`high` / `medium` / `low` 置信度）
- `suggestion`（具体修复建议）
- `verification`（独立验证方式）

结果唯一完整输出在 `structuredOutput` 中（`response` 仅保留简短摘要，不再重复整份 JSON 或回传完整 `jsonSchema`，需要时可传 `includeSchema: true` / `includeRawResponse: true`），同时附带 `verificationRequired: true`、`secondOpinionNotice` 以及语义清晰的 `localVerification` 反幻觉核验报告（`status: "passed" | "partial" | "failed"`、`checksPerformed`、`countsVerified`、`pathsVerified`、`verificationScope`），确保调用方仅凭顶层状态即可判断验证程度，且必须核验后再修改代码。

### 4. 并行会话与任务隔离护栏

- 所有续接工具优先支持显式 `conversationId`（兼容别名 `conversation`）。
- 检测到存在并发运行任务、排队任务或活跃热会话时，自动拦截歧义的 `continueLast`（`--continue`）调用，避免并行场景下续接到非预期会话（确需放行可显式传 `allowAmbiguousContinue: true`）。
- `session_open` 与 `job_start` 支持 `label` / `correlationId` 标签追踪；热会话返回 `lifecycleHint` 提醒用完主动调用 `session_close`。

### 工具一览表

| 分类 | 工具名 | 底层官方 `agy` 命令 | 说明 |
| --- | --- | --- | --- |
| 单次/续接执行 | `run` | `agy -p --output-format json` | 支持 `--conversation`、`--continue`、`--model`、`--effort`、`--agent`、`--mode`、`--add-dir`、`--sandbox`、`--json-schema`、`--disable-slash-commands`、`--print-timeout` |
| 单次/续接执行 | `continue` | `agy -p --output-format json` | 优先通过显式 `conversationId` 续接；并行活动时阻止歧义 `--continue` |
| 只读规划与审查 | `plan` | `agy -p --mode plan --sandbox --output-format json --json-schema` | 强制只读与沙箱 + 6 节标准上下文交接，返回结构化施工方案 |
| 只读规划与审查 | `review` | `agy -p --mode plan --sandbox --output-format json --json-schema` | 强制只读与沙箱 + 6 节标准上下文交接，返回 7 要素 P0/P1/P2 第二意见审查 |
| 常驻热会话 | `session_open` | `agy --input-format stream-json --output-format stream-json` | 常驻多轮热会话（支持 `label`/`correlationId`/`initialPrompt` 与闲置自动释放） |
| 常驻热会话 | `session_send` | stdin NDJSON `{"event":"user",...}` | 向指定 `sessionId` 发送一轮 prompt 并返回统一调用元信息 |
| 常驻热会话 | `session_close` | 关闭 stdin 优雅退出 | 主动释放热会话子进程与定时器 |
| 后台异步长任务 | `job_start` | `agy -p --output-format stream-json` | 非阻塞启动长任务，返回显式 `jobId`、模型元信息与 NDJSON 日志路径 |
| 后台异步长任务 | `job_poll` | 实时解析 `init` / `step_update` / `result` | 增量事件（`sinceEvent`）、长轮询（`waitMs`）、实时步骤进度与最终结果 |
| 后台异步长任务 | `job_cancel` | 中止排队或终止运行中子进程 | 立即取消任务并释放并发槽位 |
| 发现与观测 | `discover` | `agy models` / `agy agents` / `agy conversations list` / `agy -p /usage --output-format json` | 只读查询可用模型、自定义 Agent、历史会话与账号额度 |
| 发现与观测 | `status` | `agy --version` + `agy -p /model` + 运行时快照 | 查看本机 `agy` 版本、默认生效模型/强度、安全策略、并发、会话与任务状态 |

---

## 安全基线（默认不变）

- 默认开启 `--sandbox`；`plan` / `review` 强制锁定 `--mode plan --sandbox`
- 默认禁用 `--dangerously-skip-permissions`；`plan` / `review` 无论配置如何绝对禁止
- 默认并发上限 `maxConcurrentRuns = 2`、最大活跃会话 `maxSessions = 3`、闲置释放 `sessionIdleTimeoutMs = 600000`
- 大 `prompt` / 大 `diff`（> 8KB 或以 `-` 开头）自动走 `stdin` 传输，大 `--json-schema` 自动落临时文件并清理，彻底规避 Windows 32KB 命令行长度上限
- 热会话拆分本轮增量 `usage`（`turnUsage`）与累计 `cumulativeUsage`，并前置拦截 `/model`、`/usage` 等斜杠命令防止误杀热会话
- 大输出自动截断并落盘 `logDir`（0600 权限），支持 7 天 / 500 文件惰性日志轮转
- Windows 强杀兜底调用 `taskkill /T /F` 清理子进程树，所有子进程均以参数数组 `spawn(..., { shell: false })` 执行，杜绝命令注入

---

## 快速开始

### 前置条件

1. Node.js `>= 20.0.0`
2. 已安装并登录官方 [Antigravity CLI (`agy`)](https://antigravity.google/docs/cli/reference)：
   ```bash
   agy --version
   agy models
   ```

### 方式一：安装为 Magpie Tools 插件

```bash
# 从 GitHub 安装
magpie plugin add github:yyscream/magpie-tools-agy

# 查看已加载的 12 个工具
magpie plugin

# 可选配置默认参数
magpie plugin options magpie-tools-agy '{"defaultSandbox":true,"maxConcurrentRuns":2}'
```

### 方式二：作为独立 MCP stdio Server 接入

```json
{
  "mcpServers": {
    "agy-brain": {
      "command": "node",
      "args": [
        "/path/to/magpie-tools-agy/bin/mcp-stdio.mjs",
        "--prefix",
        "agy_"
      ]
    }
  }
}
```

### 自动呼叫大脑规则模板

直接复制 [`rules/auto-brain-routing.md`](rules/auto-brain-routing.md) 到你的 `CLAUDE.md`、`AGENTS.md`、`.cursor/rules/`、DSH 指令或 Magpie Library Rules 中。

---

## 运行测试

```bash
npm test
```

全部测试基于 Node.js 内置 `node:test` 与高保真 `test/mock-agy.mjs`，零外部依赖，不消耗真实额度。

## License

[MIT](LICENSE)
