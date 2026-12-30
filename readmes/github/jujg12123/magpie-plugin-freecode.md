# freecode Magpie / OpenCode 插件

无需安装freecode官方客户端，直接浏览器授权码登录即可使用。
把 freecode 免费档作为 provider 接入 [Magpie](https://usemagpie.ai)（以及 OpenCode 1.x/2.x）。
非官方插件：freecode 的免费额度、模型、区域与可用性由上游决定，可能随时变更。

## 展示

- 插件图标：`package.json` 的 `magpie.icon`（freecode.sh logo），打包内同时附
  `assets/freecode-icon.svg`。
- 额度面板：剩余/已用百分比 + 进度条（`used`/`remaining`/`total` 0-100 字段，`aside: true`），
  并以「今日用量（消息/token）」辅助显示，全部中文文案。
- 登录方式：浏览器登录与粘贴凭证两个入口均为中文提示。

## 安装

```sh
# 从 GitHub 仓库安装（发布后），或本地路径
magpie plugin add <your-github>/magpie-freecode-plugin
# 本地调试时也可用：
magpie plugin add /path/to/magpie-freecode-plugin

# 登录（浏览器设备码方式，推荐）
magpie plugin login freecode

# 冒烟测试
magpie provider test freecode

# 看额度
magpie quota
```

登录后模型（`freecode/free`、`freecode/muse-ember` 等）会自动出现在模型列表里，
按上游 `funded-models` 目录动态刷新（15 分钟缓存；失败回退内置清单）。

## 登录方式

| 方式 | 说明 |
|---|---|
| 浏览器登录（推荐） | 设备码流程：显示 `freecode.sh/activate` 链接 + 设备码，用 GitHub/Google 批准后自动完成；凭证落盘到 `~/.local/state/magpie-freecode/accounts/` |
| 粘贴凭证 JSON | 输入 freecode 凭证 JSON：`{"refresh_token":"...","dpop_private_jwk":{...},"installation_id":"h1_..."}`。可直接复用 freecode 桌面应用 `~/.freecode/native/desktop/session.json` 里的 `fcv3:` 内容，或本仓库 CPA 插件的 auth 文件 |

## 功能

- 设备码浏览器登录（批准即用，无需手动复制 token）
- **合成设备身份（synthetic）**：默认从 installation_id 派生"假想笔记本"身份
  （32hex machine-id + thinkpad/latitude/… 品牌 hostname + 网卡厂商 OUI MAC），
  容器/虚拟机等"一眼假"的主机（docker hostname、虚拟 MAC）不会被上游以
  “couldn't verify this device”拒绝；遇到 `403 device_verification_required`
  自动轮换一次身份（seed + `#rot=N`）并重试（与 CPA Go 插件同款机制）
- 动态模型目录（funded-models，含 Muse Ember 1.1 / GPT-6.3 Astra / Ergo / Gemini Helium）
- OpenAI 兼容接入：非流式、流式、原生工具调用（tool_use/tool_result）、图片输入
- 24 小时额度窗口显示（magpie quota 面板）
- 自动 token 刷新与 DPoP 签名（ES256/P-256），刷新后写回账号文件；
  **注意上游语义**：freecode 每次刷新都会作废上一个 access token，因此插件每个
  推理请求都会先做一次刷新（并发请求共享同一刷新），并即时写回，避免 401
- **账号单例**：chat / usage / 模型目录共享同一账号实例（按 id 缓存），所有刷新
  相互串行且在同一个对象上轮换后落盘——多次额度查询或交替调用不会把账号轮换死
- 机器身份 v1（host 指纹），多账号各自独立

## 协议要点（适配 2026-12-30 上游策略）

- 推理请求使用桌面引擎 UA `opencode/latest/2.5.1/cli` + `x-freecode-resumable: 1` +
  引擎格式会话 ID（`ses_freecode_chat_<hex>`）；缺任一项上游回
  `403 desktop_client_required`。
- 响应为 NDJSON 信封（`application/vnd.freecode.inference-progress`）：
  `{"queued":...}` 心跳 + `{"status":N,"headers":[...]}` + 正文；插件自动拆信封并
  把真实状态码/响应头/正文转换回 OpenAI 格式。
- 免费档限流较紧：连续请求会 `429 model_rate_limited`（数秒级）或
  `429 model_account_concurrency_limited`（同一账号同时仅一个活跃推理）。
- 设备身份：凭证默认带 `machine_identity_mode: "synthetic"` + `identity_rotation`；
  需要真实机器身份时可改为 `"host"`（读取本机 /etc/machine-id / hostname / MAC）。
- 同一账号不要同时在 freecode 桌面端与 Magpie 登录（refresh token 轮换互相作废）。

## 目录结构

```
magpie-freecode-plugin/
├── package.json        # @freecode/magpie-plugin，exports 指向 opencode2.mjs
├── opencode.mjs        # 1.x/magpie 插件入口（config + auth + provider.models）
├── opencode2.mjs       # 官方 2.x 桥接（字节相同的社区通用文件）
├── freecode.mjs        # 协议核心：DPoP、登录、模型目录、请求转换、信封解析
├── test.mjs            # 纯函数单测（node test.mjs）
└── README.md
```

## 开发

```sh
node test.mjs          # 纯函数测试（转换/信封/SSE）
node smoke.mjs         # 真实凭证端到端（可选，需有效账号）
```

发布：把仓库打上 `magpie-plugin` topic，Magpie 插件页会在几分钟内列出。
