# magpie-translate-bridge（前置翻译）

一个 [Magpie](https://usemagpie.ai) 插件（**虚拟供应商 + 侧边栏可视化配置页**）：在你把中文提示词发给最终模型（如 Claude Opus 或自定义路由组 `group/*`）之前，先调用你选定的网关模型将中文用户文本精准译为英文，再连同原始图片一起无损转发给下游模型，出站响应原样流式返回。

## 特性

- **作为独立供应商暴露在网关中**：供应商 ID 为 `translate-bridge`（显示名 `前置翻译`），勾选的下游模型会暴露为 `translate-bridge/<别名>`，客户端想走前置翻译就选它，不想走就直接选原模型。
- **任意选择网关已有模型 / 路由组**：
  - 前置翻译模型可选本机 Magpie 已添加的任何供应商模型、路由组，或外接独立 OpenAI 兼容 API；
  - 下游目标支持任意供应商模型及自建 `group/*` 路由组。
- **预设精准、零废话翻译提示词**：内置防误答、防污染的翻译 System Prompt（使用 `<source_text>` 定界并自动占位保护代码块、行内代码与系统标签），可在页面随时编辑或一键恢复默认，并支持在线试译。
- **图文混合消息原样透传**：仅提取 `role === "user"` 中的含中文纯文本送去翻译，Anthropic / OpenAI Chat / OpenAI Responses 中的所有图片块、文件块、`tool_result`、`tool_use` 均字节级原样保留，绝不发给翻译模型。
- **保护 Claude Prompt Cache**：按原文 SHA-256 本地持久化缓存译文，多轮对话带回的历史中文消息替换成逐字一致的英文。
- **出站零干预 & 可选回复语言**：响应原样流式返回，不做英译中；提供「要求下游用中文回复」开关（默认关闭，支持全局与单模型覆盖）。
- **纯外挂，不影响 Magpie 更新**：插件与配置文件保存在 Magpie 配置目录（Docker 下为 `magpie-config` 卷），升级 Magpie 镜像后完整保留。

## 安装与使用

### 从 GitHub 安装

```sh
magpie plugin add github:onlylovehuan/magpie-translate-bridge
```

或在 Magpie 界面 **插件 → 发现 → 非官方插件 · GitHub** 中搜索 **前置翻译 / magpie-translate-bridge** 一键安装。

### 本地目录安装（开发/自用）

```sh
magpie plugin add /path/to/magpie-translate-bridge
```

### 启用与配置

1. 免登录启用 `translate-bridge` 供应商（CLI：`magpie plugin login translate-bridge`，或直接在 Magpie 供应商页点启用）。
2. 在 Magpie 左侧边栏打开 **「前置翻译」** 页面：
   - 选择 **前置翻译模型**（如 `deepseek/deepseek-chat`）；
   - 按需调整 **翻译提示词**，可在页面直接点击 **测试翻译** 验证效果；
   - 搜索并勾选要接入的 **下游模型或 `group/*` 路由组**；
   - 点击 **保存并生效**。
3. 在你的客户端（Claude Code / Cursor / DSH / OpenAI 兼容客户端等）选择 `translate-bridge/<别名>` 即可使用。

## 发布到 Magpie 插件发现页

按照 Magpie 官方插件规范：

1. 将本目录推送到你自己的公开 GitHub 仓库；
2. 在 GitHub 仓库的 **About → Topics** 中添加 **`magpie-plugin`** 标签；
3. 几分钟内 Magpie 的 **插件 → 发现 → 非官方插件 · GitHub** 就会自动列出你的插件。

## 测试

```sh
npm test
```

## License

MIT
