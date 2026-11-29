# @mizuka-wu/magpie-plugin-ohmygame

[npm]: https://img.shields.io/npm/v/%40mizuka-wu%2Fmagpie-plugin-ohmygame
[npm-url]: https://www.npmjs.com/package/@mizuka-wu/magpie-plugin-ohmygame

[![npm][npm]][npm-url]

[English](#english)

给 magpie 用的 OhMyGame 插件：在 magpie 的 Agents 页面里出现一个 **Oh My Game**，
选中 magpie 的某个模型，OhMyGame 就用它；magpie 的 MCP hub 也会成为 OhMyGame
自己的一条 MCP 连接。

- **模型**：把选中的 magpie 模型写进 OhMyGame 的 Pi 配置，并在
  `model-visibility.json` 里注册 `magpie` provider，让 OhMyGame 的模型列表里
  真的出现它，而不是一个空 provider。
- **MCP**：把 magpie 的 MCP hub 写成 OhMyGame 自己的一条连接。OhMyGame 只把
  「连接」里的 MCP 交给会话，给它哪个 server、给几个，都在 magpie 侧决定。

图标打包在 `assets/ohmygame.svg`，并以 `data:image/svg+xml` 内联，安装副本和市场
副本都能显示。

## 安装

在 magpie 的 Plugins 页面按名字添加，或写进 `~/.config/magpie/plugins.json`：

```json
{ "spec": "@mizuka-wu/magpie-plugin-ohmygame@latest" }
```

然后到 Agents 页面给 `Oh My Game` 选一个 magpie 的模型。

**先打开一次 OhMyGame**：它启动时才会创建数据目录和凭据密钥，在那之前没有可写
的连接存储，插件会退回到留一个可粘贴的片段。

## 会写哪些文件

| 文件 | 谁来读 | 内容 |
| --- | --- | --- |
| `pi-agent/models.json` | Pi（`ModelRuntime`） | `providers.magpie`：`name` / `api` / `baseUrl` / `apiKey`，`models` 必须是定义**数组** |
| `pi-agent/settings.json` | Pi（`SettingsManager`） | `defaultProvider` / `defaultModel` |
| `model-visibility.json` | OhMyGame 自己的 daemon | `customProviders.magpie`，OhMyGame 列出的模型 |
| `data/connections.json` + `data/plugin-configuration.json` | OhMyGame 的 daemon | 一条 `magpie` 连接，定义按 OhMyGame 自己的方式加密存放 |

Pi 会用 schema 校验 `models.json`，**一条坏数据会让整个文件被拒**——结果不是少一
个模型，而是 OhMyGame 一个 provider 都不剩。两条铁律因此落在 `lib/pi-models.mjs`
里：

- provider 的 `models` 是定义数组，不能是以模型 id 为键的对象；
- `contextWindow` / `maxTokens` 必须是正整数，且输出不大于上下文窗口。magpie 的
  目录里有压根没报窗口的模型（某个 ASR 模型报 `0`），这里补齐而不是照抄。

`model-visibility.json` 里的模型只声明 `language`：图像输入由 Pi 从
`supportsImages` / `input` 读，而 `usages.image` 是图像**生成**设置，只有图像协议
才合法。

## 模型选择器

插件实现了 magpie 的 `own` 钩子：把选中的模型作为 agent 选项返回，且不带
`direct` 标记，因此不会额外多出一个 provider 分区。还没选模型时给出默认的 Xiaomi
模型。`connect` 再把同一个模型写进 OhMyGame 的 Pi 配置，键名是那些文件里的点号
路径。

OhMyGame 里的 `magpie` provider 指向 magpie 的本地 gateway，用 magpie 写入的
agent key。插件不会通过自己的配置或模型选择器暴露这个 key。

## MCP

**OhMyGame 不读任何 `mcp.json`。** 它只把「连接」里的 server 交给会话，并且会把
Pi 自己的 MCP adapter 从交给会话的 settings 里过滤掉（`dist/daemon/agent.js`）。
所以 `models.json` 旁边那个 `mcp.json` 谁都不会读，插件也不再往那儿写。

入口是连接，而插件会自己加一条，且按 OhMyGame daemon 的写法来：`data/connections.json`
里一条索引，定义加密写进 `data/plugin-configuration.json`，用
`data/plugin-credentials.key` 做 AES-256-GCM（`iv | auth tag | 明文`，base64），
键是 `connection:<id>/server`。OhMyGame 自己的 `ConnectionService` 能把它读回成
`connection-magpie`，看起来就和手动加的连接一样。

**只能在 OhMyGame 关闭时写。** 它的 daemon 把这两个文件都读进内存，任何变更都会
**整份回写**，落在下面的内容会被覆盖掉；而唯一能通知它重载的 `/connections` 路由
需要 daemon token，那个 token 每次启动随机生成、只走 stdin，外部永远拿不到。所以
插件在加载时试一次，把结果打进 magpie 日志，同时挂一个 `unref` 定时器，等 OhMyGame
一关就补写——不需要粘贴。`data/external-mcp/app.json` 里有 app 的 pid，崩溃退出
会留下残留记录，所以 pid 也会一并核验。

连接的地址就是这个 agent 的 magpie MCP hub；本机来的调用不需要 key，所以不存任何
密钥。地址跟着 Settings › Gateway address 走，端口变了就在**同一条**连接上改写，
不会堆出第二条。

如果存储还不存在（OhMyGame 从没打开过），或者不是本插件认得的形状，插件就不动
它，改为写出可粘贴的片段，粘到 Settings › MCP connections › Add connection 的
JSON 标签里：

```text
~/Library/Application Support/ohmygame/magpie-mcp-connection.json
```

**给 OhMyGame 哪些 server，由 magpie 决定。** 一条连接就够：hub 只交出 `agents`
里含 `ohmygame` 的 server（`library.json` 的 `mcp[]`），所以某个 server 是只给
OhMyGame 还是与其他 agent 共享、要不要对它关掉，都是在 magpie 侧改一次，而不是在
OhMyGame 里再加一条连接。hub 交出三个入口工具 —— `find_tools` / `call_tool` /
`run_code`，其中 `find_tools` 不带查询就能列出当前挂在后面的工具，缺工具时先看它。

反方向是 OhMyGame 自己的启动器，它每次启动都会重写，因此 App 搬家也不失效，可以给
别的 agent 启动：

```text
~/Library/Application Support/ohmygame/bin/ohmygame-mcp
```

改完模型要重启 OhMyGame：它只在启动时读这些文件，daemon 会把读到的模型留在内存里。

## 发布

打 tag 就发布，版本号以 tag 为准（`package.json` 与 tag 不一致时 CI 会失败而不是
硬发）：

```bash
npm version patch && git push --follow-tags
```

需要仓库 secret `NPM_TOKEN`。CI 会在 Node 20 / 22 / 24 上跑 `npm test`，用
`npm pack --dry-run` 检查发布清单，再以 `npm publish --provenance` 发布。

## English

A magpie plugin for OhMyGame. It appears as the **Oh My Game** agent on magpie's
Agents page: pick one of magpie's models there and OhMyGame uses it, and magpie's
MCP hub becomes one of OhMyGame's own MCP connections.

- **Models.** The selected model is written into OhMyGame's Pi configuration, and
  the `magpie` provider is registered in `model-visibility.json`, so OhMyGame
  really lists it instead of showing an empty provider.
- **MCP.** magpie's MCP hub is written as one of OhMyGame's own connections, which
  is the only MCP a session is given. Which servers OhMyGame gets, and how many,
  stays magpie's decision.

To install, add it on magpie's Plugins page by name, or in
`~/.config/magpie/plugins.json`:

```json
{ "spec": "@mizuka-wu/magpie-plugin-ohmygame@latest" }
```

Then pick a magpie model for the `Oh My Game` agent. **Open OhMyGame once first**:
it creates its data folder and credential key on start, and until then there is no
connection store to write, so the plugin falls back to leaving a snippet to paste.

Pi validates `models.json` against a schema and rejects the **whole file** on one
bad entry, which leaves OhMyGame with no provider at all rather than one broken
model. So a provider's `models` is an array of definitions, never an object keyed
by id, and `contextWindow` / `maxTokens` are positive integers with output no
greater than the window — magpie's catalog holds models that report no window at
all (an ASR model reports `0`), and those are filled in rather than passed through.

OhMyGame reads **no `mcp.json`**: it hands a session only the servers from its own
connections and filters Pi's own MCP adapter out of the settings it hands a session.
A connection is the way in, and the plugin adds one itself, in the shape its daemon
writes, but only while OhMyGame is closed — its daemon keeps that store in memory
and writes the whole file back on any change, and the one route that could be told
needs a token that is random per start and sent only over stdin. So the plugin tries
at load, says what it did in magpie's log, and keeps an unref'd timer until the app
closes; the connection lands then, with nothing to paste. Its address is this agent's
MCP hub, and magpie answers a call from this computer without a key, so none is
stored. A connection written while the app runs is not picked up at all, so the wait
is for its close, not for a restart. Restart OhMyGame after changing its model: it
reads those files once at start, and its daemon keeps the models it loaded in memory.

To publish, push a tag; the tag decides the version, and CI fails rather than
publishing a mismatch. Needs an `NPM_TOKEN` repository secret.
