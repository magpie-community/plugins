# AutoForge agent plugin for Magpie (`magpie-agent-autoforge`)

An [agent plugin](https://usemagpie.ai/docs/plugins#agents) that puts **AutoForge** on Magpie's **Agents** page and connects it to Magpie's model gateway.

## What it does

- Adds an **AutoForge** row (`id: autoforge`) on Magpie's **Agents** page, alongside Magpie's built-in agents.
- When you turn it on and pick a model, Magpie writes `~/.autoforge/config.json` with Magpie's gateway address (`base_url`), your per-agent gateway key (`api_key`), the chosen `model`, and `proxy: false`.
- Turning the switch off lets Magpie restore your previous configuration.
- Uses Magpie's gateway keys, so usage is attributed to the `autoforge` agent in Magpie.

## Install

In Magpie open **Plugins → Discover** and find `magpie-agent-autoforge`, or add it by repository:

```sh
magpie plugin add github:sumbge/magpie-agent-autoforge
```

From a local checkout while developing:

```sh
magpie plugin add /path/to/magpie-agent-autoforge
```

## Usage

1. On Magpie's **Agents** page, switch on **AutoForge** and pick one of Magpie's models for the row.
2. **Start a new AutoForge session (or restart AutoForge).** AutoForge reads `~/.autoforge/config.json` when a session or ACP server resolves its config, not continuously while running.

Works with AutoForge's CLI (`auto` / `autoforge`) and its ACP stdio server (`python -m autoforge.acp`, or `python run_acp.py` from an AutoForge checkout).

> Note: AutoForge's normal CLI resolves environment variables before `~/.autoforge/config.json`. If you launch AutoForge from a wrapper script that exports `AUTOFORGE_BASE_URL` or `AUTOFORGE_API_KEY`, remove those exports so Magpie's model choice is not overridden. AutoForge's ACP stdio mode reads `config.json` before environment variables.

## Links

- AutoForge repository: https://github.com/ZhangYangyi03/autoforge
- Magpie: https://usemagpie.ai/

## License

MIT

---

## 中文简介

这是一个 Magpie **Agent 插件**，让 AutoForge 出现在 Magpie 的「Agents」页面里，直接选用 Magpie 网关的模型。在对应行选好模型后，Magpie 会把网关地址、密钥和模型名写入 `~/.autoforge/config.json`。**切换模型后需新开会话或重启 AutoForge 生效**。可通过 `magpie plugin add github:sumbge/magpie-agent-autoforge` 安装。
