# magpie-kettu-day-card（全量每日用量卡）

基于 Magpie 官方社区插件 [`@magpie-community/page-day-card`](https://github.com/magpie-community/plugins/tree/main/packages/day-card)（MIT）改造，**完整保留官方小票渲染、背景库、字体、缩放、复制图片与保存 PNG 能力**，并升级为**严格只读的全量用量聚合器**。

## 统计范围（自动去重，默认 `全部用量`）
1. **Magpie 网关日志**（含实时与压缩归档）：
   - `~/.config/magpie/usage.jsonl`
   - `~/.config/magpie/usage-archive/usage-*.jsonl.gz`
   - 覆盖 `magpie` / `memory` / `ChatGPT` / `armor` / `Python` / `Bun` 等全部经由网关的调用及错误数。
2. **Kettu 多账号隔离目录**（直扫 `~/.kettu/agents/*`，无需等待 `yetone/magpie#10765` 合并）：
   - `antigravity~<slug>/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`
   - `codex~<slug>/{sessions,archived_sessions}/.../rollout-*.jsonl`
   - `claude-code~<slug>` / `claude~<slug>` `/projects/<proj>/*.jsonl`
3. **本机默认 CLI 目录**：`~/.gemini/antigravity-cli`、`~/.codex`、`~/.claude`（自动按真实路径对软链去重）。
4. **Kettu `usage.db` 补充源**（严格 `readonly: true`）：自动补齐没有标准 CLI 日志目录的 Agent（如 `omp`、`deepseek`、`zcode`）。

> 去重策略：经网关发出的 Codex / Claude Code / Antigravity 调用按 `(agent, input + cache_read, output)` 与 CLI 日志精确抵消，避免双计；同时可在页面顶栏切换为「仅 Kettu 隔离目录」「隔离目录 + 默认 CLI 目录」或「仅 Kettu `usage.db`」。

## 特性
- **完整复用官方小票 UI**：日 / 周 / 月 / 全部切换、20 种背景与自定义图片、`Day Mono` 字体、双击/滚轮缩放、复制图片、保存 PNG。
- **多账号开关**：勾选合并（如 `ANTIGRAVITY` / `CODEX`），取消勾选则按 `ANTIGRAVITY (ADMIN)`、`CODEX (PLUS-9)` 等独立拆分。
- **变体模型价格匹配与未收录说明**：
  - 内置 `Kettu dev` 最新 `prices.json`（`2026-12-19`，共 1,943 个模型）；
  - 自动剥离变体与路由前后缀（`auto-`、`codex-`、`sn-`、`-medium/-high/-tiered-high`、`maas-api-*` 等）；
  - **`gemini-4-helium` 价格映射说明**：`prices.json` 中已收录同价的 `gemini-helium` 与 `gemini-4-helium-eap`（均为输入 `$1.50 / 1M`、输出 `$7.50 / 1M`、缓存读 `$0.075 / 1M`，与 Magpie `models.json` 中 `google/gemini-helium` 一致），插件已将 `gemini-4-helium` 显式映射至该官方单价，不再误记为「无价格」；
  - 仍未在价格表收录的私有/中转/免费模型（如 `gpt-6.3-reverse`、`hy4flash-free`、`sn-sensenova-*`）会如实计入「无价格」计数，不虚构单价。
- **严格只读与隐私保护**：绝不修改 Kettu 的 `app.asar` 或数据库，不读取对话正文、API Key 或账号凭据。

## 安装方式

### 方式 1：Magpie 图形界面（推荐）
1. 打开 **Magpie → 设置 → 插件 → 发现 → 非官方（GitHub）**，搜索 `magpie-kettu-day-card` 或「全量每日用量卡」直接点击安装（仓库已配置 `magpie-plugin` topic，等待 GitHub 搜索索引刷新后即出现）；
2. 或直接在 **插件 → 已安装** 点击「从 GitHub / 本地路径添加」，填入：
   - `github:dashitongzhi/magpie-kettu-day-card`

### 方式 2：命令行安装

```sh
# 从 GitHub 安装（任何设备通用）
magpie plugin add github:dashitongzhi/magpie-kettu-day-card

# macOS 未把 magpie 加入 PATH 时，直接调用 App 内置 CLI：
/Applications/magpie.app/Contents/MacOS/magpie plugin add github:dashitongzhi/magpie-kettu-day-card

# 若已在本地拉取了源码目录，也可直接添加本地路径：
/Applications/magpie.app/Contents/MacOS/magpie plugin add /path/to/magpie-kettu-day-card
```

### 卸载

```sh
magpie plugin rm github:dashitongzhi/magpie-kettu-day-card
```

### 打开使用
安装后重启或刷新一下 Magpie 窗口，在左侧边栏 **「插件 → 全量每日用量卡」** 即可查看。如果之前装过官方原版 **「每日用量卡」**（`@magpie-community/page-day-card`），可在插件页按需停用或保留并存。

## 许可与致谢
- 代码以 [MIT](./LICENSE) 许可发布；基于 [`@magpie-community/page-day-card`](https://github.com/magpie-community/plugins/tree/main/packages/day-card)。
- 原版品牌资产声明保留在 [NOTICE](./NOTICE)。
- 默认本地服务端口为 `43839`（可在插件选项 `port` 修改）。
