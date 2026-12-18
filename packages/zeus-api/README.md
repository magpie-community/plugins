# Zeus-API 宙斯

用 [Zeus-API](https://zeusnorun.com) 的模型密钥连接 Magpie。插件会按密钥读取可用模型，为 GPT 和 Claude 选择对应接口，并在供应商卡片显示余额与今日用量。无需填写服务器地址、分组编号或网站密码。

## 在 Magpie 中使用

1. 打开「插件」并添加 **Zeus-API 宙斯**。使用本地包时，请先解压到固定目录，再选择含有 `package.json` 的文件夹。Magpie 会直接读取该目录，请保留它。
2. 在「供应商」里找到 **Zeus-API 宙斯**，点击登录，粘贴 Zeus 控制台签发的 API Key。登录时会校验密钥是否有可用的对话模型。
3. 如果 GPT 和 Claude 使用不同的密钥，再添加一个账号，分别输入对应密钥。每次新增密钥或更改分组后，点一次「获取模型」或运行 `magpie provider refresh zeus-api`，让 Magpie 更新每个账号能使用的模型。
4. 在 Codex、Claude Code 等智能体的模型列表中选择 `zeus-api/` 开头的模型。已有自定义供应商和智能体的默认模型保持原样。

在本地插件目录中也可用终端完成安装。请在交互提示中粘贴密钥。

```sh
magpie plugin add .
magpie plugin login zeus-api
magpie provider refresh zeus-api
magpie quota zeus-api
```

再次运行登录和刷新命令可添加另一把密钥。运行 `magpie provider test zeus-api` 会发起真实的模型请求，可能产生费用。退出所有 Zeus 插件账号可运行 `magpie plugin logout zeus-api`。

## 模型、用量与隐私

| 功能 | 行为 |
| --- | --- |
| 可用模型 | 通过 `GET /v1/models` 按密钥读取，过滤常见的嵌入、语音、图像生成等非对话模型。模型随分组变化。 |
| 协议 | GPT-5 及后续系列、o 系列与 Codex 使用 Responses，Claude 使用 Messages，其余对话模型默认使用 Chat Completions。支持流式回复。 |
| 额度 | 通过 `GET /v1/usage` 读取剩余额度、今日请求数和实际费用。有多个密钥共享一个钱包时，余额不能相加。今日统计以 Zeus 返回的时间范围为准。 |
| 访问范围 | 插件仅向 `https://zeusnorun.com/v1` 发送密钥和相应请求，不跟随重定向。使用模型时，消息、代码、附件及工具内容会随请求经由 Zeus 处理。 |
| 本地保存 | Magpie 管理密钥，默认存放在 `~/.config/magpie/plugin-auth.json`。插件不另存凭据，不读取其它供应商的密钥，无额外遥测。 |

如果登录失败，请核对密钥是否有效、所在分组能否使用对话模型以及访问限制。HTTP 429 表示请求过于频繁，请稍后重试。网络故障时，Magpie 可保留上次成功读取的模型列表。若额度接口没有返回数值，插件不会假设余额为零。

## English

Add the extracted plugin directory in Magpie, then sign in to **Zeus-API 宙斯** with an API key from [zeusnorun.com](https://zeusnorun.com). Repeat sign-in for each key and run `magpie provider refresh zeus-api` after adding keys or changing groups. Select a `zeus-api/` model in your agent. Keep a local installation in place while using it.

The provider reads each key's models from `/v1/models`. It routes GPT-5 and later, o-series and Codex to Responses, Claude to Messages, and other chat models to Chat Completions. Magpie shows the wallet and daily figures from `/v1/usage`. Keys linked to the same wallet share its balance, including when used through a custom provider or Relay Pool. This integration fixes the Zeus origin and selects the protocol per model without a dashboard login.

Magpie stores keys in its plugin authentication file. OpenCode uses its own credential store. The plugin sends the selected key and model requests, including any messages, tool content and attachments, only to the Zeus HTTPS API. It has no runtime dependencies or telemetry. Inference requests, including provider tests, may incur charges.
