# magpie-codex-autologin

[Magpie](https://github.com/yetone/magpie) 官方原生插件（**`slot: "provider"` 嵌入式面板 + `onSignIn` 网关自动补登钩子**），无需修改或重编译 Magpie 主程序，不受官方自动更新影响：

- **直接嵌入现有「我的模型 / 供应商 / ChatGPT」弹窗**：无需新建额外供应商或侧边栏标签——直接在原生 ChatGPT 弹窗里粘贴一行或多行 `账号----密码----2FA`，点「无痕登录并导入」即可自动拉起独立无痕窗口登录并写入原生 ChatGPT 账号池。
- **独立无痕浏览器 + 人机验证安全边界**：每次使用全新临时 `--user-data-dir` 拉起 Edge `--inprivate`（或 Chrome `--incognito`），直连 CDP 自动填邮箱、密码和离线计算的 6 位 RFC 6238 TOTP 码（`navigator.webdriver = false`），关闭后立即删临时目录、互不串号；如遇人机验证 / 邮箱验证码 / 多工作空间选择会立即暂停自动化并弹 Windows 提醒交由人工完成。
- **Windows DPAPI 加密存储**：所有密码和 2FA 密钥以当前 Windows 用户专属的 DPAPI 密文存放在 `%USERPROFILE%\.config\magpie\codex-autologin\vault.json`，磁盘零明文。
- **掉登录态自动尝试拉起无痕重登**：通过 Magpie 原生 `onSignIn` 网关钩子监听 ChatGPT (Codex) 账号失效事件（`signed-out`），自动按串行队列拉起独立无痕窗口重登并覆盖写回原生 Codex 账号池；内置并发锁、失败 30 分钟冷却与连续失败 2 次自动暂停熔断保护。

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
   - 在文本框粘贴一行或多行 `账号----密码----2FA`（支持 32 位 Base32 密钥或 `otpauth://` 链接）；
   - 点 **「无痕登录并导入」**：立即拉起独立无痕窗口登录并导回当前 ChatGPT 账号池；
   - 点 **「仅保存凭据」**：把已在用的号加密托管下来，以后掉登录态时自动拉起无痕重登；
   - 点 **「一键补登掉线号」**：把池里已退出登录且保存了凭据的号一键排队无痕补登；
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
