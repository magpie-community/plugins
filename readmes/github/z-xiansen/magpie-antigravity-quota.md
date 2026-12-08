# Antigravity 用量 · Magpie 插件

在 Magpie 侧栏查看当前 Google Antigravity CLI 账号的订阅额度。按模型组显示剩余百分比或剩余数量，以及 Google 返回的重置时间。

## 安装

1. 安装 [Google Antigravity CLI](https://antigravity.google/docs/cli/tutorial/)，并用 `agy --version` 确认版本为 **1.5.22 或以上**。
2. 在终端运行 `agy`，选择 Google 登录并在官方浏览器页面完成授权。可以先运行 `agy usage` 确认账号有可用的订阅额度数据。
3. 在 Magpie 的 **插件 → 发现** 手动安装框中输入 `github:z-xiansen/magpie-antigravity-quota`，也可以运行下面的安装命令。
4. 打开 Magpie 侧栏的 **Antigravity 用量**，点 **刷新用量**。

```sh
magpie plugin add github:z-xiansen/magpie-antigravity-quota
```

如果需要换账号，在 Antigravity CLI 中用 `/logout` 和 `/login`，回到 Magpie 后再刷新。插件以 CLI 当前账号为准。通过 Gemini API 密钥登录的用量请在 [Google AI Studio](https://aistudio.google.com/) 查看。

## 数据流

每次手动刷新时，插件启动本机官方 CLI，运行 `agy usage --json`。Google 的 CLI 负责账户认证和额度查询。插件只把整理后的额度数据送到本机 `127.0.0.1` 上的用量页，不读取 OAuth 令牌或登录文件，不保存额度历史，也不向第三方发送查询结果。页面服务只支持本机访问。

插件没有供应商、模型路由或转发功能。模型仍在 Antigravity 客户端中正常使用。Google 对账号的处理以其服务条款为准。 [官方用量命令](https://antigravity.google/docs/cli/commands/usage/) · [Antigravity 服务条款](https://antigravity.google/terms/)

默认本机端口为 `46187`。如有端口冲突，可通过 `magpie plugin options magpie-antigravity-quota '{"port":46189}'` 改用空闲端口，再重开插件页面。

## English

Install the official Antigravity CLI 1.5.22 or later. Run `agy` and sign in with Google through the CLI's own browser flow. Install the plugin with the command above, open **Antigravity Quota** in Magpie’s sidebar, and select **Refresh quota**.

The local page calls Google’s official `agy usage --json` only when requested. It displays the active CLI account’s remaining quota and reset times. The plugin never handles Google credentials or model traffic. The dashboard is available on the computer running Magpie.

## Development

Run `npm test` with Node.js 22. Install a development checkout with `magpie plugin add .` from its root directory. Magpie manages its own Bun runtime for the plugin host.
