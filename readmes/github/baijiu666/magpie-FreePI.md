# magpie-FreePI

把 free-pi（freepi.ai）的模型池接进 magpie。

## 功能

- GitHub 设备码登录，也可以粘贴已有的 Bearer token。
- 模型列表跟随 free-pi 官方目录自动更新，支持流式对话。
- 自动按官方节奏看广告保活，无需额外操作。
- 额度用尽或会话冲突时自动重试，并让 Magpie 切换到其他账号。
- 用量卡片显示今日剩余额度。

> 登录即表示同意 free-pi 的条款。免费版靠展示广告维持，并可能用对话训练模型。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-FreePI
```

## 使用

作为 magpie 插件加载后，在供应商列表里选择 **free-pi**，按提示登录即可。

## 自检

在仓库根目录运行：

```bash
npm test
npm run check
```

## License

MIT