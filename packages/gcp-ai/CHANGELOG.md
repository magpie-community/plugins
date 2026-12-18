# Changelog

## 0.2.12 — 2026-12-15

- 恢复 #1432 的浏览器选择：本机装有 2 个及以上 Chrome / Edge / Chromium / Brave 时，登录先弹出选择框；只有 1 个时保持原来的自动发现，没有浏览器时保留原有的缺失提示。
- 配置了 `GCP_AI_BROWSER_CDP`（外部 Chromium）时不再显示本机浏览器选择框：登录由该外部浏览器驱动，本机选择本来就无效；与 AStudio 的同一处理保持一致。
- 用户选中的可执行文件先经共享 Runtime 校验（POSIX X_OK / Windows 文件存在），再由 `authorize(inputs)` 传给 `startLogin`、`openSignInWindow` 与共享 Runtime 的实际启动。
- 显式选中的浏览器随账号记录保存，`settings` 把它带到 `fetchCredits` → `withPage` → `openBrowser` 的 Console 额度读取链；不同账号各自保留自己的选择，自动发现的浏览器不会被钉死。
- 浏览器读取的缓存键加入所选可执行文件，避免同一 profile 上的两个账号互相换用浏览器。
- Edge 的兼容层重启开关由共享 Runtime 统一提供；Chrome++ 便携版参数保持由 Runtime 生成。

## 0.2.9 — 2026-12-14

- 使用共享 Chromium Runtime 的 pipe 与页面操作读取 Cloud Console，移除插件内的 CDP 实现。
