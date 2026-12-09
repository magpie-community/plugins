# magpie-agent-astron-cowork

[Magpie](https://github.com/yetone/magpie) agent plugin for **Astron Cowork (星辰 Cowork)**.

Routes Astron Cowork requests through Magpie's gateway so you can share providers, routing groups, usage tracking, and context observability.

---

## Install / 安装

### CLI

```sh
magpie plugin add github:doctorbruce/magpie-agent-astron-cowork
```

### Magpie UI

1. Open Magpie → **Plugins** (插件) → install `github:doctorbruce/magpie-agent-astron-cowork` (or install directly from **Discover → Unofficial**).
2. Enable/connect **Astron Cowork** on the **Agent** page and select a model or routing group.

### Update & Remove / 更新与卸载

```sh
magpie plugin update
magpie plugin rm github:doctorbruce/magpie-agent-astron-cowork
```

---

## How It Works / 工作原理

This plugin runs in Magpie's built-in `moejs` runtime (no Bun/Node installation required) and writes the Magpie gateway provider plus synced models into:

```text
~/.astron-cowork/external-providers.json
```

**Requirement**: Your Astron Cowork build must support reading the `~/.astron-cowork/external-providers.json` external provider mount. Once connected, select a model from the **Magpie** provider (or use it as default) inside Astron Cowork.
