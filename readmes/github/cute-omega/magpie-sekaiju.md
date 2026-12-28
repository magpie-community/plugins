# Sekaiju for Magpie

[Sekaiju](https://github.com/cute-omega/sekaiju) (归元千树) is the renamed Pi-Desktop. It keeps its model providers in a database that only its own host process writes, so Magpie cannot wire it by editing a settings file the way it wires Codex or Pi. What Sekaiju does read from disk is a plugin folder: loaded as a local plugin, its `manifest.json` is read again every time Sekaiju starts. This package makes that file the one Magpie keeps.

- **The Magpie agent `sekaiju`** (connect-only). It gives Sekaiju a row on Magpie's Agents page, its own gateway key `magpie-sekaiju` for Usage and routing rules, and model visibility (`magpie visible sekaiju …`).
- **The plugin folder `~/.config/magpie-sekaiju/plugin`**, which Magpie writes while the row is on. Its `manifest.json` is a Sekaiju plugin (`local.magpie-gateway`) that declares the provider *Magpie*, pointed at the gateway, with every model Magpie offers Sekaiju and each model's thinking levels. Magpie rewrites it when its models change. It holds no code, and its only permission is `provider.register`. Sekaiju stores the key you enter.

Every model Magpie offers Sekaiju then shows up in Sekaiju's picker under *Magpie* (and *Magpie 2*, … past 64 models), including routing groups, so its multi-vendor routing and fallback apply to Sekaiju too. You still pick the model per chat in Sekaiju.

Sekaiju's on-disk format is unchanged from Pi-Desktop (`pi.sqlite`, `providers`, `secrets/`), so this package is a copy of `@magpie-community/agent-pi-desktop` with the new data folder (`~/.sekaiju`), the new agent id and the new key name.

## Set up

1. In Magpie: `magpie plugin add <this folder>`, or Plugins › Discover › *Have one in mind?*, pick this folder and Install (once published: `magpie plugin add magpie-sekaiju`). Under Plugins › Installed its row should read *Adds Sekaiju to Agents*, with no error. Then Connect Sekaiju in Agents (or `magpie sekaiju provider magpie`). Sekaiju is detected by its data folder `~/.sekaiju` — open Sekaiju 0.22.0 once (it asks about importing the old `~/.pi-desktop`) before connecting.
2. In Sekaiju, once: Extensions › ⋯ (More actions) › Load local plugin, choose the folder `.config/magpie-sekaiju/plugin` in your user folder, and confirm with Load plugin. *Magpie Gateway* appears with a *Local* tag, and its provider cards are there at once.
3. Settings › AI providers › Add provider › *Magpie*: enter the API key `magpie-sekaiju` and save. Do the same for *Magpie 2* and any further card; Add provider lists the ones that have no key yet.
4. Pick a Magpie model in a chat. `node scripts/doctor.mjs` checks every step; it prints no secrets, only the public key name `magpie-sekaiju`.

## When Magpie's models change

Nothing to do in Magpie: while the row is connected it rewrites the manifest, for added and removed models, changed visibility and a changed port alike. Sekaiju reads the manifest's providers and models when it starts, so the change shows after Sekaiju is next opened. To apply it without a restart, turn *Magpie Gateway* off and on under Extensions (its row's ⋯ menu › Disable, then Enable). Saved keys stay.

Sekaiju 0.22.0 reads a plugin's providers only when it starts, when the plugin is enabled and when a local plugin is loaded, and gives plugins no call to change them. While open, Sekaiju notices the file change and says *Reloaded Magpie Gateway*; that reloads the plugin's code, not its provider list.

## What Magpie writes

Only `~/.config/magpie-sekaiju/plugin/manifest.json`, a file of its own:

```json
{
  "schemaVersion": 1,
  "id": "local.magpie-gateway",
  "name": "Magpie Gateway",
  "version": "0.1.0",
  "main": "manifest.json",
  "contributes": {
    "providers": [{
      "id": "magpie", "name": "Magpie", "baseUrl": "http://127.0.0.1:3425/v1", "apiStyle": "chat_completions", "authKind": "api_key",
      "models": [{ "id": "deepseek/deepseek-chat", "name": "DeepSeek Chat", "contextWindow": 131072, "maxTokens": 8192, "thinkingLevels": ["low", "medium", "high"], "defaultThinkingLevel": "high" }]
    }]
  },
  "permissions": ["provider.register"],
  "engines": { "piDesktop": ">=0.22.0" },
  "magpie": { "baseUrl": "http://127.0.0.1:3425/v1", "apiKey": "magpie-sekaiju", "apiStyle": "chat_completions" }
}
```

`main` names the manifest itself: Sekaiju wants an entry file, and a JSON file loads as a module with no hooks. `magpie` is for Magpie and `doctor.mjs`; Sekaiju ignores it. Turning the row off takes every key out again. Sekaiju's own database and secrets are never written; `doctor.mjs` reads a temporary copy and deletes it.

## Good to know

- **Thinking levels.** Sekaiju (0.22.0) takes them only from models a plugin declares. A model it discovers from the gateway gets all seven levels and starts on `off`, which is why the manifest declares them. Each model starts on `high`, or the nearest level it has, as Magpie picks for Codex. A model Magpie gives no levels for keeps Sekaiju's generic settings (all seven levels, starting on `off`). Magpie's `none` is Sekaiju's `off`; Magpie's `ultra` has no Sekaiju level and is left out.
- **64 models per card.** Sekaiju refuses a plugin provider with more, so the list is split into *Magpie*, *Magpie 2*, …, keeping one vendor's models together when they fit. Each card needs the key once.
- **Turning it off.** Disconnecting the row in Magpie empties the manifest; Sekaiju keeps the cards it last read. To remove them, uninstall *Magpie Gateway* in Sekaiju's Extensions.
- **A wrong key still works.** The local gateway serves any key, so a mistyped key only shows up in Usage, under another name. Use `magpie-sekaiju`.
- Tested against Sekaiju 0.22.0's plugin manifest rules (the same as Pi-Desktop 0.22's).

## 中文说明

Sekaiju（归元千树）的模型服务存放在只有它自己的宿主进程能写的数据库里，Magpie 没法像接 Codex、Pi 那样直接改配置文件。但 Sekaiju 会从磁盘读插件文件夹：作为「本地插件」加载的文件夹，它每次启动都重新读里面的 `manifest.json`。本包让 Magpie 来维护这个文件。

- **Magpie 代理 `sekaiju`**（仅连接）：Sekaiju 在 Agent 页有自己的一行，有独立的网关密钥 `magpie-sekaiju`，用量和路由规则按它归属，可以用 `magpie visible sekaiju …` 控制它看到的模型。
- **插件文件夹 `~/.config/magpie-sekaiju/plugin`**：这一行开着时由 Magpie 写。里面的 `manifest.json` 是一个 Sekaiju 插件（`local.magpie-gateway`），声明模型服务 *Magpie*，指向网关，带上 Magpie 给 Sekaiju 的全部模型和每个模型的推理等级。Magpie 的模型变了，它会重写这个文件。文件夹里没有代码，权限只有 `provider.register`。密钥由 Sekaiju 自己保存。

### 接入步骤

1. Magpie：`magpie plugin add <本文件夹>`，或在 插件 › 发现 › 已有想装的？ 选本文件夹后点「安装」（发布后用 `magpie plugin add magpie-sekaiju`）。在 插件 › 已安装 里，它这一行下面应写着「把 Sekaiju 加到 Agent 页」，没有红字。然后在 Agent 页接入 Sekaiju（或 `magpie sekaiju provider magpie`）。Sekaiju 按数据目录 `~/.sekaiju` 检测——先打开一次 Sekaiju 0.22.0（它会问是否导入旧的 `~/.pi-desktop`）再接入。
2. Sekaiju（只做一次）：扩展 › ⋯（更多操作）› 加载本地插件，选用户文件夹下的 `.config\magpie-sekaiju\plugin`，在确认框里点「加载插件」。*Magpie Gateway* 出现并带「本地」标记，服务卡片马上就有。
3. 设置 › AI 服务 › 添加服务 › *Magpie*：API 密钥填 `magpie-sekaiju`，点「保存服务」。有 *Magpie 2* 等更多卡片时，每张都填一次；添加服务里只列出还没存密钥的。
4. 在对话里选 Magpie 模型。用 `node scripts/doctor.mjs` 体检，它不输出任何秘密，只显示公开的密钥名 `magpie-sekaiju`。

### Magpie 的模型变了之后

Magpie 这边不用做任何事：这一行是已连接时，增删模型、改可见模型、换端口，它都会重写 manifest。Sekaiju 在启动时读 manifest 里的服务和模型，所以下次打开 Sekaiju 就是新清单。不想重启的话，在 扩展 里把 *Magpie Gateway* 禁用再启用。已存的密钥保留。

### 注意

- 推理等级：Sekaiju 0.22.0 只对插件声明的模型带推理等级，自己发现的模型七个档位全可选、默认 off，所以 manifest 要声明模型。每个模型默认 high 或它有的最接近的一档。Magpie 没给推理等级的模型保持 Sekaiju 的通用设置（七个档位全可选、默认 off）。Magpie 的 `ultra` 在 Sekaiju 里没有对应档位，不带过去。
- 每张卡片最多 64 个模型，超过时分成 *Magpie*、*Magpie 2*…，同一供应商的模型尽量放一起，每张卡片各填一次密钥。
- 在 Magpie 断开这一行会清空 manifest，Sekaiju 保留最后读到的卡片；要移除它们，请在 Sekaiju 扩展页卸载 *Magpie Gateway*。
- 密钥填错不会报错：本机网关接受任何密钥，只是用量会记到别的名下。请填 `magpie-sekaiju`。
