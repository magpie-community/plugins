# Olem for Magpie

Olem 帮助编程助手在本地检索代码、查找调用方、修改文件，并在隔离快照中运行测试或命令。通过 Magpie 侧栏，你可以查看所有已知项目的节省量和运行状态，按项目筛选，或管理 Claude Code、Codex、Antigravity、DeepSeek Harness 和 Pi 的直连配置。模型请求仍按 Magpie 原有设置路由。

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
4. 已安装 Olem 时，默认打开 **全局概览**。点击项目行查看详情，或用 **筛选项目** 选择已有项目、输入运行 Magpie 的电脑上的路径，例如 `~/code/cart`。点击 **返回全局** 可清除筛选。项目选择仅对当前页面生效，宿主接入范围保持不变。

## 从 Magpie 资源库迁移

在 **插件 → Olem → 宿主接入** 找到标有 **资源库** 的编程助手，点击 **迁移**。选择工具模式和规则，点 **预览迁移**，核对服务、保留的分配和文件后点 **确认迁移**。完成后重启对应的编程助手。Codex 用户还需在 `/hooks` 中审核钩子。后续可在同一页面点 **管理** 调整配置。

![在 Magpie 中预览 Codex 迁移，截图来自隔离的演示环境](https://raw.githubusercontent.com/SuperGness/olem/main/assets/magpie/migration.png)

例如，资源库把 `olem` 同时分配给 Codex 和 Claude Code。迁移 Codex 后，Codex 直接启动 Olem 并使用原生钩子，Claude Code 继续由资源库管理。即使移除了最后一个全局分配，服务条目仍保留。其他 MCP 服务、共享路由开关和模型路由保持原样。

- **迁移范围** 仅处理所选宿主的全局 Olem 分配，支持共享路由、直连和可识别的别名。已有的项目分配会列在预览中并保留。如果某个项目仍重复接入，请在资源库中单独核对。自定义启动参数和环境变量保留在原条目中，不复制到原生配置。
- **多台电脑** Olem 直连写入运行 Magpie 的电脑。若通过 Magpie 同步资源库，分配变更可能同步到其他电脑。迁移期间请勿同时编辑或同步资源库。
- **确认与恢复** 插件先在 Magpie 配置目录的 `olem-migrations/` 保存原分配，然后调用 Magpie 的 `library mcp agents`，再由 Olem 安装并检查直连和钩子。同步、安装或检查失败时会尝试恢复原配置。若操作中断或有文件被同时修改，请核对提示中的文件及备份，在资源库中按 `before` 列表恢复所需分配，避免与已有直连重复。分配备份只记录时间、宿主、服务名及变更前后的宿主列表。
- **不迁移** 可以随时在确认前选择 **保留资源库管理**。共享路由可能丢失项目目录、线程和窗口标识，导致新会话第一次读文件只看到缓存命中。继续由资源库管理时，可用 `magpie library mcp router olem direct` 让名为 `olem` 的服务单独直连。

迁移需要当前 Magpie 提供 `MAGPIE_EXE` 和 `library mcp show`、`library mcp agents` 命令。遇到同名的远程服务、自定义包装命令、缺失的宿主或无法核对的分配时，先检查资源库。也可在资源库的 MCP 页面仅取消对应宿主的全局分配，刷新插件后再接入。

## 配置范围

- **接入和移除** 每次处理一个宿主的全局配置。已有项目级设置保持不变。DSH 默认处理已检测到的配置，未检测到时使用 `desktop` 和 `web`。先用 `--dry-run` 生成预览，最近一次预览在五分钟内可确认一次。确认前重新检查资源库归属和 CLI 计划。插件不会自动停用第三方工具。
- **检查更新** 会访问 Olem 的 GitHub Releases。确认升级时固定预览中的版本，通过 `olem update --no-refresh` 校验并替换程序。已有宿主配置保持不变，可在健康检查中查看哪些需要重新配置。Homebrew 等外部安装按页面提示使用原包管理器升级。
- **更新插件** 在 Magpie 的插件管理页更新。npm 安装可用 `magpie plugin autoupdate @olemer/magpie on` 开启自动更新。用 ZIP 安装时，请将新版本解压到原来的目录。页面里的 **检查更新** 只更新 Olem CLI。
- **移除插件** 可在 Magpie 中停用或移除页面，也可运行 `magpie plugin rm @olemer/magpie`。本地安装请把包名换成安装时的绝对路径。宿主直连仍可使用。若也要移除宿主接入，请先在对应宿主的管理页选择 **移除接入**，或执行 `olem uninstall --host codex` 等命令。程序和本地索引保留。

## 用量与诊断

![全局概览与项目明细，截图使用本地开发版和演示数据](https://raw.githubusercontent.com/SuperGness/olem/main/assets/magpie/overview.png)

**项目范围** 包括 Olem 已登记的工作树和 Magpie 资源库中的项目，不扫描整个磁盘。旧版未登记的 Git 仓库可以通过筛选项目读取已有统计，或在新版中使用一次 Olem。重复目录和同一工作树的子目录会自动合并。无法访问的项目会单独提示。点击右上角刷新按钮可以重新统计。

**净节省量** 对每个工作树取最近最多 50,000 条本地事件，扣除补读和日志变长带来的额外字节，结果可以为负。全局先汇总字节再估算 Token，因此可能与各项目分别取整后相加略有差异。统计库读取失败的项目不参与汇总。

**工具使用情况** 全局概览和单个项目都按工具列出近 7 天的调用次数、宿主分布和本地事件的净节省量。MCP 的 `olem_exec` 和命令行的 `olem exec` 都计入命令执行。补读开销计入代码检索。横线表示缺少数据，0 表示统计结果为零。调用次数和净节省量的统计范围不同，不能直接相除来估算单次收益。

**近 7 天直接调用占比** 按 Claude Code、Codex、Pi、Antigravity 和 DeepSeek Harness 的工具请求计算。每次请求只归属一个项目。缺少时间或工作目录的请求，以及可能由钩子改写的调用，单独列出，不计入占比。宿主报告的 Token 用量来自可读取的宿主日志，可能跨项目和时间段，在全局概览中单独展示。

**健康检查** 在全局范围检查程序路径、宿主接入、钩子和各仓库的守护进程。同一仓库的多个工作树共享进程，按需启动属于正常状态。选中项目后还会检查项目配置、覆盖规则和冲突。

全局概览需要 CLI 的 `gain` 和 `doctor` 均支持 `--global` 和 `--projects-stdin`。旧版 CLI 仍可管理宿主、筛选单个项目和查看它支持的统计。未安装 CLI 时，插件会先显示宿主接入页，不会自动下载程序。

## 插件选项与权限

可在 Magpie 的插件选项中设置以下字段。`pageId` 由插件自动管理。

| 字段 | 用途 | 默认值 |
| --- | --- | --- |
| `binary` | 可信 Olem 可执行文件的绝对路径 | 先查 PATH，然后查 `OLEM_INSTALL_DIR` 和常用安装目录 |
| `workspace` | 可选的默认项目路径。留空或目录不可用时打开全局概览 | 留空 |
| `port` | 本地管理服务端口，冲突时改为其他空闲端口 | `17392` |

插件按当前系统用户的权限执行 Olem，仅监听 `127.0.0.1`。成功绑定端口后，服务通过 Magpie 加载的临时页面文件 `page/.olem-*.js` 提供本次会话的凭据。请勿分享这些文件或公开托管插件目录。服务重启后，旧凭据立即失效，请从 Magpie 重新打开插件。若端口被占用，入口会提示重试，持续冲突时可修改 `port`。

管理接口校验主机、来源和会话凭据。通过 Magpie Web 打开时，已登录的页面可以经 Magpie 自带的服务代理管理 **服务端电脑** 上的 Olem。只向可信管理员开放 Magpie Web。插件没有模型供应商、网关中间件或新的 MCP 工具，也不需要 Magpie 的用量和账号读取权限。

本地服务读取 `library.json` 中的项目目录和 MCP 分配关系。仅在用户确认迁移后，通过 Magpie 官方命令调整分配，插件不直接改写 `library.json`。页面接收项目根路径、运行状态和聚合统计，不返回会话正文、调用参数、日志样本路径或服务器凭据。首次下载、检查更新与升级需要网络。页面运行无需额外安装前端依赖。

## English

Olem for Magpie manages direct MCP connections for Claude Code, Codex, Antigravity, DeepSeek Harness and Pi. It opens with an overview of known projects, estimated savings, daemon status and token totals from available agent logs. The interface is in Chinese. The screenshots use demo data.

- [Olem website · olemer.com](https://olemer.com/) has setup guides, tool demos and interactive benchmarks by agent and task.
- [GitHub repository · SuperGness/olem](https://github.com/SuperGness/olem) contains the Rust engine, Magpie plugin and tests. Browse [releases](https://github.com/SuperGness/olem/releases) or [report an issue](https://github.com/SuperGness/olem/issues).

1. [Open in Magpie](https://usemagpie.ai/p/@olemer/magpie) or run `magpie plugin add @olemer/magpie`. Open **Plugins → Olem**. No separate MCP entry is needed in the Library.
2. Select an agent. If the Olem CLI is missing, choose **下载并预览** to download it from npm and preview the changes. Confirm only after reviewing the file list. Restart the agent and review new Codex hooks with `/hooks`.
3. The overview merges projects known to Olem with Magpie Library folders. Select a row to filter by project, or choose **返回全局** to see all projects again. Host token totals may span several projects and time periods. The overview requires `--global` and `--projects-stdin` support in both `olem gain` and `olem doctor`. Older CLIs still support individual projects. Connection settings apply to the current user across projects. Existing project settings are preserved.

If Magpie Library already assigns Olem globally, choose **宿主接入 → 迁移 → 预览迁移 → 确认迁移**. This switches one agent to native Olem setup and hooks on the computer running Magpie. Existing project assignments, other agents, other MCP services and router settings are preserved. Library sync may carry the assignment change to other computers. The plugin backs up the agent lists in `olem-migrations/` under the Magpie configuration directory and attempts to restore them if setup or verification fails. Check the backup and any files listed in the error if manual recovery is needed. You can also choose **保留资源库管理** before confirming.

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

设置 `MAGPIE_TEST_BINARY` 为 Magpie 可执行文件的绝对路径后，`npm --prefix npm/magpie test` 会额外验证真实资源库的直连、共享路由、逐个迁移以及再次同步。测试会先核对临时资源库，避免操作用户数据。请使用支持 `library project server` 的非便携版 Magpie。

浏览器测试默认用本机 Chrome。要验证 WebKit，可以在 `npm/magpie` 中执行 `npx playwright-core install webkit`，随后运行 `MAGPIE_TEST_BROWSER=webkit npm run test:browser`。测试通过仅允许脚本的沙箱框架加载真实页面和本地服务，使用模拟的 Magpie 选项及命令结果。在仓库根目录执行 `python3 scripts/magpie_release.py` 可生成 ZIP、npm TGZ 和校验文件。发布与重试步骤见[维护说明](https://github.com/SuperGness/olem/blob/main/docs/magpie-release.md)。

参考 [Magpie 页面插件接口](https://usemagpie.ai/docs/plugins#pages) 和 [MCP 路由文档](https://github.com/yetone/magpie/blob/v0.1.7036/docs/subsystems/mcp-router.md)。
