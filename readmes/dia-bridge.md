# dia-bridge

[![M8ven Score](https://m8ven.ai/badge/mcp/dabinbinah-dia-bridge-gxnj6d?v=882badd7f2fdf117a097976e3caf194)](https://m8ven.ai/mcp/dabinbinah-dia-bridge-gxnj6d?s=readme)

![Cherry Studio 使用效果 / Cherry Studio Demo](assets/cherry-studio-demo.png)

---

## 简体中文

把 Dia 里的 Claude 模型（`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5` 等）直接接进 **Magpie** 当普通模型用。

- **不用装或打开 Dia 客户端**，macOS / Windows / Linux 都能直接跑。
- 支持流式输出和工具调用，接好后 **Cherry Studio、DSH、Claude Code、OpenCode、T3 Code** 都能直接用。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `dia-bridge` 安装，或运行 `magpie plugin add dia-bridge`。
2. **登录**：在 Magpie 的 **Dia** 里点连接，用 **邮箱 SSO 登录**（无桌面的 Linux 把链接复制到自己电脑浏览器登完，把回调链接贴回去就行），或直接导入 **Refresh Token**。
3. **开聊**：在任意接了 Magpie 的客户端里选 `dia/claude-opus-5-5` 等模型即可。

### 提醒

- 需要你自己的 Dia 账号（新用户官方有 14 天试用，到期后需官方订阅）。
- 别两台机器同时登同一个 Dia 账号（容易互踢），推荐只在一台机器跑 Magpie 网关。
- 第三方协议直连有触发限流或账号受限风险，请仅个人自用、风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

Use Dia's Claude models (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, etc.) directly inside **Magpie** like any regular model provider.

- **No Dia app needed** — works on macOS, Windows, and Linux.
- Supports streaming and tool calling, ready for **Cherry Studio, DSH, Claude Code, OpenCode, T3 Code**, and more.

### Quick Start (3 Steps)

1. **Install**: Search `dia-bridge` in Magpie, or run `magpie plugin add dia-bridge`.
2. **Sign in**: Connect **Dia** in Magpie with **Email SSO** (on headless Linux, open the login link in your laptop's browser and paste the callback URL back) or import a **Refresh Token**.
3. **Chat**: Pick `dia/claude-opus-5-5` (or Sonnet / Haiku) in any client connected to Magpie.

### Notes

- Requires your own Dia account (14-day trial for new users; paid Dia plan required afterward).
- Avoid signing into the same account on two machines at once (token rotation may sign out the other). Run Magpie on one machine and connect other devices to it.
- Unofficial direct protocol access may violate Dia / Atlassian Terms of Service and risk rate limits or account restrictions. Use at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah) · MIT License
