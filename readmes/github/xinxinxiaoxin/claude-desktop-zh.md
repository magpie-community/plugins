<img src="https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/assets/logo.png" width="208" height="208" alt="Claude 中文插件图标">

# claude-desktop-zh

为 Windows 上的 Claude Desktop 第三方模式自动加载简体或繁体中文。默认使用原来的 Claude 入口，保留设置和会话，支持微软商店版。

[在喜鹊中安装](https://usemagpie.ai/p/github/xinxinxiaoxin/claude-desktop-zh) · [版本记录](https://github.com/xinxinxiaoxin/claude-desktop-zh/releases) · [反馈问题](https://github.com/xinxinxiaoxin/claude-desktop-zh/issues)

本项目基于 [polang233/claude-desktop-zh](https://github.com/polang233/claude-desktop-zh) 1.3.0 继续维护，保留原作者和贡献者的工作。简繁体词库来自 [javaht/claude-desktop-zh-cn](https://github.com/javaht/claude-desktop-zh-cn)。

## 安装

准备好 Windows、magpie 和 Node.js 22 或以上版本。Claude 需已配置第三方推理服务。启动时加载支持 Gateway、Claude API、Bedrock、Mantle、Vertex AI、Foundry、Claude Platform on AWS 和 Claude Models on Google Cloud 的配置识别。

1. 如果已经安装其他 Claude 汉化插件，先在喜鹊里停用旧版，避免两个插件同时操作窗口。
2. 在喜鹊插件页添加 **`github:xinxinxiaoxin/claude-desktop-zh`**，保持「启动时加载」和「启动时自动中文」开启。
3. 如果 Claude 正在运行，通过 **File → Exit（文件 → 退出）** 正常退出。等插件显示已就绪，再从原来的入口打开 Claude。

也可以在终端执行 `magpie plugin add github:xinxinxiaoxin/claude-desktop-zh`。详见[安装步骤](docs/first-install.md)。

## 词库更新

插件页显示当前版本的词库匹配率。基础词库匹配至少 **90%** 就加载。动态词库暂时不可用时仍能使用基础词库，缺失或参数不匹配的条目沿用 Claude 原文。

Claude 更新后会重新检查本地缓存和随包词库。只有匹配率不足时才会尝试从 javaht 下载所选语言的 JSON 译文，失败后再尝试 Claude 官方词库。仍未达标时，保持喜鹊运行，插件会在 6 小时后重试。若 Claude 改动语言加载方式，仍可能需要更新插件。

## 使用

1.4.2 将简繁体离线词库压缩保存，按所选语言读取。打开设置页会直接显示当前加载进度和词库匹配率，展开「查看应用与资源位置」时再扫描路径。Windows 上的 PowerShell 完成准备后退出，由随插件源码在本机编译的窗口监听器接班。每 15 秒核对正在使用的程序文件，文件变化或出现其他路径的 Claude 窗口时重新定位安装目录，每 5 分钟再做一次完整查找。

在插件页选择语言和汉化方式。Windows 商店版使用默认的「启动时加载」；保持喜鹊运行，主窗口启动或第三方推理设置窗口打开后会自动加载中文。加载时会短暂出现调试窗口和文件选择框，完成后自动收起。插件页显示加载进度和结果。

运行时加载不可用时，可选择「内置补丁（需管理员）」。通过「文件 → 退出」完全关闭 Claude 后，点击「应用中文补丁」并确认 UAC。插件会执行随包固定并校验的上游补丁，写入中文资源与恢复备份；完成后 Claude 自动打开。需要还原时点击「恢复原样」。

内置补丁会修改 Claude 程序文件，可能使程序签名失效；官网 MSIX 安装可能要求接管程序目录的写入权限，恢复补丁不会自动还原目录权限。微软商店版不支持这种方式。详见[内置补丁说明](docs/third-party-patch.md)。

![喜鹊中的 Claude 中文插件设置页](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/magpie-plugin-settings.png)

![Claude 的语言选择窗口，已选中简体中文](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/claude-language-choice.png)

![Claude 第三方模式的中文设置界面](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/claude-settings-zh.png)

在喜鹊的插件信息页也可打开原图：[喜鹊插件设置](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/magpie-plugin-settings.png) · [Claude 语言选择](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/claude-language-choice.png) · [中文设置界面](https://raw.githubusercontent.com/xinxinxiaoxin/claude-desktop-zh/main/docs/images/claude-settings-zh.png)

## 插件会改动什么

- **启动时加载（默认，支持商店版）**：语言包缓存在本机，加载到当前窗口内存里，应用安装文件保持原样。首次准备会等待 Claude 正常退出，备份开发者设置并开启自动加载需要的 DevTools 选项。
- **写入安装资源（兼容且可写的 Windows 解包版）**。正常退出 Claude 后，手动点击「写入所选语言」并确认。插件会备份原文件，修改前端语言加载与选择代码，并写入中文资源。可在插件页恢复原始资源。受保护的 MSIX 安装请使用启动时加载。
- **内置补丁（需管理员）**：执行随包固定、校验哈希的 javaht Windows 补丁，直接改写兼容安装并保留 `.zh-cn-backups`。应用和恢复都需要完全退出 Claude 并确认 UAC；可能使程序签名失效，恢复不会自动还原被修改的目录权限。

## 验证范围

已在 Windows 商店版 Claude 20.3155.1.0 和喜鹊 0.1.7630 的独立宿主实测简体中文自动加载。主窗口返回成功，调试窗口和文件选择框自动关闭。该版本基础词库匹配 42,882 / 43,566（98.43%），动态词库 42 / 42。数值随 Claude 版本变化。macOS 目前只支持资源检查和手动导出。

- [安装步骤](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/docs/first-install.md)
- [插件设置与常见问题](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/docs/magpie.md)
- [内置补丁说明](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/docs/third-party-patch.md)
- [macOS 手动运行时说明](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/docs/macos.md)
- [开发与验证](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/docs/README.md)

项目代码采用 MIT 许可；当前吉祥物参考 CrossPet 角色素材改编，采用 CC BY-NC-SA 4.0。官方语言资源的权利归其所有者。来源与许可见 [NOTICE](https://github.com/xinxinxiaoxin/claude-desktop-zh/blob/main/NOTICE)。
