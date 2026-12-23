# OpenHands-bridge

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>

---

## 简体中文

把 **[OpenHands Cloud](https://app.all-hands.dev)** 的云端智能体接进 **Magpie**，在 Cherry Studio、DSH、OpenCode 等客户端里直接对话、派任务。走 OpenHands **官方 Cloud API**，账号里的免费模型和积分都能用。

> ⚠️ **0.1.0 是早期版本**：已通过模拟测试，但登录后的对话、续聊和积分显示**还没有用真实账号验证过**。遇到问题欢迎提 [Issue](https://github.com/DaBinBinah/OpenHands-bridge/issues)。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `openhands-bridge` 安装，或运行 `magpie plugin add openhands-bridge`。
2. **登录**：运行 `magpie plugin login openhands-bridge`，二选一：
   - **浏览器登录（推荐）**：网页上确认授权码即可。
   - **API Key**：在 [API Keys](https://app.all-hands.dev/settings/api-keys) 点 `Create API Key` 新建后粘贴。注意不是「LLM Key」。
3. **选模型**：名字带「（免费）」的是 OpenHands 标为免费的模型，例如 `openhands-bridge/deepseek-v4-flash`；其它模型按量消耗账号积分。通过本插件使用时是否完全不扣积分尚未实测，首次使用请留意积分余额。

### 它和普通模型有什么不同

- 每个新对话会在云端开一个**带沙箱的智能体会话**，它能在沙箱里写代码、跑命令、查资料，再把结果告诉你。
- **首条消息要等沙箱启动**，之后续聊会复用同一个会话。
- **回复按段输出**，不是逐字输出；执行过程显示在「思考」里。
- **不执行客户端的工具 / MCP / Skill，也碰不到你电脑上的文件**，所以不适合当 Claude Code、Codex 的模型。
- 暂不支持图片和文件。

### 三个开关

只显示免费模型（默认关）、显示执行过程（默认开）、转发系统提示词（默认关）。

### 体检 / 排障

```bash
npx -p openhands-bridge openhands-bridge-doctor          # 查：网络、安装、登录、积分
npx -p openhands-bridge openhands-bridge-doctor --chat   # 再用免费模型真实发一条消息
```

### 提醒

- 如果你在 OpenHands 里连接了 GitHub 等账号，云端智能体可能有权限操作那些仓库，派任务时请说清楚。
- 有些客户端会自动发「生成标题」之类的额外请求，每个都会新开一个云端会话，建议关掉或换别的模型。
- 会话会出现在你的 OpenHands 网页里，标题以 `Magpie ·` 开头，不需要的请自行删除。
- 账号 Key 只发给 `app.all-hands.dev`，由 Magpie 保存在本机。
- 非官方插件，与 All Hands AI 无关，使用时请遵守 OpenHands 的条款，风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

Use **[OpenHands Cloud](https://app.all-hands.dev)** agents inside **Magpie** from Cherry Studio, DSH, OpenCode and other clients. Built on the **official Cloud API**, so your account's free models and credits can both be used.

> ⚠️ **0.1.0 is an early release**: it passes mock-server tests, but signed-in chat, follow-ups and the credit card **have not been verified with a real account yet**. Please report problems in [Issues](https://github.com/DaBinBinah/OpenHands-bridge/issues).

### Quick Start (3 Steps)

1. **Install**: search `openhands-bridge` in Magpie, or run `magpie plugin add openhands-bridge`.
2. **Sign in**: run `magpie plugin login openhands-bridge` and pick one:
   - **Browser sign-in (recommended)**: confirm the code on the web page.
   - **API key**: create one under [API Keys](https://app.all-hands.dev/settings/api-keys) with `Create API Key` (not the "LLM Key").
3. **Pick a model**: names marked `（免费）` are the ones OpenHands lists as free, e.g. `openhands-bridge/deepseek-v4-flash`. Others use your account credits. Zero cost through this plugin has not been confirmed yet, so watch your balance on first use.

### How it differs from a plain model

- Each new chat starts a **cloud agent conversation with its own sandbox**. It can write code, run commands and report back.
- The first message waits for the sandbox to start; follow-ups reuse the same conversation.
- Replies arrive in blocks, not token by token. Progress shows up as reasoning.
- It **does not run client tools / MCP / skills and cannot see your local files**, so it is not a model backend for Claude Code or Codex.
- Images and files are not supported yet.

### Notes

- If you connected GitHub or similar accounts to OpenHands, the cloud agent may be able to act on those repositories.
- Clients that send extra "generate a title" requests open an extra cloud conversation each time.
- Your account key is only sent to `app.all-hands.dev`.
- Unofficial and not affiliated with All Hands AI. Follow the OpenHands terms; use at your own risk.

Diagnostics: `npx -p openhands-bridge openhands-bridge-doctor [--chat]`

## Author

**DaBin** — X [@yedabinbinah](https://x.com/yedabinbinah) · GitHub [DaBinBinah](https://github.com/DaBinBinah)

MIT License
