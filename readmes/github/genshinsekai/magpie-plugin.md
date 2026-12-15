# 元深 API 官方 Magpie / OpenCode 插件 (`opencode-genshinsekai-auth`)

元深 API（[genshinsekai.pro](https://genshinsekai.pro)）官方供应商插件，将元深 API 的多协议模型、分组倍率与实时额度无缝接入 [Magpie](https://usemagpie.ai) 与 [OpenCode](https://opencode.ai)。

## 快速安装

- **网页一键安装（推荐）**：[打开 Magpie 插件详情页](https://usemagpie.ai/p/github/genshinsekai/magpie-plugin)
- **客户端协议直达**：`magpie://plugin?name=github:genshinsekai/magpie-plugin`
- **命令行安装**：

```sh
magpie plugin add github:genshinsekai/magpie-plugin
```

添加后在 Magpie 中登录供应商 `genshinsekai`（元深 API），即可在所有 Agent 中以 `genshinsekai/<model>` 使用已授权模型：

```sh
magpie plugin login genshinsekai
magpie provider test genshinsekai
magpie quota
```

## 核心特性

- **网页一键授权 + API Key 兜底**：
  - 主推浏览器设备码网页授权（自动轮询完成，无需手动复制密钥），同时支持直接粘贴 `sk-...` API Key 登录（兼容无头环境及旧版服务端）。
- **同账号多分组 Key 并存**：
  - 同一元深账号下的不同分组令牌（例如 `default`、`vip`、`svip`）会按各自 `uid` 与 `accountId` 独立保存，互不覆盖，可在 Magpie 中同时参与路由与额度展示。
- **四协议原生透传**：
  - 自动按模型路由至对应原生端点，并开启 `passthrough: true` 与 `searches: true`，保留 Claude Code / Codex 的原始请求体、请求头（如 `anthropic-beta`）及托管联网搜索能力：
    - Anthropic Messages：`@ai-sdk/anthropic` → `/v1/messages`
    - OpenAI Responses：`@ai-sdk/openai` → `/v1/responses`
    - Google Gemini：`@ai-sdk/google` → `/v1beta/models/<id>:streamGenerateContent?alt=sse`
    - OpenAI Chat Completions：`@ai-sdk/openai-compatible` → `/v1/chat/completions`
- **动态模型与分组倍率同步**：
  - 根据令牌所属分组实时拉取可用模型、倍率标签（`rate` / `free`）、价格与推理档位；若目标端点暂未提供 `/v1/magpie/models`，自动回退至 `/v1/models` 并智能推导协议。
- **实时余额 / 周期额度卡片与快捷操作**：
  - 无限额令牌直接呈现预付钱包余额（参与 Magpie 路由选路）；有限额或周期重置令牌同时展示当前周期进度、重置倒计时与账户总余额，并提供「充值」「开票中心」「令牌管理」卡片快捷跳转。
- **登录状态保护**：
  - 上游返回余额不足、额度耗尽或分组无模型权限错误时自动标记 `X-Magpie-Sign-In: kept`，避免被误判为登录失效。
- **零构建零依赖**：
  - 仓库根目录即直接可运行的 ES 模块（`index.mjs`），不依赖任何第三方运行时包。

## 凭证与隐私说明

- 登录凭证由 Magpie 仅保存在本机 `~/.config/magpie/plugin-auth.json`（文件权限 `600`）。
- 仅保存你授权或粘贴的 `sk-...` API Key 及对应账号/分组元信息，不保存网页密码或登录 Cookie。
- 如需撤销，可随时在 [元深 API 控制台令牌管理](https://genshinsekai.pro/keys) 禁用或删除对应令牌，或在终端执行 `magpie plugin logout genshinsekai`。

## 本地开发与测试

```sh
bun test
```

可通过 `plugins.json` 的 `options`（`apiBase` / `webBase`）或环境变量 `GENSHINSEKAI_API_BASE` / `GENSHINSEKAI_WEB_BASE` 覆盖默认上游地址（默认 `https://api.genshinsekai.pro` 与 `https://genshinsekai.pro`）以便本地联调。

## License

[MIT](./LICENSE)
