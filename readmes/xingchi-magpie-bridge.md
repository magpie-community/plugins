# 星驰 API 桥 · xingchi-magpie-bridge

<img src="assets/logo.svg" alt="星驰 API 官网图标" width="80" height="80">

星驰API公益站（[`xingchiapi.com`](https://xingchiapi.com)）接入 Magpie 的转发桥 + 每日签到 + 百轮守护。
零运行时依赖，需要 Node.js 22+。这是第三方社区插件，不是星驰或 Magpie 的官方产品。

## 安装与搜索

在 Magpie 的插件页搜索 **`xingchi-magpie-bridge`** 或 **`xingchi`**。发布后搜索索引和客户端列表可能稍有延迟；尚未显示时可直接安装：

```bash
magpie plugin add xingchi-magpie-bridge@latest
```

GitHub 源码安装：

```bash
magpie plugin add github:duruoxian/xingchi-magpie-bridge
```

插件只负责拉起本机桥和调度可选签到，不会导入任何人的密钥，也不会替你创建或覆盖供应商。
首次使用时，在 Magpie 添加自定义供应商（ID 使用 `xingchi`），填入你自己的星驰 API Key：

- Chat Completions 地址：`http://127.0.0.1:18445/v1`
- Responses 地址：`http://127.0.0.1:18445/v1`
- 模型：选择你账号实际可用的模型，例如 `gpt-6.1-sol`。
- API 优先使用 Responses：`magpie model api xingchi/gpt-6.1-sol responses`。

请求中的 API Key 会原样转发，不需要把密钥写进插件目录。没有 `config.json` 也可以正常加载；只有想修改端口、守护参数或设置备用密钥时，才把 `config.example.json` 复制为同目录的 `config.json`。

**插件卡片已使用官网图标。** 自定义供应商的图标是独立设置；可在 Magpie 的供应商设置中选择本包 `assets/logo.svg`，或在本包目录运行：

```bash
magpie provider icon xingchi assets/logo.svg
```

## 更新

```bash
magpie plugin update
```

这个命令更新所有已注册的非本地插件，并重启共享插件宿主；本地路径安装只会重载，不会从 GitHub 拉取源码。请等当前请求结束再执行，避免中断星驰及其他桥的在途请求。不要在命令后加插件名当作“单独更新”。

npm 安装跟随 npm 的最新版本；GitHub 安装跟随远程默认分支。本地未推送的提交不会被“更新插件”读到。

> **供应商通过本地桥接入，优先使用 Responses。**
> 百轮守护和可选的零宽水印清洗在桥里生效；签到由插件独立调度。
> 已有 `xingchi` 供应商的切换命令见下面「切到桥 / 切回直连」。

## 它解决星驰的四个硬限制

| 限制 | 现象 | 桥怎么办 |
|---|---|---|
| 只开 `/v1/responses` | `/v1/chat/completions` 回 `chat_completions_disabled` | 把 chat 请求转成 Responses |
| 必须真流式 | 非流式一律 `400 Upstream request failed` | 强制 `stream:true`；Responses 随事件转发，Chat 兼容请求收齐后转换 |
| 只放行编程客户端 UA | `403 client_not_allowed` | 固定 `User-Agent: ZCode/1.0`，403 时自动换 UA 重试一次 |
| 单会话 100 轮上限 | `400 session_turn_limit_exceeded`「已回复 N 轮」 | 百轮守护提前折叠历史；撞墙后强制折叠重试一次 |

## 文件

| 文件 | 作用 |
|---|---|
| `bridge.mjs` | 转发桥（零依赖 Node）：转协议、补流式、UA 回退、百轮守护、可选洗水印 |
| `turn-guard.mjs` | 百轮守护：把老历史折叠成结构化摘要（移植自 `q80480305/xingchi-turn-guard`，MIT） |
| `checkin.mjs` | 每日签到：`GET/POST /api/v1/user/checkin`，用网页 JWT |
| `login.mjs` | 起一个干净浏览器窗口，登录后用 CDP 取 `auth_token`/`refresh_token` |
| `index.mjs` | Magpie 插件入口：随宿主启停桥 + 每 30 分钟看一次签到 |
| `switch-to-bridge.mjs` | 切换供应商指向，带自检和失败回滚 |
| `config.example.json` | 不含密钥的示例配置；按需复制成不入库的 `config.json` |
| `assets/logo.svg` | 官网原始图标 |

## 百轮守护怎么工作

星驰按「会话里模型回复的轮数」计数，满 100 轮直接拒。守护在桥里做三件事：

1. **提前折叠**：超过 `maxTurns`（默认 85）就把最早的 `maxTurns - keepRecentTurns` 轮折成摘要，保留系统提示、原始任务、最近 30 轮完整工具链。
2. **摘要保留关键信息**：目标 / 计划 / 用户中途指令 / `apply_patch` 改过的文件清单 / 子代理结论 / 最近 25 条工具命令。
3. **撞墙救援**：万一还是被上游拒了（`session_turn_limit_exceeded`），强制折叠到 `keepRecentTurns + 5` 再重试一次。

折叠点用固定步长，前缀保持稳定，`prompt_cache_key` 跟着换代，尽量不打断缓存命中。

实测：120 轮历史 → 折叠成 65 轮，上游 200；关掉守护直接发 120 轮 → `400 已回复 105 轮`；走救援路径 → 折叠成 35 轮，200。

## 每日签到

面板接口（**不是** `/v1`，是 `/api/v1`，用网页 JWT，不是 sk- key）：

```
GET  /api/v1/user/checkin   -> { enabled, claimed_today, amount, total_count, next_claim_at }
POST /api/v1/user/checkin   -> { status, amount }
POST /api/v1/auth/refresh   { refresh_token } -> { access_token, refresh_token, expires_in }
```

### 第一次登录

```bash
node login.mjs
```

会弹一个**干净的临时 Chrome/Edge 窗口**（不复用你的日常 profile），在里面登录 `xingchiapi.com`，
Turnstile 手动点一下。脚本轮询 `localStorage` 拿到 `auth_token` 就自动关窗、存令牌。

令牌存在 `%APPDATA%\magpie\xingchi-panel.json`（0600），不进仓库。

也可以手动贴：

```bash
node login.mjs --token <auth_token> --refresh <refresh_token>
```

### 手动跑一次

```bash
node checkin.mjs --status   # 只看状态，不领
node checkin.mjs --once     # 领（已领过会自动跳过）
```

### 自动跑

- **插件在 Magpie 里时**：`index.mjs` 每 30 分钟看一次，北京时间 08:00–23:00 之间、当天没领过就领一次。
- **计划任务兜底**：`node checkin.mjs --once --jitter 1800`，随机等 0–30 分钟再打。

## 签到行为与注意事项

以下是脚本的实际行为，不保证账号永不受限；请遵守站点规则。

| 措施 | 说明 |
|---|---|
| 一天最多一次 POST | 先 `GET` 看 `claimed_today`，已领绝不重发；服务端 `CHECKIN_ALREADY_CLAIMED` 也算完成 |
| 不模拟登录 | 不碰 Turnstile、不提交账号密码，只用你自己的浏览器会话 |
| 不刷接口 | 不做探测请求、不并发、401 只刷新一次 |
| 请求头正常 | 面板请求用标准 Chrome UA |
| 时间抖动 | 计划任务随机延迟，避免每天同一秒 |
| 不伪造客户端身份 | **没有**采用「注入 Claude Code 身份」那种做法（原作者自己都标注可能违反站点规则） |

需要说清楚的风险：**刷新令牌会轮换**。如果脚本刷新了 `refresh_token`，你浏览器里那份可能失效，
需要重新登录面板。所以只在收到 401 时才刷新，不主动续期。

## 切到桥 / 切回直连

百轮守护和水印清洗需要走桥。切换必须用独立进程（切换瞬间网关可能抖）：

```bash
node switch-to-bridge.mjs          # 切到桥：起桥 -> 改 provider -> 测网关 -> 失败自动回滚
node switch-to-bridge.mjs --direct # 切回直连
node switch-to-bridge.mjs --status # 看现在指向哪
```

脚本会写 `switch.log`，出问题看它。

切到桥后：

```
xingchi.chat      = http://127.0.0.1:18445/v1
xingchi.responses = http://127.0.0.1:18445/v1
```

模型通过 Magpie 的 API 选项明确使用 Responses，避免来回转换协议：

```bash
magpie model api xingchi/gpt-6.1-sol responses
```

额度卡片不用动，仍然直连 `https://api.xingchiapi.com/v1/usage`。

## 配置

本包不附带个人 `config.json`；可从 `config.example.json` 复制，默认不填备用密钥：

```json
{
  "apiKey": "",
  "upstream": "https://api.xingchiapi.com",
  "ua": "ZCode/1.0",
  "port": 18445,
  "stripWatermark": false,
  "turnGuard": { "enabled": true, "maxTurns": 85, "keepRecentTurns": 30, "maxDigestChars": 12000 },
  "checkin": { "enabled": true, "windowStart": 8, "windowEnd": 23 }
}
```

环境变量覆盖（调试用）：`XINGCHI_BRIDGE_PORT`、`XINGCHI_UPSTREAM`、`XINGCHI_UA`、
`XINGCHI_API_KEY`、`XINGCHI_STRIP_WM=1`、`XINGCHI_TG_OFF=1`、`XINGCHI_TG_MAX=85`。

## 多账号 / 多密钥

桥**不锁死密钥**：把 Magpie 发来的 `Authorization: Bearer` 原样透传给星驰，
只有请求里没带才回退 `config.json` 的 `apiKey`。所以 Magpie 面板「＋ 添加另一个密钥」加多少都能用，
每个密钥各自的余额由 Magpie 按密钥读取。

## 已知事项

- **输出可能有零宽水印**（`U+2063` + 48 位 `U+200B/U+200C`）。2026-12-09 复测时短回复和 250 字回复都没抓到，
  可能站点已调整；`stripWatermark: true` 打开后会从流式 delta 里剔掉这些字符。
- **每次调用 `prompt_tokens` 约 4200**：站方塞了固定前缀，按次计费偏贵。
- **上游偶发 `Upstream request failed`**：站方渠道不稳，重试即可。
- **key 必须在 `GPT公益` 分组**，否则钱包余额不可用（`Astra` 分组要专属额度）。
- **`provider set` 会清掉 `headers`**：如果切回直连后报 `403 client_not_allowed`，补回
  `magpie provider set xingchi header.User-Agent=ZCode/1.0`。
- `switch-to-bridge.mjs` 的默认 Magpie 路径面向 Windows；其他安装位置可用 `MAGPIE_EXE` 指向命令行可执行文件。首次使用应先创建供应商，再运行切换脚本。

## 隐私与许可

真实 `config.json`、`.env`、面板令牌和日志不进 Git 或 npm 包；npm 仅发布明确列出的运行文件、示例和图标。API Key 只转发给配置的上游，网页登录令牌只用于星驰面板签到。

源码采用 MIT 许可。百轮守护源自 `q80480305/xingchi-turn-guard`；完整第三方许可和官网图标来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
