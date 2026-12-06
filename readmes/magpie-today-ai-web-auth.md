# magpie-today-ai-web-auth

适用于 [Magpie](https://github.com/magpie-community) 的 **Today AI (`today.ai`)** 网页端反代插件，开箱即用，支持免抓包自动读取本机浏览器登录态、多模型真实切换与聊完自动清理（零污染 Sunny 主聊天窗）。

## 核心特性
- **免手动抓包登录**：自动读取 macOS 上 Chrome / Arc / Brave 的 `today.ai` 登录 Cookie，并自动通过 `auth.today.ai` 刷新 JWT。
- **手动粘贴兜底**：不想授权 macOS 钥匙串时，可直接粘贴 `__Secure-better-auth.session_token` 或 Bearer Token。
- **多模型真实切换**：支持 `GPT-6 Luna`、`GPT-6.1 Sol`、`Claude Sonnet 5.5`、`Claude Opus 5.5`、`DeepSeek V4.1 Flash`、`Qwen3.8 Flash`、`GLM 5.3 Flash`。
- **零污染自动清理**：每轮对话结束后自动调用批量删除接口清理本轮提问与回复，不刷屏 Sunny 主界面；同时在插件侧保留多轮上下文。

## 安装方式

在 Magpie 的插件管理中添加以下 GitHub 依赖，或直接写入 `~/.config/magpie/plugins/package.json`：

```json
"magpie-today-ai-web-auth": "github:oVu-Lab/magpie-today-ai-web-auth"
```

重启 Magpie 后，在供应商面板找到 **Today AI (Web)**：
1. **自动登录**：先在 Chrome/Arc/Brave 登录 `https://today.ai`，再点击 **Sign in with Browser**（首次读取加密 Cookie 时，在 macOS 钥匙串弹窗点击「始终允许」即可）。
2. **手动登录**：选择 **Paste Session Cookie / Token**，填入 `__Secure-better-auth.session_token` 的值。

## 免责声明
本项目仅供个人学习与技术研究，请遵守 Today AI 服务条款，切勿用于滥用或商业用途。
