# TokenRouter auth plugin for magpie / OpenCode

把 [TokenRouter](https://www.tokenrouter.com/) 接进 magpie / OpenCode 的供应商插件。用 API key 登录，自动拉取账号可用模型，所有请求以 OpenAI 兼容的 Chat Completions 协议转发到 `https://api.tokenrouter.com/v1`。

## 功能

- **登录**：API key（`Authorization: Bearer sk-...`）
- **模型列表**：从 `/v1/models` 实时拉取（本机实测 173 个模型）
- **ID 映射**：TokenRouter 的模型 ID 形如 `openai/gpt-5.4-nano`，插件把展示名转成 `openai-gpt-5.4-nano`，请求时还原成原始 ID——避免 magpie 把斜杠当作「供应商/模型」分隔符而丢模型
- **用量**：尽力读取 TokenRouter 常见的余额接口，读不到就不显示，不影响路由

## 安装

### magpie 里从 GitHub
在 插件 → 发现 → 非官方插件 · GitHub 里找到 TokenRouter，点安装；或：

```sh
magpie plugin add github:tzhu240-bot/magpie-tokenrouter-auth
```

### 本地文件夹
```sh
magpie plugin add ./path/to/magpie-tokenrouter-auth
magpie plugin login tokenrouter
magpie provider test tokenrouter
```

登录成功后在模型选择器里用 `tokenrouter/<模型名>`，例如：
`tokenrouter/openai-gpt-5.4-nano`、`tokenrouter/z-ai-glm-5.3-flash-free`。

## 获取 API key

1. 在 https://www.tokenrouter.com/ 注册并登录
2. 在控制台创建 API key（建议：30 天有效期、不填 IP 白名单、不限制模型）
3. 把 `sk-...` 填进 magpie 的 tokenrouter 登录框

## 注意

- 这是**第三方中转站**，对话内容会经过 TokenRouter 的服务器。
- 模型能否使用、是否收费取决于你的 TokenRouter 账户额度；插件不代付、不绕过限制。
- 本插件不含任何 API key，登录信息由 magpie 保存在本机 `plugin-auth.json`。

## License

MIT
