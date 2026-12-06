# magpie-tools-agy

[![CI](https://github.com/yyscream/magpie-tools-agy/actions/workflows/ci.yml/badge.svg)](https://github.com/yyscream/magpie-tools-agy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](package.json)

给 Magpie 和支持 MCP 的编程助手用的本地 `agy`（Antigravity CLI）插件，无外部 npm 依赖，纯 Node.js (>= 20) ESM。

它只通过子进程调用用户本机官方 `agy` CLI（`agy -p` / `stream-json` / 只读子命令），不提供模型反代，也不碰 OAuth 凭据文件或 Keyring；账号登录由用户自行在本地 `agy` 完成。

---

## 安装与接入

### 1. 前置条件

- Node.js `>= 20.0.0`
- 本机已安装并登录官方 `agy` CLI（先运行 `agy --version`、`agy models` 确认可用）

### 2. Magpie 插件

```bash
# 安装
magpie plugin add github:yyscream/magpie-tools-agy

# 更新（客户端长连接如果仍缓存旧 Schema，重连 MCP 或新开会话即可刷新）
magpie plugin update

# 查看已注册工具（12 个基础工具 + 5 个可选 orch_* 编排工具）
magpie plugin list --json

# 可选：写入默认选项
magpie plugin options magpie-tools-agy '{"defaultSandbox":true,"maxConcurrentRuns":2}'
```

### 3. 独立 MCP stdio Server

支持 NDJSON 和 `Content-Length` 两种 MCP stdio 帧格式：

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

---

## 提供哪些工具

`index.mjs` 只导出单个 async 插件函数 `AgyTools`，具体实现拆在 `lib/` 下。

| 分类 | 工具 | 底层官方命令 | 用途与说明 |
|---|---|---|---|
| 单次/续接 | `run`, `continue` | `agy -p --output-format json` | 单次执行或按 `conversationId` 续接；存在并发活动时阻止歧义 `--continue`（可显式放行） |
| 只读规划/审查 | `plan`, `review` | `agy -p --mode plan --sandbox --json-schema` | 强制 `--mode plan --sandbox` 禁用改文件与跳过权限；按固定 6 段格式（目标、cwd、diff/文件、已知结论、约束、检查重点）交接上下文 |
| 热会话 | `session_open`, `session_send`, `session_close` | `agy --input-format stream-json --output-format stream-json` | 多轮复用同一进程，省去冷启动；前置拦截 `/model`、`/usage` 等会杀掉流式会话的斜杠命令；返回本轮增量 `turnUsage` 与累计 `cumulativeUsage` |
| 后台任务 | `job_start`, `job_poll`, `job_cancel` | `agy -p --output-format stream-json` | 非阻塞长任务，适合耗时较长的 `plan` / `review`；支持 `waitMs` 长轮询、增量 `sinceEvent` 和本地 NDJSON 日志 |
| 观测 | `discover`, `status` | `agy models` / `agents` / `conversations list` / `/usage` / `--version` / `/model` | 查可用模型、自定义 agent、历史会话、额度及当前插件版本、工具数、并发/会话统计、`recentRuns`（支持按 `runId` / `correlationId` 反查） |
| 主控编排（可选） | `orch_start`, `orch_report`, `orch_status`, `orch_control`, `orch_events` | 独立只读 `stream-json` + `--json-schema` | 仅在显式调用 `orch_start` 时激活（设 `allowOrchestration: false` 可关闭）；由 `--mode plan --sandbox` 的 `agy` 拆阶段给指令，本地执行并回传证据 |

---

## 日常使用注意点

- **长任务优先走 `job_start`**：外层 MCP 工具调用通常有 ~55s 超时，同步 `plan`/`review` 默认 `syncBudgetMs = 45000`；复杂库或高 effort 任务直接用 `job_start` + `job_poll(waitMs)` 更稳。
- **失败分类明确**：遇到无头权限拒绝时返回 `COMMAND_PERMISSION_AUTO_DENIED` 或 `TOOL_PERMISSION_AUTO_DENIED`（`retryable: false`，不无效重试；`plan` 可显式传 `allowDegradedOnPermissionDenied: true` 获取纯推理降级结果）；另有 `STRUCTURED_OUTPUT_MISSING`、`STRUCTURED_OUTPUT_INVALID`、`PRINT_TIMEOUT`、`SYNC_BUDGET_EXCEEDED`、`CLI_EXECUTION_ERROR`。
- **`review` 结果本地核验**：返回 P0/P1/P2 结构化发现的同时附带 `localVerification`（严格限制在 `cwd` 与 `addDirs` 内），把 finding 路径/行号核验与输入 diff 路径核验分开统计，不把空列表误标为全通过。
- **主控编排与超长思考处理**：
  - `orch_start` / `orch_report` / `orch_control` 默认有 `syncWaitMs = 42000` 同步等待窗口：超过 42 秒模型仍在思考时，**不杀子进程**，直接返回 `state = "advancing"`，随后通过 `orch_status({ orchestrationId, waitMs: 30000 })` 取回落盘后的新指令或终态，避开外层 ~55s 超时掐断。
  - 若触发预算/无进展暂停，`orch_control(action="resume")` 支持按需传入 `extraPhases`、`extraTaskRetries`、`extraExecutorSteps`、`extraTokens`、`extraDurationMs`、`resetNoProgress`（未解除对应限制会抛出 `ORCHESTRATION_BUDGET_STILL_EXHAUSTED` 且不开空会话）。
  - `orch_report` 对同 `(orchestrationId, taskId, revision)` 与 `independentReview` 做规范化 SHA-256 幂等判重：相同负载直接返回最新实时状态（`idempotentReplay: true`，并在 `originalOutcome` 保留历史快照），同键异载抛出 `ORCHESTRATION_IDEMPOTENCY_CONFLICT`。
- **传输与安全默认**：默认启用 `--sandbox`、禁用 `--dangerously-skip-permissions`；超过 8KB 或 `-` 开头的 prompt 走 stdin，大 `--json-schema` 落临时 `.json` 文件后自动清理，Windows 强杀时用 `taskkill /T /F` 清理进程树，全部 `spawn` 均 `shell: false`。

---

## 可选规则模板

仓库内附带两份规则文档，可直接复制到自己的 `CLAUDE.md`、`AGENTS.md` 或客户端规则目录按需使用：

- [auto-brain-routing.md](rules/auto-brain-routing.md)（日常什么时候自动调 `plan` / `review`）
- [orchestration-protocol.md](rules/orchestration-protocol.md)（主控编排状态机与操作约定）

---

## 本地测试与验证

所有测试基于 Node.js 内置 `node:test` 与高保真夹具 [mock-agy.mjs](test/mock-agy.mjs)，不联网、不消耗模型额度：

```bash
# 全量单元测试
npm test

# 失败分类矩阵一键复现
npm run verify:failures

# 主控故障注入与状态机矩阵一键验收
npm run verify:orchestration
```

## License

[MIT](LICENSE)
