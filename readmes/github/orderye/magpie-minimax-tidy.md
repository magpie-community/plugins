# magpie-minimax-tidy

把 MiniMax Code 桌面端里 magpie 供应商的模型列表理顺：同家族只留一个、路由组排前面、名字带来源。

## 问题

magpie 内置的 MiniMax 接入会把网关的全部模型发现进 `~/.minimax/config.yaml` 的 `custom_provider.magpie.models`。同一个底层模型有几个供应商在供，列表里就有几条，而且显示名完全一样。实测（2026-12-25，网关 103 个模型）：该段共 110 条、41 个重名组，如 MiniMax-M4 ×10、DeepSeek V4.1 Flash ×8。

在网关侧修不了：middleware 钩不到 `GET /v1/models`，网关密钥的模型白名单也不收窄这份列表（均实测）。所以整理只能落在 MiniMax 读取列表的文件上——也就是这个插件做的事。

## 整理规则

- 每个家族（显示名去掉 `-Router`、`(free)` 后归一）只留一条代表：优先路由组（`group/*`、`auto/*`），其次按供应商偏好序（workbuddy-ai、zfb、openrouter、trae-cn、doubao、aws-quick、raccoon、lobsterai、nvidia、amd、commandcode-plan）、上下文长度、是否支持推理与图片。
- 当前默认模型（`defaultModel`）和 advisor 模型（`defaultAdvisor.model`）永远保留，哪怕家族代表是别人。
- 代表保留 magpie 的原始显示名（含路由组的 `-Router`、免费模型的 `(free)`），后面加来源：路由组加 ` · 路由组`，其余模型加 magpie 页面上的供应商全称（如 `WorkBuddy AI`、`商汤小浣熊`、`AWS Quick`）。
- 顺序与 magpie 的模型列表 / 网关 `/v1/models` 返回顺序一致：路由组在最前，其余按网关顺序（免费的 OpenRouter 模型紧跟在路由组之后）。
- 改动只替换 `models:` 段内的行，段外内容逐字保留；改之前会把原 config 备份到 `~/.config/magpie-minimax-tidy/`。

改完后需要**重启 MiniMax Code** 才能看到新列表。在 magpie 的 Agents 页重新给 MiniMax 接入会把全量模型重新发现进来，插件下次加载（或手动调用工具）时会再次整理。桌面端「自定义模型」里的「自动获取」是它自己的重新发现入口，效果与插件的网关同步一致；插件没有办法替你点击它，也没有对外接口能触发，你点一次即可立即刷新界面，不必重启。

## 安装

```bash
magpie plugin add github:orderye/magpie-minimax-tidy
# 或从本地路径安装
magpie plugin add "/path/to/magpie-minimax-tidy"
```

插件也可以用 `magpie plugin add ./magpie-minimax-tidy` 之类的本地路径装入。插件自带 `main` 入口，magpie 会把它登记为常驻插件并在启动时执行一次整理（`enabled: false` 可关）。

## 自动同步

插件默认开启自动同步：它监听 `~/.minimax/config.yaml`，magpie 每次把模型重新发现写回这个文件（Agents 页重新接入、`magpie sync` 后触发的重发现等），插件都会在约一秒内重新整理，整理前的文本照常备份。插件自己写的整理结果按内容哈希识别，不会触发循环。用 `magpie plugin options magpie-minimax-tidy '{"autoSync": false}'` 可关掉监听，只保留启动整理和手动工具。

注意自动同步的边界：它跟随的是文件写入，不是网关模型本身的变化。如果某个时刻网关增删了模型、而 magpie 还没把新列表写回 MiniMax 的配置，插件不会无中生有——下一次 magpie 写回时会自动补上。

插件还主动轮询网关：每 5 分钟（`pollIntervalMs`，启动后 2 秒先拉一次）请求配置里 magpie 段指定的 `GET /v1/models`，与配置对账——网关新增的供应商/模型自动补进配置（按 magpie 自己的条目格式生成），已下架的自动删掉，当前默认模型与 advisor 模型永远保留，拉取失败只记日志、下个周期重试。用 `gatewayPoll: false` 可只保留文件监听。

## 工具

插件通过 magpie 的 MCP 工具面提供 `minimax_tidy`：

| 参数 | 说明 |
| --- | --- |
| `action: "status"` | 只报告当前数量、家族数、会删多少与最近一次网关同步结果，不写文件 |
| `action: "sync"` | 立即从网关拉一次并对账（新增补入、下架删掉、然后整理），先备份 |
| `action: "tidy"`（默认） | 执行整理，先备份 |
| `action: "restore"` | 把最近一次整理前的备份写回去 |
| `dryRun: true` | 预演，不写文件 |
| `keepProviders` / `hideProviders` | 供应商偏好覆盖：优先保留 / 永不当代表的供应商 id |

插件 options（`magpie plugin options magpie-minimax-tidy '<json>'`）与工具参数同名，另有 `configPath` 可指定配置文件路径（默认 `~/.minimax/config.yaml`）。

## 状态文件

`~/.config/magpie-minimax-tidy/` 下保留：

- `config-<时间戳>.bak.yaml`：每次整理前的完整 config 备份；
- `last-tidy.json`：最近一次整理的时间、备份路径、整理前后的数量与被删 id 列表。

## 还原

```bash
# 工具：action=restore，或把备份拷回去
cp ~/.config/magpie-minimax-tidy/config-<时间戳>.bak.yaml ~/.minimax/config.yaml
```

还原后同样需要重启 MiniMax Code；如果想恢复成"全量发现"的样子，在 magpie 的 Agents 页对 MiniMax 重新接入一次即可。
