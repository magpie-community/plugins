# 时云 Code · Magpie 插件

为 [时云 Code](https://wb.vurio.ai) 提供 OpenAI 兼容模型。Provider ID 为 `shiyuncode`，模型请求发往账号返回的网关地址（当前为 `https://api.nuoda.vip/v1`）。

## 登录

选择「时云 Code 浏览器 Cookie 登录」会在默认浏览器打开面板，然后在 Magpie 输入框粘贴 `wb.vurio.ai` 的 Cookie；也可以选「时云 Code 粘贴 Cookie」直接输入。插件用 Cookie 读取 `/api/user/profile` 和 `/api/user/token-key`，复用账号已有 API Key，不会创建或轮换密钥。可在浏览器开发者工具的 Network 请求头中复制 `Cookie`，只复制请求头，不要复制 `Set-Cookie`。

Magpie 会把登录账号存在自己的账号存储中。插件在会话续期时会读取站点轮换后的 Cookie，并在宿主支持时写回。Cookie 只发给 `https://wb.vurio.ai`；API Key 只发给面板返回的 HTTPS 模型网关。

## 能力

- 从公开模型目录加载模型及上下文、输出上限、工具调用、推理和图片能力；不可用时回退到网关 `/models` 和内置模型。
- 显示积分余额、人民币估值、累计请求和最近 50 次调用的积分消耗。
- 支持多个时云账号，每个账号使用自己的 API Key 和 Cookie。
- 没有运行时依赖；测试使用 Node 内置 test runner，所有网络请求均为 mock。

## 安装

```sh
magpie plugin add shiyun-code
# 本地开发
magpie plugin add /Users/weiwei/AI/projects/magpie-plugin/shiyun-code
```

## 开发

```sh
npm test
```
