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
- OpenCode 2.x 需要 opencode2 桥（`@ai-sdk/openai-compatible` 的 `/v1` 前缀差异），见上游报告 h.1。
- 积分倍率/分池语义以服务端 `quota_overview` 为准，不硬编码积分数。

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