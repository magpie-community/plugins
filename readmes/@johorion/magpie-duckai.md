# magpie-DuckAI

duck.ai 提供的是匿名对话，这个插件把它接到 magpie —— 注册和 API key 都不需要。

## 功能

- 6 个免登录对话模型，OpenAI 兼容，支持流式与多轮。
- 支持一次生成一张图片。
- 纯 Node，零依赖，不装浏览器。
- 聊天里的图片和文件会转成文字说明，不上传附件。

## 首次使用

上游按出口网络做一次人机验证。在仓库根目录运行：

```bash
node scripts/trust.mjs
```

按提示解一次验证。换网络后需要重跑。

## 安装

```bash
magpie plugin add github:Johorion/magpie-DuckAI
```

## 使用

在 provider 列表里选择 Duck.ai，点「无需登录 · 直接启用」。

## 自检

在仓库根目录运行：

```bash
node --test
node scripts/check.mjs
```

## License

MIT
