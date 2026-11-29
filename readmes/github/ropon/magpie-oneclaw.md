# OneClaw for Magpie

在 Magpie 左侧打开 **插件 → OneClaw**。Agent 展开显示的行也可以从菜单选择 **OneClaw 用量与会话**。页面默认打开本地用量，也可以切换到会话或模型。OneClaw 直连模型时同样可以读取这些本地记录。

## 安装

在 Magpie 的「插件 → 发现」搜索 **OneClaw**。也可以在 **添加插件** 输入 `github:ropon/magpie-oneclaw`，或运行：

```sh
magpie plugin add github:ropon/magpie-oneclaw
```

需要一个带 `oneclaw-management.mjs` 的 OneClaw Desktop 构建。插件在 macOS 上会自动查找 `/Applications/OneClaw.app`。其他安装位置可在插件选项里设置 `oneclawResources` 为安装包的 Resources 目录。对于尚未包含管理入口的 OneClaw 安装包，可以使用带管理入口的 OneClaw 源码检出。

源码检出需已安装 OneClaw 依赖。在 Magpie 的插件选项填写绝对路径：

```json
{
  "oneclawSource": "/path/to/OneClaw",
  "nodeExecutable": "/path/to/node",
  "profile": "/path/to/oneclaw-profile"
}
```

Node 需 22.19 或更新。省略 `profile` 时使用 OneClaw 默认 profile 或当前环境的 `ONECLAW_HOME`。服务默认绑定本机 3479，端口冲突时可用 `port` 调整。

## 在 Agent 页面接入 OneClaw

在 **Agent → OneClaw** 选择 Magpie 网关模型。支持此接入的 OneClaw 构建会从默认 profile 的 `~/.oneclaw/config/magpie-agent.json` 读取本地网关和模型，使用它作为默认模型。为特定会话显式选择的账号仍然有效。在 Magpie 的 Agent 页面选「默认」会撤掉网关接入，并恢复 OneClaw 自己的默认账号。如果该账号本身指向 Magpie，请求仍会经过 Magpie 网关。

通过 Agent 接入发送的模型请求会以 **OneClaw** 归入 Magpie 的原生「用量」，可在「请求」里按 Agent 和日期筛选。「会话」和「上下文」使用 OneClaw 随请求发送的会话标识。查看请求正文取决于 Magpie 的隐私与记录设置。

**插件 → OneClaw** 读取 OneClaw 自己的会话与用量日志。模型直连和通过网关时，这些日志都照常写入。已有历史、直连用量和已保存的提示词详情都可在这里查看。插件的 `profile` 选项选择管理页读取的 profile，Agent 连接使用标准 profile。

带 OneClaw 本地会话读取器的 Magpie 构建还可在 **设置 → 隐私 → Agent 会话历史** 允许读取 OneClaw。授权后，直连用量会以 OneClaw 出现在原生 **用量 → 请求**，会话也会出现在原生列表。这项能力取决于 Magpie 宿主的版本。Agent 行的 Logo 随插件一起安装，首次显示也可离线使用。

Agent 行选模型需要带 Magpie Agent 接入的 OneClaw Desktop 或非交互 CLI 构建。仅具备 `oneclaw-management.mjs` 的构建可以使用管理页。

## 在官方 Magpie 同步直连用量

在 **插件 → OneClaw → 用量** 选时间范围，点击 **同步直连用量到 Magpie**。然后打开 Magpie 的 **用量 → 请求**，按 **OneClaw** 筛选。重复同步同一范围不会重复计数。兼容的 OneClaw 构建和支持用量上报接口的 Magpie 就可以用，模型继续沿用 OneClaw 中的连接。

插件把请求时间、模型、Token、状态等统计字段写到本机 Magpie 账本。消息、提示词、凭据和项目路径留在 OneClaw。插件会跳过 Magpie 网关请求、已有本地索引，以及来源或用量不足以确认的旧记录。更换或删除账号后，如果旧日志的端点指纹已无法与配置核对，相应记录仍可在插件页查看。

## 功能

- **模型**：添加或编辑自定义模型，设默认账号，从 Magpie 网关的模型目录选模型。模型配置和凭据由 OneClaw 保存。
- **用量**：今天、最近 7 天、最近 30 天、全部和指定日期。也可以点每日用量图跳到当天。日期按 OneClaw 宿主的本地时区计算。
- **会话**：按标题或项目路径搜索，浏览历史消息、工具名称和结果。会话里的「提示词详情」展示已保存的系统上下文、请求来源和变更摘要，用户原文在消息列表中。

插件根据需要调用本地管理进程。已保存的用量和会话可以在 OneClaw Desktop 关闭时读取。启用 Magpie Web 页面访问时，能打开此插件页的已认证用户也可以访问该机器上选定的 OneClaw profile。

## English

Install `github:ropon/magpie-oneclaw` in Magpie. Select a gateway model in **Agent → OneClaw** with a compatible OneClaw build to use Magpie's native usage, request, and session views. Open **Plugins → OneClaw** to edit native model accounts or browse local usage and conversation history, including saved prompt context.
