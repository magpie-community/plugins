# Bamboo for Magpie

[中文使用说明](#中文使用说明)

Pick a model for [Bamboo](https://github.com/bigduu/Bamboo-agent) on
[Magpie](https://usemagpie.ai)'s **Agents** page. After initial setup in
Bamboo or [Bodhi](https://github.com/bigduu/Bodhi-AI), new chats can follow
your selection. Existing sessions keep their models.

This independent Agent plugin runs in Magpie's embedded JavaScript engine.
It has no runtime dependencies or install scripts.

## Install

Run Magpie and Bamboo under the same local user. Start Bamboo once so Magpie
can detect `~/.bamboo`, or put the `bamboo` executable on your PATH.
Use a Bamboo Host with [Magpie model following](https://github.com/bigduu/Bamboo-agent/blob/v2026.12.27/docs/config-reference.md#confirm-a-magpie-selection-in-bamboo-v1)
and a local UI with **Magpie setup**.

Search for `magpie-agent-bamboo` in **Plugins**, or run

```sh
magpie plugin add npm:magpie-agent-bamboo@latest
```

To install the source from GitHub instead, use
`magpie plugin add github:bigduu/magpie-agent-bamboo`. Use one installation
source at a time. Both register the same agent ID.

## Choose a model

1. In Magpie, configure a provider and keep the local gateway running.
   Under **Agents → Bamboo**, pick a model.
2. On first setup, open the review notice in Bamboo or Bodhi or go to **Settings → Providers**.
   Check the model and gateway address. Choose a native protocol when available.
   Bamboo asks before using protocol translation.
3. To change the default for new chats, select the chat default option.
   Apply the selection to follow subsequent native model changes on this gateway.
   Changing gateways, requiring translation or reconnecting after disconnect
   requires another review.
4. Start a new chat and check **Usage** in Magpie for a request from Bamboo.
   Applying the selection checks the gateway identity. A chat also tests access
   to the chosen model.

## Privacy and disconnect

Magpie writes the model ID, gateway origin, native endpoints and optional
output limit to `~/.config/magpie-bamboo/selection.json`. The plugin accepts
`127.0.0.1` or `[::1]` with an explicit non-default port, such as
`http://127.0.0.1:3425`. The file contains no gateway key. If your gateway
requires one, configure it in Bamboo. Once applied, requests go through
Magpie to the provider you selected.

Switching the row off in Magpie clears the pending selection. Use the
disconnect action in Bamboo to release the applied chat default. Saved
providers, credentials and existing chat references can remain. To remove
the plugin, use **Plugins → Installed** in Magpie.

## 中文使用说明

在同一台电脑上，用同一用户运行 Magpie 和 Bamboo（或 Bodhi）。先启动一次
Bamboo，再从 Magpie 的插件页搜索 `magpie-agent-bamboo` 并安装。也可以使用
上面的命令行安装方式。

1. 在 Magpie 配置好提供方，保持本机网关运行。在 **Agents → Bamboo**
   选择模型。
2. 首次配置时，在 Bodhi 主窗口点「核对 Magpie 选择」，或在设置的提供方页面找到「设置 Magpie」。
   核对模型、网关和协议。优先选择原生协议。如需协议转换，请在界面确认。
3. 希望新对话使用该模型时，勾选「设为聊天默认供应商」，再点「应用 Magpie 设置」。
   之后在同一网关切换支持原生协议的模型时，新会话自动跟随，已有会话保留原模型。
   更换网关、需要协议转换或解除绑定后重新连接时，需再次核对。
4. 在 Magpie 关闭选择只会撤回待确认的模型。要解除已应用的聊天默认绑定，请在 Bamboo
   中操作。已保存的提供方、凭据和已有会话的引用可以保留。

插件只向本机交接模型选择，交接文件不含网关密钥。如需密钥，请在 Bamboo 侧配置。
应用后，聊天请求会经过 Magpie 发往你选择的模型提供方。

## Development

Run `node --test` with Node.js 22 or newer. For a local install, use
`magpie plugin add ./bamboo.agent.js` from this directory. The agent and the
plugin listing both embed the base64 bytes of `bamboo.svg` for offline use.

[MIT license](https://github.com/bigduu/magpie-agent-bamboo/blob/main/LICENSE)
