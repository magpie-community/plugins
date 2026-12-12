# magpie-Floatboat

把 Floatboat 的模型网关接进 magpie。

## 能力

- 登录：浏览器登录；或从本机已登录的 Floatboat 客户端导入（Windows / macOS / Linux；Windows 已实测）
- 多账号：宿主「导入账号」一次导入全部（JSON / 回调链接 / sk- key / access|refresh）
- 模型目录：运行时读上游 `GET /v1/models`；上游不提供时用桌面端 0.7.2 官方目录，并把失败原因显示出来
- 积分：接口只给余额（无总量），给 `balance` + 纯数字 `balanceText`；无余额时显示「未提供额度数据」。证据见 `docs/reverse/floatboat/quota.md`
- 新手积分：登录与续期时静默领取
- token 自动续期
- 官方同款 FBK1 加密鉴权；只有 sk- key 的账号回退裸 Bearer
- 导出账号：账号卡片按钮，导出到 `~/Downloads/magpie-floatboat-accounts-<时间戳>.json`

## 安装

```bash
magpie plugin add github:baijiu666/magpie-Floatboat
```

## 模型与计费

21 个模型，来自桌面端 `DEFAULT_MODEL_MULTIPLIERS` / `DEFAULT_MODEL_CONTEXT_WINDOWS` / `DEFAULT_MODEL_ALIASES`。明细见 `docs/reverse/floatboat/capabilities.md`。

- 上下文统一 1,000,000。
- 输出上限声明 32,768，未实测。
- 倍率用桌面端倍率表；没有免费模型。
- `gemini-4-hydrogen`、`gemini-4-argon`、`gpt-6-astra`、`claude-sonnet-5-5` 实测需要 Pro 订阅，标 `disabled`。
- 积分按 token 扣，没有免费通道。

## 使用

作为 magpie 插件加载后，在 provider 列表里选择 Floatboat，按提示登录。

批量登录：双击 `scripts\login-accounts.cmd`，逐个账号登录；`node scripts/export-accounts.mjs` 导出本机账号为 `accounts.jsonl`，再在「导入账号」里选它。

## 已知限制

- 上游 `GET /v1/models` 返回 404 `feature_not_supported`。插件日志出现 `provider.models: 上游模型目录不可用`，模型由内置目录提供。
- 账号被封禁（`newapiBanned`）时聊天返回 403 `access_denied`，插件不做绕过。
- 宿主 Chat 协议会把文件附件拍平，插件不声称支持文件附件。

## 测试

```bash
node scripts/check.mjs
node scripts/smoke.mjs
node --test tests/*.test.mjs
```

## License

MIT
