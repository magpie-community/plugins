# magpie-AgentOne

AgentOne（agent-one.dev）的账号接上 magpie 之后，AgentOne Auto 这个模型就能直接选。

## 功能

- 两种登录：浏览器授权（设备码，登录 agent-one.dev 确认一下即可），或直接导入这台机器上已登录的 AgentOne 客户端（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service）。
- 一个模型通道：`AgentOne Auto`，服务端自动路由到上游模型，支持工具调用、图片与 PDF 输入、推理输出。
- 卡片显示套餐、credits 余额与本月重置时间，账号用邮箱区分。
- 不需要装任何东西，也没有后台进程。

## 安装

```bash
magpie plugin add github:Johorion/magpie-AgentOne
```

## 使用

插件加载后，在 provider 列表里选择 AgentOne 并登录：本机装过 AgentOne 就选「本机导入」，否则选「浏览器登录」。登录后选 AgentOne Auto 开始对话。

## 自检

在仓库根目录运行：

```bash
node scripts/smoke-live.mjs
node --test tests/*.test.mjs
```

## License

MIT
