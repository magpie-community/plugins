# magpie-minimax-code

在 **Magpie** 窗口内完整管理 **MiniMax Code（`mcode` / `@minimax-ai/code`）** 配置的插件。

Magpie 内置的 `minimax-code` Agent 接入目前只暴露了单个 `model` 字段（`magpie minimax-code --help` 仅含 `fields: model`）。本插件基于 MiniMax Code 官方文档与 `@minimax-ai/code` v0.9.x 运行时配置解析器，在 Magpie 侧边栏提供一个原生风格的完整配置页面，同时提供 MCP / CLI 工具，**保留 `~/.minimax/config.yaml` 中的原有注释与其他供应商配置**，每次写入前自动备份并支持一键回滚。

## 安装

### 从 GitHub 安装（推荐）

```bash
magpie plugin add github:Xiaobai123977/magpie-minimax-code
```

也可以在浏览器打开直达链接唤起 Magpie 插件详情页：
`https://usemagpie.ai/p/github/Xiaobai123977/magpie-minimax-code`

或在 Magpie 窗口内前往 **插件 → 发现 → 非官方插件 · GitHub** 搜索 `magpie-minimax-code` 安装。

### 本地开发路径安装

```bash
magpie plugin add ./magpie-minimax-code
```

安装完成后：
- Magpie 侧边栏插件区会出现 **MiniMax Code 配置** 页面（同时支持桌面端与 `magpie web` 远程代理）。
- 在 Magpie「Agent」页右键点击 **MiniMax Code**，菜单中会新增 **MiniMax Code 高级配置** 快捷入口。
- 同时注册 3 个工具，可通过命令行直接调用：
  - `magpie tool minimax-code_get_config`
  - `magpie tool minimax-code_set_config --fields '{"permissionMode":"auto","offline":true}'`
  - `magpie tool minimax-code_list_options`

## 插件选项

可在 Magpie「插件 → 已安装 → 选项」或通过命令配置：

```bash
magpie plugin options magpie-minimax-code '{"port": 3488, "dataDir": ""}'
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `3488` | 本地回环配置服务端口（仅监听 `127.0.0.1`；与其他插件端口冲突时 Magpie 会自动分配空闲端口） |
| `dataDir` | `""` | 自定义 MiniMax Code 数据目录；留空时按 `$MINIMAX_DATA_DIR` → `$MAVIS_DATA_DIR` → `~/.minimax` 自动检测 |

## 支持调节的 MiniMax Code 配置项

全部配置项按 9 个模块组织，对应 `~/.minimax/config.yaml` 与 `~/.minimax/permission.json`：

1. **模型与网关（Models & Gateway）**
   - `defaultModel`（聚合 Magpie 渠道、MiniMax 官方、其他自定义 Provider）
   - `defaultModelThinking.effort`（结合当前所选模型的 `thinking.effortOptions` 动态高亮可用档位）
   - `defaultModelContextWindow`（含 `128K` / `200K` / `272K` / `400K` / `512K` / `1M` 快捷预设）
   - `defaultModelVariant`、`defaultLightModel`、`minimaxModelSource`（`token_plan` / `minimax_api_key`）
   - `custom_provider.magpie.api`（`anthropic-messages` / `openai-completions` / `openai-responses`，Magpie Sync 会保留该设置）
   - `custom_provider.magpie.enabled`、`custom_provider.magpie.options.headers.User-Agent`
   - **单模型微调表**：为 `custom_provider.magpie.models.<id>` 逐个调整 `enabled`、`thinking.defaultEffort`、`compat.allowEmptySignature`、`capabilities.support_image`、`limit.context`、`limit.output`
2. **权限与沙箱（Permissions & Sandbox）**
   - `permissionMode`（`default` / `auto` / `bypassPermissions` / `off`）
   - `permission.policyOwner`、`userConfirmationEnabled`、`nativeDelete`、`classifierTimeoutMs`
   - `skipWindowsHardSafetyChecks`、`skipParentDeathGuard`
   - `sandbox.enabled`、`sandbox.filesystem.policy.mode`（`full_access` / `delete_guard` / `workspace_write` / `read_only`）、`denyRead`、`denyWrite`、`localAccess`
   - **`permission.json` 规则编辑器**：直接编辑 `allow` / `deny` / `ask` 工具规则
3. **记忆系统（Memory）**
   - `memory.enabled`、`memory.proactive`、`memory.v2_enabled`
   - `memory.v2.writeEnabled`、`recallEnabled`、`detailedLoggingEnabled`
   - `memory.v2.captureModel` / `captureReasoningEffort`、`consolidationModel` / `consolidationReasoningEffort`
   - `memory.v2.retentionDays`、`maxSummaryInjectionTokens`、`minModelQuotaRemainingPercent`
   - `memory.dailyDigest.enabled`
4. **顾问与压缩（Advisor & Compaction）**
   - `defaultAdvisor.enabled` / `model` / `thinking.effort` / `contextWindow`
   - `advisor.mode`（`tool` / `proactive`）、`reviewSchedule`（`steps` / `time`）、`reviewEverySteps`、`reviewIntervalMs`、`timeoutMs`
   - `compaction.modelMode`（`off` / `cache_expired` / `always`）、`model`、`modelThinking.effort`、`requestShape`（`shared_prefix` / `isolated`）、`defaultCacheTtlSeconds`
   - `contextManagement.compactionTriggerAt`、`cuMaxScreenshotsInContext`
   - `toolResultCompaction.maxInlineKiB`、`mcpDetailsMaxInlineKiB`
5. **TUI 与交互（TUI & UX）**
   - `tui.statusLine`（官方全部 16 个状态栏组件多选，含 `context-meter`、`cache-read-ratio`、`token-quota` 等）
   - `tui.showTips`、`programStatus`、`notifications.when` / `method`
   - `tui.customStatusLine.*`（可接入 `magpie statusline`）
   - `askUser.enabled` / `defaultPolicy` / `planPolicy` / `goalPolicy`
   - `sessionTitle.enabled` / `model` / `effort`
   - `review.mode` / `turnDiffCard`、`promptSuggestion`、`nextStepBox`、`miniAppSuggestion`、`genUi`
6. **Agent 与工作流（Agents & Workflow）**
   - `subagent.maxConcurrentPerSession`、`quotaAutoResume.enabled`、`runawayGuard.enabled`
   - `sessionRotate.enabled` / `activeSessionLookbackHours`
   - `worktreeRefreshBeforeCreate`、`worktreeAutoCleanupEnabled`、`worktreeKeepCount`
   - `agents.default.persona.enabled`、`features.delegation`、`features.webSearch`
   - `skills.external.*`、`skills.freezeCatalog`、`skillEvolve.*`
   - `bunny.*`、`browser.*`、`mcpToolSearch.*`
7. **隐私与日志（Privacy & Logs）**
   - `offline`（离线安静模式）、`telemetry.enabled`、`dataContribution.enabled`
   - `logLevel`、`sseErrorPush.*`、`notifications.branchFinish`、`asr.enabled`、`storageRetention.*`
8. **Beta 开关（Beta Flags）**
   - 覆盖 `autoMemory`、`advisor`、`compactionModel`、`ptc`、`ptcScripts`、`ptcStore`、`skillEvolve`、`browserBridge`、`desktopPlanMode`、`threadGoal`、`mcodeTools`、`codexOAuth` 等官方实验开关（支持三态：默认 / 开启 / 关闭）
9. **原始 YAML 与自动备份（YAML & Backups）**
   - 密钥脱敏只读预览 / 解锁直接编辑原始 `config.yaml`
   - 每次写入前自动备份至 `~/.minimax/.magpie-minimax-backups/`（最多保留 20 份），支持一键恢复

## 安全说明

- 本地服务仅绑定 `127.0.0.1`，不对外网暴露；在 `magpie web` 场景下由 Magpie 自带的 `_magpie/service/` 鉴权代理转发。
- 修改 `config.yaml` 使用 `yaml` AST 原地编辑 + 写入前二次语法校验 + 临时文件原子替换，保留用户注释与 Magpie 网关标记。
- MiniMax Code 在启动时读取 `config.yaml`，保存修改后请重启正在运行的 `mcode` 会话或桌面应用。

## 开发与测试

```bash
npm install
npm test
npm run dev   # 独立启动本地预览 http://127.0.0.1:3488/
```
