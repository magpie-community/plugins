<p align="center">
  <img src="https://raw.githubusercontent.com/Johorion/magpie-freecode/main/page/icon.png" width="96" height="96" alt="Freecode Bridge">
</p>
<h1 align="center">Freecode Bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

把 [freecode](https://freecode.sh) 的免费模型接成 [magpie](https://github.com) / OpenCode
供应商插件，经 magpie 网关供 Claude Code、DSH、Codex、Hermes 等编程程序使用。

> **本仓库说明**：fork 自 [DaBinBinah/freecode-bridge](https://github.com/DaBinBinah/freecode-bridge) v0.3.0（MIT）。
> 插件图标已换成 freecode 官网的官方图标（[icon.svg](https://freecode.sh/icon.svg) / [apple-icon.png](https://freecode.sh/apple-icon.png)）。
> 代码在 0.3.0 基础上包含容器环境适配修复：持久化 machine-id 设备指纹、桌面端版本对齐 `0.1.0-rc.2043`、
> SSE 响应解包与账户槽位释放。版本号 `0.3.1`。原插件作者 [DaBin](https://github.com/DaBinBinah)。

> **Unofficial plugin.** Sign in with your own freecode account and use its funded
> models (DeepSeek 4.1 Flash, Muse Ember 1.1, Gemini Helium) from any agent that
> talks to the magpie gateway. Single-account personal use only.

> ⚠️ freecode 条款（2026-11-21）写明不得绕过广告/赞助控制、不得轮换账号或设备
> 放大免费额度、不得转售服务访问。本插件直调推理端点会绕开界面赞助卡，
> 属条款灰区，账号有被停风险。**单账号自用、不轮换、不转售**，风险自担。

## 模型

| magpie 模型 | 上游 | 说明 |
|---|---|---|
| `freecode/free` | DeepSeek 4.1 Flash 12-14 | 默认免费模型，每日共享额度 |
| `freecode/muse-ember` | Muse Ember 1.1 | 每日共享额度 |
| `freecode/gemini-neon` | Gemini Helium | 限时促销额度 |

上下文 200K、输出 32K，支持工具调用与思考（reasoning）流式输出。

## 安装

```bash
magpie plugin add github:Johorion/magpie-freecode
# 或本地目录
magpie plugin add ./freecode-bridge
```

## 登录

```bash
magpie plugin login freecode
```

两种登录方式：

1. **设备码登录（推荐）**——终端给出激活链接与设备码，在任意浏览器打开
   [freecode.sh/activate](https://freecode.sh/activate) 登录自己的 freecode
   账号并输入设备码。适合 magpie 跑在服务器/VM、浏览器在另一台机器的场景。
2. **设备码登录（复制链接）**——同上，但 magpie 不自动打开浏览器，
   你自己复制链接到想用的浏览器/账号里打开。多账号时用这个，
   不会被弹到已登录的那个窗口。
3. **浏览器登录（PKCE）**——本机起 loopback 回调，浏览器完成 Google / GitHub
   OAuth 后自动回到 magpie。

无头环境下 `magpie plugin login` 的交互式选择可能卡住，可用仓库里的
`login-once.mjs` 走同一设备码方法，并把登录态按 magpie 的
`plugin-auth.json` 格式落盘：

```bash
node login-once.mjs   # 打印激活链接，授权后自动保存
```

登录态（access/refresh token + DPoP 私钥）只存本机 magpie 配置目录，
插件会自动提前 5 分钟续期。

## 使用

登录后在 magpie 里给 agent 选 `freecode/free` 即可。验证：

```bash
magpie providers            # freecode ● signed in · 3 of 3 models
magpie provider test freecode
```

并发上限 2（上游有 `model_account_concurrency_limited`）。

## 协议来源

逆向自 freecode Desktop 0.1.0-rc.2043 的 `resources/app/local/runtime.mjs`
（其引擎为 OpenCode）。端点形状：

```http
POST https://auth.freecode.sh/api/auth/device/code
{"client_id":"freecode-cli","scope":"openid profile email offline_access freecode:inference",
 "resource":"https://api.freecode.sh"}
→ {"device_code":"…","user_code":"XXXX-XXXX",
   "verification_uri":"https://freecode.sh/activate","expires_in":900,"interval":5}

POST https://auth.freecode.sh/api/auth/oauth2/token
grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=…&client_id=freecode-cli
DPoP: <ES256 proof>
→ {"access_token":"…","refresh_token":"…","expires_in":…}

POST https://api.freecode.sh/api/workspace/inference/v1/messages
Authorization: DPoP <access_token>
DPoP: <ES256 proof, ath=sha256(access_token)>
x-freecode-machine-identity: <硬件指纹 base64url>
x-freecode-installation: h1_<sha256>
x-freecode-surface: desktop
{"model":"free","max_tokens":8192,"stream":true,"system":"…","messages":[…],"tools":[…]}
→ Anthropic Messages SSE
```

插件做的翻译：

| magpie 网关（OpenAI） | freecode 上游（Anthropic） |
|---|---|
| `messages` 中 system/developer | `system` |
| assistant `tool_calls` | `tool_use` content block |
| `role:"tool"` | user `tool_result` block |
| `image_url`（data URL / https） | `image` block（base64 / url） |
| `reasoning_effort` | `thinking: {type:"enabled", budget_tokens}` |
| SSE `text_delta` | `delta.content` |
| SSE `thinking_delta` | `delta.reasoning_content` |
| SSE `input_json_delta` | `delta.tool_calls[].function.arguments` |
| `message_delta.stop_reason` | `finish_reason`（tool_use→tool_calls 等） |

机器指纹与桌面端同构（Linux 读 `/etc/machine-id` + DMI，macOS 读
IOPlatformUUID，Windows 读 MachineGuid），installation id 与桌面端共用
`~/.config/freecode/installation.json`，同一台机器只出现一个设备身份。

## 开发

单文件 ESM，无第三方依赖、无构建步骤，Node ≥ 18。

```bash
node test/translate.test.mjs   # 翻译层 / DPoP / 指纹单测
```

改完本地目录后在 magpie 里 off/on 插件或重启网关生效。

## 实测记录（2026-12-25）

- 设备码登录成功，magpie 显示 signed in、3/3 模型。
- `magpie provider test freecode`：chat ✓ 2489 ms · free。
- 强制工具调用实测：流式返回 `get_weather {"city":"Beijing"}`，
  finish_reason `tool_calls`，usage 正常回填。
- 网页端额度实测：17 条极简任务累计 617K tokens，每日额度仍显示 100%
  （官网不公布每日 token 数，百分比取整显示）。

## 已知限制

- freecode 仍是 rc 版，协议随时可能变；插件的客户端版本头可在
  options 里覆盖：`{ "version": "0.1.0-rc.2043" }`。
- 每日额度只显示百分比（上游 `/api/workspace/usage` 的 usedRatio），插件在 magpie 里显示每日额度与 Gemini 促销额度的已用百分比和重置时间。
- 数据授权：freecode 账号的 Data licensing 默认开启，建议在
  freecode 设置里关闭后再用插件跑真实代码。

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/Johorion/magpie-freecode/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/Johorion/magpie-freecode/issues)。如果这个项目帮到了你，欢迎点个 ⭐。

## License

MIT
