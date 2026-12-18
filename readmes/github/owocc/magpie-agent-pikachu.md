# magpie-agent-pikachu

在 [Pikachu](https://github.com/govijr/Pikachu) 里用上 Magpie 汇聚的全部模型。

Magpie Agent 插件：在 Magpie 的 Agents 页里选一个模型，它就往 `~/.pikachu/models.json` 写入一个 `magpie` provider（OpenAI 兼容接口，指向本机 Magpie 网关），并把所选模型设为该 provider 的 `defaultModel`。平时跑 `pikachu -p magpie` 即可。断开连接时只删掉 Magpie 写入的provider，你自己在 `models.json` 里配的其他 provider 原样保留。

## 安装

先装好三样东西：Magpie（本机网关默认在 `127.0.0.1:3425`）、[Pikachu](https://github.com/govijr/Pikachu)（`pikachu --version` 能跑），然后：

```sh
magpie plugin add <本仓库目录>   # 本地文件夹原地加载；发布到 GitHub 后也可以 magpie plugin add owner/repo
```

也可以在 Magpie 应用里打开 Plugins → Add a plugin，把这个文件夹指给它。装好后Agents 页会出现 Pikachu 一行，选好模型打开开关，重启 Pikachu 就生效（它只在启动时读一次 `models.json`）。

## 用法

连接后，在 Magpie 接管的 shell 里直接敲原来的命令就行——Magpie 会装一个同名 shell 函数，启动时把网关 key 注入环境变量、把你在 Magpie 里选的模型以 `-m` 传给 Pikachu：

```sh
pikachu                                # 直接用 Magpie 里选的模型
pikachu -m hy4-flash-free              # 临时换一个模型
pikachu undo                           # Pikachu 自己的子命令照常走它本身
```

在 Magpie 里换模型、增删池子里的模型，插件都会重新同步 `models.json` 里的模型清单（只在 Pikachu 下次启动时生效）。

## 关于 API key 和「no model provider is set up」

Pikachu 的 `models.json` 存不了明文 key：provider 只能写环境变量名（`apiKeyEnv`）。而且 Pikachu 只会自动选中「带 key 的」provider，免 key 的本地 provider 必须每次手动 `-p`，不带就报 `pikachu: no model provider is set up`。

所以插件的写法是：`models.json` 里只写 `apiKeyEnv: "MAGPIE_GATEWAY_KEY"`（明文 key 从不落盘），真正的 key 由 Magpie 在启动 Pikachu 时注入这个环境变量——上面说的 shell 函数干的就是这件事。

直接跑 pikachu 二进制（没有经过那个函数，比如脚本里、绝对路径调用）时，key 不在环境里，就会报上面那个错并在可选项里列出 `MAGPIE_GATEWAY_KEY`。两个绕法：

```sh
eval "$(magpie pikachu env)"   # 打印 MAGPIE_GATEWAY_KEY=... 后 export 到当前 shell
pikachu -p magpie              # 之后显式指定 provider 也行
```

条件：`magpie pikachu env` 需要 Magpie 网关在跑且 Pikachu 处于已连接状态。

## `/model` 里是空的？

Pikachu 拉模型清单时有个过滤约定：只收 `type` 为空、`language` 或 `chat` 的条目（见 Pikachu 源码 `src/provider.cpp` 的 `list_models`）。Magpie 的 `/v1/models` 是 OpenAI 标准格式，每条的 `type` 都是 `"model"`，于是全被过滤，`/model` 显示 `the provider returned no models`——注意它这时还报「成功」，连配置文件里现成的清单兜底都不会触发。

插件的绕法：把模型发现指向网关上一个不存在的路径（`{v1}/models-for-pikachu`，必然 404）。发现失败后 Pikachu 自动回退到 `models.json` 里插件写好的模型清单，`/model` 就有东西选了。代价是命令行 `pikachu models` 会报那个 404 而不是列个空表——反正此前它也是空输出。

这本质上是 Pikachu 的过滤条件太窄：OpenAI 标准列表的 `type: "model"` 应当放行。上游修了以后，这个 `modelsUrl` 绕法可以删掉。

## 顺带给 Library 的部分

插件还声明了 Pikachu 的资料目录，Magpie 的 Library 可以往里发东西：

- 指令文件 `~/.pikachu/AGENTS.md`（Pikachu 每个会话都会读）
- MCP 配置 `~/.pikachu/mcp.json`（`{"mcpServers": {...}}` 格式）

Pikachu 没有 skills 目录，所以技能分发不在此列。

## 已知限制

- 模型选择走 picker 写 `providers.magpie.defaultModel`，只覆盖 Magpie 这一个 provider；Pikachu 自己的其它 provider 和模型不受影响，但也不能在 Magpie 的 picker 里选（插件没有实现 `own`）。
- 模型清单写的是全部 Magpie 模型，`maxTokens` 每轮上限压到 32768，上下文窗口按目录原样写。

## 测试

```sh
npm test
```

纯逻辑单测（`connect` 的输出形状、`defaultModel` 必须在清单里等），不联网。

## English

Magpie Agent plugin for the [Pikachu](https://github.com/govijr/Pikachu) coding agent.
Pick a model on Magpie's Agents page and it writes a `magpie` provider into
`~/.pikachu/models.json` pointing at the local Magpie gateway. Pikachu cannot
store a literal API key in `models.json`, so the provider names an environment
variable (`apiKeyEnv: MAGPIE_GATEWAY_KEY`) and the plugin's `launch` makes
Magpie inject the per-agent gateway key and the picked model (`-m`) whenever
it starts Pikachu — plain `pikachu` then auto-selects the provider instead of
reporting "no model provider is set up". Disconnecting removes only that
provider; Pikachu's own subcommands keep running as plain Pikachu.

## License

MIT
