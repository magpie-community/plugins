# Magpie Proxy Subscription

A third-party Magpie plugin for managing proxy subscriptions and dedicated proxy exits.

一个面向 Magpie 的第三方插件项目：管理代理订阅、选择节点，并为账号提供可复用的独立代理入口。

## Screenshots / 运行截图

以下是当前源码在真实浏览器中运行的管理页面，全部使用隔离的演示订阅和虚构账号。账号保存、内核运行及测速由本地测试适配器模拟，图片中的延迟与状态仅用于展示界面，不代表真实网络或已发布版本的验收结果。

**代理与订阅**：查看运行代理、选择订阅并测试节点。

![代理与订阅管理，使用演示节点和模拟测速结果](docs/images/proxies-dark.png)

**账号配置**：查看账号使用的代理，并进入更改或恢复流程。邮箱为虚构示例。

![账号配置，使用 example.invalid 虚构账号](docs/images/accounts-light.png)

**节点分配**：在保存前选择账号和代理。

![节点分配弹窗，使用虚构账号和演示节点](docs/images/assignment-dark.png)

截图来源、脱敏范围及重新生成方式见[截图说明](docs/screenshots.md)。

## 当前版本

当前源码版本为 `0.1.0`，首个稳定版本。查看 [0.1.0 发布说明](docs/releases/0.1.0.md)、[GitHub Releases](https://github.com/fx-an/magpie-proxy-subscription/releases)或 [npm 版本记录](https://www.npmjs.com/package/magpie-proxy-subscription?activeTab=versions)。

## 功能

- **代理**页管理订阅、节点、运行代理与默认代理。支持自动订阅名称、部分导入、搜索筛选、紧凑滚动列表及节点延迟测试。
- **账号配置**页选择账号和节点，保存时自动准备代理。支持恢复原代理，保留独立账号和供应商代理的优先级。
- 内置下载固定官方 Mihomo `v1.19.35`，也支持离线导入，校验归档及可执行文件。插件包不包含内核。
- 支持 HTTP、SOCKS5、VLESS TCP、Hysteria2 和 AnyTLS 的受支持参数。具体格式及限制见[包内说明](plugin/README.md#支持范围)。
- 节点批量测速共用一个临时内核，最多 10 路并发。账号代理另有 HTTPS 连接验证。
- 后台重启后恢复已确认且仍启用的账号出口及匹配的默认代理。订阅更新显示节点改名、参数变化和移除，确认后保留端口与绑定更新。
- 管理页免密码，内嵌页和本机浏览器入口共享配置。帮助和高级操作集中在弹窗。

## 快捷安装

稳定版已提供 [GitHub Release](https://github.com/fx-an/magpie-proxy-subscription/releases/tag/v0.1.0)。npm 自动上传遇到授权错误，恢复进度见[发布检查表](docs/release-checklist.md)。在 npm 的版本记录确认 `0.1.0` 可用后，可在 Magpie 的 **插件 → 添加插件** 输入 `npm:magpie-proxy-subscription@0.1.0`，或运行以下命令。

```sh
magpie plugin add npm:magpie-proxy-subscription@0.1.0
```

仓库源码也支持 GitHub 来源。

```text
github:fx-an/magpie-proxy-subscription
```

也可以运行一条命令：

```sh
magpie plugin add github:fx-an/magpie-proxy-subscription
```

安装后打开 **插件 → 代理订阅**，添加订阅，再到「账号配置」连接账号并选择节点。首次需要内核时点击「下载并安装」即可。无需手工解压、另装 Node.js、执行 `npm install`、填写四个能力开关或设置管理密码。

GitHub 入口跟随 main。使用 GitHub Release 的归档时，请按[离线安装步骤](docs/install-upgrade-remove.md#离线归档安装)核对校验值并安装。旧安装中明确关闭的能力继续保持关闭。升级、卸载和端口冲突处理见[完整安装说明](docs/install-upgrade-remove.md)。

## 权限与限制

- 不修改系统代理或 TUN。默认代理使用 Magpie 全局设置，会影响继承该设置的下载、更新等请求。
- 账号连接由后台通过官方 CLI 创建插件专用 `admin local` 密钥，页面先说明并取得确认。该权限包含供应商、账号及网关密钥管理，范围大于代理设置。
- 本机管理页信任能够访问本机服务的用户和程序。仅在可信电脑上使用，不提供同机不可信程序之间的隔离。
- 账号保存前后严格核对公开配置。Magpie 的整表保存接口仍存在外部客户端并发覆盖窗口，避免同时编辑同一供应商。
- 插件代理失败时拒绝连接。Magpie 自身的账号池、路由与故障转移仍按其配置执行。测速成功不保证模型服务可用或出口 IP 固定。
- 新版本或未知账号结构可能只能读取，写入会被拒绝。跨平台固定宿主验证与本机新版本实验分别记录。

详情见[隐私与权限](docs/privacy-and-permissions.md)、[发布说明和已知限制](docs/releases/0.1.0.md)、[恢复与订阅变化](docs/runtime-recovery-and-subscription-changes.md)。

## 验证与开发

```sh
npm ci --prefix plugin --ignore-scripts --no-audit --no-fund
.tools/bun-1.4.2/bun test --timeout 120000 ./test/*.test.mjs
.tools/bun-1.4.2/bun scripts/package-plugin.mjs
```

本地构建只生成文件。[自动发布工作流](docs/automatic-release.md)在推送版本标签后验证六个平台，再分别发布 GitHub Release 与 npm，手动运行仅做演练。npm 自动发布需完成包设置中的 Trusted Publisher 授权。根目录清单提供 npm 和 GitHub 入口，`plugin/` 用于含依赖的离线归档，两者保持相同名称、版本与依赖。离线目录继续保留 `private: true`，公开发布使用根目录清单。

- [发布检查表](docs/release-checklist.md)
- [当前验收与历史证据](docs/acceptance-matrix.md)
- [开发进度](PROGRESS.md)
- [需求与设计](docs/requirements.md)
- [平台支持](docs/platform-support.md)
- [节点测速规则](docs/node-testing.md)
- [许可证与来源](docs/release-license-audit.md)

## 许可

原创代码和文档使用 [MIT License](LICENSE)，copyright © 2026 FelixAn。归档同时保留 YAML 的 ISC 许可与第三方来源说明。Mihomo 由用户单独下载或导入，保留其上游许可。项目未复制 Magpie 源码到插件包。

## Disclaimer / 免责声明

- 本项目由社区独立维护，与 Magpie、Mihomo 及任何订阅或模型服务提供方不存在隶属、合作或背书关系，相关名称和商标归各自权利人所有。
- 本项目仅提供本地代理配置和订阅管理工具，不提供代理节点、订阅服务、AI 账号或访问授权。请仅使用有权使用的订阅和账号，并遵守适用法律法规、所在网络的使用规则及相关服务条款。
- 软件按 MIT 许可证「按原样」提供。请自行评估使用风险；项目不保证网络连通、出口地区、匿名性、账号安全或第三方服务持续可用，完整担保与责任限制以 [LICENSE](LICENSE) 为准。
- 订阅和代理由第三方控制，可能发生失效、节点变更或流量记录。选择可信服务方并保留目标站点的 TLS 证书校验；本机管理页应仅在可信电脑上使用。
- 节点测速成功仅代表当次检测结果，不代表实际带宽、所有站点或模型可用，也不能作为隐私、安全或账号风控的保证。修改账号或默认代理前请阅读权限说明，并保留原配置和恢复材料。
- 提交问题、日志或截图前，请移除订阅完整地址与令牌、节点服务器与凭据、账号邮箱与标识、管理密钥、带认证的代理地址及个人路径。本文截图仅使用隔离环境中的演示数据。
