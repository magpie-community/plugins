# Codex 历史对话修复

Codex 通过 magpie 使用第三方模型时，打开历史会话可能长时间卡住。原因是 Codex 仍在等待 ChatGPT 远程插件、`codex_apps` MCP 和本地 MCP 启动。

这个 magpie 插件在安装/启用后自动修复 Codex 的相关配置：

- `chatgpt_base_url` 指向本机 magpie 网关
- 关闭远程 `apps` 和 `remote_plugin`
- 把常见 MCP 的启动超时降到 15 秒

修改前自动备份 `config.toml`。没有额外页面，也没有 MCP 工具；开关全部在插件行的 **选项** JSON 里。

## 安装

```sh
magpie plugin add github:Pz0120/codex-history-fix
```

或本地：

```sh
magpie plugin add ./codex-history-fix
```

安装后完全退出并重新打开 Codex。

## 选项

点 **Plugins → 已安装 → Codex 历史对话修复 → 选项**：

```json
{
  "autoFix": true,
  "restoreOnce": false,
  "codexHome": "",
  "_help": "autoFix=true 自动修复；restoreOnce=true 恢复一次。恢复时建议同时设置 autoFix=false；重新开启自动修复需先设 false 保存，再设 true。"
}
```

- `autoFix: true`：配置未修复时自动修复。
- `autoFix: false`：停止自动修复。
- `restoreOnce: true`：恢复最近一次备份；恢复时请同时把 `autoFix` 设为 `false`。
- `codexHome`：留空使用 `~/.codex`，仅测试时修改。

恢复后要重新开启自动修复：先保存 `autoFix: false`，再保存 `autoFix: true`。

## 说明

- 不读取、保存或上传任何密钥。
- 只修改 Codex `config.toml` 中列出的键，不修改会话文件。
- 需要 magpie 支持 `magpie.hooks`。

## 许可证

MIT
