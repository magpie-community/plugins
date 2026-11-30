# OneClaw for Magpie

在 Magpie 左侧打开 **插件 → OneClaw**。Agent 展开显示的行也可以从菜单选择 **OneClaw 用量与会话**。页面默认打开本地用量，也可以切换到会话或模型。OneClaw 直连模型时同样可以读取这些本地记录。

## 安装

在官方 Magpie 的「插件 → 发现」搜索 **OneClaw**。也可以在 **添加插件** 输入 `github:ropon/magpie-oneclaw`，或运行：

```sh
magpie plugin add github:ropon/magpie-oneclaw
```

安装支持 Magpie 管理的 OneClaw Desktop，打开一次，再进入 Magpie 的 **插件 → OneClaw**。插件会自动查找应用和其自带的运行环境，并读取当前系统用户的 OneClaw 默认数据。macOS 支持常用应用目录和系统已注册的应用，Windows 支持常用安装目录和 OneClaw 安装器登记的目录。

如果插件提示已找到 OneClaw 但需要更新，请换用包含 Magpie 管理入口的安装包。测试构建以是否包含该入口为准。

<details>
<summary>开发者和特殊部署选项</summary>

可用 Magpie CLI 设置高级选项。下例适用于依赖已安装的 OneClaw 源码检出，Node 需 22.19 或更新：

```sh
magpie plugin options github:ropon/magpie-oneclaw '{"oneclawSource":"/path/to/OneClaw","nodeExecutable":"/path/to/node","profile":"/path/to/oneclaw-profile"}'
```

`oneclawResources` 可指定特殊安装包的 Resources 目录。`profile` 可切换数据目录，省略时按 OneClaw 的默认规则读取。服务默认绑定本机 3479，发生端口冲突时可用 `port` 调整。安装了固定版本的用户需要在命令中填写完整插件标识。

</details>

## 在 Agent 页面接入 OneClaw

在 **Agent → OneClaw** 选择 Magpie 网关模型。支持此接入的 OneClaw 构建会从默认 profile 的 `~/.oneclaw/config/magpie-agent.json` 读取本地网关和模型，使用它作为默认模型。为特定会话显式选择的账号仍然有效。在 Magpie 的 Agent 页面选「默认」会撤掉网关接入，并恢复 OneClaw 自己的默认账号。如果该账号本身指向 Magpie，请求仍会经过 Magpie 网关。

通过 Agent 接入发送的模型请求会以 **OneClaw** 归入 Magpie 的原生「用量」，可在「请求」里按 Agent 和日期筛选。「会话」和「上下文」使用 OneClaw 随请求发送的会话标识。查看请求正文取决于 Magpie 的隐私与记录设置。

**插件 → OneClaw** 读取 OneClaw 自己的会话与用量日志。模型直连和通过网关时，这些日志都照常写入。已有历史、直连用量和已保存的提示词详情都可在这里查看。插件的 `profile` 选项选择管理页读取的 profile，Agent 连接使用标准 profile。

Agent 行选模型需要带 Magpie Agent 接入的 OneClaw Desktop 或非交互 CLI 构建。仅具备 `oneclaw-management.mjs` 的构建可以使用管理页。Agent 行的 Logo 随插件安装，可离线显示。

## 在官方 Magpie 同步直连用量

在 **插件 → OneClaw → 用量** 选时间范围，点击 **同步直连用量到 Magpie**。然后打开 Magpie 的 **用量 → 请求**，按 **OneClaw** 筛选。重复同步同一范围只计一次。模型继续沿用 OneClaw 中的连接。

可在同一页打开 **自动同步直连用量**。开关默认关闭，开启后会立即同步，随后由 Magpie 插件进程每 10 分钟检查最近 7 天。离开插件页后仍可继续同步，页面显示上次时间、新增数、跳过数和错误。首次补较早历史可手动按指定日期或全部同步。

插件把请求时间、模型、Token、状态等统计字段写到本机 Magpie 账本。消息、提示词、凭据和项目路径留在 OneClaw。插件会跳过 Magpie 网关请求、已有本地索引，以及来源或用量不足以确认的旧记录。更换或删除账号后，如果旧日志的端点指纹已无法与配置核对，相应记录仍可在插件页查看。

## 接入方式和功能

| 能力 | 使用入口和实现方式 |
| --- | --- |
| Agent 注册、Logo、网关模型切换 | **Agent → OneClaw**。插件声明 Agent，Magpie 写入 OneClaw 的网关配置。 |
| 直连用量和原生 Agent 筛选 | **用量 → 请求**。插件通过 Magpie 的本机用量上报接口写入去重后的统计，可按 OneClaw 筛选。 |
| 本地模型、完整用量、会话和提示词 | **插件 → OneClaw**。插件调用 OneClaw 的本机管理入口，直连会话和提示词在这里查看。 |
| 原生会话与上下文 | OneClaw 走 Magpie 网关时，Magpie 可用随请求发送的会话标识归集。官方插件接口目前仅能将直连统计写入原生请求账本。 |

- **模型**：添加或编辑自定义模型，设默认账号，从 Magpie 网关的模型目录选模型。模型配置和凭据由 OneClaw 保存。
- **用量**：今天、最近 7 天、最近 30 天、全部和指定日期。也可以点每日用量图跳到当天。日期按 OneClaw 宿主的本地时区计算。
- **会话**：按标题或项目路径搜索，浏览历史消息、工具名称和结果。会话里的「提示词详情」展示已保存的系统上下文、请求来源和变更摘要，用户原文在消息列表中。

插件页跟随 Magpie 的浅色、深色和强调色。用量页打开时先显示可用的最近 7 天汇总，再读取 OneClaw 最新记录。写入 Magpie 本地缓存的只有汇总数字、模型统计和每日趋势；请求详情和会话正文仍从 OneClaw 读取。使用页面右上角的「刷新」可以重新读取当前范围。

插件根据需要调用本地管理进程。已保存的用量和会话可以在 OneClaw Desktop 关闭时读取。启用 Magpie Web 页面访问时，能打开此插件页的已认证用户也可以访问该机器上选定的 OneClaw profile。

## English

Install `github:ropon/magpie-oneclaw` in Magpie. Open **Plugins → OneClaw** to edit model accounts, view daily usage, and browse local history and prompt context. Sync a date range manually or enable background sync to see confirmed direct calls under **Usage → Requests → OneClaw**. **Agent → OneClaw** also supports optional gateway model routing with a compatible OneClaw build.
