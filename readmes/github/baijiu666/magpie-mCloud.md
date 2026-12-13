# magpie-mCloud

把中国移动云盘「灵犀」AI 接进 magpie。

## 功能

- **浏览器登录**：插件打开云盘登录页，你扫码或输入短信验证码登录。插件不保存密码。
- **模型跟随账号**：登录后从 `agent/list` 读取本号模型、上下文与倍率（`maxInputLength` / `tokenRatio`），`config/get` 补充图片与视频模型。`tokenRatio` 优先；当前个人账号它为 `null`，此时使用旧逆向表里的静态倍率。下拉里含 Qwen、DeepSeek、GLM、豆包、Kimi、九天，以及 Seedream / Wan 图片模型和 Seedance / HappyHorse / Wan 视频模型。
- **图片生成**：图片模型走 `/v1/images/generations`；视频模型只展示，不走聊天接口。
- **深度思考与联网搜索**：默认都开，不用配置。模型不支持思考时自动关掉。
- **工具调用**：模型可以调用客户端提供的工具，插件把动作转换成标准 `tool_calls`。
- **图片与文档**：可发截图、图片、PDF、Word 提问。
- **Token 额度**：有授予总量时画条（已用 / 总量，超支不截断）；只有余额时显示余额数字与有效期。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-mCloud
```

## 使用

在 provider 列表里选择「移动云盘灵犀」，添加账号，用浏览器登录一次，然后直接对话。

登录需要 magpie 所在的这台机器安装 Chromium 内核浏览器。窗口开在这台机器上，不开在你看面板的那台电脑上。Windows、macOS、Linux 都支持。

支持 Chrome、Chrome Canary、Edge、Chromium、Brave、Vivaldi、Opera，以及 Windows 上的 360、QQ、搜狗、2345、猎豹、Maxthon、UC、夸克，另含 Yandex、Whale、Arc。Firefox 与 Safari 不走 Chrome DevTools Protocol，不能用这条登录路径。

- Windows：先查注册表 `App Paths`，再查 `Program Files`、`Program Files (x86)`、`LOCALAPPDATA`、`APPDATA` 和 `PATH`。
- macOS：查 `/Applications`、`~/Applications` 和 `PATH`。
- Linux：查 `/usr/bin`、`/opt`、Snap、Flatpak 和 `PATH`。magpie 若以服务运行、自己没有 `DISPLAY`，插件借用当前用户桌面会话的 `DISPLAY` 再打开窗口。

浏览器装在别处时，用 `MCLOUD_BROWSER_EXE` 指定可执行文件的完整路径。

## 自检

```bash
node --test
node tools/check.mjs
```

## License

MIT
