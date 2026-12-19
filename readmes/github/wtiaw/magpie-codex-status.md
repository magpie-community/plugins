# Codex Status for Magpie

在 [Magpie](https://usemagpie.ai/) 侧栏查看 Codex 账号的订阅到期时间和剩余额度，需要重新登录时打开 Magpie 自带的 ChatGPT 登录流程。独立社区插件，由 [wtiaw](https://github.com/wtiaw) 维护。 [English](#english)

![Codex 订阅页面，使用虚构账号，展示订阅到期日、两种额度周期和登录提示](docs/preview.png)

## 安装

```sh
magpie plugin add github:wtiaw/magpie-codex-status
```

在 Magpie 侧栏打开 **插件 → Codex 订阅**。初次使用插件时，Magpie 可能先下载 Bun 运行环境。无需额外的桌面助手。

也可以从 [Releases](https://github.com/wtiaw/magpie-codex-status/releases) 下载 ZIP。解压后，在能看到 `magpie-codex-status` 文件夹的目录运行以下命令，并保留该文件夹。

```sh
magpie plugin add ./magpie-codex-status
```

## 使用

- **查到期**。按最早到期、最低剩余额度或原始顺序排列。时间按本地时区显示。7 天内到期显示橙色，已到期显示红色。若 Magpie 标记为自动续订，页面会标出续订时间。
- **查额度**。页面打开时每分钟读取一次 Magpie 缓存，点「刷新」可立即重读。没有新数据的周期会显示「等待更新」。鼠标悬停在额度条上可查看已知的重置时间。
- **看重置时间**。每个账号卡片新增「重置时间」卡，分别显示 5 小时和 7 天额度的下一次重置时间。当天显示时分，跨天显示完整日期，缓存刚过期时显示「等待更新」。
- **查状态**。「已启用」表示该账号在 Magpie 中已开启。「需关注」汇总登录相关报错、额度读取失败、额度用完及已到期的记录。登录提示根据缓存错误判断，页面不主动探测登录有效性。
- **添加账号**。桌面端点击「添加账号」，确认打开浏览器，然后选择一个尚未加入 Magpie 的 ChatGPT 账号完成验证。
- **重新登录**。点击顶部或账号行旁的「重新登录」，确认打开浏览器，然后在 ChatGPT 的账号选择页选择对应的原账号。Magpie 当前没有按邮箱直接选中账号的命令，所以插件不会把邮箱发送给登录流程，账号选择由你在浏览器中完成。
- 登录由 Magpie 处理，插件无需保存密码或二次验证码。

网页版、旧版 Magpie 或无法打开浏览器时，可在运行 Magpie 的电脑上执行以下命令，完成后回到页面刷新。

```sh
magpie accounts add codex
```

## 本地数据与权限

这是带本机服务的页面插件，服务以当前用户权限运行。安装前可查看 [服务入口](index.mjs)、[数据处理](lib/accounts.mjs) 和 [登录调用](lib/signin.mjs)。

- 服务只监听 `127.0.0.1:37416`。如有冲突，在插件选项中设置 `{"port":37417}` 后重新打开页面。
- 通过本机 Magpie 网关读取 `/v1/magpie/accounts?provider=codex` 和 `/v1/magpie/quotas?kept=1&holds=0`。后者包含多个供应商的缓存，服务只选用与本机 Codex 账号匹配的订阅。若网关开启鉴权，使用宿主提供的本机网关密钥。
- 服务按账号标识匹配到期时间和额度，只向页面返回遮挡后的邮箱、列表序号、套餐、时间、状态和额度。账号标识、原始错误及网关密钥留在服务端。数据只在内存中处理。截图全部使用虚构数据。
- 登录按钮调用宿主提供的 Magpie 程序，固定执行 `accounts add codex`。插件不读取凭据文件或命令输出，不代填密码或验证码。无遥测，无外部脚本，无供 AI 助手调用的工具。
- Magpie Web 可将页面转发给已登录的浏览器。请只向可信用户共享你的 Magpie 实例。页面的本机访问检查主要用于隔离其他网页，同一电脑上的程序仍可访问本机服务。

## English

Codex Status is an independent Magpie sidebar plugin. Run `magpie plugin add github:wtiaw/magpie-codex-status` and open **Plugins → Codex Status**. It runs in Magpie’s Bun host with no external runtime dependencies.

Compare masked accounts, plan end dates and remaining quota. Each account now includes a visible reset-time card for its 5-hour and 7-day windows. Sort by expiry or remaining allowance, or filter for issues and upcoming dates. **Enabled** reflects the Magpie account switch. Sign-in warnings are hints from cached errors. The page checks the local cache every minute while visible. **Refresh** rereads it without asking the vendor. [Narrow dark preview](docs/mobile.png)

On desktop, use **Add account** to run Magpie’s interactive `magpie accounts add codex` flow and choose a new ChatGPT account. Use **Sign in again** from the header or an account row and choose the matching existing account in the browser. Magpie currently has no account-specific manual-login argument, so the plugin leaves that choice to you. In Magpie Web, run the command on the host computer instead.

The host module runs with your user privileges. It listens only on 127.0.0.1, port 37416 by default. Change the port in plugin options if occupied. It reads local Codex account metadata and Magpie’s cached quotas, using the host-supplied local gateway key when present. Account identifiers are matched in memory and only masked display data reaches the page. No credential files, captured command output, tracking or agent tools. Trusted viewers of your Magpie Web instance can see the panel. Local applications can also reach the loopback service.

## Development

Use Node.js 22 or later for tests. The standard suite uses fixtures and local loopback servers. The optional UI test uses headless Chrome, a sandboxed frame and synthetic accounts. It writes preview images to `docs/`.

```sh
npm test
npm pack --dry-run --ignore-scripts
npm install --no-save --package-lock=false playwright-core
node test/preview.mjs
```

Tested with Magpie 0.1.6774 on Windows. Available data depends on your Magpie version and cache. See [Magpie’s plugin guide](https://usemagpie.ai/docs/plugins) and [community distribution rules](https://github.com/magpie-community/plugins#the-market).

[MIT License](LICENSE)
