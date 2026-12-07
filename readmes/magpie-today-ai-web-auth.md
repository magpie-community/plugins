# magpie-today-ai-web-auth

Standalone unofficial **Today AI (`today.ai`)** web provider plugin for [Magpie](https://github.com/magpie-community) (with a Chinese overview below).

## Differences from `hub-today` (`magpie-providers-hub`)

`magpie-providers-hub` already includes `hub-today` inside a multi-channel package. This plugin is maintained separately as a standalone single-provider package:

- **Standalone lifecycle**: includes only `today-ai`, so it can be installed, upgraded, or removed independently without bundling other channels.
- **Sign-in options**: supports pasting `__Secure-better-auth.session_token` / Bearer tokens directly, or choosing a specific browser (`chrome`, `arc`, `brave`, or `edge`) on macOS to read that browser's cookie database (which may trigger a macOS Keychain prompt for that browser's Safe Storage entry).
- **Main chat & memory behavior**: requests are sent with `isMainChat: true` so Today's memory can read the turn; when `deleteMessagesAfterTurn: true` is explicitly enabled in plugin options, the plugin attempts post-turn `message-deletions` cleanup, but this **does not undo memory ingestion**, and messages may remain if a turn times out or cleanup fails.
- **Tool calls**: currently declares `capabilities: { tool_call: false }` and does not forward tool calls or tool results to the model.

## Installation

Install from npm with the Magpie CLI:

```sh
magpie plugin add magpie-today-ai-web-auth
```

Or add the npm package name to Magpie's plugin configuration:

```json
{
  "plugin": ["magpie-today-ai-web-auth"]
}
```

## Notes

- For multiple accounts, configure separate credentials per account rather than sharing session state.
- This is an unofficial integration for learning and research; please follow Today AI's terms of service.

---

# 中文说明

适用于 [Magpie](https://github.com/magpie-community) 的独立非官方 **Today AI (`today.ai`)** 网页端供应商插件。

## 与 `hub-today`（`magpie-providers-hub`）的区别

社区仓库 `magpie-providers-hub` 中已包含多渠道聚合包里的 `hub-today`。本插件作为独立单供应商包维护，主要差异如下：

- **独立包生命周期**：仅包含 `today-ai` 单个供应商，可单独安装、升级或卸载，不捆绑其他渠道。
- **登录方式**：支持手动粘贴 `__Secure-better-auth.session_token` / Token，也支持在 macOS 上显式选择单个浏览器（`chrome` / `arc` / `brave` / `edge`）读取该浏览器的 Cookie（可能触发对应浏览器 Safe Storage 的钥匙串授权提示）。
- **每轮后消息删除与主聊影响说明**：每次请求以 `isMainChat: true` 发送至 Today 主聊天时间线，Today 的记忆功能仍会读取该对话；仅在插件选项显式开启 `deleteMessagesAfterTurn: true` 时才会尝试调用 `message-deletions` 清理本轮消息，但这**无法撤回服务端已吸收的记忆**，且在超时或删除请求失败时，消息仍会留在 Today 主聊天中。
- **工具调用支持**：当前声明 `tool_call: false`，不向模型透传工具调用与工具结果。

## 安装方式

使用 Magpie CLI 从 npm 安装：

```sh
magpie plugin add magpie-today-ai-web-auth
```

或在 Magpie 插件配置中添加 npm 包名：

```json
{
  "plugin": ["magpie-today-ai-web-auth"]
}
```

## 账号隔离与使用说明

- 多账号使用时，请为每个账号分别配置独立的登录凭证，避免共享同一会话状态。
- 本项目为非官方适配，仅供学习与研究，请遵守 Today AI 相关服务条款。
