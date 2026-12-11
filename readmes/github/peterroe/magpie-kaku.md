# Magpie → Kaku

让 Kaku 出现在 Magpie 的 Agents 页面，使用 Kaku 官方图标。在 Magpie 选择模型后，插件通过 Magpie 的配置管理接口，把网关地址、专用 Key 和模型写入 Kaku；断开时恢复原来的配置。

这是 **Agent 插件**，不是模型提供商插件。只配置 Kaku 内置助手，不修改 Claude Code、Codex 等外部工具，也不需要修改 Kaku 或 Magpie 的源码。

## 安装并使用

需要已安装 Kaku、支持 Agent plugins 和 TOML 配置的 Magpie，以及至少一个可用的 Magpie 模型来源。插件本身零依赖，不需要 npm install 或构建。

### 1. 安装本地插件

在项目目录运行：

```bash
sh scripts/install.sh
```

脚本自动查找 PATH 中的 magpie，找不到时使用 macOS 的 /Applications/magpie.app/Contents/MacOS/magpie。也可以用 MAGPIE_BIN 环境变量指定可执行文件。

脚本先确保 ~/.config/kaku/assistant.toml 的权限为 **0600（只有当前用户可读写）**：不存在时创建空文件，已存在时不改内容。然后执行 magpie plugin add 注册当前目录，不选择模型，也不写入网关 Key。

**为什么需要这个步骤：** 实测 Magpie 0.1.6032 会把新建 TOML 文件设为 0644，但能保留已有文件的 0600 权限。Agent 插件运行环境没有修改权限的接口，所以用安装脚本提前准备。不要在连接期间删除配置文件；若文件被删除，请重新执行安装脚本后再接入。

安装后，在 Magpie 的 Agents 页面找到 **Kaku**；若页面未刷新，重新打开 Magpie。

### 2. 选择模型

在 Kaku 一行选择 Magpie 的模型。也可以用 CLI 查看模型列表，再选择返回的完整模型 ID：

```bash
magpie models kaku
magpie kaku '<provider>/<model>'
```

替换第二行的占位符，不要原样执行。路由组也可以使用，ID 由 Magpie 提供，不要自行删除来源前缀。

**选择模型会开启 Kaku Assistant**，包括命令失败后的自动修复建议。Kaku 会按其自身逻辑向所选模型发送相关终端上下文；模型用量由 Magpie 中的账号或服务商承担。

### 3. 在 Kaku 中验证

重启 Kaku，并重新开启已有的 k / kaku chat 会话。按 ⌘L 发送一句简单问题；也可以用以 # 开头的自然语言生成命令。

Magpie 网关需要保持运行。插件只负责配置，不代替网关启动、上游登录或模型服务。

## 模型和配置策略

默认配置文件：**~/.config/kaku/assistant.toml**。

首版只有一个模型选择器：Simple Model、Deep Model、旧版 fast_model 和后台记忆整理模型统一跟随 Magpie。这样可以避免旧供应商的模型 ID 被发往新网关。

| 配置 | 接入时的值或行为 |
| --- | --- |
| chat_model | Magpie 根据 Agent 声明写入所选完整模型 ID |
| model、fast_model、memory_curator_model | 同一个所选模型 ID |
| enabled、auth_type | 开启助手，使用 api_key 认证 |
| base_url、api_key | Magpie 实际网关的 /v1 地址及 Kaku 专用 Key；没有硬编码端口或密钥 |
| api_mode | 模型的 native_endpoints 包含 /v1/responses 时选 responses；否则用 chat_completions，由网关适配 |
| chat_model_choices | 仅包含所选模型，避免旧列表或 Kaku 内切换绕过 Magpie 的选择 |
| custom_headers | 暂时清空，避免把原供应商的自定义认证信息转发给网关 |
| native_web_search | 暂时关闭，避免默认启用并非所有来源都支持的托管搜索 |

连接和切换时，Magpie 保存这些字段原来的值；插件不直接读写文件。未列出的字段不主动修改，包括 chat_tools_enabled、第三方搜索配置、忽略的退出码等。若你原来关闭了工具调用，接入后仍然关闭。

**限制：**

- 尚不支持在 Magpie 中分别选择 Simple / Deep Model；请在 Magpie 切换模型，不要同时在 Kaku 的设置中改写受管理字段。
- 使用默认 Kaku 配置目录。若你的 Kaku 使用自定义配置路径，需要先修改 kaku.agent.js 的 config / dir，再安装；不要在路径不匹配时连接。
- 未增加 MCP、Skills、指令文件同步或宿主搜索集成。已有的第三方搜索配置继续由 Kaku 管理。
- 网关的协议转换不等于模型一定支持工具、图片等能力；聊天与工具调用仍需选择适合的模型。

## 断开与卸载

先断开，恢复接入前的字段；原先不存在的字段会被删除。Magpie 保留其他配置和注释，但不保证空白排版逐字一致。

```bash
magpie kaku disconnect
```

重启 Kaku 后恢复使用原来的配置。如果不再需要插件，查看安装记录，并用列表中的名称或本地路径卸载：

```bash
magpie plugin
magpie plugin rm '<列表中的插件名称或路径>'
```

不要在 Kaku 已连接时先删除本地项目目录。先断开、卸载，再移动或删除目录。

## 开发与验证

单元测试需要 Node.js 20 或更新版本，无需安装依赖：

```bash
npm run check
```

集成测试还需要 Magpie 和 Python 3.11+（标准库 tomllib），在临时 HOME / XDG 目录中调用真实 Magpie CLI：

```bash
npm run test:integration
```

macOS 默认使用 /Applications/magpie.app/Contents/MacOS/magpie；其他系统默认从 PATH 查找。可通过 MAGPIE_BIN 和 PYTHON 环境变量指定可执行文件。

集成测试只使用合成配置和假密钥，禁用账号发现，并保留一个独立的本地端口，避免连到正在运行的真实网关。测试完成后删除临时目录，不改写当前用户的 Kaku 或 Magpie 配置。

已验证：

- 插件在 Magpie 的内嵌 JavaScript 引擎中加载，安装保留已有配置内容；安装脚本准备的配置保持 0600 权限。
- Chat Completions / Responses 模型切换，以及旧模型覆盖项的处理。
- 原值恢复、新增字段删除、注释和无关设置保留、连接期间无关设置的修改保留。
- 无配置文件时由安装脚本创建私有文件再连接；TOML 损坏时拒绝覆盖。

验证基线：**Magpie 0.1.6032** 的真实 CLI；字段和读取逻辑核对 **Kaku 0.30.0** 源码。没有声明最早兼容版本。当前未执行真实上游模型请求，也未完成 Kaku 图形界面的端到端验证。

可用 npm pack --dry-run 检查分发文件；包只包含插件、本地安装脚本、README、许可证和 package.json，不包含测试配置或用户密钥。本项目尚未发布到 npm。

## 实现依据

- [Magpie Agent plugins 文档](https://usemagpie.ai/docs/plugins)
- [Magpie 0.1.6032 插件运行接口](https://github.com/yetone/magpie/blob/v0.1.6032/internal/agentplug/agentplug.go)
- [Magpie 0.1.6032 配置写入和恢复实现](https://github.com/yetone/magpie/blob/v0.1.6032/internal/agent/plugged.go)
- [Kaku 0.30.0 Assistant 配置读取逻辑](https://github.com/tw93/Kaku/blob/V0.30.0/kaku-gui/src/ai_client/assistant_config.rs)

MIT License。
