<p align="center">
  <img src="https://raw.githubusercontent.com/Ratel-pwn/magpie-dora-ssr/main/docs/dora.svg" width="76" height="76" alt="Dora SSR">
</p>

<h1 align="center">Dora SSR for Magpie</h1>

<p align="center">
  在 Dora 引擎中切换模型和路由组，使用 Magpie 分配的技能与指令，分析游戏截图。<br>
  <sub>Magpie models, skills and instructions for Dora SSR.</sub>
</p>

<p align="center">
  <a href="https://usemagpie.ai/p/github/Ratel-pwn/magpie-dora-ssr"><strong>在 Magpie 中打开</strong></a> ·
  <a href="#技能与指令">技能与指令</a> ·
  <a href="#版本与更新">版本与更新</a> ·
  <a href="#常见问题">常见问题</a>
</p>

## 安装与连接

在同一台电脑安装 [Dora SSR 桌面版](https://github.com/IppClub/Dora-SSR/releases) 和 [Magpie](https://usemagpie.ai/)（最低 `0.1.8055`），配好聊天模型。推荐支持工具调用的模型。

打开[插件详情](https://usemagpie.ai/p/github/Ratel-pwn/magpie-dora-ssr)，在 Magpie 中选择 **安装**。也可以在 **插件 → 发现** 搜索 `Dora`。

- GitHub 来源显示 **Dora SSR**，作者是 [Ratel-pwn](https://github.com/Ratel-pwn/magpie-dora-ssr)。
- npm 来源可能显示包名 [magpie-dora-ssr](https://www.npmjs.com/package/magpie-dora-ssr)，发布者是 **swishxnyx**。

两种来源对应同一个插件，安装一次即可。搜不到时，可在终端运行以下命令。

```sh
magpie plugin add "github:Ratel-pwn/magpie-dora-ssr"
```

**从旧版迁移**　如果已经安装了 `magpie-agent-dora`，请先按下方的[卸载步骤](#常见问题)移除旧版，再安装本插件。两个包都注册了 `dora`，请勿同时启用。

1. **初始化 Dora**　启动引擎，在[本机网页编辑器](http://127.0.0.1:8866/) 打开一次 **引擎配置 → Agent 配置 → 大模型 API**。无需在这里重复填写服务商密钥。
2. **选择可用模型**　在 Magpie 的 **Agent → 本机** 搜索 **Dora SSR**，打开接入开关，勾选模型或路由组。
3. **发送第一条消息**　等几秒，刷新 Dora 编辑器并打开项目。在输入框右下角的 **下一轮使用的模型配置** 中选取 `Magpie · 服务商/模型`。下一条消息就会用它，切换时可以保留对话。

| 在 Magpie 里选出可用模型 | 在 Dora 里切换下一轮的模型 |
| :---: | :---: |
| ![Dora SSR 接入开关与模型列表](https://raw.githubusercontent.com/Ratel-pwn/magpie-dora-ssr/main/docs/magpie-agent.png) [查看模型列表截图](https://github.com/Ratel-pwn/magpie-dora-ssr/blob/main/docs/magpie-agent.png) | ![同一段对话中先后使用 cedar 和 maple](https://raw.githubusercontent.com/Ratel-pwn/magpie-dora-ssr/main/docs/dora-models.png) [查看对话截图](https://github.com/Ratel-pwn/magpie-dora-ssr/blob/main/docs/dora-models.png) |

图中的 `cedar` 和 `maple` 是演示模型。你的列表取决于 Magpie 中勾选的模型和路由组。

## 技能与指令

保持 Magpie 桌面端或 `magpie serve` 运行。修改分配后，等几秒再在 Dora **新开任务**。

- **技能分配**　在 **资源库 → 技能** 选择技能，勾选 **Dora SSR**。支持直接分配和技能路由。
- **常驻指令**　在 **资源库 → 指令** 勾选 **Dora SSR**。只给 Dora 的要求写在专用补充指令里。

**分配范围**　技能和指令对 Dora 当前工作目录下的所有项目生效，使用其他模型时也会加载。要撤销分配，请在资源库取消勾选。只关闭模型接入开关会保留这些分配。

**工具限制**　分配技能不会给 Dora 增加外部工具。Dora 1.10.4 的内置 Agent 无法直接使用资源库中的 MCP 服务器。

### 推理与截图分析

- 在 Magpie 的 **Agent → 本机 → Dora SSR** 调整推理强度。设置仅对支持该功能的模型生效。
- 在 Dora 中选择支持图片输入的 Magpie 模型。调用 `analyze_image` 时，图片会经网关发给所选模型或路由组。

## 版本与更新

**2026 年 12 月 30 日**，[上游插件 v0.1.0](https://github.com/Eazzzzhou/magpie-agent-dora/releases/tag/v0.1.0) 发布时，Dora 官方版本为 [v1.10.4 修订版 6](https://github.com/IppClub/Dora-SSR/commit/9501937d8fa52d3ffe6c79bf9cc8409ac6ba5493)（`1.10.4.6`）。本仓库保留了上游的模型和路由组接入，新增技能、指令、推理强度和图片分析配置。

| 环境 | 兼容情况 |
| --- | --- |
| Windows x64 | 已在 **Dora SSR 1.10.4.5** 和 **Magpie 0.1.8108** 上验证安装与模型同步。修订版 6 已核对相关源码，尚未实机验证。 |
| macOS、Linux | 已覆盖配置路径测试，尚未实机联调。 |
| 其他环境 | 插件依赖同机桌面版的数据库和工作目录，暂不支持在线 Studio、移动端或跨设备网关。 |

- **更新插件**　在 Magpie 的 **插件 → 已安装** 打开 Dora SSR，可手动更新或开启自动更新。固定到特定提交的安装不会跟随 `main` 更新。
- **升级 Dora**　引擎与插件分别更新。升级引擎后，先打开一次 **大模型 API**，再确认模型列表和新任务中的技能。若模型表结构不兼容，插件会暂停写入。
- **后续适配**　若 Dora 开放 MCP 客户端配置，可通过资源库为 Dora 分配 MCP 服务器。若引擎提供原生指令接口，可用它替代当前通过常驻技能加载指令的方式。

## 常见问题

<details>
<summary><strong>找不到 Dora SSR，或 Dora 里没有模型</strong></summary>

在 Magpie 的 **Agent → 本机** 点击搜索框旁的 **重新检测本机的 Agent**。确认接入开关已开、至少勾选一个模型，并在 Dora 打开过大模型 API。若仍未显示，可检查以下状态。

```sh
magpie plugin list
magpie dora
```

同名的手动配置优先。修改可见模型后，需刷新 Dora 编辑器。

</details>

<details>
<summary><strong>技能已勾选，为什么新任务里没有生效？</strong></summary>

确认 Magpie 正在运行，且 Dora 当前工作目录允许在 `.agent/skills` 创建目录链接。若存在同名目录，插件会保留原目录。项目自己的同名技能优先于用户技能。插件不会把 Dora 本地原有的技能自动导入 Magpie。

</details>

<details>
<summary><strong>如何用命令行操作或从本地源码安装？</strong></summary>

| 操作 | 命令 |
| --- | --- |
| 连接 | `magpie dora provider magpie` |
| 设置推理强度 | `magpie dora effort high` |
| 断开模型 | `magpie dora disconnect` |

`dora` 也可写成 `dora-ssr` 或 `dorassr`。从源码安装时，在包含 `package.json` 的目录执行 `magpie plugin add .`。Magpie 直接加载该目录，请保留它并自行更新源码。

</details>

<details>
<summary><strong>如何保护密钥、停用或卸载插件？</strong></summary>

插件使用本机网关密钥。不要分享 `~/.config/magpie-dora/connection.json`、`dora.db` 或带密钥的截图。需要自定义参数时，请另建配置。手动编辑托管配置后，插件会停止管理该行，断开时其中的网关密钥也可能保留。

1. 保持插件运行，在资源库取消 Dora 的技能和指令分配。
2. 在 Magpie 中关闭 Dora 的接入开关。等几秒，确认 `.agent/skills` 中插件创建的链接已移除，刷新 Dora 检查模型列表。
3. 在 **插件 → 已安装** 中停用或移除插件。若已提前停用，可先重新启用再完成清理。

</details>

## 鸣谢与许可

感谢 [@Eazzzzhou](https://github.com/Eazzzzhou) 开源 [Eazzzzhou/magpie-agent-dora](https://github.com/Eazzzzhou/magpie-agent-dora)，提供了模型接入、配置同步和演示截图。本插件从[扩展分支](https://github.com/Ratel-pwn/magpie-agent-dora)独立发行，由 [Ratel-pwn](https://github.com/Ratel-pwn) 维护。

插件采用 [MIT 许可](LICENSE)。图标来自 [Dora SSR](https://github.com/IppClub/Dora-SSR/blob/7cfddd247b991a051cf315f2eaf98de9f38f491c/Docs/static/img/site/logo.svg)，见 [图标许可](LICENSE-Dora.txt)。开发与测试请参阅[开发指南](docs/development.md)。
