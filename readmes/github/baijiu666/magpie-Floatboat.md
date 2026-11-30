# magpie-Floatboat

把 Floatboat 的模型网关接进 magpie。

## 功能

- 登录：浏览器登录，或从本机已登录的 Floatboat 客户端导入（Windows / macOS / Linux；Windows 已实测，支持多账号）
- 多账号：登录方法导入第一个；宿主「导入账号」一次导入全部（JSON / 回调链接 / sk- key / access|refresh，支持多目录）
- 支持 DeepSeek / Gemini / GPT / Claude
- 积分进度条
- 新手积分自动领取
- token 自动续期
- 官方同款 FBK1 加密鉴权（不再被注入维护提示；只有 sk- key 的账号回退裸 Bearer）

## 安装

```bash
magpie plugin add github:baijiu666/magpie-Floatboat
```

## 使用

作为 magpie 插件加载后，在 provider 列表里选择 Floatboat，按提示登录即可。

## 批量登录 / 导出

在仓库根目录双击 `scripts\login-accounts.cmd`，逐个账号登录；或用 `node scripts/export-accounts.mjs` 导出本机账号。生成 `accounts.jsonl` 后，在 Floatboat 的「导入账号」里选它。

## 自检

在仓库根目录运行：

```bash
node scripts/smoke.mjs
node --test tests/*.test.mjs
```

## License

MIT