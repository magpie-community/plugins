# Codex DreamSkin for Magpie

在 Magpie 内为 Windows 版 Codex 定制外观：调整背景与配色、管理本地主题，并浏览 DreamSkin 社区主题市场。

[English](README.en.md) · [下载最新版](https://github.com/htt050715/codex-dreamskin-magpie/releases/latest) · [更新记录](CHANGELOG.md)

## 安装

需要 Windows x64、Magpie，以及已注册的 Windows Store 版 OpenAI.Codex。GitHub 安装：

~~~sh
magpie plugin add github:htt050715/codex-dreamskin-magpie
~~~

也可从 [最新 Release](https://github.com/htt050715/codex-dreamskin-magpie/releases/latest) 下载名称以 `-windows-x64.zip` 结尾的离线包，解压到长期保留的文件夹，然后安装：

~~~sh
magpie plugin add "完整的插件目录路径"
~~~

离线包包含 Node.js 和其许可证；源码包与 GitHub 安装会在首次需要时，从 nodejs.org 自动准备固定版本 Node.js 22.23.1。运行时仅保存在插件目录，不修改 PATH，无需管理员权限，也无需安装 npm 依赖。自动准备会校验固定 SHA-256、Authenticode 签名、发布者和版本；下载失败时请使用离线包。市场功能仍需联网。

## 使用

- **外观定制**：上传背景，调整颜色、透明度、模糊和构图；保存后启用皮肤。预览用于编辑，启用结果以启动器的实际校验为准。
- **主题市场**：搜索、排序、预览并下载主题，随后在本地主题中应用。
- **本地主题**：切换主题、导入 DreamSkin ZIP，或将当前外观另存为主题。
- **关于与诊断**：查看插件和运行环境信息，准备运行时，并在排障时获取诊断信息。分享前先检查内容并移除个人信息。

宿主重启后编辑器可自动重连并保留未保存的外观修改。换肤引擎独立运行，编辑器短暂断线不会移除已应用的皮肤。

## 更新

先保存外观修改，并关闭旧的插件编辑器。GitHub 安装用户可在 Magpie 的插件管理中更新本插件；如果当前 Magpie 没有更新入口，可重新使用上面的本插件 GitHub 安装命令，并按宿主提示处理。

本地目录安装用户应下载新版 ZIP，解压到新目录，再将本插件切换到该目录。不要把旧目录内的连接文件、日志或运行状态复制过去。保留旧目录便于回退；主题与偏好另存于用户数据目录。不要用面向所有插件的更新操作替代本插件更新。

1.2.3 起，连接凭据保存在 `%LOCALAPPDATA%\MagpieDreamSkin`，更新替换插件目录不会改变编辑器地址。服务恢复后，没有未保存修改的旧页面会自动重载；有草稿时请保存后点击「重载编辑器」。从 1.2.2 或更早版本首次升级，建议保存后重新打开插件页；超过一分钟仍未恢复时，退出并重新启动 Magpie。无需重启 Codex，已应用的皮肤不受影响。

## 启动与主题恢复

状态卡分别显示 Codex 进程、主题连接接口、守护进程和窗口实际主题。接口可连接不代表主题已应用；只有检测到窗口中的主题样式才显示「主题已生效」。

重启电脑后，请用「创建 Codex - DreamSkin 启动快捷方式」生成的开始菜单入口，或独立的 [Magpie_Launcher_Enhance](https://github.com/htt050715/Magpie_Launcher_Enhance) 启动 Codex。这两个入口会按 DreamSkin 启动流程开启本机调试接口并应用当前主题。普通 Codex 入口不会自动携带该参数；已运行且未开启接口时，需要在插件内确认重启。

Magpie 运行时，插件监控已启用皮肤的现有调试会话，并尝试恢复退出的主题守护进程。恢复不会打开或重启 Codex，也不会解除用户主动暂停。错误与重试状态显示在状态卡。开始菜单快捷方式可在 Magpie 未运行时使用；移动或更新插件后，打开插件一次以更新快捷方式注册。


## 兼容性与权限

当前支持 Windows x64。换肤依赖 Codex 的本地调试接口（CDP）和具体 Store 版本；受 WindowsApps 权限限制、未开放调试端口或协议不兼容的版本可能无法启用。插件会显示失败原因，不能保证支持所有 Codex 版本。

如果需要重启 Codex，插件会先询问。确认前保存工作，重启可能中断正在执行的任务。

PowerShell 子进程使用 RemoteSigned，无需修改用户或系统执行策略。从浏览器下载的 ZIP 可能保留来源标记。仅在确认来源可信后，在插件根目录运行以下命令，解除本插件脚本的标记：

~~~powershell
Get-ChildItem -LiteralPath .\scripts,.\vendor\dreamskin\scripts -Recurse -File -Filter '*.ps1' | Unblock-File
~~~

也可在插件目录手动准备运行时：

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\ensure-node.ps1
~~~

组织强制的 MachinePolicy/UserPolicy 可能仍禁止运行；请由设备管理员按组织规定处理，不要全局放宽策略。

## 数据与网络

主题和外观偏好保存在 `%LOCALAPPDATA%\CodexDreamSkin`。编辑器使用本机服务与连接凭据；不要分享 `page/connection.js`、日志、状态目录或未经检查的诊断输出。

市场访问 DreamSkin 官方 `api.dreamskin.cc`，运行时下载访问 `nodejs.org`；远端可见请求和常规网络元数据。主题下载校验声明的大小与 SHA-256，并交由附带的上游主题包、图片及 Safe CSS 校验逻辑导入。主题与图片仍应来自可信来源。当前项目不提供云端主题备份。

## 开发与发布

使用 Node.js 22，无需安装依赖：

~~~sh
npm start
npm run check
npm test
~~~

独立启动会输出本机编辑器地址。贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题见 [SECURITY.md](SECURITY.md)。维护者在 Windows x64 提交发布内容后运行 `node scripts/package-release.mjs`，生成 HEAD 源码包、含运行时的离线包及 SHA256SUMS；输出位于仓库旁的 `codex-dreamskin-release-artifacts` 文件夹。

## 来源与许可

插件采用 [MIT](LICENSE) 许可，基于 [Fei-Away/Codex-Dream-Skin](https://github.com/Fei-Away/Codex-Dream-Skin)，附带上游提交 [944182e3e20d06f52b448e6563977b39edc7c258](https://github.com/Fei-Away/Codex-Dream-Skin/commit/944182e3e20d06f52b448e6563977b39edc7c258)，保留 [上游许可证](vendor/dreamskin/LICENSE)。Node.js 遵循离线包附带的 LICENSE；市场主题遵循各自许可证。此项目为社区集成，与 OpenAI 无隶属关系。
