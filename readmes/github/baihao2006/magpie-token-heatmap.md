<!--
  Implementation notes (kept out of rendered view):
  - Data source: `magpie usage --csv all` (60s timeout; cached in memory + `<stateDir>/heatmap-cache.json` for instant previews; concurrent requests coalesced). Falls back to `usage.jsonl` for local preview only; degraded auto-publish blocked by default.
  - Levels match yetone/magpie `sessLevels` and sRGB color-mix ramps.
  - Publishing uses GitHub Git Data API to keep a single-commit orphan branch (`magpie-heatmap`); `main`/`master`/`output` are blocked from force-orphan by default.
  - Auth chain: optional CLI `secret.json` -> `GITHUB_TOKEN`/`GH_TOKEN` -> `gh auth token` -> non-interactive `git credential fill` (GCM / keychain / .git-credentials).
  - Sync mode: `daily` (once per local calendar day, lightweight 30m rollover check, no gateway per-request hook) or `manual`.
  - Config durability: embedded `#hm-init` 0ms hydration, `formReady`/`formDirty` guards, persistent `session.key`, `.bak` backup + Windows EPERM/EBUSY retry, auto-heal from `plugins.json`.
-->

# magpie-token-heatmap

将 [Magpie](https://github.com/yetone/magpie) 的 53 周 Token 用量热力图同步到 GitHub 个人主页的插件。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-light.svg">
    <img alt="Magpie token usage heatmap" src="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-dark.svg" width="98%">
  </picture>
</p>

## 安装

确保本机已完成 Git 登录（`git` 凭据管理器或 `gh auth login`），然后执行：

```bash
magpie plugin add github:baihao2006/magpie-token-heatmap
magpie plugin options magpie-token-heatmap '{"repo":"<user>/<user>"}'
```

在 Magpie 左侧 **扩展 → Token 热力图** 预览、手动同步或切换更新频率（`每天一次` / `仅手动`）。

## 嵌入主页

将以下代码加入 `<user>/<user>` 仓库的 `README.md`：

```html
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/<user>/<user>/magpie-heatmap/heatmap-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/<user>/<user>/magpie-heatmap/heatmap-light.svg">
    <img alt="Magpie token usage heatmap" src="https://raw.githubusercontent.com/<user>/<user>/magpie-heatmap/heatmap-dark.svg" width="98%">
  </picture>
</p>
```

<details>
<summary>CLI 与配置项</summary>

```bash
node ./src/cli.mjs render --out ./out
node ./src/cli.mjs sync --repo <user>/<user> --force
node ./src/cli.mjs status
node ./src/cli.mjs snippet
node ./src/cli.mjs serve
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `repo` | `""` | 目标仓库（`owner/repo`） |
| `branch` | `"magpie-heatmap"` | 数据分支 |
| `syncMode` | `"daily"` | `daily`（每天一次）/ `manual`（仅手动） |
| `dir` | `""` | 可选子目录 |
| `preset` | `"bento"` | `bento` / `magpie` |
| `lang` | `"zh"` | `zh` / `en` |
| `metrics` | `["tokens"]` | `tokens` / `calls` / `cost` |
| `weeks` | `53` | 周数（4–104） |
| `includeCache` | `true` | 计入缓存 Token |
| `showSummary` | `true` | 显示摘要与精确提示 |
| `showUpdated` | `true` | 显示更新时间 |
| `showLegend` | `true` | 显示图例 |
| `showTopModels` | `false` | 显示近 7 天 Top 3 模型与 Token 量 |
| `forceOrphan` | `true` | 单 commit 孤儿分支 |
| `timezone` | `"local"` | 时区 |
| `port` | `37419` | 本地服务端口 |

</details>

## License

[MIT](./LICENSE)
