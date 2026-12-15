# Changelog

## 0.2.13 — 2026-12-15

- 恢复 #1432 的浏览器选择：本机装有 2 个及以上 Chrome / Edge / Chromium / Brave 时，网页登录先弹出选择框；只有 1 个时保持原来的自动选择，没有浏览器时保留原有的缺失提示。
- 选择框用浏览器名作标签、完整路径作 value/hint，按真实路径和安装目录去重；同名安装显示不同序号。
- 用户选中的可执行文件经过预检（POSIX 检查 X_OK、Windows 检查文件存在），再从 `authorize(inputs)` 一路传到 `browserExecutable`、`startBrowserHarvest`、`openBrowser`、共享 Runtime 的 `openBrowser({ browser })` 与真正的 `spawn()`。
- Edge 的兼容层重启开关由共享 Runtime 统一提供；Chrome++ 便携版参数保持由 Runtime 生成。

## 0.2.10 — 2026-12-14

- 网页登录改用共享 Chromium Runtime 的调试管道和一次性 profile 生命周期。
