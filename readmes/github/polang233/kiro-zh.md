# Kiro 中文 · 喜鹊插件

在喜鹊侧栏查看 Kiro 版本，切换简体中文、繁體中文、日本語或 한국어，预览内嵌界面的改动并还原程序文件。译文、安装和备份逻辑来自 [Kiro Language Pack](https://github.com/polang233/kiro-language-pack)。

![在隔离的 Windows 副本中预览 Kiro 简体中文补丁](docs/preview.png)

[深色模式](docs/preview-dark.png) · [资源维护](docs/maintenance.png) · [窄屏布局](docs/mobile.png)

## 安装

喜鹊插件名为 **kiro-zh**。使用 Node.js 22 或更新版本，确认系统可以运行 `node`。插件通过 GitHub 分发，无需另装 npm 包。选择以下一种方式即可。

- **喜鹊内安装**　在插件页添加 `github:polang233/kiro-zh`，或在「发现 → 非官方插件 · GitHub」中搜索 `kiro-zh`。
- **从文件夹安装**　下载 [GitHub Release 的 ZIP](https://github.com/polang233/kiro-zh/releases/latest)，解压到固定目录。在喜鹊中从文件夹添加，选择包含 `package.json` 的目录。

也可以用命令行直接从 GitHub 添加。

```bash
magpie plugin add github:polang233/kiro-zh
```

## 使用

1. 启用插件后，从侧栏打开「Kiro 中文」。
2. 在「语言设置」中选择语言，查看译文示例，点「预览改动」即可展开文件清单。在「资源维护」中可检查安装路径和备份。确认无误后保存工作并完全退出 Kiro。
3. 点击应用按钮，阅读提示并确认。重新打开 Kiro 即可检查效果。

默认检测常用安装位置。若有多份安装，在喜鹊插件选项中指定 `appDir`，例如 `{"appDir":"F:\\AI\\Kiro"}`。本地服务默认监听 127.0.0.1 的 33885 端口，端口冲突时可设置 `port` 并重新加载插件。

### 文件和恢复

- 仓库和 ZIP 均内含经过校验的 [Kiro Language Pack](https://github.com/polang233/kiro-language-pack) 1.4.1 和 VSIX。本版支持 Kiro 1.7.76 和 1.7.61，未验证版本会暂停应用。预览在用户目录保存改动清单，不修改 Kiro 程序文件。
- 确认应用会备份并修改程序文件，调用 Kiro 的扩展安装命令，移除相同语言的冲突扩展，并写入显示语言。更新 Kiro 后请先核对适配版本。
- 切换语言时重新预览和应用即可。要卸载补丁，请选择「资源维护 → 还原程序文件」。该操作不卸载扩展、不重置显示语言，也不会装回先前移除的冲突包。
- 插件服务使用本机端口，不需要喜鹊模型、账号或用量读取权限。无需向页面输入任何密钥。

## 其他喜鹊语言插件

- [Claude 中文](https://github.com/polang233/claude-desktop-zh) 为 Claude Desktop 第三方模式加载中文界面。
- [Antigravity 中文](https://github.com/polang233/antigravity-zh) 可以检查、应用和还原社区汉化包。

### 开发

仓库的 `vendor/` 包含固定版本的语言包。候选版运行 `node scripts/bundle.mjs` 可离线校验内置文件。传入 `--local` 可从相邻的 `../Kiro/dist/` 导入指定构建，也可传入 TGZ 路径。正式发布前，维护者需用 GitHub Release 产物更新 TGZ 和 VSIX 的 SHA-256，将 `candidateHash` 设为 `null`，再运行无参数命令下载并校验正式包。用 `node --test test/controller.test.mjs` 检查请求边界与预览，运行 `./scripts/package.ps1` 打包 ZIP。

Windows 已在喜鹊 0.1.6157 桌面端验证页面加载和当前语言识别。预览、确认、应用、恢复及浅深色布局使用隔离副本测试。macOS 和 Linux 尚未实机验证。

MIT。图标来自同一维护者的 Kiro Language Pack，随附的许可证和第三方声明见 `vendor/LICENSE`、`vendor/NOTICE`。
