# deeprelay-auth

把 DeepRelay 订阅接进 magpie 和 OpenCode，并在 magpie 中显示订阅用量和钱包余额。

## 安装

Magpie：

```sh
magpie plugin add ./deeprelay-auth
magpie plugin login deeprelay
```

OpenCode：

```json
{
  "plugin": ["deeprelay-auth"]
}
```

用 `opencode auth login`，选择 deeprelay 后粘贴 API key。

## 说明

- API key 在 [deeprelay.ai/cloud/api-keys](https://deeprelay.ai/cloud/api-keys) 创建，格式 `deeprelay_live_…`。
- 模型列表实时来自 `GET https://api.deeprelay.ai/v1/models?modality=chat`；每个模型带 `PLAN` 或 `PAYG` 标签，有倍率时附加 `×N`。
- 用量来自 `GET /v1/billing/subscription` 和 `GET /v1/billing/balance`，需要 `billing:read` scope；缺少该 scope 时推理仍可用，只是不显示用量。

## 开发

```sh
bun test
```
