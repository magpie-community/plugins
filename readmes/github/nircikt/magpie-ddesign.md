# 堆友 · magpie 插件

把堆友（d.design）接进 magpie：浏览器登录、25 个文本模型里实测可用的 12 个、7 个图片模型、34 个视频模型，图片/视频生成，每日签到与任务奖励，用量卡片上一个按钮全领，另有 4 个只读工具供 agent 在对话里直接查账号。

## 功能

| 功能 | 说明 |
|---|---|
| 登录 | 浏览器登录（手机号 / 扫码），或直接粘贴 Cookie；多账号互不覆盖 |
| 对话 | OpenAI 兼容的 `/api/agent/v1/chat/completions`，流式与非流式都支持，图片输入随模型能力 |
| 图片生成 | `/images/generations`，支持 `n`、`size`，按模型自己的白名单纠偏清晰度/比例/张数；`image` / `images` 传参考图（自动上传成站内素材后走图生图）。产物恒以 `data[].url` 返回（站点产物链接），不支持 `response_format:"b64_json"`；图片模型不接受视频参考素材（混入 mp4/mov 报 400）；请求张数与实回不符时附 `requested`/`returned`/`warning` 字段；AVIF 参考图按真实字节嗅探拒收（带 .png 名也拦）；逐字节相同的参考图自动去重 |
| 视频生成 | 插件 loader 接 `/videos/generations`，支持 `duration`、`size`（size 按短边映射 480P/720P/1080P，显式 `clarity` 优先）；`image` 传首帧、`last_frame_image` 传尾帧、`reference_images` 传参考图、`reference_videos` 传参考视频，自动按模型分组传 I2V / V2V。注意：宿主公开的 `/v1/videos/generations` 不存在，`/v1/videos` 当前只认内置视频供应商（见下方「已知限制」） |
| 每日签到 | 每天签到领 80 堆豆，签到结果写进 magpie 的签到记录 |
| 任务 / 活动 | 读取站内任务列表，一键领取已达成任务的堆豆；活动页一键打开 |
| 用量卡片 | 剩余堆豆、今日到期、待完成任务数，四个按钮：每日签到 / 领取任务与签到奖励 / 打开活动页 / 刷新堆豆 |
| 只读工具 | `balance` / `tasks` / `records` / `generating` 四个工具：查堆豆余额与今日到期、任务列表、堆豆流水、在途生成任务；凭据复用本插件登录态，返回值不含 Cookie（见下方「只读工具」） |
| 多账号 | 用站点 `userId` 作账号 id，同一个人重复登录不会多出一条账号 |
| 登录失效 | 上游 401 直接标记账号失效，提示重新登录，不会一直重试 |

安装后供应商显示为「堆友」，图标取站点 favicon。

### 已知限制

- **视频模型经网关暂时发不出去**：宿主公开的 `/v1/videos` 只认内置视频供应商（Grok / Ark Seedance / MiniMax / 阿里 Wan / 另一个 magpie），插件注册的 `video` 模型会被直接拒绝（400「…can't make videos」）；`/v1/videos/generations` 不存在（404）。插件 loader 自己接的是 `/videos/generations`，站点下单端点是 `/api/v1/aigc/records/integrateGenerateVideo`；插件侧链路（素材上传 → I2V/V2V 下单 → 轮询产物 → 回传链接）已按站点真实接口实现并有测试覆盖，宿主一旦把视频路由开放给插件即可直接用。
- 堆豆是站点钱包余额，站点没有「总额度 / 已用」口径，所以用量卡片只显示余额，不显示百分比。

## 免费可用的模型

### 免费额度（站点自带）

以下 **7 组 / 14 个模型 id** 各给 **2 次免费额度**，V2V 与 I2V 各自计算：

| 模型 | 分组 | 免费额度 |
|---|---|---:|
| Wan3.0 | V2V / I2V | 各 2 次 |
| HappyHorse 1.1 | V2V / I2V | 各 2 次 |
| HappyHorse 1.0 | V2V / I2V | 各 2 次 |
| Wan2.7 | V2V / I2V | 各 2 次 |
| Wan2.6 | V2V / I2V | 各 2 次 |
| HappyWan Prime | V2V / I2V | 各 2 次 |
| HappyWan | V2V / I2V | 各 2 次 |

模型名后面带「· 免费2次」的就是这一类。

### 签到堆豆即可覆盖的文本模型

每天签到送 80 堆豆。下面这些模型站内单价较低（入价 0.15–1 / 出价 0.47–4 堆豆 / 千 token 量级），**签到一天够用几十万 token**：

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

视频 34 个（同名模型按 V2V / I2V 分成两个 id，例如 `Wan3.0 (V2V)` 与 `Wan3.0 (I2V)`）：

| 分组 | 模型 |
|---|---|
| V2V（15） | Wan3.0、HappyHorse 1.1、MiniMax H3、Seedance 2.5、HappyHorse 1.0、Wan2.7、Wan2.6、HappyWan Prime、HappyWan、Seedance 2.0 mini、Seedance 2.0 VIP、可灵3.0 Omni、精选视频模型-轻量版、精选视频模型、精选视频模型-增强版 |
| I2V（19） | 上面 15 个 + 可灵3.0、可灵3.0 Turbo、可灵2.5、海螺2.3 |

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
| `DDESIGN_DEBUG` | 设为 `1` 时把失败请求的诊断行（路径/状态码/业务码，不含凭据）写进宿主日志 |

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
| 任务 | 待完成任务数 / 任务总数 |
| 按钮 | 每日签到 · 领取任务与签到奖励 · 打开活动页 · 刷新堆豆 |

> `checkin` / `quota` 作为 action id 别名也已接受（宿主若按固定 id 调用不会报「未知操作」）。

## 只读工具

安装后 agent 可在对话里直接调用（宿主自动加工具前缀，源码写短名）。全部只读，不领取、不下单、不写凭据；返回值绝不含 Cookie/csrf 明文。多账号时用 `account` 参数选账号（账号名即 `ddesign#` 后段，缺省用第一个）。

| 工具 | 作用 | 参数 |
|---|---|---|
| `balance` | 堆豆余额 + 今日到期数量；站点没报余额时 `amount:null`（按未知，不是 0） | `account` |
| `tasks` | 任务列表（名称/奖励/是否完成）+ 每日签到状态；只读不领取 | `account` |
| `records` | 堆豆流水（收支明细含到期日）；建单超时后用它核对是否已扣豆 | `pageNo`（默认 1）、`pageSize`（1-50，默认 20）、`account` |
| `generating` | 在途生成任务（站点原始列表）；建单超时后先查这里确认任务是否已提交，避免重复建单重复扣豆 | `account` |

凭据从 magpie 配置目录的 `plugin-auth.json` 只读取出（与插件自己请求同一份记录）；`ctx.directory` 下有 `plugin-auth.json` 时优先用之。未登录返回 `signedIn:false` 与登录指引；登录失效如实报 `signedIn:false`，不吞成成功。

## 开发

```bash
node --test "tests/*.test.mjs"
```

目录：

```
index.mjs                装配：config / auth / provider / tool
src/models.mjs           模型表（可用性、免费额度、站内单价）
src/auth.mjs             登录、用量、请求转发、卡片按钮、签到
src/browser-login.mjs    浏览器登录（CDP 读 Cookie）
src/points.mjs           堆豆 / 任务 / 流水
src/media.mjs            图片与视频生成、轮询
src/http.mjs             站内 HTTP 客户端（超时、重试、错误码）
src/asset.mjs            参考素材上传（OSS 直传、magic bytes 识别）
src/sse.mjs              SSE 解析 / 过滤 / 聚合
src/fetch-impl.mjs       宿主注入 fetch 的实例级出口
src/credential.mjs       登录态解析、账号 id
src/hooks.mjs            provider 与模型注册
src/tools.mjs            只读工具（balance / tasks / records / generating）
scripts/check.mjs        交付自检（契约 / 行为 / 卫生，73 项断言）
tests/                   212 个用例：契约、任务、媒体、登录、工具、行为层（含全角 NFKC、首帧去重、O4 null 守卫、空串默认、流式空回复/错误优先、402 欠费、webm 识别、SSE 事件缓冲、视频参考拒收、AVIF 嗅探、建单超时防重扣）
```

## License

MIT
