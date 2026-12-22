# Olem for Magpie

Olem 帮助编程助手在本地检索代码、查找调用方、修改文件并运行相关测试。通过 Magpie 侧栏，你可以管理 Claude Code、Codex、Antigravity、DeepSeek Harness 和 Pi 的直连配置，检查连接并查看项目节省量。模型请求仍按 Magpie 原有设置路由。

- [Olem 官网 · olemer.com](https://olemer.com/) 提供安装指南、工具演示和交互式 A/B 实测结果，可以按宿主与任务场景查看数据。
- [GitHub 源码仓库 · SuperGness/olem](https://github.com/SuperGness/olem) 包含 Rust 引擎、Magpie 插件源码和测试。这里可以[查看版本更新](https://github.com/SuperGness/olem/releases)或[反馈问题](https://github.com/SuperGness/olem/issues)。

[在 Magpie 中打开](https://usemagpie.ai/p/@olemer/magpie) · [npm](https://www.npmjs.com/package/@olemer/magpie) · [下载 ZIP](https://github.com/SuperGness/olem/releases?q=magpie-v) · [English](#english)

![在 Magpie 侧栏管理五种编程助手](https://raw.githubusercontent.com/SuperGness/olem/main/assets/magpie/hosts.png)

## 安装

在 Magpie 的 **插件 → 发现** 中搜索 `@olemer/magpie`，核对发布者和仓库地址后点击安装。也可以直接执行以下命令。

```sh
magpie plugin add @olemer/magpie
```

macOS 如果没有把 `magpie` 加入 PATH，可以使用应用内的命令。

```sh
/Applications/magpie.app/Contents/MacOS/magpie plugin add @olemer/magpie
```

从 ZIP 安装时，先校验下载包的 SHA-256，解压到固定位置，再把包含 `package.json` 和 `index.mjs` 的目录绝对路径传给 `magpie plugin add`。从源码安装时，在仓库根目录运行 `magpie plugin add "$PWD/npm/magpie"`，Windows PowerShell 用 `magpie plugin add (Resolve-Path .\npm\magpie).Path`。Magpie 直接加载本地文件夹，请保留该目录，确保当前用户可以写入插件的 `page` 子目录。同一台机器只需选择一种安装方式。

1. 打开 Magpie 侧栏的 **插件 → Olem**。首次打开时，插件会生成随机页面标识 `pageId`，保存到插件选项后重新加载宿主。无需在资源库另建 MCP 服务。
2. 在 **宿主接入** 中选择编程助手。没有可用程序时，点击 **下载并预览**，由 Magpie 自带的 Bun 从 npm 获取 `@olemer/cli@latest`。预览会使用下载缓存，确认后 Olem 安装器才会写入正式程序和宿主配置。
3. 选择工具模式和工作流规则。Claude Code 和 Pi 可以单独设置命令改写。核对路径、操作和冲突后确认，重启对应宿主。Codex 用户请通过 `/hooks` 审核变更的钩子。
4. 选择 Magpie 资源库里的项目，或输入 **运行 Magpie 的电脑** 上的绝对路径，例如 `~/code/cart`。项目选择只在当前页面生效。留空时仍可管理宿主。

## 配置范围

- **接入和移除** 每次处理一个宿主的全局配置。已有项目级设置保持不变。DSH 默认处理已检测到的配置，未检测到时使用 `desktop` 和 `web`。先用 `--dry-run` 生成预览，最近一次预览在五分钟内可确认一次。确认前重新检查资源库归属和 CLI 计划。插件不会自动停用第三方工具。
- **重复接入** 如果 Magpie 资源库已经给同一宿主全局分配了 Olem，先在资源库的 MCP 页面取消该宿主的分配，刷新后再由插件接入。单独给某个项目分配的服务会列在变更预览中，插件会保留这些配置。若希望继续由资源库负责，保留原分配即可。建议用 `magpie library mcp router olem direct` 让名为 `olem` 的服务单独直连。共享路由可能丢失项目目录、线程和窗口标识，导致新会话第一次读文件只看到缓存命中。其他 MCP 服务可以继续共享。
- **检查更新** 会访问 Olem 的 GitHub Releases。确认升级时固定预览中的版本，通过 `olem update --no-refresh` 校验并替换程序。已有宿主配置保持不变，可在健康检查中查看哪些需要重新配置。Homebrew 等外部安装按页面提示使用原包管理器升级。
- **更新插件** 在 Magpie 的插件管理页更新。npm 安装可用 `magpie plugin autoupdate @olemer/magpie on` 开启自动更新。用 ZIP 安装时，请将新版本解压到原来的目录。页面里的 **检查更新** 只更新 Olem CLI。
- **移除插件** 可在 Magpie 中停用或移除页面，也可运行 `magpie plugin rm @olemer/magpie`。本地安装请把包名换成安装时的绝对路径。宿主直连仍可使用。若也要移除宿主接入，请先在对应宿主的管理页选择 **移除接入**，或执行 `olem uninstall --host codex` 等命令。程序和本地索引保留。

## 用量与诊断

![用量页示例，截图中的项目和会话均为测试数据](https://raw.githubusercontent.com/SuperGness/olem/main/assets/magpie/usage.png)

项目净节省量以当前工作树最近最多 50,000 条事件为基础，扣除补读和日志变长带来的额外字节，可以为负。Token 数量按 CLI 报告的字节比例估算。近七天调用占比只统计 Claude Code、Codex 和 Pi 当前项目的明确请求，可能由钩子改写的调用单列。宿主实测用量来自扫描到的日志，可能跨项目和时间段。没有可用数据时页面会说明原因。

健康检查使用 `olem doctor --json` 获取程序位置、MCP 工具定义大小、冲突、钩子和守护进程状态。仓库源码提供 `global_mode` 和 `global_policy`，项目覆盖的规则仍在 `policy` 中。已发布版本没有报告全局模式时，插件通过安装预览读取。建议使用 Olem v0.1.15 或更新版本以查看完整统计。旧版本的缺失数据不会记作零。

## 插件选项与权限

可在 Magpie 的插件选项中设置以下字段。`pageId` 由插件自动管理。

| 字段 | 用途 | 默认值 |
| --- | --- | --- |
| `binary` | 可信 Olem 可执行文件的绝对路径 | 先查 PATH，然后查 `OLEM_INSTALL_DIR` 和常用安装目录 |
| `workspace` | 页面初次打开时选中的项目路径 | 留空 |
| `port` | 本地管理服务端口，冲突时改为其他空闲端口 | `17392` |

插件按当前系统用户的权限执行 Olem，仅监听 `127.0.0.1`。成功绑定端口后，服务通过 Magpie 加载的临时页面文件 `page/.olem-*.js` 提供本次会话的凭据。请勿分享这些文件或公开托管插件目录。服务重启后，旧凭据立即失效，请从 Magpie 重新打开插件。若端口被占用，入口会提示重试，持续冲突时可修改 `port`。

管理接口校验主机、来源和会话凭据。通过 Magpie Web 打开时，已登录的页面可以经 Magpie 自带的服务代理管理 **服务端电脑** 上的 Olem。只向可信管理员开放 Magpie Web。插件没有模型供应商、网关中间件或新的 MCP 工具，也不需要 Magpie 的用量和账号读取权限。

本地服务读取 `library.json` 中的项目目录和 MCP 分配关系，不写入该文件。用量页面只接收聚合统计，不返回会话正文、调用参数、日志样本路径或服务器凭据。首次下载、检查更新与升级需要网络。页面运行无需额外安装前端依赖。

## English

Olem for Magpie manages direct MCP connections for Claude Code, Codex, Antigravity, DeepSeek Harness and Pi. It shows connection health, estimated savings per project and token totals from available agent logs. The interface is in Chinese. The screenshots use demo data.

- [Olem website · olemer.com](https://olemer.com/) has setup guides, tool demos and interactive benchmarks by agent and task.
- [GitHub repository · SuperGness/olem](https://github.com/SuperGness/olem) contains the Rust engine, Magpie plugin and tests. Browse [releases](https://github.com/SuperGness/olem/releases) or [report an issue](https://github.com/SuperGness/olem/issues).

1. [Open in Magpie](https://usemagpie.ai/p/@olemer/magpie) or run `magpie plugin add @olemer/magpie`. Open **Plugins → Olem**. No separate MCP entry is needed in the Library.
2. Select an agent. If the Olem CLI is missing, choose **下载并预览** to download it from npm and preview the changes. Confirm only after reviewing the file list. Restart the agent and review new Codex hooks with `/hooks`.
3. Choose a project on the machine running Magpie to view its usage. Changes to agent connections apply to the current user across projects. Existing project settings are preserved.

The local service runs with your user permissions. It needs write access to the plugin’s `page` directory. Each service instance creates a fresh session key in a temporary `page/.olem-*.js` file. Keep these files private and reopen the page after the service restarts. Only grant trusted administrators access to Magpie Web. The page receives aggregate usage statistics. It does not need your model credentials. Removing the plugin leaves agent connections intact. To remove one, choose **管理 → 移除接入** first.

Magpie updates the plugin separately from the CLI. For npm installations, use `magpie plugin autoupdate @olemer/magpie on` to opt in. For local installations, replace the extracted files in the same folder.

## 开发与测试

从仓库根目录执行。集成测试使用临时用户目录，`OLEM_TEST_BINARY` 可以指定待测程序。

```sh
cargo build --locked -p olem-cli
npm --prefix npm/magpie test
npm --prefix npm/magpie ci --ignore-scripts
npm --prefix npm/magpie run test:browser
```

浏览器测试默认用本机 Chrome。要验证 WebKit，可以在 `npm/magpie` 中执行 `npx playwright-core install webkit`，随后运行 `MAGPIE_TEST_BROWSER=webkit npm run test:browser`。测试通过仅允许脚本的沙箱框架加载真实页面和本地服务，使用模拟的 Magpie 选项及命令结果。在仓库根目录执行 `python3 scripts/magpie_release.py` 可生成 ZIP、npm TGZ 和校验文件。发布与重试步骤见[维护说明](https://github.com/SuperGness/olem/blob/main/docs/magpie-release.md)。

参考 [Magpie 页面插件接口](https://usemagpie.ai/docs/plugins#pages) 和 [MCP 路由文档](https://github.com/yetone/magpie/blob/v0.1.7036/docs/subsystems/mcp-router.md)。
