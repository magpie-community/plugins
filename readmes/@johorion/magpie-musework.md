# magpie-MuseWork

MuseWork（Muse AI 的 AI 工作伙伴）由此成为 magpie 的一个供应商。

## 功能

- 两种登录：打开 museai.im 浏览器登录；从本机导入（Windows / macOS / Linux，多账号）
- 使用账号里全部可用模型，模型目录与思考档位自动同步
- 支持流式对话与图片输入（单张 8 MiB、单轮总计 16 MiB）
- 多账号：本机有多个账号时逐个导入，额度与并发按账号隔离
- 额度卡片，登录态自动续期

## 安装

```bash
magpie plugin add github:Johorion/magpie-MuseWork
```

## 使用

作为 magpie 插件加载后，在 provider 列表里选择 **MuseWork**，按提示完成登录即可。

## 自检

```bash
npm test
```

## License

MIT
