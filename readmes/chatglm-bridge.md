<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/chatglm-bridge/main/page/icon.png" width="96" height="96" alt="ChatGLM Bridge">
</p>
<h1 align="center">ChatGLM Bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

**[智谱清言 chatglm.cn](https://chatglm.cn/) 反代插件**：把你的清言网页版账号接进 **Magpie**，在 OpenCode、Claude Code 等客户端里用 GLM-5.4、GLM-5.3 和 GLM-5.3-Flash。用的是网页版积分，不需要 API Key。

> 2026-12-29 用真实账号实测：登录、积分卡片、三个模型的对话都正常；流式和工具调用只测了 GLM-5.3-Flash，也正常。

## 怎么用（3 步）

1. **安装**：`magpie plugin add chatglm-bridge`
2. **登录**：`magpie plugin login chatglm-bridge`，二选一：
   - **浏览器登录（推荐）**：弹出一个专用窗口，登录清言后自动完成。需要本机有 Chrome、Edge、Chromium 或 Brave。
   - **粘贴 Cookie / refresh_token**：在浏览器登录 chatglm.cn，按 F12 → Application → Cookies，复制 `chatglm_refresh_token` 的值。
3. **选模型**：选 `chatglm-bridge/…`。

## 模型

| 模型 | 说明 |
|---|---|
| `glm-5.4` | 最新模型 |
| `glm-5.3` | 上一代模型 |
| `glm-5.3-flash` | 速度快，积分消耗较低 |

三个都支持快速 / 深度 / 极致三档思考，与清言网页的模型菜单一致。

## 有什么

- 流式输出、思考过程、工具调用
- 自动续期登录
- 用量页显示积分余额和会员等级
- 每日签到：在 Magpie「用量」页的账号卡片里打开，默认关闭
- 对话结束后自动删除在清言网页上产生的临时会话，可在选项里关闭

## 限制

- 暂不支持发送图片和文件。
- 不支持访客账号，必须登录。
- 清言有访问频率限制，提示“请求过于频繁”时请稍等再试。
- 粘贴方式会更换登录令牌，你原来的浏览器可能需要重新登录；浏览器登录没有这个问题。

## 提醒

登录信息由 Magpie 保存在本机，只会发给 `chatglm.cn`。这是非官方插件，与智谱无关，使用的是网页版的非公开接口，可能违反其服务条款并导致账号受限，请自行判断。

---

## English

An **unofficial reverse proxy plugin for [chatglm.cn](https://chatglm.cn/)** (Zhipu Qingyan). Use GLM-5.4, GLM-5.3 and GLM-5.3-Flash in **Magpie** with your web account and its credits. No API key needed. Sign-in and chat with all three models were tested with a real account on 2026-12-29; streaming and tool calls were tested on GLM-5.3-Flash only.

1. **Install**: `magpie plugin add chatglm-bridge`
2. **Sign in**: `magpie plugin login chatglm-bridge`, in the browser window it opens (recommended) or by pasting `chatglm_refresh_token`.
3. **Pick a model**: any `chatglm-bridge/…` model.

Streaming, reasoning, tool calls, automatic renewal, a credits card and optional daily check-in are included. Images, files and guest accounts are not supported. It relies on a private web API and may break or put your account at risk.

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/chatglm-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。如果这个项目帮到了你，欢迎点个 ⭐。

## License

[MIT](LICENSE)。基于 [opencode-zhipu-auth](https://github.com/Stonezz879zz/opencode-zhipu-auth)（MIT）的清言网页版部分修改。
