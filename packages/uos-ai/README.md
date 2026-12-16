# UOS AI on magpie

[简体中文](README.zh-CN.md)

[UOS AI](https://www.deepin.org/) is deepin's assistant. This plugin adds the
models you have enabled in [magpie](https://usemagpie.ai) to UOS AI's own model
list, under a `magpie` provider. Connect the row once; there is no gateway
address or API key to enter.

## Install

Find **UOS AI** under **Plugins → Discover → Agents** in magpie, or run:

```sh
magpie plugin add @magpie-community/agent-uos-ai
```

## Connect UOS AI

1. In magpie, enable at least one model.
2. Open **Agents**, then connect the **UOS AI** row by choosing a model for it.
   This choice sets up the connection. UOS AI gets every model enabled in
   magpie; choose the chat model in UOS AI itself.
3. Open UOS AI's model page. The `magpie` provider lists those models.

Models usually appear within a few seconds. If the page was already open,
reopen it to see them.

## Models and capabilities

- A provider named `magpie`, using the OpenAI-compatible API, with the gateway
  address and API key already filled in.
- Each enabled magpie model is listed by its exact model ID (for example
  `deepseek/deepseek-flash`), not by its display name. This keeps models with
  the same display name from different providers distinct.
- The context window, reasoning levels, and capabilities that magpie reports
  (text, image input, tool calls, and reasoning) are filled in; anything UOS AI
  does not support is left out.
- Your own providers and their credentials stay as they are. Turning the
  **UOS AI** row off removes the `magpie` provider and its models; providers
  you added yourself stay.

## Keeping the list current

The list is updated when the connection changes and when magpie starts. It does
not refresh periodically.

- After changing which models are enabled in magpie, toggle the **UOS AI** row
  off and on, or restart magpie. Reopen UOS AI's model page if it was open.
- A model deleted in UOS AI stays deleted until the connection changes or
  magpie restarts.

## Requirements

- magpie 0.1.4730 or newer, with its gateway running (3425 by default)
- UOS AI installed (tested with 3.4.2)
- `sqlite3` installed (`sudo apt install sqlite3`)

## Data and backups

When the plugin syncs UOS AI's model list, it backs up the model database first
and keeps the 10 most recent copies. Backups go to `magpie-backups/` beside the
database, or to `~/.local/share/magpie/uosai-backups/` if that folder can't be
written.

## Troubleshooting

- **No `magpie` provider in UOS AI.** Check that the **UOS AI** row is
  connected, that magpie has at least one model enabled, and that the
  requirements above are met. Then reopen UOS AI's model page.
- **Models are missing or out of date.** Toggle the **UOS AI** row off and on,
  or restart magpie, then reopen UOS AI's model page.
- **Check the log.** Open magpie's **Plugins** page to see the plugin's log.

## License

MIT
