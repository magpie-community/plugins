# magpie-agent-nookchat

A magpie **agent plugin** for NookChat (the nookcode CLI).

It puts NookChat on magpie's Agents page. Pick one of magpie's models in its row and magpie writes it into NookChat's provider settings:

- `~/.nookchat/nookcode.json` → `providers.magpie` (`baseUrl`, `api`, `apiKey`, `model`, `models`)
- `defaultProvider: "magpie"` and `defaultModel`

Switch the agent off and every key goes back to what it was.

## Install

**[Open in Magpie](https://usemagpie.ai/p/github/S0z1e/magpie-nookchat-agent)** · opens the plugin's page in magpie (`magpie://plugin?name=github:S0z1e/magpie-nookchat-agent`); nothing is installed until you press Install.

Straight from GitHub, no npm needed:

```sh
magpie plugin add github:S0z1e/magpie-nookchat-agent
```

Or from a local checkout of this folder:

```sh
magpie plugin add ./magpie-nookchat-agent
```

In the app: **Plugins → Add a plugin** and give it the GitHub repo (`S0z1e/magpie-nookchat-agent`) or this folder. Then turn it on and pick a model in its row on the Agents page.

The repository is tagged `magpie-plugin`, so it is also listed under **Plugins → Discover → Unofficial, on GitHub**.

## Notes

- NookChat watches `nookcode.json` and reloads it within a second, so magpie's changes apply without restarting the app.
- Conversations already open keep the model they were pinned to; start a new conversation (or switch its model) to use magpie's default.
- If you edit providers inside NookChat, do it before setting the model in magpie, so magpie's write is the last one.
- Global skills at `~/.nookchat/skills` and MCP servers in `nookcode.json` are also offered through magpie's Library.
