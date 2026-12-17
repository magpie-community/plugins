# magpie-centfox

Centfox 官方维护的 Magpie 插件，为 [Centfox Desktop](https://github.com/aicentos/centfox) 提供 Magpie Agent 集成。在 Magpie 的 Agents 页打开 Centfox，Magpie 的模型就会出现在 Centfox 里，关掉即移除；同时通过 Library 向 Centfox 分发全局指令、MCP 服务器和 Skills。

> **状态：待发布。** 插件源码目前随 Centfox 主仓库的 `packages/magpie-centfox/` 开发；独立仓库 `aicentos/magpie-centfox`、npm 包 `magpie-centfox` 与 Magpie 发现页收录尚未完成。发布前请按下面「源码本地安装」使用，不要在 Magpie 发现页里找它。

## 功能

- 使用 Centfox 出厂图标，并内嵌在插件中；显示图标不依赖网络。
- 将 Magpie Library 的全局指令写入 Centfox 的 `~/.centfox/agent/AGENTS.md`。
- 将 MCP 服务器分发到 `~/.centfox/agent/mcp.json`，Skills 分发到 `~/.centfox/skills/`。
- 在 Agents 页开关 Centfox 时，把 Magpie 的模型（含路由组）写进 Centfox 的模型配置，关掉即原样还原。
- 为 Centfox 注册专属识别标记（`ua: ["centfox"]`，请求带 `User-Agent: Centfox`），供 Magpie 区分来自 Centfox 的请求。
- 沿用 Magpie 的资源分配、冲突处理和撤回机制。

Magpie 是 Centfox 使用 Magpie 模型的唯一入口：Centfox 设置里的 Magpie 一行只展示是否已接入，不再提供开关。

## 安装

发布到 npm 后：

```sh
magpie plugin add npm:magpie-centfox
```

然后到 Magpie 的 Agents 页打开 Centfox。

源码本地安装（在 Centfox 主仓库里）：

```sh
bun install
bun run --cwd packages/magpie-centfox build
magpie plugin add packages/magpie-centfox
```

## 配置

在 Magpie 的 Library 页面选择 Centfox 作为资源接收方：

| Library 资源 | Centfox 路径                  |
| ------------ | ----------------------------- |
| 全局指令     | `~/.centfox/agent/AGENTS.md`  |
| MCP 服务器   | `~/.centfox/agent/mcp.json`   |
| Skills       | `~/.centfox/skills/`          |

MCP 使用 `mcpServers` 配置格式。资源由 Magpie Library 管理；通过 Magpie 撤回分配后，插件不再向 Centfox 提供对应资源。

### 模型接入

在 Magpie 的 Agents 页打开 Centfox 后，插件会在 `~/.centfox/agent/models.json` 中写入整条 `providers.magpie`（标记为 `source: "magpie"`），包含本机网关地址、Centfox 专属密钥和 Magpie 提供的全部模型；Magpie 的模型列表变化时会自动更新。关掉 Centfox 时，Magpie 把这一条还原成打开前的样子。

请求按 Centfox 专属密钥归到 Centfox 名下，并附带 `User-Agent: Centfox`。在 Centfox 的模型选择器里选择 Magpie 的模型即可使用，无需重启 Centfox。

## 兼容性

需要 Centfox 0.1.7 及以上版本。Centfox 从这个版本起认得 Magpie 写入的模型配置，并把 Magpie 作为唯一入口：之前在 Centfox 设置里启用的 Magpie 会在升级后首次启动时移除，并弹窗提示改在 Magpie 中接入。更早的 Centfox 会把这条配置里的密钥挪走，Magpie 会因此认为连接已被改动。

插件使用 Centfox 默认目录 `~/.centfox/agent` 与 `~/.centfox/skills`。旧目录和自定义目录（`CENTFOX_HOME` / `CENTFOX_CONFIG_DIR` 覆盖）需要由用户自行迁移或管理。

## 发布

待办（发布前逐项完成）：

1. 建独立仓库 `aicentos/magpie-centfox`，把本包内容同步过去并打 `magpie-plugin` topic。
2. 发布 npm 包 `magpie-centfox`（改 `package.json` 的 `version`，运行构建并把 `dist/` 一起提交——Magpie 从 GitHub 发现插件时读的是仓库里的 `dist/`）。
3. 向 `magpie-community/plugins` 的 `registry.json` 提交收录条目，合并并等发现页清单刷新后，用户才能在发现页搜到。

## 鸣谢

本插件改编自 Astravia 团队的 [magpie-astravia](https://github.com/maomaochong-ai/magpie-astravia)（MIT，版权归 wshiqyuan 与 maomaochong-ai），agent 描述符、`connect()` 模型映射与测试布局都沿用其做法，身份、路径、图标与文案换成 Centfox 自己的。详见 [NOTICE](NOTICE)。

## 许可证

本项目采用 [MIT License](LICENSE)。Centfox 图标取自 Centfox Desktop 仓库的出厂图标 `apps/desktop/build/icon.png`（缩放到 256px 后内联），来源说明见 [assets/README.md](assets/README.md)。
