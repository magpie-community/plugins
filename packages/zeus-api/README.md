# magpie-zeus

在 Magpie 里添加宙斯中转密钥和自己的官方订阅。**只用官方账号时，无需注册 Zeus 或填写 Zeus 密钥。** 两种渠道可同时保留，选择模型时决定使用哪份额度。

## 在 Magpie 里安装

在「插件」里添加 **magpie-zeus**。已安装的用户请在「插件 → 已安装」查看更新。使用本地安装时，选择含有 `package.json` 的插件目录并保留它。

## 添加官方账号

1. 打开 Magpie 侧栏「宙斯账号中心 → 官方账号」，选择厂商。点击「复制命令」，在本机终端粘贴并执行。如果复制受限，可选中文本手动复制。
2. 在浏览器中核对厂商网址，按提示授权。需要设备码时，只在厂商指定的官方页面输入。回到 Magpie 的「供应商」页确认登录结果。
3. 打开「Agent」，为要使用的工具选择对应前缀的模型，然后开启新会话。

**已登录宙斯的用户**也可打开「用量」里的 Zeus 卡片。点击「添加 ChatGPT」等按钮并确认后，插件会尝试打开本机终端，让 Magpie 发起登录。若按钮未显示或终端未打开，使用账号中心或下表里的命令即可。打开终端后仍需本人授权。

| 账号 | 在本机终端执行 | 模型前缀 | 使用条件 |
| --- | --- | --- | --- |
| ChatGPT | `magpie accounts add codex` | `codex/` | Plus、Pro 或 Business |
| Claude | `magpie accounts add claude` | `claude/` | Pro、Max 或 Team，需保留本机 Claude Code |
| Gemini Code Assist | `magpie accounts add gemini` | `gemini/` | Standard 或 Enterprise，需有自己的 Google Cloud 项目 |
| GitHub Copilot | `magpie accounts add copilot` | `copilot/` | 按 GitHub 提示完成设备授权 |

**Grok** 用户在账号中心查看独立 Grok 插件详情，确认后自行安装。使用 SuperGrok 或 X Premium+ 需 Grok Build CLI。**DeepSeek** 用户在「供应商 → ＋ 添加供应商」选 DeepSeek 预设，填写 DeepSeek 开放平台签发的 API Key。

## 添加宙斯密钥

打开「供应商 → Zeus-API 宙斯」，点「登录」，粘贴 [Zeus 控制台](https://zeusnorun.com) 签发的 API Key，点「获取模型」。一把密钥能用多个模型时只需登录一次。如果分组各用一把密钥，保留之前的登录，在同一个供应商下再次登录并输入下一把密钥。每次新增密钥或更改分组后都要刷新模型。

也可在「宙斯账号中心 → 宙斯密钥」复制下面两条命令，在终端依次运行。只在提示时输入宙斯密钥。

```sh
magpie plugin login zeus-api
magpie provider refresh zeus-api
```

在「Agent」中选择 `zeus-api/` 开头的模型会消耗 Zeus 额度。要优先用官方订阅，请选择上表中对应的前缀。插件保留原有默认模型和备用设置。若希望官方额度耗尽后使用 Zeus，请自行在「备用」中选择宙斯模型。只想使用官方额度时，请检查备用设置和路由组。

## 本地安装包的账号菜单

Windows 双击 `Accounts.cmd`，macOS 和 Linux 在解压目录运行 `sh accounts.sh`。按 `1` 添加宙斯密钥并刷新模型，按 `2` 添加 ChatGPT，`3` 添加 Claude，`4` 添加 Gemini Code Assist，`5` 添加 GitHub Copilot。完成后可继续选择，按 `0` 退出。菜单和登录命令都需要先安装 Magpie 命令行。

## 账号、费用与权限

- 账号中心是本地静态页面。只有点击「检查供应商列表」时才使用 `providers:list` 读取供应商标识和名称。看到供应商名称后，仍需到「供应商」页核对登录状态。
- 官方账号由 Magpie 管理。插件不会读取厂商的访问令牌，也不会把官方凭据发给 Zeus。请勿将官方密码、授权码或官方 API Key 填入宙斯登录框。
- Magpie 默认在本机 `~/.config/magpie/plugin-auth.json` 管理宙斯密钥。插件只将选中的宙斯密钥和对应的模型请求发往 `https://zeusnorun.com/v1`，不跟随重定向。请求可能包含消息、代码、附件和工具内容。
- 宙斯通过 `/v1/models` 按密钥获取对话模型。GPT-5 及后续系列、o 系列与 Codex 使用 Responses，Claude 使用 Messages，其余对话模型默认使用 Chat Completions，需要对应分组支持。
- 在「用量」或运行 `magpie quota zeus-api` 查看 `/v1/usage` 返回的余额、今日请求数和实际费用。同一钱包的余额请勿相加。真实调用和模型测试可能产生费用。

## English

Install **magpie-zeus** from the Magpie Plugins page. Open **Zeus Accounts → 官方账号**. Choose a service, copy the command shown on the page, run it in your local terminal and complete sign-in on the vendor's site. No Zeus key is required. If your Zeus usage card is available, you can also confirm a sign-in button there to launch Magpie in a terminal. Check Providers for the result. Claude requires Claude Code. Gemini requires Code Assist Standard or Enterprise with your own Google Cloud project. Grok uses its own plugin and the Grok Build CLI. For DeepSeek, add the official API key under the DeepSeek provider preset.

For the relay, sign in to **Zeus-API 宙斯** with a key from [Zeus](https://zeusnorun.com). Repeat for each key and run `magpie provider refresh zeus-api` after each change. With a local package, run `Accounts.cmd` on Windows or `sh accounts.sh` on macOS or Linux to select either kind of account.

Choose `codex/`, `claude/`, `gemini/` or `copilot/` for the corresponding subscription, or `zeus-api/` for the relay. Configure fallbacks yourself. Zeus receives the selected relay key and request content, and charges may apply. Shared wallet balances should not be added together. Magpie handles official sign-in separately. The page can read provider IDs and names on request using `providers:list`. It cannot read credentials or confirm login status.
