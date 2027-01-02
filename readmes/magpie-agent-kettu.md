# magpie-agent-kettu

**简体中文** | [English](./README.en.md)

将 **Kettu** 接入 Magpie 的非官方插件：提供智能体页纯代理开关、Claude Code / Codex 实时路由与用量统一归属，以及 Kettu 独立 Antigravity 实例的内置秒级实时用量上报。

## 1. 核心特性

- **无默认模型纯代理**：在 Magpie「智能体」页提供无默认 LLM 下拉框的 `Kettu` 开关，Kettu 保持自主选模，并与终端原生 `Claude Code` / `Codex` 共存零冲突。
- **独立配置目录 + 共享资产软链**：为 Kettu 准备隔离的 `~/.kettu/claude-config` 与 `~/.kettu/codex-home`，自动软链共享 rules、skills、plugins、hooks 等资产，并将请求经 `/agent/kettu` 统一归入 `Kettu` 实时路由与用量分类。
- **内置秒级实时用量上报**：随 Magpie 自动启停，零额外配置；直接只读监听 `~/.kettu/agents/antigravity~*/.gemini/*/conversations/*.db`，自动补齐规范模型名、`effort`、首字耗时与生成速度，并支持动态学习新模型与推理强度。

## 2. 快速安装

### 步骤 1：安装并启用插件

在 Magpie「插件 › 发现」中搜索安装 **Kettu Bridge**（`magpie-agent-kettu`），或直接执行：

```bash
# macOS（推荐 npm，支持国内镜像加速）
/Applications/magpie.app/Contents/MacOS/magpie plugin add magpie-agent-kettu

# 或从 GitHub 安装
/Applications/magpie.app/Contents/MacOS/magpie plugin add github:Czh0618/magpie-agent-kettu

# Windows PowerShell / 已将 magpie 加入 PATH 时
magpie plugin add magpie-agent-kettu
```

> [!TIP]
> **仅使用 Kettu 独立 Antigravity（如 `antigravity~team`）用量统计的用户，完成步骤 1 即可直接生效**（随 Magpie 自动实时上报）；如需同时将 Kettu 内的 Claude Code 与 Codex 纳入 `Kettu` 路由与用量分类，请继续步骤 2–3。

### 步骤 2：初始化 Kettu 独立配置目录（用于 Claude Code / Codex 共存）

直接运行随插件安装的同步脚本。同步 Codex 配置需要 Python 3.11+，较早版本可先安装 `tomli`。显式指定网关时，请为预演和正式命令追加相同参数，例如 `--gateway-url http://127.0.0.1:4567`。

```bash
# macOS
python3 ~/.config/magpie/plugins/node_modules/magpie-agent-kettu/sync-kettu-homes.py --dry-run
python3 ~/.config/magpie/plugins/node_modules/magpie-agent-kettu/sync-kettu-homes.py
```

```powershell
# Windows (PowerShell)
python "$env:USERPROFILE\.config\magpie\plugins\node_modules\magpie-agent-kettu\sync-kettu-homes.py" --dry-run
python "$env:USERPROFILE\.config\magpie\plugins\node_modules\magpie-agent-kettu\sync-kettu-homes.py"
```

脚本会生成 `~/.kettu/claude-config/settings.json` 与 `~/.kettu/codex-home/config.toml`，共享 rules、skills、plugins 和 hooks 等资产。重复运行时优先保留 Kettu 已有字段，补入源配置缺失项。重建 TOML 表时会重新排版并移除注释。Claude 优先保留已有 Kettu 网关，源鉴权仅在网关同源时继承。Codex 仅为匹配指定网关的顶层 `openai_base_url` 和 Magpie provider 添加 `/agent/kettu` 前缀。Windows 无法创建软链时，目录回退到 NTFS Junction，文件回退到硬链或带状态跟踪的复制。

Claude 优先使用已配置的 Kettu 网关。目标地址为空且省略 `--gateway-url` 时，脚本可从本机 `/agent/claude`、`/agent/claude-code`、`/agent/claude_code` 或 `/agent/kettu` 地址继承端口。Codex 自定义端口需显式指定。

升级时，脚本会识别仍与源文件相连的硬链。Windows 上内容和修改时间均与源文件一致的旧副本也会纳入后续同步。其余来源不明的文件会保留并报告冲突。

自 v0.2.6 起，脚本不再把主目录的 `~/.claude.json` 复制到 `~/.kettu/claude-config`。该文件带有目录信任确认状态（`hasTrustDialogAccepted`）与工具免确认白名单（`allowedTools`），不跨环境复制可避免 Kettu 实例静默继承这些免确认状态，同时消除 Magpie 插件检查中「关掉确认或改动 Agent 设置」的提醒。对已有部署，目标目录下已存在的该状态文件会原样保留（不覆盖、不删除）；全新环境首次在该配置目录启动 Claude Code 时会自动创建它，届时由你亲自确认一次初始化/目录信任提示即可。`settings.json` 的合并与网关隔离逻辑不受影响。

### 步骤 3：在 Kettu 中添加自定义智能体并开启开关

1. 打开 Kettu「设置 › 智能体 › `+ 添加智能体`」，新建两个自定义实例（默认行目录为只读）：
   - 自定义 **Claude Code** → `~/.kettu/claude-config`
   - 自定义 **Codex** → `~/.kettu/codex-home`
2. 在 Magpie「智能体」页同时开启内置 `Claude Code` 与 `Kettu`（两者管理独立文件，可双绿灯共存）。

## 3. 验收要点

1. 「智能体」页显示带狐狸图标的 `Kettu` 行，且**没有**默认 LLM 模型下拉框。
2. 在 Kettu 中发送消息后，Magpie 实时路由图左侧显示 `Kettu`（终端直跑 `claude` / `codex` 仍保留原分类）。
3. 「用量」页 `Kettu` 分类下同时汇总 Claude Code / Codex 与 `antigravity~*` 实时明细、首字耗时与生成速度（tok/s）。

## 4. 工作原理与安全边界

- **路由接管**：`agent.js`（插件 `id` 为 `"kettu-app"`，避开 Magpie 内置预留 ID `"kettu"`）仅维护 `~/.kettu/claude-config/settings.json` 中的 `/agent/kettu` 网关地址与鉴权键，不锁死默认模型。
- **实时用量上报**：`index.mjs` 与 `usage-reporter.mjs` 运行在 Magpie 内置 Bun 宿主中（零第三方依赖，仅使用 `bun:sqlite` 与 Node 标准库），严格以只读方式读取 `conversations/*.db`（含已关闭 WAL 数据库 `immutable=1` 回退），仅向本机 loopback Magpie 网关（`POST /v1/magpie/usage/requests`）上报，并通过确定性 `rid` 与 `~/.kettu/magpie-agy-usage-state.json`（`0o600`）实现幂等防重。
- **数据安全**：全程不修改 `~/.claude/*`、`~/.codex/*` 与 Kettu 应用自身文件，不打印或上传任何密钥。
- **平台支持**：macOS 已端到端实测通过；Windows 路径与回退逻辑已适配（待 Windows 实机验证）。

## 5. 卸载与回滚

1. 在 Kettu「设置 › 智能体」中停用或移除指向 `~/.kettu/claude-config` 与 `~/.kettu/codex-home` 的自定义实例。
2. 在 Magpie 中断开 `Kettu` 并移除插件：

   ```bash
   # macOS
   /Applications/magpie.app/Contents/MacOS/magpie plugin rm magpie-agent-kettu

   # Windows PowerShell / 已将 magpie 加入 PATH 时
   magpie plugin rm magpie-agent-kettu
   ```

3. 如需清理隔离目录，确认无需保留会话记录后手动移除 `~/.kettu/claude-config`、`~/.kettu/codex-home` 及 `~/.kettu/magpie-agy-usage-state.json`（原 `~/.claude/*` 与 `~/.codex/*` 全程未改动）。
