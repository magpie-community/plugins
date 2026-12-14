# SandBase

把 SandBase（api.sandbase.ai）接入 magpie 的供应商插件：提供聊天模型目录与账户用量卡片。

[English](./README.en.md)

## 登录

在 SandBase Console 的 **Developer → API Keys** 创建 API key（`sk-` 开头），填入插件行。

插件会先调用 `GET /v1/account/balance` 验证 key，通过后交由 magpie 保存；key 由 magpie 的凭证库保管，插件读取时通过 `getAuth` 取用。

也可以通过环境变量 `SANDBASE_API_KEY` 提供，优先级高于保存的 key。

## 模型

模型列表来自 `GET /v1/models?type=llm`，缓存 5 分钟，模型 id 与网关保持一致。

列表只包含聊天模型；图片、视频、音频、向量模型以及各类数据 API 不会作为模型出现。

## 账户卡

- **余额**：USD，取自 `GET /v1/account/balance`。进度条以「余额 + 今日已用」为分母，今日已用由 `/v1/account/history` 汇总。
- **免费次数**：每日免费数据 API 调用次数，取自 MCP `sandbase_account`，UTC 00:00 重置。

免费次数用于数据 API；模型调用按 token 从 USD 余额计费。

## 配置

`SANDBASE_BASE_URL` 可覆盖默认地址 `https://api.sandbase.ai`，需为 https 源且不带路径。
