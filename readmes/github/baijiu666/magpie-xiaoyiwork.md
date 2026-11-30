# magpie-XiaoyiWork

把小艺Work 桌面端的模型能力接进 magpie，复用本机登录态，不需要 API key。

## 功能

- 两种登录：浏览器华为账号登录，或从本机小艺Work 客户端导入（Windows / macOS / Linux）
- 支持 DeepSeek、盘古、GLM、MiniMax、Kimi 等模型，其中 4 个支持图片输入
- 显示点数余额与本期用量进度
- 凭据自动续期，并同步回客户端，避免把客户端顶下线
- 不注入系统提示词，不改动你的消息

## 安装

```bash
magpie plugin add github:baijiu666/magpie-xiaoyiwork
```

## 使用

作为 magpie 插件加载后，在 provider 列表里选择「小艺Work」，按提示登录即可。

## 自检

在仓库根目录运行：

```bash
node scripts/smoke.mjs
node --test tests/*.test.mjs
```

## License

MIT
