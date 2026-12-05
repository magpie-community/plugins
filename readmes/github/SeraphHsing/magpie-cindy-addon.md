# Magpie Cindy Addon (`magpie-cindy-addon`)

将本机 **Cindy** 遗漏的用量自动、幂等补录到 **Magpie** 原生台账（`POST /v1/magpie/usage/requests`），彻底消除双端同步场景下的统计缺口。

## 核心机制

1. **Layer 1（自动精确补录，默认每 5 分钟增量运行）**
   - 扫描 Magpie 原生遗漏的 Cindy 隔离 Codex 目录（`<Cindy>/codex-home/` 与 `<Cindy>/codex-accounts/` 下的 `sessions/` 与 `archived_sessions/`，自动跳过 `session_index.jsonl`）。
   - 只读读取 `cindy-*.db` 中的 `auxiliary_usage_receipts`（`auto-review`、`prompt-prediction`、`web-search`、`title` 等）与非网关 `subagent_runs`。
   - 严格过滤 `magpie*` / `preset:magpie` 网关流量，结合 `session_meta` 与 Cindy SQLite `sessions.provider_id` 防重。
   - 使用包含本机 `usage-computer.json` ID 的确定性 `rid`（`cindy:<machineId>:<source>:<id>`），保证重试幂等、双端 WebDAV 合并互不覆盖。

2. **Layer 2（按日差额兜底，纯手动 Dry-Run 核对后写入）**
   - 在插件控制台点击 **Dry-Run 对比差额** 时，读取本机 `GET /v1/magpie/usage/requests?period=all&computer=this`（排除对端 WebDAV 数据干扰）与 Cindy `daily_model_usage` 按本地日期聚合比对。
   - 仅当 Cindy 总量显著大于 Magpie 本机累计（默认阈值 `> 1000` tokens）时展示待补正项，勾选并确认后写入 `provider: "cindy-reconcile"` 记录。

## 安装与双端部署（Windows + NAS）

### Windows / NAS 通用安装（GitHub）
在 `%USERPROFILE%\.config\magpie\plugins.json`（或 NAS 的 `plugins.json`）的 `plugins` 数组中添加：

```json
{
  "spec": "github:SeraphHsing/magpie-cindy-addon"
}
```

### 本地目录开发模式
在 `plugins.json` 中指向本地路径：

```json
{
  "spec": "file:/path/to/magpie-cindy-addon"
}
```

或直接在插件目录运行测试：

```bash
bun test
```

两台机器各自只向本机回环 `MAGPIE_ADDR` 上报，跨机合并完全依赖现有的 Magpie WebDAV 同步。
