# Token Harbor for Magpie

在 Magpie 中使用 Token Harbor 模型，分别查看 Pass 和免费模型的每周用量及重置时间。支持只有免费额度的账户。第三方插件，由 Mu-scorpio 维护。

## 安装与登录

在 Magpie 的插件发现页搜索 **Token Harbor**，或在终端运行下面的命令。

```sh
magpie plugin add github:Mu-scorpio/magpie-tokenharbor
magpie plugin login tokenharbor-pass
magpie sync
magpie quota tokenharbor-pass
```

在登录提示中输入 Token Harbor API Key。同步会刷新 Magpie 模型目录。打开用量页查看 **Token Harbor Pass**，选模型时使用 `tokenharbor-pass/` 前缀。已有自定义供应商的用户可以保留原配置，插件会添加独立供应商。

## 用量与隐私

- [官方额度接口](https://tokenharbor.ai/docs/api/allowance)返回账号级已用百分比，两个额度共享七天窗口。窗口尚未启动时不显示重置时间。该接口不提供美元钱包余额。
- 百分比会取整，两项用量仅作统计。是否继续调用和计费取决于 Token Harbor 账户设置。
- API Key 交给 Magpie 管理。插件只访问 tokenharbor.ai，使用 `/api/cli/free-tier` 查询额度、`/v1/models` 获取模型，并通过 OpenAI 兼容接口发送请求。无需浏览器 Cookie。
- 遇到 401 请重新登录并检查密钥。遇到 403 请检查账号邮箱是否已验证。

## English

Unofficial Token Harbor provider for [Magpie](https://usemagpie.ai/). Run the commands above and enter your API key at the login prompt. Select a model under `tokenharbor-pass/`. The usage panel shows account-wide weekly Pass and free model usage and reset times when available. Percentages are informational. Wallet balances are unavailable through the allowance endpoint. The plugin contacts only tokenharbor.ai.

## Development

Run `npm test` with Node.js 20+ for offline tests. No dependencies or live credentials required.

MIT © Mu-scorpio
