<p align="center"><img src="page/icon.png" width="96" alt="Copilot MCP Bridge"></p>

# Copilot MCP Bridge (`copilot-mcp-bridge`)

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

非官方 [Magpie（喜鹊）](https://github.com/yetone/magpie) 插件，将 **Microsoft 365 Copilot 网页版**（`https://copilot.cloud.microsoft/chat/`）通过真实浏览器 CDP 桥接为本地 OpenAI / Anthropic 兼容供应商，并内置参考 [Coding Tools MCP Desktop](https://coding-tools-mcp.github.io/docs/zh-CN/desktop/) 设计的本地工作区 MCP 服务与 Cloudflare 隧道控制台。

> 非官方插件，与 Microsoft 无关，账号风险自负。对话内容会通过你的浏览器发送至 Microsoft 365 Copilot，请勿发送密钥或敏感凭据。

## 核心能力

1. **Microsoft 365 Copilot 网页版桥接（Provider + 本地网关 `127.0.0.1:14332`）**
   - 通过 Chromium CDP（默认 `29230`）驱动本机 Chrome / Edge 中的 `copilot.cloud.microsoft/chat/` 标签页，不抓取或重放 Microsoft Cookie。
   - 兼容 OpenAI Chat Completions（`/v1/chat/completions`）、OpenAI Responses（`/v1/responses`）和 Anthropic Messages（`/v1/messages`），支持流式 SSE 与工具调用桥接（Tool Call Bridge）。
   - 支持按请求模型 ID 自动切换顶部 `#gptModeSwitcher` 模型档位（`copilot-web-auto`、`copilot-gpt-quick`、`copilot-gpt-deep`、`copilot-claude-sonnet`、`copilot-claude-opus`）。
2. **Coding Tools MCP 风格工作区服务（`127.0.0.1:14331`，默认关闭）**
   - 在 Magpie 侧边栏控制台即可选择本地项目目录、切换 `Safe`（只读）或 `Trusted`（允许修改文件与执行命令）权限模式，无需另装 Python / uv 或独立桌面应用。
   - 提供 16 个工作区编码工具（`read_file`、`list_dir`、`list_files`、`search_text`、`apply_patch`、`apply_changes`、`git_status`/`diff`/`log`/`show`/`blame`、`exec_command`/`read_output`/`kill_command`、`server_info`、`check_exec_environment`），严格限制在所选目录边界内。
   - 支持 **仅本机**、**Cloudflare Quick Tunnel（`*.trycloudflare.com`）** 与 **自定义域名 / FRP / 命名隧道**，以及 **URL 令牌（`?token=`）**、**路径令牌（`/mcp/<key>`）**、**Bearer**、**HTTP Basic** 四种认证方式，可直接复制端点接入云端网页 AI（Copilot、ChatGPT Dots、Gemini 等）。
   - 同时保留沙箱化提示词收发工具（`read_inbox` / `write_outbox`）用于长提示词 MCP 桥接模式。

## 3 步快速开始

> 从旧版升级：网关默认端口由 `14330` 改为 `14332`，请同步更新外部客户端。独立启动时会迁移旧版保存的默认值；显式设置的 `PORT` 或 Magpie 端口选项仍优先。

1. **安装插件**：
   ```bash
   magpie plugin add copilot-mcp-bridge
   magpie plugin login copilot-mcp-bridge
   ```
   登录时输入 `local` 即可。
2. **打开并登录 Copilot**：在 Magpie 侧边栏打开 **Copilot MCP Bridge**，点击 **「打开 Copilot 网页」**，在弹出的 Chrome / Edge 窗口中登录 `https://copilot.cloud.microsoft/chat/`。
3. **开始使用**：
   - 在 Magpie 中直接选用 `copilot-mcp-bridge` 下的模型；
   - 或在 Cherry Studio / Claude Code / Codex 中填入 OpenAI 地址 `http://127.0.0.1:14332/v1`（Anthropic 地址 `http://127.0.0.1:14332`）及控制台里的 `cmb_...` 访问密钥；
   - 如需把本地项目暴露给网页端 AI，在侧边栏切换到 **「工作区 MCP (Coding Tools)」** 标签页，填入目录、选好权限模式与认证方式，点击启动 Cloudflare 临时隧道并复制端点即可。

## 安全说明

- 本地网关仅绑定 `127.0.0.1:14332`，校验 `Host` 与 `Origin`，拦截跨站请求；POST 接口强制要求 `application/json`；`/v1/*` 默认要求 `cmb_...` API Key；`/health` 不返回任何密钥或公网 MCP 地址。
- 关闭插件选项 `local_proxy` 会立即停止本地网关、MCP 服务与 Cloudflare 隧道。
- 工作区 MCP 工具与公网隧道均默认关闭；工作区路径经 `realpath` 严格校验，阻止 `..` 与符号链接越权。
- 不读取 Magpie 登录库或其他应用的凭据文件。

## 开发与测试

```bash
npm test
```

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are all welcome — say hi anytime, or [open an issue](https://github.com/DaBinBinah/Copilot-MCP-bridge/issues).

- GitHub: [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter): [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/Copilot-MCP-bridge/issues)。

## License

MIT
