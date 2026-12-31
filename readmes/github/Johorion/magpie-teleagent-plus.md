<div align="center">

<img src="assets/icon.svg" width="104" alt="TeleAgent">

# TeleAgent 星辰超级智能体 Plus for magpie

### 天翼 AI 账号登录、superagent-auth-v1 签名、模型目录、思考档位、积分余额、每日签到与自动续期。

[![version](https://img.shields.io/badge/version-0.10.0-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-catalog-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>非官方 · 独立分发</sub>

</div>

---

> 非官方插件，与中国电信 / 天翼 AI 没有隶属关系。

把 [TeleAgent（星辰超级智能体）](https://www.teleai.com.cn/product/teleagent) 接进 magpie。插件包名 `magpie-teleagent-plus`，provider id 仍为 `teleagent`，模型显示为 `teleagent/<公开模型 id>`，旧配置可直接沿用。运行期通过官方 SAPI `/superCowork/sapi` 协议请求，签名与请求体按官方客户端实现。

## DeepSeek V4.1 Flash 1214 与底层模型

**目录会列出的模型按目录提供。** 上游 `GET /api/v1/model-options` 会返回 `deepseek-v4.1-flash-1214-53zmyk`（显示名 `DeepSeek V4.1 Flash 1214`）等独立模型条目；插件对外公开 id 用 `deepseek-v4.1-flash-1214`，`api.id` 保留上游 raw id `deepseek-v4.1-flash-1214-53zmyk`，请求发出前把公开 id 映射回 raw id，旧 raw id 仍可作请求别名；不把某个档位别名或回退结果标成具体底层模型。三个 `chat-pro` / `chat-flagship` / `chat-flash` 档位的底层版本仍不可证明。相关调查见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)。

## 模型目录

登录后读取 `/api/v1/model-options?language=zh-CN`，目录失败时退回缓存，再退回 7 条兜底表。公开 id 与显示名字母数字对齐，避免 magpie 在名称旁打印 raw id。

| 公开模型 id | 显示名 | 倍率 | 图片输入 | 备注 |
|---|---|---|---|---|
| `chat-pro` | Chat Pro · 智能 | x0.3 | 否 | 默认模型；底层版本不可证明 |
| `chat-flagship` | Chat Flagship · 旗舰 | x1.0 | 否 | 底层版本不可证明 |
| `chat-flash` | Chat Flash · 极速 | x0.1 | 否 | 底层版本不可证明 |
| `xing4.1-preview` | Xing 4.1 Preview | — | 否 | 账号目录下发；上下文 1M / 输出 128K |
| `qwen4-max` | Qwen4 Max | x1.7 | 是 | 账号目录下发；上下文 1M / 输出 64K |
| `kimi-k3.1-pro` | Kimi K3.1 Pro | x2.3 | 是 | 上游 raw id `kimi-k3.1-pro-a`，对外隐藏 A 后缀；上下文 1M / 输出 64K |
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | x0.4 | 是 | 上游 raw id `deepseek-v4.1-flash-1214-53zmyk`，对外隐藏随机后缀；上下文 1M / 输出 64K |

- 目录返回未知模型时保留上游 `display_name`；已知别名使用本地显示名。图片输入取目录 `capabilities.input.image`（目录没给该字段时才用静态兜底表）；兜底表与实时目录对齐。
- 倍率取目录 `points_multiplier`（正数才写 `rate`）；`xing4.1-preview` 兜底表不带倍率（—），登录后以上游目录为准，未提供或为 0 时不臆断为免费。
- **上下文窗口**：采用目录返回的 `context_limit`；它可能是正数，也可能是对象 `{ input, output, context }`（取 `context`，缺省 `input + output`）。目录为 `null` 时省略 `limit`，不写 K tag，也不用未证实的 400K 预置窗口兜底。
- **满 1M 统一显示 1M**：真实上下文 >= 1,000,000 的模型，`limit.context` 统一写 `1,000,000`（上游返回 1,048,576 或 1,024,000 也归一为 1,000,000），不写上下文 tag，由 magpie 前端画 `1M` 徽章。
- **不满 1M 写 K 值 tag**：保留真实 `limit.context`，模型 `tag` 写 `Math.round(context/1000)+"K"`（如 `400K`、`259K`、`116K`、`40K`）；条目已有其他 tag 时合并（`400K · 原tag`），已有同值 K tag 不重复拼接；超过 16 字先试紧凑形式（`400K·原tag`），仍超长再截断原 tag 且不拆代理对。
- **输出上限**：取目录对象 `context_limit.output` 或 `max_output_tokens` / `max_tokens` / `max_completion_tokens` / `output_limit`；没有真实值时省略 `limit.output`，不固定写 65,536。
- **账号可用性过滤**：目录接口用账号 token 请求；条目若显式带 `visible=false`、`enabled=false`、`enable=false`、`available=false`、`access=false`、`hidden/disabled/unavailable`、`status=disabled/hidden/...` 或套餐白名单（`plans` / `allowed_plans` / `required_plan` 等）则据此过滤，字段名大小写 / 下划线 / 字符串布尔都兼容；过滤结果为空时只放宽账号/套餐门槛，显式 hidden/disabled/status 仍不列出（静态兜底也剔除）；明确禁用/不可用的模型请求在 loader 本地 400 拒绝（`model_not_found`），不发上游。目录缓存键含账号标识与套餐元数据（`plan` / `planCode` / `plan_code` 等），换账号不串目录。
- 模型条目 `api.id` 保留上游 raw id；请求体里的公开 id 发出前映射回 raw id；JSON / SSE 响应的 `model` 无条件改写为请求的公开 id（未知 raw id 与真实换模型也改写，不泄漏 raw id，`usage` 不改动）；聊天完成响应缺 `model` 或 `model` 非字符串时补写请求公开 id，错误对象不补写；响应 `content-type` 缺失或异常（如 `text/plain`）时：流式请求嗅探首块，JSON 按 JSON 改写、像 SSE 按 SSE 改写、纯文本原样透传（不追加换行）；非流式按文本安全嗅探 JSON / SSE 帧。多行 `data:` 合并改写后不多出空行。
- 上游报错归属：上游非 2xx、HTML 错误页与连续空响应 503 的响应带 `x-magpie-error-model` 头（实际发往上游的模型 id），JSON 错误体顶层与 `error` 对象都带 `model`；错误文本保留上游原文。
- `/models` 本地端点不打上游，直接返回目录缓存或兜底表。

## 登录与账号

`magpie plugin login teleagent` 提供两种方式：

1. **天翼账号浏览器登录**：插件启动临时 Chrome/Edge，用 CDP 读取 `operationToken`，不复制用户数据目录；登录页由官方入口完成。
2. **从本机 TeleAgent 客户端导入**：只读一次；Windows 读取 DPAPI 加密的客户端记录，macOS 使用钥匙串 / safeStorage，Linux 使用 libsecret / local-key；支持新旧客户端文件路径与 `device-meta.json`（用户目录优先，兼容旧根目录路径）。

Token 与续期：

- 续期端点 `POST /cowork/auth/token-refresh`（空 body）；按 token TTL 的一半提前续期（上限 24 小时、最少 1 分钟），默认按 7 天估算。
- 优先采纳本机桌面端续期后的新 token，避免轮转把桌面端顶掉；续期结果写回账号库。
- Token 状态按 `expires` 判断；到期前检查并使用 `auth.refresh`；并发请求共享续期结果。

## 请求链路与协议适配

- 基础地址：`https://agent.teleai.com.cn/superCowork/sapi`；模型 API：`/api/v1`；推理端点：`/api/v1/chat/completions`。
- 推理请求带 `superagent-auth-v1` 签名：包含 `X-Token`、签名版本、时间戳、随机 nonce 与平台身份；每次重试重新生成 nonce 与时间戳。业务端点只使用 `X-Token`，不带 `Authorization`。
- 请求体只保留上游接受的字段：`model`、`messages`、`stream`、`temperature`、`top_p`、`max_tokens`、`tools`、`tool_choice`、`reasoning_effort`；`max_completion_tokens` 改名为 `max_tokens`，超过 65,536 会封顶。
- 思考档位：`reasoning_effort` 只接受 `low / high / max`；`medium / minimal / none / auto` 会被上游拒绝；插件可由设置传入默认档位，请求显式值优先。模型条目不额外声明 `reasoning` / `variants`。
- 单轮超时 10 分钟（600 秒）；流式 SSE 原生透传，非流式空响应自动重试一次（复用同一条消息/会话 id，但重新签名 nonce）。
- 响应回显归一：JSON 与 SSE 的响应 `model` 无条件改写为请求的公开 id（未知 raw id 与真实换模型也改写，`usage` 不改动）；缺 `model` 或 `model` 非字符串的聊天完成响应补写请求公开 id，错误对象不补写；纯文本原样透传；改写后移除旧的 `content-length` / `content-encoding` 头。
- 429 冷却：解析上游 `Retry-After`、`retry-after-ms` 或 HTTP 日期，冷却期内本地返回 429 + `Retry-After`，不再打上游；2xx/3xx 清除冷却。
- 请求限速：按账号限制并发 2、每分钟 20 次，超限本地返回 429（`rate_limited`，带 `Retry-After`）；流式请求的并发名额在响应体读完或取消后才释放，非流式与错误响应在拿到响应后释放。同一账号连续 3 次真实鉴权失败（401 且不带 `X-Magpie-Sign-In: kept`，不含签名错误）熔断 10 分钟，熔断期内本地返回 429；其他状态码清零失败计数；403 套餐/额度、账号封禁（40109）与签名错误不计入。阈值与时长可通过插件选项 `rateLimit` 覆盖。
- 上游 HTML 错误页、业务 429、502 等不再误判为登录失效；非 401 错误按状态码映射并保留上游 message。

## 积分、签到与用量

- 账号卡片和 `magpie quota` 显示 TeleAgent 积分；用量接口读取账号中心积分与明细，两个接口都失败才报错且不缓存失败。账号被封禁时按账号键记录 6 小时（不存令牌），卡片显示封禁说明并保住登录态，聊天成功后清除记录。
- 每日签到走 `auth.checkin`：读取 `GET /user/portal/companyStore/v3/checkDayTask` 等活动信息并提交领取；同一账号并发签到合并为一次，已完成返回 `done`；只有上游确认才报告领取成功，否则只报“签到成功”不编积分。
- 登录态过期只认上游 401/明确错误码；签名错误（`40301` / `40104` / `40101`）与账号封禁（`40109` / `current user is banned`）带 `X-Magpie-Sign-In: kept`，不会把账号误标成掉登录；封禁按 `403 account_inactive` 交给宿主休息 2 小时。
- 错误码词表见 [ERROR-CODES.md](ERROR-CODES.md)。

## 安装与测试

```bash
magpie plugin add github:Johorion/magpie-teleagent-plus
```

验证命令：

```bash
npm test
npm run check     # 所有源码语法检查
```

## 错误处理与已知限制

- 不支持的端点返回 501，不用 404（404 会被宿主当成模型不存在只搁置模型）。
- 模型级错误不使用 401；401 仅用于真正登录失效，避免误摘账号。
- 上游账号被封禁（`40109` / `current user is banned`）时返回 `403 account_inactive` + `X-Magpie-Sign-In: kept` 并保留原文，不标成掉登录、不计入鉴权熔断；宿主按账号级 restricted 休息 2 小时，usage 卡片在封禁记录期内显示封禁说明；重新登录无效。
- 底层模型版本不可证明；`chat-pro` / `chat-flagship` / `chat-flash` 不宣称未证实的 GLM 版本。
- 目录 `context_limit` 可能是 `null` 或对象 `{ input, output, context }`；没有上游真实值时省略 `limit.context` / `limit.output`，不写 K tag，不用未证实的 400K 预置值兜底。
- 账号可用性：`/api/v1/model-options` 的条目字段为 `model` / `display_name` / `is_default` / `points_multiplier` / `context_limit` / `capabilities` / `description`，不含账号权限字段或“套餐 → 模型”白名单映射；显式隐藏/禁用/无权限字段和套餐白名单字段过滤只在条目确实带这些字段时生效，账号侧从账号对象与 `metadata` 读取 `plan`、`planCode`/`plan_code`、`planName`/`plan_name`、`planDisplayName`/`plan_display_name`、`tier`（大小写与下划线/连字符不敏感；登录时写入 `metadata.plan` 与 `metadata.planCode`）。上游目录条目不携带这些字段，过滤逻辑由构造样本测试覆盖；无法在本地判断免费版是否会对高倍率模型返回 403。目录本身带账号 token 请求，按账号与套餐元数据缓存。
- 任意 model 字符串的“能跑通”不能证明模型存在；只按目录条目列出与转发，不为目录外的名字伪造底层模型映射。

## 来源与参考

- 上游行为来源：官方客户端 `app.asar` 的协议实现；模型身份调查见 [docs/MODEL-IDENTITY.md](docs/MODEL-IDENTITY.md)，桌面端请求记录见 [docs/DESKTOP-REQUESTS.md](docs/DESKTOP-REQUESTS.md)。
- 错误码词表见 [ERROR-CODES.md](ERROR-CODES.md)。
- 改动记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT
