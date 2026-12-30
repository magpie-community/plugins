# opencode-go-auth

OpenCode Go 的 magpie / OpenCode 提供商插件：用你的 OpenCode Go API key（`oc_` 开头）登录，
Go 订阅里的模型就都进了 magpie，可以随意切换。

- 模型：`GET https://opencode.ai/inference/go/openai/v1/models` 的实时列表（chat 模型，随账号和厂商更新）
- 请求头：每个请求自动带上 OpenCode Go 要求的 `x-opencode-session`（按会话稳定，同一对话内不变）和本插件自己的 User-Agent `opencode-go-auth/<版本>`
- 用量：magpie 的额度卡片 / `magpie quota` / `GET /v1/magpie/quotas` 显示 5 小时（rolling）、Weekly、Monthly 三个窗口
- 登录方式：API key（`oc_…`），key 由 magpie 保存在它自己的 `plugin-auth.json` 里，插件不落盘

## 安装

```sh
magpie plugin add github:ailisi787/opencode-go-auth
magpie plugin login opencode-go          # 粘贴你的 oc_ key
magpie plugin                            # 应看到 opencode-go-plugin (OpenCode Go, N models) signed in
magpie provider test opencode-go-plugin deepseek-v4.1-flash
magpie quota                              # 5h / Weekly / Monthly 用量
```

在 magpie 窗口里：Plugins → Add a plugin，填 `github:ailisi787/opencode-go-auth`，然后在该提供商那一行登录。
也可以 `magpie plugin add opencode-go-auth`（npm 上有同名包时）。

> **提供商 id**：插件声明的 id 是 `opencode-go`。magpie 自己内置了同名 preset（OpenCode Go），
> 所以装进 magpie 后它会被显示为 **`opencode-go-plugin`**，模型名是
> `opencode-go-plugin/deepseek-v4.1-flash` 这样。在 OpenCode 里则是 `opencode-go/<model-id>`。

## 模型

登录后模型列表来自 Go 的 `/models`：`deepseek-v4.1-flash`、`deepseek-v4-pro`、`glm-5.3`、`kimi-k3`、
`claude-haiku-5-5`、`gpt-6-luna`、`qwen3.8-flash`……（当前 34 个 chat 模型）。
每个模型的上下文、最大输出、推理档位（low/high/max…）、图片支持和每百万 token 价格都按接口给的填。

不算 chat 的模型不列出来：`decision`（System One 分类模型，如 `jev-1.16`）和 `embedding`（如 `text-embedding-3-small`）。

还没登录时，先摆出 6 个常见模型（`index.mjs` 里的 `FALLBACK_MODELS`），登录后整个换成实时列表。

## 用量

`auth.usage` 读 `GET https://opencode.ai/inference/go/v1/usage`，返回：

| 窗口 | 来源字段 | 说明 |
|---|---|---|
| 5 hours | `usage.rolling` | 5 小时滚动窗口（20% 月额度） |
| Weekly | `usage.weekly` | 每周一 00:00 UTC 重置（50% 月额度） |
| Monthly | `usage.monthly` | 按月重置 |

每个窗口给 `used`（百分比）和 `resetsAt`。额度耗尽时上游会回 429/403，magpie 照常走它的 failover。

## 在 OpenCode 里

模块出口是 OpenCode 1.x 的插件形状（`export default { id, server }`），`config` / `auth` / `provider` / `chat.headers`
都是 OpenCode 的钩子，`usage` 是 magpie 自己的钩子（OpenCode 会忽略它）。
在 OpenCode 里的模型名是 `opencode-go/<model-id>`。

注意：OpenCode 自带的 `opencode-go` 提供商（`/connect` 登录）已经存在时，插件的 `config` 用 `??=` 不会覆盖它；
要用本插件就以插件登录的账号为准。

## 文件

- `index.mjs` — 插件本体（`config` / `auth.loader` / `auth.usage` / `provider.models` / `chat.headers`）
- `package.json` — `magpie` 字段（`name`、`summary`、`maxConcurrency`）
- `_internal` — 导出给测试用的纯函数（`modelFromVendor`、`usageWindows`、`sessionFor`）

## 2026-12-30 实测

- `magpie plugin login opencode-go` → 登录成功，34 个模型
- `magpie quota` → `5h 17% ↻57m · Weekly 38% · Monthly 97%`
- `magpie provider test opencode-go-plugin deepseek-v4.1-flash` → `✓ chat 979 ms`
- `magpie provider test opencode-go-plugin`（不带模型）：默认测到的是免费的 `beam-contributor`，工作区没开
  “Allow paid endpoints that train on request data”，所以会 400 —— 这是厂商那边的隐私开关，不是插件的错。

## 参考

- OpenCode Go 文档：https://opencode.ai/docs/console/go
- magpie 插件文档：https://usemagpie.ai/docs/plugins

## License

MIT
