# Pirten Neon · OpenCode for Magpie

[在 Magpie 中打开插件](https://usemagpie.ai/p/github/sonder-albert/magpie-pirten) · [MIT](LICENSE)

通过真实 OpenCode 将 Pirten 的 Gemini 4 Neon High 接入 Codex。相同账号和工具集的多个会话共享进程，命令由 Codex 在各自的工作区中执行。非官方插件，需自行取得有权使用该模型的 Pirten OpenCode API key。请确认账号条款允许此用途。

**支持范围**　Apple 芯片 Mac、Magpie、已接入 Magpie 的 Codex。支持含工具定义的文本编程请求，暂不支持图片和无工具的聊天。模型 ID 为 `pirten-neon/gemini-4-neon-high`，配置窗口为 250,000 tokens，实际可用量由上游决定。

## 从插件市场安装

打开上方链接，或在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」搜索 `Pirten Neon`，安装并选择 `pirten-neon` 登录。也可以在终端执行以下命令。

    magpie plugin add github:sonder-albert/magpie-pirten
    magpie plugin login pirten-neon
    magpie models codex

在登录提示中输入 Pirten 的 OpenCode Gemini 密钥。Magpie 会通过 Bun 安装 OpenCode 1.19.6 和依赖，无需单独安装 OpenCode、导入附件或运行脚本。安装时需要能访问 GitHub 和 npm 源。首次下载含平台二进制文件。已通过本地目录安装旧版的用户，请先移除旧插件注册，避免重复提供同一供应商。

在 Codex 中手动选择 `pirten-neon/gemini-4-neon-high`。如果已打开的桌面应用没有刷新模型列表，请在空闲时退出并重新打开。检查 Magpie 模型可见性和路由组，避免把其他任务意外路由到该服务。

## 数据与权限

Magpie 管理登录凭据，默认保存在用户配置目录的 `plugin-auth.json` 中。选择这个提供商后，提示词、上下文、工具描述和工具结果将由本机 OpenCode 发往 `https://api.pirten.com/v1beta`。密钥通过子进程环境传递。请只发送允许交给该服务的数据。遇到 403 请核对服务权限和账号状态，暂停后应联系服务方。插件无法授予上游权限或额度。

## 另外一种安装方式（可选，含 GPT）

仅在拥有配套的两段配置且尚未从市场安装时使用。市场插件本身只注册 Neon。源码中的 `configure.py` 还可用 Magpie 原生 Responses 单独配置 `pirten-gpt/gpt-6.3-astra` 和 `pirten-gpt/gpt-6.2-sol`。该脚本需要 Python 3.11+、Node 和 npm，使用前请备份 Magpie 配置并检查脚本。它会写入本机 `providers.json`（含 GPT 密钥与请求头），保留默认模型，并将新增提供商排除在自动分组之外。

    git clone https://github.com/sonder-albert/magpie-pirten.git
    cd magpie-pirten
    python3 configure.py /path/to/pirten.rtf
    magpie models codex

本地 RTF 应依次包含 OpenCode Gemini JSON 和 Codex GPT TOML，详见 [解析代码](configure.py)。只注册 Neon 可加 `--neon-only`，该导入方式仍要求两段配置齐全。请勿上传配置文件。

## 工作方式与限制

- Neon 运行真实的 OpenCode 服务，工具交回 Codex 执行。OpenCode 在独立临时目录工作，默认拒绝内置工具，仅开放当前 Codex 提供的工具。两个本机回环接口分别使用临时凭据。运行时固定版本且预装依赖。
- 相同账号和工具定义共用进程，会话按 Magpie 的会话标识区分。不同工具集最多同时运行两个进程。最多保留 24 个空闲会话，进程空闲约 60 秒退出。会话失效或上下文不匹配时从 Codex 提供的历史重建。OpenCode 进程在正常退出时删除临时目录，异常断电后可能留有临时会话数据。
- Neon 会把文本完成结果分段封装为 SSE，回复生成期间没有逐字输出。等待模型或工具的每一步有五分钟超时。OpenCode 可能自行重试上游过载。若服务繁忙，优先检查 Magpie 用量页和上游可用性。
- 工具发起时 OpenCode 可能尚未结算用量。后续完成时回补，按完整的成功对话统计。中止的调用可能缺少用量。实际命中取决于上游，模型目录中的上下文值也不代表已实测到上限。
- 本机未单独开启 OpenCode 自动压缩，长对话由 Codex 管理。不要将附件、聊天记录、私有配置或日志提交到 Git。

## 开发与验证

在源码目录使用 Node 22 执行单元测试。使用 Bun 1.5 安装依赖并启动真实 OpenCode 检查健康状态和 Codex 工具注册。这两项都无需模型额度。

    npm test
    bun install --ignore-scripts
    bun runtime-check.mjs

本机已安装并登录后，可在已连接 Magpie 的 Codex 配置下执行付费端到端测试。测试使用独立目录的随机文件，检查并发读文件的命令结果和最终答案，再更新文件验证续聊。去掉 --neon-only 会额外调用两个 GPT 模型，仅适用于已完成可选配置的用户。请遵守服务方对测试流量的要求。

    python3 e2e.py --live --neon-only

## 卸载

将正在使用 Pirten 的线程切换到其他模型。市场版执行以下命令。

    magpie plugin logout pirten-neon
    magpie plugin rm github:sonder-albert/magpie-pirten

通过可选脚本安装的用户，改用下面的命令。没有添加 GPT 时跳过最后一行。

    magpie plugin logout pirten-neon
    magpie plugin rm "$HOME/.local/share/magpie-pirten/plugin"
    magpie provider rm pirten-gpt

脚本安装后请检查 magpie group auto 的排除项，仅移除不再使用的 Pirten 项。确认模型列表和默认模型后，可将脚本创建的专用运行时目录移至备份位置。

## English quick start

Unofficial Magpie provider for Pirten Gemini 4 Neon High on Apple Silicon Macs. A shared OpenCode process handles text requests with tools. Codex executes tools in the requesting session. You need a Pirten OpenCode key with permission to use this service. Magpie stores the sign-in locally. OpenCode sends prompts, history and tool results to Pirten. Check the provider's terms before use.

Install from the [Magpie plugin page](https://usemagpie.ai/p/github/sonder-albert/magpie-pirten) or use the first three CLI commands above. Select pirten-neon/gemini-4-neon-high in Codex. The marketplace installation includes OpenCode. The optional GPT configuration helper is separate. See [LICENSE](LICENSE) for the MIT license. Third-party dependencies retain their own licenses.
