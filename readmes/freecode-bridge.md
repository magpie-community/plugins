<p align="center">
  <img src="https://raw.githubusercontent.com/DaBinBinah/freecode-bridge/main/page/icon.png" width="96" height="96" alt="freecode-bridge">
</p>
<h1 align="center">freecode-bridge</h1>

<p align="center">
  <a href="https://x.com/yedabinbinah"><img src="https://img.shields.io/badge/Follow-%40yedabinbinah-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @yedabinbinah on X"></a>
  <a href="https://github.com/DaBinBinah"><img src="https://img.shields.io/badge/GitHub-DaBinBinah-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub DaBinBinah"></a>
</p>
<p align="center">👋 作者 <b>DaBin</b>，欢迎在 X（推特）关注我，第一时间获取插件更新，也欢迎交流和反馈！</p>

把 [freecode](https://freecode.sh) 的免费模型接成 [magpie](https://github.com) / OpenCode
供应商插件，经 magpie 网关供 Claude Code、DSH、Codex、Hermes 等编程程序使用。

> **Unofficial plugin.** Sign in with your own freecode account and use its funded
> models (DeepSeek 4.1 Flash, Muse Ember 1.1, Gemini Helium) from any agent that
> talks to the magpie gateway. Single-account personal use only.

> ⚠️ freecode 条款（2026-11-21）写明不得绕过广告/赞助控制、不得轮换账号或设备
> 放大免费额度、不得转售服务访问。本插件直调推理端点会绕开界面赞助卡，
> 属条款灰区，账号有被停风险。**单账号自用、不轮换、不转售**，风险自担。

## 模型

登录后，插件会读取账号的免费模型目录，补充新模型并更新显示名称。目录暂时不可用时仍会列出以下内置模型和本地配置。选择新模型时，插件会把对应的模型 ID 传给上游。

| magpie 模型 | 上游 | 说明 |
|---|---|---|
| `freecode/free` | DeepSeek 4.1 Flash 12-14 | 默认免费模型，每日共享额度 |
| `freecode/muse-ember` | Muse Ember 1.1 | 每日共享额度 |
| `freecode/gemini-neon` | Gemini Helium | 限时促销额度 |

插件为 DeepSeek 声明 1M 上下文，另外两个内置模型为 200K，最大输出均为 32K。实际可用长度以上游为准。支持工具调用和思考内容的流式输出。

Muse Ember 和 Gemini Helium 在部分地区不可用。若返回地区限制 403，可改用 `freecode/free`。额度有剩余也可能遇到地区限制。

## 安装

使用 ZIP 安装时，先解压到固定目录，在该目录的上一级执行 `magpie plugin add ./freecode-bridge`。已配置过的账号可先运行 `magpie provider test freecode free` 验证。

```bash
magpie plugin add github:DaBinBinah/freecode-bridge
# 或本地目录
magpie plugin add ./freecode-bridge
```

## 登录

Magpie 中的供应商显示为 **freecode-bridge**。登录命令和模型路径继续使用供应商 ID `freecode`，升级后可沿用原有账号和模型配置。

```bash
magpie plugin login freecode
```

提供三个登录选项：

1. **设备码登录（推荐）**——终端给出激活链接与设备码，在任意浏览器打开
   [freecode.sh/activate](https://freecode.sh/activate) 登录自己的 freecode
   账号并输入设备码。适合 magpie 跑在服务器/VM、浏览器在另一台机器的场景。
2. **设备码登录（复制链接）**——同上，但 magpie 不自动打开浏览器，
   适合需要自己选择浏览器或浏览器配置文件的情况。
3. **浏览器登录（PKCE）**——本机起 loopback 回调，浏览器完成 Google / GitHub
   OAuth 后自动回到 magpie。

无头环境下 `magpie plugin login` 的交互式选择可能卡住，可用仓库里的
`login-once.mjs` 走同一设备码方法，并把登录态按 magpie 的
`plugin-auth.json` 格式落盘：

```bash
node login-once.mjs   # 打印激活链接，授权后自动保存
```

脚本会在终端打印链接和设备码，目录可写时还会生成 `login-url.txt`。首次运行会创建配置文件，已有配置会先备份到同目录的 `plugin-auth.json.bak-freecode`。备份也含登录凭据，请勿分享。

登录态（access/refresh token + DPoP 私钥）保存在本机 magpie 配置目录。插件向宿主声明提前 5 分钟续期。若请求仍收到 401，插件会尝试续期并重发一次，并发请求共用续期结果。

如果设备授权被拒，请先在 [freecode 网页端](https://freecode.sh/app) 完成注册和首次设置，再申请新的设备码。

## 使用

登录后在 magpie 里给 agent 选 `freecode/free` 即可。验证：

```bash
magpie providers
magpie provider test freecode
magpie quota freecode
```

额度页分别显示每日免费额度和 Gemini 促销周额度的已用百分比，以及上游提供的重置时间。一项查询失败时，另一项仍会显示。

### 模型测试返回 400，提示 Invalid resumable attempt payload

旧版插件声明了断点续传能力，却没有提供恢复请求所需的数据。升级到 0.4.2 后重载插件，再运行 `magpie provider test freecode free`。这个错误通常无需重新登录。

### 模型测试返回 403

先运行 `magpie provider test freecode free`，再用 `magpie quota refresh freecode` 单独检查额度。两项使用不同的接口，额度可查时，模型请求仍可能被拒绝。

- `cloudflare_blocked` 或 `cloudflare_challenge` 表示模型接口返回了拦截页或验证页。插件会停止重试。请记录报错时间、时区和 Ray ID（如有），通过 [Freecode 官方支持](https://freecode.sh/contact) 确认访问权限。请勿发送登录凭据或完整配置。
- `desktop_client_required` 表示 Freecode 要求使用最新版官方桌面端。请在桌面端登录并使用模型。
- 若 Magpie 测试成功而 TRAE 仍失败，再核对 TRAE 的网关地址和模型 ID。

### 多个任务同时运行时

- 每个插件实例最多同时处理 2 个推理请求，更多请求按顺序等待。取消排队中的任务后，它不会再发给上游。
- 遇到并发繁忙或临时服务故障时，插件最多重试 2 次。服务端建议等待超过 20 秒、额度耗尽或地区受限时，直接返回错误。流式输出开始后不会自动重发。
- 同一个 Magpie 会话沿用同一个对话标识。长回复会定期续约，完成、中断和取消时都会请求释放名额。

### 0.4.2 兼容性更新

- 参考 [Jeffrey-done 的续传修复](https://github.com/Jeffrey-done/opencode-freecode-auth/commit/badfd9e4dcf1dde9f1f34517bb57b4fd64f79a3a) 和 [0.1.17 的流式处理](https://github.com/Jeffrey-done/opencode-freecode-auth/tree/f733644d30748287e81829c253328d39465dc82f)，保留推理排队进度，移除未实现的断点续传请求头。仍使用插件自己的登录流程。
- 收到进度流后最多等待 10 分钟获取推理状态。开始流式回复后，空闲时通过 SSE 注释保活，连续 15 分钟没有上游数据时取消请求并释放并发名额。
- 同一条回复共用一个 ID，支持多行 SSE 数据和单独的用量统计帧。并行工具调用按编号拼接参数，支持工具在首帧传入完整参数。
- 浏览器收到无关回调时继续等待有效登录，设备码登录增加首次设置提示。

### 0.4.1 兼容性更新

- 支持 Freecode 的推理进度流，能识别排队状态、内层 HTTP 状态和后续 SSE 正文。旧的 SSE 格式仍可使用。响应中断会报告错误，插件不会自动重放已开始输出的请求。
- `freecode/free` 保持不变。插件收到模型别名 `deepseek-4.1-flash` 时会映射到 `free`。未指定输出上限时，默认使用 32,768 tokens，客户端给出的较小值优先。
- 统计末尾事件补报的输入、输出及缓存用量。临时过载 529 沿用现有的有限重试策略。

协议兼容和用量统计参考 [Jeffrey-done/opencode-freecode-auth 0.1.8](https://github.com/Jeffrey-done/opencode-freecode-auth/tree/479e6d3a18b5c6002f47b7e1ce6d77fd672c6c97) 及 [LuckerYan/magpie-plugin-freecode](https://github.com/LuckerYan/magpie-plugin-freecode/tree/79b6c935f02e25b2ad8906f885d290e4f0eb127b)。两个项目均标注 MIT 许可。此版本沿用插件自己的 OAuth 登录，不读取桌面端会话。

## 协议来源

逆向自 freecode Desktop 0.1.0-rc.2035 的 `resources/app/local/runtime.mjs`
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
{"model":"free","max_tokens":32768,"stream":true,"system":"…","messages":[…],"tools":[…]}
→ 可选推理进度记录和状态行，随后为 Anthropic Messages SSE 或错误正文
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
npm test   # 离线测试，无需账号，不消耗额度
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
  options 里覆盖：`{ "version": "0.1.0-rc.2035" }`。
- 上游提供额度百分比，无法换算成确切的剩余 token 数。
- 数据授权：freecode 账号的 Data licensing 默认开启，建议在
  freecode 设置里关闭后再用插件跑真实代码。

## Author

Made with ❤️ by **DaBin**. Questions, bug reports and ideas are welcome. Say hi on [X](https://x.com/yedabinbinah) or [open an issue](https://github.com/DaBinBinah/freecode-bridge/issues).

- GitHub · [@DaBinBinah](https://github.com/DaBinBinah)
- X (Twitter) · [@yedabinbinah](https://x.com/yedabinbinah)

作者 **DaBin**，欢迎在 GitHub 或 X（推特）上找我反馈问题、交流想法，我会持续更新。也可以直接[提 issue](https://github.com/DaBinBinah/freecode-bridge/issues)。如果这个项目帮到了你，欢迎点个 ⭐。

## License

MIT
