# Magpie Flow · 请求流向

按请求来源查看会话、实时请求路径和模型用量。页面跟随 Magpie 的语言和主题，支持简体中文与英文。

![使用示例数据的请求流向页面](docs/preview.png)

## 安装

从 GitHub 安装可运行 `magpie plugin add github:Mono-colo/magpie-recent-sources`。

下载并解压源码，在包含 package.json 的目录中运行 `magpie plugin add .`，然后在 Magpie 的插件侧栏打开「请求流向」（Request Flow）。默认服务端口为 34779。页面服务会读取本机网关记录和可用的 Codex 会话信息。

## 使用

- 选择近 5 分钟至近 7 天的显示范围。默认显示近 24 小时内有活动的会话。
- 点击 × 隐藏会话或整个来源。可在「已隐藏」中恢复，也可等下一次请求自动恢复。
- 拖动左侧双横线排列来源、会话和模型，也可聚焦手柄后按 ↑ 或 ↓。
- 悬停来源、会话或模型查看关联路径。点击会话或模型锁定，再次点击、点击空白或按 Esc 解除。

## 开发

在项目根目录运行 `node --test`。直接打开服务页面时可用 `?lang=en` 或 `?lang=zh-CN` 选择语言。第三方声明见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
