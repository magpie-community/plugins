# magpie-codex-autologin

[Magpie](https://github.com/yetone/magpie) 官方原生插件（**`slot: "provider"` 嵌入式面板 + `onSignIn` 网关自动补登钩子**），无需修改或重编译 Magpie 主程序，不受官方自动更新影响：

- **直接嵌入现有「我的模型 / 供应商 / ChatGPT」弹窗**：无需新建额外供应商或侧边栏标签——直接在原生 ChatGPT 弹窗里粘贴一行或多行账号凭据，自动识别多种分隔符（`————` / `----` / `——` / `--` / 空格 / Tab / 逗号 / 分号 / 竖线）和多种格式：
  - `邮箱 + 密码 + 2FA`
  - `邮箱 + 密码 + 2FA + 邮箱验证地址`（也支持无 2FA 的 3 列 `邮箱 + 密码 + 邮箱验证地址`）
  - `邮箱 + 密码 + clientId + refreshToken`（Microsoft Outlook / Hotmail OAuth2，Graph API / IMAP XOAUTH2 自动按需取码；也支持 5 列同时含 2FA）
  点「无痕登录并导入」即可自动拉起独立无痕窗口登录并写入原生 ChatGPT 账号池。
- **独立无痕浏览器 + 按需邮箱接码 + 人机验证安全边界**：每次使用全新临时 `--user-data-dir` 拉起 Edge `--inprivate`（或 Chrome `--incognito`），直连 CDP 自动填邮箱、密码和离线计算的 6 位 RFC 6238 TOTP 码（`navigator.webdriver = false`），关闭后立即删临时目录、互不串号；**仅当登录流程实际进入邮箱验证码页面（如 `/email-verification`）时才按需请求邮箱取码 URL 或读取 Outlook OAuth 邮箱**，不触发就不发任何请求；如遇人机验证 / 未配置接码的邮箱验证 / 多工作空间选择会立即暂停自动化并弹 Windows 提醒交由人工完成。
- **Windows DPAPI 加密存储**：所有密码、2FA 密钥、邮箱取码链接与 Outlook OAuth 凭据均以当前 Windows 用户专属的 DPAPI 密文存放在 `%USERPROFILE%\.config\magpie\codex-autologin\vault.json`，磁盘零明文。
- **掉登录态自动尝试拉起无痕重登**：通过 Magpie 原生 `onSignIn` 网关钩子监听 ChatGPT (Codex) 账号失效事件（`signed-out`），自动按串行队列拉起独立无痕窗口重登并覆盖写回原生 Codex 账号池；内置并发锁、失败 30 分钟冷却、连续失败 2 次自动暂停熔断保护，以及代理瞬断（如 `ERR_CONNECTION_CLOSED`）自动重试刷新。
- **支持三元组导入与导出（多机共用互不顶号）**：支持一键将已托管凭据导出为 `.txt` 文件或复制到剪贴板，也支持点击「导入文件」或拖拽 `.txt` / `.json` 文件载入；每台电脑独立走无痕登录获取各自独立的 `refresh_token`，彻底避免直接复制 Magpie 账号导出文件导致的互相顶掉登录态。

## 安装到 Magpie

通过 GitHub 直接安装：

```bash
magpie plugin add github:Lumid0uce/magpie-codex-autologin
```

或从本地克隆目录安装（适合二次开发，改代码后 Magpie 自动热重载）：

```bash
git clone https://github.com/Lumid0uce/magpie-codex-autologin.git
magpie plugin add ./magpie-codex-autologin
```

## 使用方法

1. 打开 Magpie → **我的模型 / 供应商 / ChatGPT** 弹窗。
2. 往下找到新增的 **「2FA 自动登录」** 区域：
   - 在文本框粘贴一行或多行凭据（自动识别 `————` / `----` / `——` / `--` / 空格 / Tab / 逗号 / 分号 / 竖线；支持 `2FA`、`邮箱取码URL`、`clientId + refreshToken`），输入框下方会实时提示识别结果；也可点 **「导入文件」** / 直接拖入 `.txt`、`.json` 文件；
   - 点 **「无痕登录并导入」**：立即拉起独立无痕窗口登录并导回当前 ChatGPT 账号池（导入完成后若上方原生 ChatGPT 列表未自动刷新，点右上角 ↻ 或关闭重开弹窗即可看到新号）；
   - 点 **「仅保存凭据」**：把已在用的号加密托管下来，以后掉登录态时自动拉起无痕重登；
   - 点 **「一键补登掉线号」**：把池里已退出登录且保存了凭据的号一键排队无痕补登；
   - 点 **「导出」**：经内联确认后可一键导出全部已托管凭据为 `.txt` 文件（自动存到下载目录，可一键打开文件夹）或复制全部三元组到剪贴板，方便备份或发给朋友在另一台电脑独立登录；
   - 勾选/取消 **「掉登录态自动无痕重登」** 与 **「即将到期提前重登」** 可随时控制自动补登行为。

## 环境变量（可选）

- `MAGPIE_CODEX_BROWSER`：自定义无痕浏览器可执行文件路径（默认自动探测 Chrome / Edge / Playwright Chromium）。
- `MAGPIE_CODEX_BROWSER_PROXY`：自定义无痕浏览器代理地址（默认自动继承 Magpie 的 `HTTPS_PROXY` / `HTTP_PROXY`，且 `localhost` / `127.0.0.1` 始终直连回调）。
- `MAGPIE_CODEX_PANEL_PORT`：自定义本地面板服务端口（默认 `39155`，仅监听 `127.0.0.1` 并带 Origin 与会话 Token 校验）。

## 数据与日志位置

- 加密凭据库：`%USERPROFILE%\.config\magpie\codex-autologin\vault.json`
- 设置开关：`%USERPROFILE%\.config\magpie\codex-autologin\config.json`
- 冷却与队列状态：`%USERPROFILE%\.config\magpie\codex-autologin\state.json`
- 运行日志（不含任何密码/密钥/Token）：`%USERPROFILE%\.config\magpie\codex-autologin\worker.log`

## 运行自测

```bash
bun run test/self-test.mjs
```

## License

MIT
