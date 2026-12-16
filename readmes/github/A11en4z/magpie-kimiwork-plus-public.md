# Magpie Kimi Work 原生模型菜单插件

在 Kimi Work 的原生菜单里选择 Magpie 中对 Kimi 可见的模型和路由组。请求经过 Magpie 网关，沿用网关的路由、脱敏、Token 统计和费用记录。

这是面向 **Windows x64** 的开发预览。插件随包提供 KimiWork + 后台组件。安装和接入完成后，保持 Magpie 运行，照常从 Kimi 桌面版打开 Work 即可。

## 从 Magpie 插件市场安装

1. 若已有其他 Magpie Kimi 桌面插件，先停用它。若独立安装的 KimiWork + 正在接管 Kimi Work，先退出其后台。
2. 在 Magpie 打开 **插件 → 发现 → 非官方插件 · GitHub**，找到 **Kimi Work 原生模型菜单**，点击「安装」。卡片会标明未审核。
3. 在 **Agents → Kimi** 接入 Magpie，并设置对 Kimi 可见的模型。打开 Kimi Work 后，在原生模型菜单选择模型或路由组。
4. 在 Magpie 的 **Kimi Work 模型** 页面查看同步状态。首次设置时，如果出现 Windows 授权提示，按提示确认。

也可以从公开仓库安装：

```powershell
magpie plugin add github:A11en4z/magpie-kimiwork-plus-public
```

## 使用与停用

- 初次接入时，原生菜单跟随 Magpie 中对 Kimi 可见的模型和路由组。已保存过选模设置的安装会继续使用原设置。原生菜单条目需要模型的上下文窗口信息。
- 内置网关和本机请求桥在 Magpie 换宿主时保持运行。新宿主接回网关后，Kimi Work 继续使用当前目录。短暂切换期间，尚未转发的请求可以等待。
- 更新内置后台版本前，请等待 Work 会话空闲。若设置页提示其他版本的后台仍在运行，请完全退出 Magpie 后重新打开。
- 停用或卸载前，先在插件页切换到「Magpie 固定主模型」，等页面确认目录释放。直接停用时，部分安装可能在 Kimi Work 菜单残留已同步的条目。更多细节见[兼容性与已知限制](COMPATIBILITY.md)。
- 「Kimi Work 模型」页面显示运行诊断：Magpie 网关、Kimi Desktop 与内核版本、KimiWork + 后台、可见与已导入模型数、一致性和最近同步时间，并提供重新同步、重启后台、恢复接入和导出诊断信息。
- 原生菜单模式下，若同时启用其他声明 `kimi-desktop` Agent 的 Magpie Kimi 插件，本插件会暂停写入并提示冲突；固定模式下普通 Kimi 接入不受版本或插件冲突检查拦截。Kimi Desktop 版本在 3.2.30–3.2.33 且内核主版本为 1 时直接通过兼容检查；其他 Kimi Desktop 版本先执行运行时验证，验证失败或内核主版本不是 1 时会停止原生菜单写入并保留恢复入口。
- 原生菜单中同名的模型会追加来源区分（路由组或供应方）；同一来源仍同名时追加完整模型 ID。已选模型从 Magpie 目录消失时，状态会列出缺失的模型 ID。

## 上游来源与许可证

- **Magpie 社区 Kimi 插件**提供 `kimi-desktop` Agent、设置页和请求适配器。本项目以 `bfb0195` 为基线，保留 Magpie 社区贡献者的版权声明与 MIT 许可证。 [上游源码](https://github.com/magpie-community/plugins/tree/bfb019580a6920e3f50856c620a5d69c0ef7407a/packages/kimi-desktop) · [许可证](LICENSE)
- **KimiWork +** 由 `wssz527` 开发，提供 Windows x64 原生目录同步所用的后台。插件随包分发 `v1.1.24`（源码提交 `9d83201`）发布版中的原始 `gateway-daemon.exe`，并附带 MIT 许可证和第三方声明。 [上游发布版](https://github.com/wssz527/kimiwork-plus/releases/tag/v1.1.24) · [组件来源、校验值和声明](vendor/kimiwork-plus/README.md)

[插件技术说明](TECHNICAL.md)
