<p align="center">
  <img src="ui/icon.svg" alt="3P" width="72" height="72">
</p>

<h1 align="center">3P Claude Desktop · Magpie</h1>

<p align="center">
  用已有的 Claude Desktop 和本机 Magpie 网关，构建独立的第三方推理版。
</p>

<p align="center">
  <a href="https://usemagpie.ai/p/github/khiqwq/magpie-claude-3p"><strong>在 Magpie 中查看</strong></a> ·
  <a href="https://github.com/khiqwq/magpie-claude-3p/releases/latest"><strong>下载源码</strong></a> ·
  <a href="README.en.md">English</a> ·
  <a href="LICENSE">MIT</a>
</p>

**3P** 指 Claude Desktop 的第三方推理模式。这个插件从你已安装的官方应用读取资源，在本机生成另一个启动入口。你可以在 Magpie 给 **3P Claude Desktop** 单独选模型，不必复制网关密钥。

> **非官方项目，只提供源码。** 需要你已有的官方安装和可用的本机 3P 配置。不提供账号、订阅、模型或服务授权。新入口和官方 3P 模式共用数据，不是独立的数据沙箱。

[使用指南](docs/guide.md) · [故障排查](docs/troubleshooting.md) · [更新记录](CHANGELOG.md) · [参与开发](CONTRIBUTING.md)

## 安装

**在 Magpie 里搜不到？** 打开 **插件 → 发现**，把下面这一行粘贴到页面底部的 **npm 包名、GitHub 仓库或本机文件夹** 输入框，核对来源后点击 **安装**。这是安装框，不是顶部搜索框。

```text
github:khiqwq/magpie-claude-3p
```

| 安装方式 | 适合谁 | 需要做什么 |
| --- | --- | --- |
| [Magpie 插件入口](https://usemagpie.ai/p/github/khiqwq/magpie-claude-3p) | 想使用仓库当前代码 | 在 Magpie 内查看详情并确认安装，或使用上面的仓库地址。 |
| [固定版本源码包](https://github.com/khiqwq/magpie-claude-3p/releases/latest) | 想固定版本、长期保留本地构建 | 下载发布附件中以 `-source.zip` 结尾的文件，解压到独立可写目录，在 Magpie 添加含 `package.json` 的文件夹。 |

两种方式**只选一种**，避免重复加载同一个 Agent。插件更新如果替换了整个安装目录，可能一起移除其中的本地构建和补译缓存。升级前先做[备份](docs/guide.md#备份与恢复)。

## 第一次启动

你需要 **Magpie、Node.js 24+ 和 npm**，以及已切换到[第三方推理模式](https://claude.com/docs/third-party/claude-desktop/configuration)的官方 Claude Desktop。请使用普通用户权限，至少预留 **2 GiB** 构建空间。

1. **配置网关。** 如需独立模型列表，先让官方 3P 配置指向同一个本机 Magpie HTTP 回环网关。地址及端口以你的 Magpie 设置为准。
2. **选择模型。** 启用插件，在 **Magpie → Agent → 3P Claude Desktop** 选择模型并接入。不要选成内置的 `Claude Desktop`。
3. **构建副本。** 打开插件页，点击 **从原版构建 → 开始本机构建**。首次构建需下载依赖，Windows 还会获取匹配的 Electron。安装插件本身不会自动执行构建。
4. **打开新版。** 保存工作，正常退出原版和旧副本（Windows：**文件 → 退出**；macOS：**⌘Q**），然后点击 **打开 3P Claude Desktop**。Windows 也可打开插件根目录的 `Claude-3P.exe`。

**如何确认接入？** 管理页的「3P Agent」显示已保存的模型数量和配置时间。实际使用后，到 Magpie 的「路由」查看请求是否来自 `3P Claude Desktop`。配置匹配不等于请求已走该路由。

## 常用功能

| 想做什么 | 从哪里开始 |
| --- | --- |
| [管理模型与上下文](docs/guide.md#模型与上下文) | 在独立 Agent 选模型。本机 Code 启动、恢复或切换模型时向引擎核对有效容量，保留用户设置和原生上限。 |
| [查看用量和思考强度](docs/guide.md#新建会话与模型菜单) | 用量概览只在新建本机 Code 的空白页出现。切换日期或查看模型占比，点击书籍换算可换一本。短模型菜单不额外加搜索框。 |
| [使用简体或繁体中文](docs/guide.md#中文界面与补译) | 在桌面端的 **Language → Choose your language** 选择语言。在插件的 **汉化管理** 查看覆盖情况或按需补译。 |
| [使用听写与桌面工具](docs/guide.md#语音与桌面工具) | Windows 输入框可用本机听写。工具入口不代替操作系统和每次会话的授权。 |
| [共用本机 Code 会话](docs/guide.md#会话同步) | 仅在需要与官方账号登录版共用会话时配对。默认关闭，不同步云端聊天。 |
| [更新与回退](docs/guide.md#更新与回退) | 官方应用更新后重新构建。版本管理可检查、回退或清理符合条件的本机副本。 |

## 支持范围

| 平台 | 前提 | 验证情况 |
| --- | --- | --- |
| Windows 11 x64 | 官方 MSIX、Windows PowerShell、.NET Framework、系统 curl | 已在 Claude Desktop `19.39161.4` 上完成无个人缓存构建、启动器校验和本机启动核对。 |
| Windows 11 ARM64 | ARM64 原版与匹配的运行库 | 检查过 `19.39161.1` 的资源并离线重建两份 ASAR，未在 ARM64 真机启动。 |
| macOS Intel / Apple Silicon | 系统或用户「应用程序」中的官方 `Claude.app`，系统签名工具 | 构建流程有模拟测试，尚未完成真机签名和启动验证。 |

不支持 Linux、受管设备、远程下发配置或自托管会话主机。客户端内部接口可能随版本变化；校验失败时会停止构建。**不要关闭系统保护来强行运行。**

## 常见问题

- **压缩包里为什么没有 EXE？** 这是源码包。首次构建成功后才会在本机生成启动器。[检查构建环境](docs/troubleshooting.md#构建失败)
- **更新后还是旧界面？** 管理页刷新不会重建桌面端。更新源码后要重新构建，再完整退出旧进程。[检查启动入口](docs/troubleshooting.md#打开后仍是旧版)
- **中文为什么不全？** 包内不附带私人词库。没有可用译文时保留英文；模型补译需要确认，可能收费。[了解译文来源](docs/guide.md#中文界面与补译)

## 许可与反馈

项目自有源码和文档采用 [MIT 许可证](LICENSE)。Claude Desktop、Claude Code、第三方资源和商标不在该授权范围内。请确认你有权在本机使用和修改原版，不要再分发生成的桌面应用。详见[第三方说明](NOTICE.md)。本项目与 Anthropic、Magpie 均无官方隶属关系。

遇到问题先看[排错指南](docs/troubleshooting.md)，再通过 [GitHub Issues](https://github.com/khiqwq/magpie-claude-3p/issues) 提供系统、架构、版本和脱敏复现步骤。**不要上传密钥、完整配置、会话正文或本机构建。**

## 友情链接

- [LINUX DO](https://linux.do/)
