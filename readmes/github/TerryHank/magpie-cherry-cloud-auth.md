# Cherry Cloud · Magpie 鉴权插件

在 Magpie 中点击 **登录 Cherry Cloud**，通过官网完成登录。插件自动获取并刷新当前电脑的会话；Magpie 负责模型路由、API 转换和流式输出。

**无需复制 Session 或 token。没有本地模型代理、独立托盘或插件页面。**

An unofficial Cherry Cloud authentication provider for Magpie. Sign in in the official browser flow; the plugin creates its own device credentials and renews the cloud session. Magpie routes, translates and streams the requests directly to Cherry Cloud.

## 安装

在 Magpie → 插件 → 发现 → 非官方（GitHub）中搜索 **Cherry Cloud** 或 **magpie-cherry-cloud-auth**。

也可以通过公开仓库安装：

```sh
magpie plugin add github:TerryHank/magpie-cherry-cloud-auth
```

## 登录

1. 打开 Magpie 的 Cherry Cloud 服务商。
2. 点击 **登录 Cherry Cloud**。
3. 在 Cherry 官方网页完成自己的登录或验证码。
4. 登录完成后，浏览器回调自动交给插件；返回 Magpie 选择模型即可。

命令行也使用相同的浏览器登录流程：

```sh
magpie plugin login cherry-cloud
```

登录采用 Cherry 官方发布的 `@cherryinternal/accounts-portal` SDK。登录期间只启动一个临时本机回调监听器，端口由系统分配；成功、取消或超时都会关闭。**它不是模型流量代理。**

首次登录仍需使用者完成官网要求的账号验证。插件不绕过验证码、付费授权或账号权限。

## 如何转发

```text
你的程序 → Magpie 网关 → Cherry Cloud
                         ↑
               插件处理会话刷新和设备签名
```

运行时代码没有固定本机代理地址，不依赖 OpenBot、Windows helper、旧桥文件或本机 Node 服务。模型请求通过 Magpie 的标准 provider/fetch 接口直接访问登录区域的 Cherry Cloud。

## 模型与状态

- 从云端完整目录动态读取当前标为免费的模型。
- 排除云端标记需要激活的模型，不伪装付费模型为免费模型。
- AMD 标记来自云端 provider 字段。
- 上下文、输出限制和能力使用云端当前返回值；没有硬写四个模型。
- 使用 Magpie 原生模型列表、标签和用量卡片。
- 原生卡片提供刷新目录和接入说明按钮。
- 速度以实际 usage 为准；缺少 usage 时带 `≈` 的数值为估算。
- 界面更新频率由 Magpie 的原生界面决定。

服务商 ID 是 `cherry-cloud`。例如：

```text
cherry-cloud/deepseek-v4-flash
```

AMD 上游的 `amd/` 标记由模型的 `api.id` 保留，客户端不需要自己拼接。以 Magpie 实际列出的模型和云端账号权限为准。

## 数据与凭据

本仓库和发布包不含任何人的账号、会话、token、设备私钥或个人配置。每次登录生成独立设备密钥；不是把开发者的会话分给其他使用者。

登录完成后，Cherry Cloud 凭据交给 Magpie 自己的本机账户存储。门户的身份令牌只在内存中用于换取云端会话，完成后清除。插件不把聊天正文写入文件或监测报告。

自动刷新使用 Magpie 的账户续期锁，避免多个宿主同时消耗同一个轮换令牌。签名与刷新错误只报告状态，不输出响应中的密钥或会话内容。Magpie 的账户文件和备份仍属于私密数据，不应公开分享。

The repository contains the authentication flow, not a personal session. Credentials are kept by Magpie on each user's own computer. Sign in separately on another computer; do not publish or share Magpie's credential files.

## 换电脑

1. 安装 Magpie。
2. 从市场或上面的公开仓库安装本插件。
3. 点击登录，完成自己的 Cherry Cloud 官网授权。
4. 选择模型。其他程序使用这台电脑的 Magpie 网关地址和 `cherry-cloud/` 模型 ID。

不需要搬运旧电脑的私密 token、设备密钥、桥程序或固定路径。登录自启由 Magpie 自己管理。

## 验证

```sh
npm ci --ignore-scripts
npm test
npm run check
```

E2E 脚本启动真实的隔离 HTTP 服务，验证设备签名、并发刷新、401 后安全重放、流式字节、取消、原生 provider 接口和登录回调生命周期，输出 `.openbot-build/e2e.json`。

回调测试使用隔离账号适配器验证本插件的监听器生命周期；Cherry 官方 SDK 的 OIDC 校验由 SDK 实现。浏览器登录入口另通过官方线上服务验证。真实账号和模型调用的验证范围见发布说明。

## 市场收录

本仓库使用 `magpie-plugin` GitHub topic，按 Magpie 的规则显示在“非官方（GitHub）”。该索引有缓存，不代表官方审核或推荐。

参考：[Magpie 插件发布与发现](https://usemagpie.ai/docs/plugins#publishing-and-listing)。

## 许可与关系

本插件代码使用 MIT。外部账号 SDK 单独安装，见 [THIRD_PARTY.md](THIRD_PARTY.md)。本项目与 Cherry Studio、AMD 或 Magpie 官方无隶属关系，也不接入 CherryIN。
