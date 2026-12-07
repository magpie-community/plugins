# 堆友 D.DESIGN · magpie 插件

把堆友（d.design）接进 magpie：浏览器登录、25 个文本模型里实测可用的 12 个、7 个图片模型、30 个视频模型，图片/视频生成，每日签到与任务奖励，用量卡片上一个按钮全领。

## 功能

| 功能 | 说明 |
|---|---|
| 登录 | 浏览器登录（手机号 / 扫码），或直接粘贴 Cookie；多账号互不覆盖 |
| 对话 | OpenAI 兼容的 `/api/agent/v1/chat/completions`，流式与非流式都支持，图片输入随模型能力 |
| 图片生成 | `/images/generations`，支持 `n`、`size`，自动按模型约束换算比例与清晰度 |
| 视频生成 | `/videos/generations`，支持 `duration`、`size`，文生视频 |
| 每日签到 | 每天签到领 80 堆豆，签到结果写进 magpie 的签到记录 |
| 任务 / 活动 | 读取站内任务列表，一键领取已达成任务的堆豆；活动页一键打开 |
| 用量卡片 | 剩余堆豆、今日到期、可领任务数，三个按钮：领取任务与签到奖励 / 打开活动页 / 刷新堆豆 |
| 多账号 | 用站点 `userId` 作账号 id，同一个人重复登录不会多出一条账号 |
| 登录失效 | 上游 401 直接标记账号失效，提示重新登录，不会一直重试 |

安装后供应商显示为「堆友」，图标取站点 favicon。

## 免费可用的模型

### 免费额度（站点自带）

视频模型每个都给 **2 次免费额度**，V2V 与 I2V 各自计算：

| 模型 | 分组 | 免费额度 |
|---|---|---:|
| Wan3.0 | V2V / I2V | 各 2 次 |
| HappyHorse 1.1 | V2V / I2V | 各 2 次 |
| HappyHorse 1.0 | V2V / I2V | 各 2 次 |
| Wan2.7 | V2V / I2V | 各 2 次 |
| Wan2.6 | V2V / I2V | 各 2 次 |

模型名后面带「· 免费2次」的就是这一类。

### 签到堆豆即可覆盖的文本模型

每天签到送 80 堆豆。下面这些模型站内单价最低（0.14–0.15 堆豆 / 千 token 量级），**签到一天够用几十万 token**：

| 模型 | 上下文 | 输出 | 推理 | 视觉 | 工具 |
|---|---:|---:|---|---|---|
| qwen3.8-flash | 990,998 | 65,536 | ✓ | ✓ | ✓ |
| qwen3.8-max | 990,998 | 65,536 | ✓ | ✓ | ✓ |
| qwen4-max | 990,998 | 65,536 | ✓ | ✓ | ✓ |
| gemini-3.5-flash | 1,048,576 | 65,536 | ✓ | ✓ | ✓ |
| qwen3.6-plus | 262,144 | 32,768 | — | ✓ | ✓ |

### 不用会员的图片模型

| 模型 | 说明 |
|---|---|
| Qwen-Image 2.0 (I2I) | 复杂描述还原度高，实测 1K 一张 8 秒、10 堆豆 |
| 万相2.7-image (I2I) | 中文语义强，本土化场景 |
| 自由灵感模版 (I2I) | 在底层模型上加增益，效果更稳 |

按签到 80 堆豆算，一天签到 ≈ 8 张 1K 图片。带 `vip` 标记的图片模型（全新imageV2、标准图片模型、全能图片玩法、Seedream 5.0 pro）需要会员。

## 全部可用文本模型

| 模型 | 上下文 | 输出 | 站内单价（入/出） | 推理 | 视觉 |
|---|---:|---:|---|---|---|
| qwen3.8-flash | 990,998 | 65,536 | 0.15 / 0.47 | ✓ | ✓ |
| qwen3.8-max | 990,998 | 65,536 | 0.15 / 0.6 | ✓ | ✓ |
| qwen4-max | 990,998 | 65,536 | 0.15 / 0.6 | ✓ | ✓ |
| gemini-3.5-flash | 1,048,576 | 65,536 | 0.15 / 0.6 | ✓ | ✓ |
| qwen3.7-plus | 1,000,000 | 64,000 | 1.74 / 3.48 | ✓ | ✓ |
| qwen3.7-max | 1,000,000 | 64,000 | 1.74 / 3.48 | ✓ | — |
| qwen3.6-plus | 262,144 | 32,768 | 1 / 4 | — | ✓ |
| gpt-5.6-terra | 1,178,000 | 128,000 | 10 / 45 | ✓ | ✓ |
| gpt-5.6-luna | 1,178,000 | 128,000 | 10 / 45 | ✓ | ✓ |
| gpt-5.6-sol | 1,178,000 | 128,000 | 10 / 45 | ✓ | ✓ |
| gpt-5.5-0424-global | 1,050,000 | 128,000 | 10 / 45 | ✓ | ✓ |
| gpt-6.1-sol | 1,050,000 | 128,000 | — | — | ✓ |

单价是站点目录里的计价值，单位与最终扣豆以站内账单为准。

## 图片与视频模型

图片 7 个：全新imageV2、标准图片模型、全能图片玩法、Seedream 5.0 pro、Qwen-Image 2.0、万相2.7-image、自由灵感模版。

视频 30 个（同名模型按 V2V / I2V 分成两个 id，例如 `Wan3.0 (V2V)` 与 `Wan3.0 (I2V)`）：

| 分组 | 模型 |
|---|---|
| V2V（13） | Wan3.0、HappyHorse 1.1、MiniMax H3、Seedance 2.5、HappyHorse 1.0、Wan2.7、Wan2.6、Seedance 2.0 mini、Seedance 2.0 VIP、可灵3.0 Omni、精选视频模型-轻量版、精选视频模型、精选视频模型-增强版 |
| I2V（17） | 上面 13 个 + 可灵3.0、可灵3.0 Turbo、可灵2.5、海螺2.3 |

## 暂不可用

站点目录里还挂着下面这些文本模型，但 2026-12-07 逐个实测时上游分别返回「模型不存在」「没有权限」「已下线」，插件不注册它们，避免 agent 反复失败：

`moonshot/kimi-k2.7-code`、`MiniMax/MiniMax-M3`、`glm-5.2`、`deepseek-v4-pro`、`deepseek-v4-flash-0731`、`kimi-k2.6`、`claude-sonnet-5`、`bedrock/claude-sonnet-5`、`vertex/claude-sonnet-5`、`claude-sonnet-4-6`、`claude_sonnet4_5`、`gemini-3-pro-preview`、`deepseek-v4.1-flash-1017`。

上游放开后，把 `src/models.mjs` 里对应条目的 `available` 改成 `true` 并重新加载插件即可。

## 安装

```bash
git clone https://github.com/nircikt/magpie-ddesign.git
magpie plugin add ./magpie-ddesign
```

或直接：

```bash
magpie plugin add github:nircikt/magpie-ddesign
```

同一个供应商只保留一个插件；已经装过别的 `ddesign` 插件时先移除，再添加这个。

## 登录

两种方式，任选一种：

1. **浏览器登录**：点登录，弹出独立浏览器窗口（Chrome / Edge / Brave / Chromium 自动探测），手机号或扫码登录，成功后窗口自动关闭。
2. **粘贴 Cookie**：没有浏览器或浏览器起不来时，用 F12 → Application → Cookies → `https://d.design`，把整段 Cookie 粘进输入框。

环境变量：

| 变量 | 作用 |
|---|---|
| `DDESIGN_BROWSER` | 指定浏览器可执行文件路径 |
| `DDESIGN_LOGIN_TIMEOUT_MS` | 登录等待时间，默认 5 分钟，最多 15 分钟 |

## 签到与任务

- magpie 的「每日签到」开关打开后，每个北京日签一次，领 80 堆豆；结果在用量卡片和设置里都能看到。
- 导入的任务里已经达成的（关注公众号、收藏网址、问卷、Agent 体验等），点「领取任务与签到奖励」一次领完。
- 问卷、认证、体验类任务需要先在站内完成，插件只领取站点判定完成的奖励，不代做内容。
- 「打开活动页」跳到 `https://d.design/activity/vip`。

## 用量卡片

| 行 | 内容 |
|---|---|
| 堆豆 | 剩余堆豆 |
| 今日到期 | 今天 23:59 到期的堆豆（有才显示） |
| 任务 | 可领任务数 / 任务总数 |
| 按钮 | 领取任务与签到奖励 · 打开活动页 · 刷新堆豆 |

## 开发

```bash
node --test "tests/*.test.mjs"
```

目录：

```
index.mjs                装配：config / auth / provider
src/models.mjs           模型表（可用性、免费额度、站内单价）
src/auth.mjs             登录、用量、请求转发、卡片按钮、签到
src/browser-login.mjs    浏览器登录（CDP 读 Cookie）
src/points.mjs           堆豆 / 任务 / 流水
src/media.mjs            图片与视频生成、轮询
src/http.mjs             站内 HTTP 客户端（超时、重试、错误码）
src/credential.mjs       登录态解析、账号 id
src/hooks.mjs            provider 与模型注册
tests/                   26 个用例：契约、任务、媒体、登录
```

## License

MIT
