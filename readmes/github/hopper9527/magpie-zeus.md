# magpie-zeus

用宙斯密钥获取模型、查看余额，同时保留自己开通的官方订阅。已有宙斯密钥的用户，直接打开侧栏的 **宙斯 · 添加账号**，默认就能看到官方账号的添加步骤。用量页只显示用量和余额。

## 安装与更新

在 Magpie「插件 → 发现」清空搜索，在底部「已有想装的？」粘贴 `hopper9527/magpie-zeus` 并安装，或[打开插件详情](https://usemagpie.ai/p/github/hopper9527/magpie-zeus)。请核对发布者 `hopper9527`。已从 GitHub 安装的用户在「插件 → 已安装」更新即可，保留已有的宙斯密钥。

Windows 用户也可以[下载 v0.3.0](https://github.com/hopper9527/magpie-zeus/releases/download/v0.3.0/magpie-zeus-v0.3.0.zip)，解压到固定目录运行 `Install-Zeus.cmd`。请保留这个目录。已用 ZIP 安装的用户可退出 Magpie，备份旧插件目录，用新版解压出的整个插件目录替换旧目录并重新打开 Magpie。仅需选择一种安装方式。

## 在宙斯中转之外添加官方账号

1. 从侧栏进入「宙斯 · 添加账号」。也可在「供应商 → Zeus-API 宙斯」编辑页的「高级」上方找到「添加官方账号」。点选服务可查看步骤和限制，不会立即打开浏览器。
2. 回到 **供应商 → ＋ 添加供应商**，在「订阅」里选对应卡片，核对网址后在厂商官网授权。若已由 Magpie 识别本机账号，先看「供应商」中是否已有所需订阅。需要第二个 ChatGPT 或 Claude 账号时，再点一次对应的订阅卡片。
3. 在「Agent」中选择对应前缀的模型并开启新会话。原来的宙斯密钥继续有效。若只允许发往指定官方渠道，请检查「备用」，避开 `auto/` 和 `group/` 等可能跨渠道的路由组。

| 服务 | 添加位置 | 选模型时看这里 |
| --- | --- | --- |
| ChatGPT Plus、Pro 或 Business | 订阅里的「ChatGPT」。另一张「ChatGPT API」单独计费 | `codex/` |
| Claude Pro、Max 或 Team | 订阅里的「Claude」。**Magpie 提示有封号风险**，请先阅读警告，不能接受时停止。需保留本机 Claude Code | `claude/` |
| Gemini Code Assist | 「Gemini CLI」。需 Standard 或 Enterprise 账号和自己的 Google Cloud 项目 | `gemini/` |
| GitHub Copilot | 「Copilot」。只在 GitHub 官网输入本次授权的设备码 | `copilot/` |
| Grok | 另装独立的 Grok 插件并核对权限。SuperGrok 和 X Premium+ 需 Grok Build CLI | 选择该插件提供的模型 |
| DeepSeek | 选择 DeepSeek 厂商预设，核对地址后填官方开放平台密钥 | 选择该预设提供的模型 |

Magpie 的[页面接口](https://usemagpie.ai/docs/zh/plugins)目前不支持从面板直接启动原生订阅授权。面板展示本机指引，登录由 [Magpie 的订阅流程](https://usemagpie.ai/docs/zh/subscriptions)处理。部分服务提供可手动执行的命令。插件不自动启动终端，也不检查登录状态。

## 添加一把或多把宙斯密钥

在「供应商 → ＋ 添加供应商 → 来自插件」中选「Zeus-API 宙斯」，点「登录」，仅输入 [zeusnorun.com](https://zeusnorun.com) 签发的密钥，点「获取模型」。如果已有一把密钥，打开这个供应商，点「添加另一个密钥」再点「重新获取模型」。

同一把密钥支持 GPT、Claude、Gemini、Grok 或 DeepSeek 时，只需添加一次。分组各有密钥时才分别添加。模型列表由每把密钥的分组决定，选 `zeus-api/` 开头的模型会使用宙斯额度。GPT-5 及之后的系列、o 系列和 Codex 使用 Responses，Claude 使用 Messages，其他对话模型默认使用 Chat Completions。共享钱包的余额请勿相加。

## 账号与数据安全

- 页面和面板只使用本地文件，不申请供应商列表读取权限，不设账号输入框，不读取剪贴板。复制命令及打开独立 Grok 插件详情都需要用户主动点击。
- 订阅授权由 Magpie 和厂商处理。插件不接收、保存或转发官方登录令牌，不改动默认模型、备用或路由设置。请勿将官方密码、验证码、Cookie 或官方 API Key 粘贴到宙斯。部分常见凭据格式会在本机被拦截，通用的 `sk-` 前缀无法判断签发方。
- 宙斯密钥由 Magpie 在本机管理，默认位置是 `~/.config/magpie/plugin-auth.json`。请保护该文件，不要分享配置或带密钥的截图。宙斯插件只向 `https://zeusnorun.com/v1` 的指定接口发送所选宙斯密钥，不跟随重定向。模型请求仅保留必要协议头。选择宙斯或路由回退到宙斯时，请求内容可能包括消息、代码、附件及工具结果，真实调用可能扣费。

## 本地账号助手

仅本地安装包另附账号助手。Windows 运行 `Accounts.cmd`，macOS 或 Linux 可在解压目录执行 `sh accounts.sh`。按 1 添加宙斯密钥，按 2、4 或 5 启动本机 Magpie 的 ChatGPT、Gemini CLI 或 Copilot 登录，按 3 查看 Claude 风险提示，按 0 退出。助手需要已安装的 Magpie 命令行。

## English

Open **Zeus · Add account** in the sidebar or **Add an official account** in the Zeus provider editor. Select a service for local instructions. Use **Providers → Add provider** for native sign-in. Select the ChatGPT subscription card for Plus, Pro or Business. Claude users should review Magpie’s account restriction warning before proceeding. Gemini CLI requires Code Assist Standard or Enterprise with a Google Cloud project. Grok uses a separate plugin. DeepSeek uses its own API preset.

Only enter keys issued by zeusnorun.com in Zeus. Magpie stores those keys locally. Zeus receives the selected relay key and request content for `zeus-api/` calls. Use the official model prefix and check your fallback and group settings to keep a conversation on one provider. The local guides do not request provider-list access or collect subscription credentials.
