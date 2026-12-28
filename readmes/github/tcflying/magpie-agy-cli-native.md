# magpie-agy-cli-native

为本机 `agy` 新会话设置 Orchestrator，使用 `astra-6.3-g` 路由组，规划器选最大档，执行器选中档。本插件仅设置 CLI 预设，依赖已开启的 [magpie-agy-native](https://github.com/hina1016/magpie-agy-native)，请保留其两个角色的支持，并关闭普通 Antigravity CLI 的 API Key 接管。先用 `agy models` 确认两档可见。

## 从 GitHub 安装并启用

```powershell
magpie plugin add github:tcflying/magpie-agy-cli-native
magpie agy-cli-native provider magpie
agy
```

如已下载源码，可在插件的上级目录用 `magpie plugin add ./magpie-agy-cli-native` 替换第一条命令。

在 Magpie 的本机 Agent 列表中开启 **Antigravity CLI · native + magpie** 后，新会话默认使用上述组合，无需传 `--effort`。本机 CLI 1.6.4 的 `/model` 显示 `Orchestrator (Carbon)`，Tab 只能切换 Neon 和 Carbon。插件通过 `orchestrator.planner` 和 `orchestrator.executor` 设置角色。可在同一会话记录中核对 Max 调用 `exit_plan_mode` 后是否由 Medium 执行工具。

Magpie 同步时可能重新应用预设。执行 `magpie agy-cli-native disconnect` 可恢复接入前的 CLI 配置。
