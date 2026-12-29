# Claude Desktop 中文 · Magpie 插件

[在 Magpie 中查看插件](https://usemagpie.ai/p/github/liwenjinchn/claude-desktop-zh) · [GitHub 源码](https://github.com/liwenjinchn/claude-desktop-zh)

**0.3.0** 适配 macOS Claude Desktop 20.3155.2 的第三方 Gateway 模式，提供中文导航、项目主对话、线程和上下文面板。运行时加载，不改 Claude.app、签名或网关配置。非官方插件，由 liwenjinchn 基于 polang233 的项目维护。

## 在 Magpie 中安装

在插件 → 发现 → GitHub 非官方插件中搜索 `claude-desktop-zh`，确认作者为 **liwenjinchn**。也可以直接添加以下来源，仅保留一个安装记录。

```text
github:liwenjinchn/claude-desktop-zh
```

本次通过 GitHub 分发。同名 npm 包由其他维护者发布。已安装旧版本的用户请先更新 GitHub 插件。

## macOS 简体中文快速开始

1. 确认 Claude Desktop 已通过 Magpie Gateway 正常工作。等待任务结束，按 ⌘Q 退出 Claude。
2. 在插件目录运行下列命令。需要 Node.js 22+ 或 Bun，首次准备会备份开发者设置并启用 allowDevTools。
   ```sh
   cd "$HOME/.config/magpie/plugins/node_modules/magpie-claude-zh"
   node bin/claude-3p-zh.mjs runtime-setup
   ```
3. 允许 Magpie 使用 macOS 辅助功能和 System Events，重新打开 Claude。打开插件工作台，选择简体中文，点击 **下载社区简体词库并加载中文**，确认后下载约 5.7 MB。该选项不会在后台自动下载。已有兼容词库可点「立即加载中文」。
4. 保持 Magpie 运行并启用启动时加载。权限不足时自动加载会失败。刷新页面后如果恢复英文，可重新加载。

**手动方式**　在上述目录用 Bun 运行下列命令。第一条只需在没有兼容词库时执行。终端需具备菜单自动化权限。20.x 的本机调试端口 6665 受 Node 内置 fetch 限制，加载和撤销请用 Bun。
```sh
bun bin/claude-3p-zh.mjs community-update --locale zh-Hans
bun bin/claude-3p-zh.mjs mac-apply --locale zh-Hans
```

撤销时关闭启动加载，用 `bun bin/claude-3p-zh.mjs mac-restore` 或正常退出并重开 Claude。插件会临时使用 Claude 的本机开发者调试器，可能短暂打开 Chrome 检查页。只对信任的本机环境启用。

## 词库与验证范围

可选[社区简体词库](https://github.com/javaht/claude-desktop-zh-cn/blob/b57e76e692bf255ec2356dfd018f521e9a6c1d1e/resources/frontend-zh-CN.json)来自 javaht/claude-desktop-zh-cn。只下载固定提交的 JSON，验证 SHA-256、词条和占位符，另补项目界面及动态标签。词库不随仓库发布。旧官方词库地址可能失效。

macOS 20.3155.2 已实测中文界面、模型选择、项目创建子线程并自动汇报，部分文字仍可能为英文。自动加载依赖系统权限。未实测该版本的繁体和 Windows。插件不提供模型、账号或 Projects 权限。

[详细安装及 Windows 说明](docs/first-install.md) · [原项目许可](LICENSE) · [署名](NOTICE)
