<!--
  Implementation notes (kept out of rendered view):
  - Data source: `magpie usage --csv all` (falls back to `~/.config/magpie/usage.jsonl` for local preview only; degraded auto-publish blocked by default).
  - Levels match yetone/magpie `sessLevels` (proportional for <8 active days, quartiles with top=max otherwise) and sRGB color-mix ramps.
  - Publishing uses GitHub Git Data API to maintain a single-commit orphan branch (`magpie-heatmap`); `main`/`master`/`output` are blocked from force-orphan by default.
  - Sync cadence: onResponse hook debounce 120s, cooldown 15m, startup check 5s, fallback poll 60m, SHA-256 data hash dedup (excludes updated timestamp).
  - PAT stored locally in `~/.config/magpie/token-heatmap/secret.json` (mode 0600 on POSIX), never echoed back to the UI.
-->

# magpie-token-heatmap

将 [Magpie](https://github.com/yetone/magpie) 的 53 周 Token 用量热力图自动同步到 GitHub 个人主页的插件。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-light.svg">
    <img alt="Magpie token usage heatmap" src="https://raw.githubusercontent.com/baihao2006/baihao2006/magpie-heatmap/heatmap-dark.svg" width="98%">
  </picture>
</p>

## 安装

```bash
magpie plugin add github:baihao2006/magpie-token-heatmap
magpie plugin options magpie-token-heatmap '{"repo":"<user>/<user>"}'
```

安装后在 Magpie 左侧 **扩展 → Token 热力图** 预览与配置。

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

## 鉴权

按优先级自动读取：

1. 插件页填写的 Fine-grained PAT（仅需目标仓库 `Contents: Read and write`）
2. 环境变量 `GITHUB_TOKEN` / `GH_TOKEN`
3. 本机 `gh auth login` 登录态

<details>
<summary>CLI 与配置项</summary>

```bash
node ./src/cli.mjs render --out ./out
node ./src/cli.mjs sync --repo <user>/<user> --force
node ./src/cli.mjs status
node ./src/cli.mjs snippet
node ./src/cli.mjs set-token
node ./src/cli.mjs serve
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `repo` | `""` | 目标仓库（`owner/repo`） |
| `branch` | `"magpie-heatmap"` | 数据分支 |
| `dir` | `""` | 可选子目录 |
| `preset` | `"bento"` | `bento` / `magpie` |
| `lang` | `"zh"` | `zh` / `en` |
| `metrics` | `["tokens"]` | `tokens` / `calls` / `cost` |
| `weeks` | `53` | 周数（4–104） |
| `includeCache` | `true` | 计入缓存 Token |
| `showSummary` | `true` | 显示摘要与精确提示 |
| `showUpdated` | `true` | 显示更新时间 |
| `showLegend` | `true` | 显示图例 |
| `debounceSeconds` | `120` | 防抖秒数 |
| `minIntervalMinutes` | `15` | 最短冷却分钟 |
| `fallbackIntervalMinutes` | `60` | 兜底轮询分钟 |
| `forceOrphan` | `true` | 单 commit 孤儿分支 |
| `timezone` | `"local"` | 时区 |
| `port` | `37419` | 本地服务端口 |

</details>

## License

[MIT](./LICENSE)
