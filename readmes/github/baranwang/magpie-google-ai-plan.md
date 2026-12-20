# Google AI Plan for Magpie

在 [Magpie](https://usemagpie.ai/) 中使用 Google AI 订阅额度调用 Gemini。

## 使用前

你需要符合条件的 Google AI 订阅，以及 Google 已为其开通订阅额度权限的 **Desktop app OAuth 客户端**。可用套餐和接入资格以 [Google 官方说明](https://ai.dev/connect) 为准。

## 安装

在 Magpie 的 **插件 → 发现 → 非官方插件 · GitHub** 中找到 **Google AI Plan** 并安装。也可以在终端运行以下命令。

```sh
magpie plugin add github:baranwang/magpie-google-ai-plan
```

## 登录并选用模型

1. 在 **供应商 → Google AI Plan** 点击 **Sign in with Google**。
2. 输入获批客户端的 **OAuth Client ID** 和 **OAuth Client Secret**，对应 Google 凭据 JSON 中的 `client_id` 和 `client_secret`。
3. 在运行 Magpie 的电脑上用浏览器完成 Google 授权。账号邮箱会显示在供应商详情中。
4. 在 Agent 的模型选择器里，从 **Google AI Plan** 下选择一个 Gemini 模型。

如果 Google 为你的客户端指定了 `User-Agent`，登录前将 Magpie 进程的 `GOOGLE_AI_PLAN_USER_AGENT` 设为获批的 `应用名/版本号`。

## 支持的模型

- Gemini Helium · `gemini-helium`
- Gemini Hydrogen · `gemini-4-hydrogen`
- Gemini Neon · `gemini-4-neon`
- Gemini Carbon · `gemini-4-carbon`
- Gemini 3.5 Flash-Lite · `gemini-3.5-flash-lite`

模型共用 Google AI 的第三方月额度。额度耗尽时，Google 提供的重置时间会显示在错误提示中。

## 登录信息

Magpie 将 OAuth 客户端凭据和账号授权信息存放在配置目录的 `plugin-auth.json`，默认路径是 `~/.config/magpie/plugin-auth.json`。可在供应商详情中退出登录。
