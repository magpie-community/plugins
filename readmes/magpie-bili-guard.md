# magpie-bili-guard

Magpie 的 **bili 统一治理插件**。它把原先分散的端口看门狗与 Claude Code 子代理隔离 shim 收敛到同一个插件、同一个本地端口和同一套运维入口中，并为后续 bili 兼容性问题提供标准补丁扩展点。

当前版本：**0.2.0**。

## 能力

1. **bili 进程看门狗**：探测 bili lane 端口；连续明确 `ECONNREFUSED` 后以 detached 方式拉起 bili。
2. **Claude Code 子代理会话隔离**：主对话保持原会话；每个子代理派生稳定且互不相同的 `${parent}|sub:<hash>` 会话键，避免并行子代理污染主对话 ACP ref/fold 状态。
3. **MCP 工具归属路由**：持久化 `tool_use.id -> sessionKey` 与唯一 witness；子代理调用 `compress` / `acp_status` 时精确路由到自己的会话，不落回主会话。
4. **统一生命周期**：Magpie 插件宿主内运行是主模式；Magpie 未运行时可由同一代码以 standalone 恢复模式启动。两者通过健康端点互斥，不会重复监听。
5. **统一观测与回滚**：`status`、`doctor`、`ensure`、`stop`、`revert` 均来自本插件。

不修改 bili 安装包源码，不改变 `codeFingerprint`，不切换模型，不改写 `DISABLE_AUTO_COMPACT` 或 `CLAUDE_CODE_SUBAGENT_MODEL`。

## 拓扑

```text
Claude Code / MCP
      |
      v
127.0.0.1:18790  magpie-bili-guard
      |           ├─ watchdog（带外）
      |           ├─ HTTP transport（带内）
      |           └─ patch registry
      v
127.0.0.1:18789  billion-context (bili)
      |
      v
原上游 /bili/<upstream>
```

## 运行模式

- **plugin**：Magpie Bun 插件宿主加载 `index.mjs` 后启动。全局单例保证热重载/重复加载不重复开端口、不重复定时器；活动 SSE 连接和内存映射保留。
- **standalone**：`cli.mjs start` 或 SessionStart 的 `ensure` 在端口无健康实例时启动。用于 Magpie 未运行或插件宿主退出后的恢复。
- **external adoption**：插件加载时若发现同一服务已在 standalone 模式健康运行，则直接采用，不再创建第二个监听器。

`ensure` 只识别本插件健康端点；若端口被其他服务占用，会明确失败并拒绝替换，不会误杀外来进程。

## 安装与 Claude 接入

Magpie 插件：

```powershell
magpie plugin add magpie-bili-guard
# 本机开发目录也可直接加载：
magpie plugin add D:\agent_workspace\magpie-toder\magpie-bili-guard
```

Claude Code 的 SessionStart 钩子：

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node <插件目录>/session-start-hook.mjs --magpie-bili-guard"
          }
        ]
      }
    ]
  }
}
```

该钩子会：

1. 原样执行 bili 官方 `claude-native-bootstrap.js`；
2. 确保本插件运行时健康；
3. 仅在健康成功后，把 `ANTHROPIC_BASE_URL` 与 `mcpServers.bili.env.BILI_MCP_PROXY` 钉到 guard 端口；
4. 清理重复的 bili 原生钩子和旧 `bili-subagent-shim` 钩子，保留其他无关钩子。

若 ensure 失败，保留 bili 官方写回的直连兜底，不会把 Claude 指向一个不健康的 guard 端口。

## 常用命令

```powershell
node <插件目录>/cli.mjs ensure
node <插件目录>/cli.mjs status
node <插件目录>/cli.mjs doctor
node <插件目录>/cli.mjs stop
node <插件目录>/revert.mjs
```

HTTP 观测：

- `GET /__bili-guard/health`：本地运行时健康与身份。
- `GET /__bili-guard/status`：完整状态、补丁计数、工具映射规模、看门狗状态。
- `GET /__shim/status`：旧 shim 状态路径兼容别名。
- `GET /__bili/health`：透传上游 bili 健康检查。

状态目录默认：`~/.cache/magpie/bili-guard/`

- `status.json`：看门狗与运行时摘要。
- `guard.log`：运行日志，超过 5 MB 轮转为 `.1`。
- `tool-map.journal.jsonl`：工具归属持久化日志，启动时重建并压实。
- `tool-map.snapshot.jsonl`：关闭时快照。

首次使用默认状态目录时，会非破坏性复制旧 `~/.local/state/bili-subagent-shim/tool-map.journal.jsonl`。

## 配置

插件 options 或 `BILI_GUARD_CONFIG` JSON 文件：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `port` | `18790` | guard 监听端口 |
| `targetPort` | zone 的 claude lane，回退 `18789` | 上游 bili 端口 |
| `ports` | `[targetPort]` | 看门狗监控端口数组 |
| `intervalMs` | `10000` | 看门狗探测间隔 |
| `graceFails` | `2` | 连续 ECONNREFUSED 次数阈值 |
| `cooldownMs` | `60000` | 同端口拉起冷却 |
| `healTimeoutMs` | `20000` | 拉起后等待监听超时 |
| `watchdogEnabled` | `true` | 是否启用进程看门狗 |
| `patches.claudeSubagentIsolation` | `true` | 是否启用子代理隔离补丁 |
| `stateDir` | `~/.cache/magpie/bili-guard` | 状态目录 |
| `maxBodyBytes` | `96 MiB` | 请求体缓冲上限 |
| `maxToolEntries` | `200000` | 工具 ID 映射上限 |
| `witnessTtlMs` | `7200000` | witness 有效期 |

监听端口、host、stateDir 变更需要重启运行时；其他看门狗参数可随插件重载更新。

## 后续 bili 问题如何追加

新增补丁只放入 `patches/` 并在 `patches/index.mjs` 注册，复用现有 HTTP transport、日志、状态、生命周期和测试框架。不要为每个问题新增独立代理进程或端口。

详见：

- [架构说明](docs/architecture.md)
- [补丁开发规范](docs/patch-development.md)

## 测试

```powershell
npm test
# 若 PATH 中有 bun：
npm run test:bun
```

本机 Magpie 自带 Bun 也可显式执行：

```powershell
& "$HOME/.cache/magpie/bun/1.5.0/magpie-bun.exe" test/integration.mjs
```

测试覆盖：主对话透传、并行子代理隔离、跨轮次稳定、SSE 分片、JSON 响应、MCP 精确路由、journal 重启恢复、客户端取消、插件热重载、活动流保留、端口互斥、看门狗拉起、SessionStart 收敛与回滚。

## 回滚

```powershell
node <插件目录>/revert.mjs
```

恢复 Claude 聊天与 MCP 直连 bili，移除 guard/旧 shim SessionStart 钩子，恢复 bili 原生 bootstrap 钩子，并且只停止能确认属于本插件的运行时。已运行 Claude 会话需重启后读取新配置。

## 边界

- TCP 探测只处理明确停止监听；超时或假死不自动杀 bili，避免误伤长请求。
- 关键会话/工具路由补丁异常时显式失败，不静默退回主会话。
- Magpie 插件宿主整体退出会带走 plugin 模式监听器；下次 Claude SessionStart 的 `ensure` 会以 standalone 模式恢复。
- 本插件不修复已经变成 DEAD 的历史 ref；旧会话仍需避免重试 DEAD 范围或新开会话。

## License

MIT
