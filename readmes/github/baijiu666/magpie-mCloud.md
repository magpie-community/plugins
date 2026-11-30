# magpie-mCloud

把中国移动云盘「灵犀」AI 接进 magpie。

## 功能

- **浏览器登录**：插件打开云盘登录页，你扫码或输入短信验证码登录。插件不保存密码。
- **模型跟随账号**：下拉里就是本号能切换的模型，含 Qwen、DeepSeek、GLM、豆包、九天。
- **深度思考与联网搜索**：默认都开，不用配置。模型不支持思考时自动关掉。
- **工具调用**：模型可以调用客户端提供的工具，插件把动作转换成标准 `tool_calls`。
- **图片与文档**：可发截图、图片、PDF、Word 提问。
- **Token 余额**：显示剩余额度与有效期。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-mCloud
```

## 使用

在 provider 列表里选择「移动云盘灵犀」，添加账号，用浏览器登录一次，然后直接对话。

登录需要 magpie 所在的这台机器安装 Chrome 或 Edge。窗口开在这台机器上，不开在你看面板的那台电脑上。

Linux 上插件查找 `google-chrome`、`microsoft-edge` 和 `chromium`。magpie 若以服务运行、自己没有 `DISPLAY`，插件借用当前用户桌面会话的 `DISPLAY` 再打开窗口。

## 自检

```bash
node --test
node tools/check.mjs
```

## License

MIT
