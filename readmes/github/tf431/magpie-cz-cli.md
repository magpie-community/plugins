English | [简体中文](README.zh-CN.md)

# cz-cli as a magpie agent

[cz-cli](https://cz-cli.ai) is ClickZetta Lakehouse's agent CLI: an OpenCode
TUI with ClickZetta's tools and branding. It keeps every LLM it can use in
`~/.clickzetta/llm.json`, an OpenCode config, and reads its active model from
that file's `model`.

This plugin puts magpie's gateway in there as one provider of its own,
`magpie`, with magpie's whole model catalog, so cz-cli's agent runs on
whichever model you pick in magpie — Claude Code, Codex, Pi and cz-cli can all
sit on the same model, key and routing groups.

## Install

Clone the repository, then add the folder:

```sh
git clone https://github.com/tf431/magpie-cz-cli.git
magpie plugin add ./magpie-cz-cli
```

cz-cli is then on magpie's Agents page, and `magpie cz-cli` prints what it is
on.

## Pick a model

On the Agents page, or from the terminal:

```sh
magpie models cz-cli     # what cz-cli can be put on
magpie cz-cli deepseek/deepseek-flash
```

Restart cz-cli's agent (or its session) afterwards: it reads
`~/.clickzetta/llm.json` when the agent starts. The row's **effort** is
magpie's own: it asks the gateway for that reasoning level on cz-cli's
requests, so changing it needs no restart.

## What is written

`~/.clickzetta/llm.json` gets this provider, and `model` names the picked one:

```json
{
  "provider": {
    "magpie": {
      "name": "magpie",
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "baseURL": "http://127.0.0.1:3425/v1",
        "apiKey": "magpie-cz-cli"
      },
      "models": {
        "deepseek/deepseek-flash": {
          "name": "deepseek/deepseek-flash",
          "tool_call": true,
          "reasoning": true,
          "attachment": true,
          "modalities": { "input": ["text", "image"], "output": ["text"] },
          "limit": { "context": 1048576, "output": 393216 }
        }
      }
    }
  },
  "model": "magpie/deepseek/deepseek-flash"
}
```

- The model list is magpie's catalog and is rewritten whenever it changes, so
  cz-cli's `/model` picker follows magpie (a model picked there is still one of
  magpie's, and keeps the wiring).
- A model id may hold a slash (`deepseek/deepseek-flash`, a routing group's
  `group/fast`): cz-cli splits a ref at its first slash, so `magpie/group/fast`
  is provider `magpie`, model `group/fast`.
- Everything else in the file — your ClickZetta entry, other providers, keys
  and comments cz-cli wrote — stays as it is. `cz-cli agent llm add`, `show`
  and `use` keep working beside this.
- The key is magpie's own for this agent (`magpie-cz-cli`), so magpie's Usage
  names cz-cli even though cz-cli sends OpenCode's User-Agent.
- Taking cz-cli off magpie (`magpie cz-cli disconnect`, or switching it off on
  the Agents page) puts back the provider map and model the file had.

## Tested with

magpie 0.1.5910 (Linux) and cz-cli 2.0.10, against a sandbox magpie and a fake
OpenAI-compatible upstream: `cz-cli agent run` reached the gateway with
`magpie-cz-cli` and its model, and `magpie usage` counted the call as cz-cli's.

How the plugin is built and tested: [AGENTS.md](AGENTS.md).
