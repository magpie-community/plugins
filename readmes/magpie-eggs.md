# 百度搭子 DuMate — magpie 供应商插件

把百度「DuMate 搭子」（千帆桌面端个人版）的聊天模型接进 [magpie](https://usemagpie.ai) / OpenCode：
复用你已有的登录态，走官方网关 `dumate-svc.baidu.com`，积分额度、每日签到、模型目录一并接管。

- **包名（slug）**：`magpie-dumate-plus`
- **provider id**：`dumate`（agent 里用 `dumate/<model>` 选模型）
- **许可**：MIT（正文见 [LICENSE](./LICENSE)，第三方归属与官方依赖说明见 [NOTICE.md](./NOTICE.md)）

## 它签入什么

百度 BCE 控制台会话（`console.bce.baidu.com` 的 Cookie）。插件用会话向
`/api/dumate/app/token/get` 换取网关 Bearer token（服务端有效期约 24h，以 `expired_at` 为准，
提前 5 分钟刷新），再带 token 调网关聊天。**你的百度账号密码不经过插件**。

## 怎么登录（三种）

| 方式 | 说明 |
|---|---|
| **从 DuMate 桌面客户端导入** | 只读 `%APPDATA%\qianfan-desktop-app\auth.json` + `.cookie-key`（AES-256-GCM 解密）。多账号逐 profile 导入，uid/profileId 严格隔离；**绝不写客户端目录** |
| **浏览器登录/注册（自动抓 Cookie）** | 打开一次性 Chromium profile 走 `login.bce.baidu.com`；无账号可先在页面注册（需手机验证码），注册完成自动回到登录并抓 Cookie。零客户端依赖 |
| **手动粘贴 Cookie** | 在浏览器登录 console 后，从开发者工具复制完整 Cookie 请求头粘贴 |

登录成功先打 `GET /api/dumate/user/info` 校验（302 时合并 Set-Cookie 重试一次），
卡片显示名取 `displayName`（昵称），身份 uid 取 `bceAccountId`。

## 凭据存在哪

- 会话凭据由 magpie 账号槽保管（`access = "cookie:<完整Cookie头>"`，metadata 存
  cookies/bceAccountId/displayName/profileId/source）。
- 插件自己的缓存**只写 `~/.cache/magpie`**：设备 ID（`dumate-device.json`，0600 原子写）。
  不写 `~/.config/magpie`，不写客户端目录，不存 token 明文副本。
- 网关 token 只在进程内按 Cookie 指纹单飞缓存，不落盘。
- **缓存写入是原子替换，但并发下有约 1% 会「这次没写进去」**。Windows 上两个进程同时替换
  同一目标时 `MoveFileEx` 会报 `EPERM`；插件按 `[0,1,2,4,8,16]` ms 退避重试 6 次，实测
  4 进程并发 600 次写仍失败 6 次（约 1%），重试耗尽后**返回 false 而不抛异常**。
  关键是：**失败时旧文件完好**（实测验证），不会出现半截 JSON。代价只是这一次更新丢了，
  下次写会重新覆盖。复跑：`node scripts/stress-store-write.mjs`。

## 得到哪些模型

登录后 `provider.models` 拉 **live `GET /gateway/apis/v1/models`**（实测 54 个 id），
按「已知聊天集」过滤：内置快照 22 模型 ∪ 桌面 `opencode.json` 元数据 ∪ `model-text` 白名单；
内部路由/校验/嵌入/画图模型（`model-routing`、`llm-mock`、`qwen3-embedding-4b`、
`dumate-image0.1` 等）一律不列。目录接口整体失败回退内置快照；登录失效抛 `signIn: expired`。

- `deepseek-v41-flash`：推理四档 `none/low/high/max`（none 显式关、low 映射 high、
  high/max 保留；其它模型不动推理字段）。
- 聊天体默认 `max_tokens` 钳 32768（调用方更小值保留，不超模型 output 上限）；
  流式确保 `stream_options.include_usage`；纯工具 assistant 轮 `content:null`；
  远程 http(s) 图片本机下载转 data URI（≤10MiB、15s，失败保留原样）；工具 schema 不动。
- **流式直通**：fetch 不读流，上游 Response 原样交回 magpie。

## 插件选项（卡片顶部）

| 开关 | 默认 | 作用 |
|---|---|---|
| 自动任务 | 开 | 额度刷新时顺手完成零成本任务并领奖 |
| 任务代答（消耗积分） | 关 | 允许用模型代答消耗积分的任务 |
| 风控心跳 | 开 | 按官方节奏发 banti/sofire 心跳，保持设备指纹活跃 |
| 自动抽奖 | 开 | 顺手抽掉当日免费抽奖次数 |

## 设备 ID 与「脱离客户端」

`X-Dumate-Device-Id` 形如 `1|windows.<64hex>`，获取链：
官方 `vendor/device_info.node`（随包，N-API 纯 Node 可加载，5s 超时保护）→
纯 JS 复算 `HMAC-SHA256(key=注册表 MachineGuid, msg="qianfan")` →
客户端落盘 `qianfan_desk_xdg\data\sts\device_id.json` → 自持久化值。
成功值 0600 原子写 `~/.cache/magpie/dumate-device.json`。**不需要安装或运行 DuMate 客户端。**

## 已知限制

- **deviceRegister 是 connector/CLI 渠道端点**（`/api/dumate/channel/deviceRegister`），
  channel 必须是已注册渠道码，通用字符串一律「参数错误:channel unsupported」（8 组实测）。
  **核心 2api 不需要设备注册**（无注册直接聊天实测 200）。本插件默认跳过；
  仅当账号 metadata 提供 `channelCode` 时才 best-effort 调用，失败不阻塞任何流程。
- `extra_parameters:{request_source:"dumate"}` 默认不加、保持透传（合法取值集合未完全确证）。
- 风控遥测与 device_id 的服务端关联校验（缺失遥测是否降权）静态无法判定；
  风控心跳模块按官方抓包节奏实现，不保证绕过任何风控。
- 推理档位映射仅 `deepseek-v41-flash`（magpie 系口径）；其它模型即使回 `reasoning_content` 也不改请求。
- **推理模型的 `max_tokens` 给小了会得到「空正文」**：推理模型（如 `deepseek-v41-flash`、`model-text`）
  会先输出 `reasoning_content`，那部分**计入 `max_tokens`**。实测 `max_tokens=60` → 推理 176 字、
  正文 `""`、`finish=length`；`max_tokens=400` 才正常（正文 `1
2
3
4
5`）。
  本插件**保留调用方给的更小值**（不静默抬高，因为那会违背调用方意图、可能让账单变大），
  所以客户端请给推理模型留够预算（建议 ≥ 512）。这不是插件能修的 —— 是上游把推理算进输出预算。
- OpenCode 2.x 需要 opencode2 桥（`@ai-sdk/openai-compatible` 的 `/v1` 前缀差异），见上游报告 h.1。
- 积分倍率/分池语义以服务端 `quota_overview` 为准，不硬编码积分数。
- **`gpt-6-1-sol` / `gpt-6-2-astra`：提示词要求「先说再做」时，可能只说不做**（见下节）。


## 上游模型行为：只说不做（narration-only stop）

`gpt-6-1-sol` / `gpt-6-2-astra` 有一个**上游行为**，插件层无法可靠修复，但值得知道：

**当提示词要求模型「先说一句要做什么、然后调用工具」时，它有时会只输出那一句话就结束回合**，
`finish_reason` 是 `stop`、`tool_calls` 为 0，什么都不做。典型输出：

```text
finish=stop  工具调用=0  正文=30~86字
"I will read a.txt and b.txt together."
"I'll check Git status for uncommitted changes."
```

### 我们的实测（2026-12-03）

复现条件很明确：**system 里要求「先写进度再动手」**。四组对照（每格 n=22）：

| system 形态 | `gpt-6-1-sol` | `gpt-6-2-astra` |
|---|---|---|
| **要求先叙述再动手** | **50%** | **50%** |
| 中性（只说"有工具可用"） | 0% | 0% |
| 要求直接调用 | 0% | 0% |
| 完全没有 system | 0% | 0% |

也就是说：**触发面精确到那一句话**。不是"有 tools 就会"，也不是"没有 system 就好" ——
只有明确要求它「先说明再动手」时才会出问题。这也解释了为什么大多数正常用法遇不到。

**真实多轮场景下更严重**（这是用户实际会遇到的样子）。模拟 Codex 式循环
（模型调工具 → 拿到结果 → 该继续），每模型跑 5~8 个任务，判据是
`toolFrames==0 且 finish=stop`：

| 模型 | 总轮数 | 首轮早停 | 循环中早停 | 早停率 | 走完任务 |
|---|---|---|---|---|---|
| `gpt-6-1-sol` | 8~12 | 2~5 | 3 | **63~67%** | **0/5 ~ 0/8** |
| `gpt-6-2-astra` | 9~11 | 2~6 | 2~4 | **56~83%** | **0/5 ~ 0/8** |

也就是说：**在多轮任务里它几乎从不自己走完** —— 要么第一步就只说不做，要么做了一半停住。
这比单轮比例更能反映实际体验。复现脚本：`node scripts/probe-multiturn-stop.mjs --tasks 8`。

⚠️ 测这件事时判据必须是 `toolFrames==0 且 finish=stop`，**不能**用「正文像不像计划」去猜。
2026-12-03 踩过：用正则猜的那版测出「0 次早停、6/6 全走完」，换硬判据后同一批任务
是 60~67% 早停、0/6 走完 —— 结论完全反方向。

以下变量都**已被实测排除**（每格 n=12~20）：

| 变量 | 结论 |
|---|---|
| `max_tokens`（600 / 1500 / 8000 / 32000） | 早停率不变；平均输出恒 ~70 tokens |
| `reasoning_effort`（不发送 / low / high） | high 仍有 30~60%；`reasoning_content` 恒 0 字 |
| 流式 vs 非流式 | **非流式同样 58~67%** —— 不是传输层问题 |
| 上下文压力（10–30 轮 tool 循环、240 KB） | 0% 命中 |
| 图片 / 多模态通道 | 无图形态同样命中 |
| 工具集规模（21 / 5 / 2 / 1 个） | 36~71% 随机波动，无单调关系 |
| 同一条请求重复发送 | **不会自愈**，是独立随机事件 |

### 为什么不加重试

任何「猜它没干完就重发」的方案都是在赌概率：3 次重试能把 50% 的单次失败率降到 12.5%，
但代价是**每条请求最多 4 倍延迟，而且正常答案也会被卷进去**（`tool_choice: required`
实测会把本该用文字回答的回合换成多余的工具调用，答案直接消失）。

所以本插件**不做**响应侧重试。诊断手段另有两个 opt-in 开关：

- 「诊断日志（帧骨架）」`evidence_log`（默认关）：把每轮响应的帧骨架记到
  `~/.cache/magpie/plugin-store-stopevidence-dumate.jsonl`，只有键名/顺序/`finish_reason`/
  工具帧数/正文字数/`usage` 的三个 token 计数，**没有正文**。
  记 token 计数是为了算 `completion_tokens / 可见正文字数`：叙述式 stop 的实测样本里
  这个比值在 10 以上（可见正文 30~50 字但 completion 218~287），而正常短答接近 1
  （十来个字配 13~29 token）。这比「正文 ≤ N 字」更能区分「想了想就停」和「答得简短」，
  所以先攒真实分布，而不是继续猜长度阈值。
- 复现脚本：`node scripts/probe-narration-stop.mjs --shape d --rounds 8`
  （`d` = 先叙述形态，我们这边稳定 40%+ 命中）。

### 你能做的

改提示词。把「先说再做」改成「有工具就直接调，不要用一句话结尾」在**部分**回合有效
（实测能降但降不到 0，且模型间不一致），最可靠的做法是**别要求它先叙述**。

如果这个行为严重影响使用，可以只用其它模型；本插件的其它模型不涉及这个问题。

## 错误语义（摘要）

每个错误出口带 `status + code + message`（词表见 [ERROR-CODES.md](./ERROR-CODES.md)）：
登录失效 → 401 + `X-Magpie-Sign-In: expired`；限流 → 429 可重试；上游 5xx → 503；
等待超时 → 504；模型级错误透传 403/404（**不用 401 杀账号**）；
console 一律 `redirect:"manual"`，3xx 视为会话失效。

## 安装与开发

```bash
# 本地安装（magpie 插件目录）见 scripts/install-to-magpie.ps1（lead 维护）
# 开发自检
node --test --test-isolation=none tests/core-*.test.mjs tests/mount.test.mjs
node scripts/check-ua.mjs .
node scripts/check.mjs .
npm pack --dry-run   # vendor/device_info.node 与 vendor/banti/*.js 必须在清单里
```

协议结论来自对本机客户端安装目录的静态逆向与实时抓包实测（抓包与逆向工作产物不随公开仓库分发）。
钩子契约见 [HOOKS.md](./HOOKS.md)，执行者坑表见 [AGENTS.md](./AGENTS.md)。