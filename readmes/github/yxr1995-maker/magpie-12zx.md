# magpie-12zx

[![CI](https://github.com/yxr1995-maker/magpie-12zx/actions/workflows/ci.yml/badge.svg)](https://github.com/yxr1995-maker/magpie-12zx/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yxr1995-maker/magpie-12zx)](https://github.com/yxr1995-maker/magpie-12zx/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

12ZX 公益站的独立 Magpie 插件，不依赖高级供应商。凭证走 Magpie 原生登录（访问凭证），签到走原生 `auth.checkin`，结果显示在供应商卡片上。

## 安装

从 [Releases](https://github.com/yxr1995-maker/magpie-12zx/releases) 下载源码包解压后，在目录里执行：

```sh
magpie plugin add "$PWD"
```

本地开发目录同样可用上面的命令。版本变更见 [CHANGELOG.md](CHANGELOG.md)。

装好后供应商列表出现 **12ZX 公益站**（`12zx`），模型列表登录后从 `/v1/models` 实时拉取。

## 登录凭证

第一框必填、自动识别三种；第二框选填主站 Cookie（自动签到/兑换用，只粘 session-token 值自动补前缀），两份合并保存：

- **api 站网页登录令牌/PAT（推荐）**：登录 api.12zx.net 后在设置里取网页登录令牌。插件用它访问 api 面板，自动抓已有 `sk-` 令牌用于推理；面板令牌过期时间固定 24 小时（最多 3 个启用），全部过期时插件先尝试续期已有令牌，续期需人机验证或失败时自动新建一个再登录，签到时同样刷新。
- **`sk-` 令牌**：api.12zx.net 的模型令牌，直接推理；没有主站 Cookie 时签到返回 ineligible 并提示补 Cookie。
- **主站 Cookie**：登录 www.12zx.net 后复制完整 Cookie（只粘 session-token 的值也行，没带名字插件自动补 `__Secure-next-auth.session-token=`）。只管签到/兑换。已实测 api 站是独立登录态，主站 Cookie 抓不了推理令牌；只填 Cookie 登录会明确提示改填 api 站网页登录令牌或 `sk-`。

旧版双填（API key + Cookie）存储的凭证继续兼容。Cookie 只发给 12ZX 主站，网页登录令牌只发给 api 站面板。主站登录有图形验证码，所以没有账号密码登录；凭证过期后重新登录再更新。

## 额度与自动更新选项

三个开关在 **12ZX 供应商设置页的 Plugin options 区**（打开供应商 12ZX 公益站，往下翻），默认都开，改完保存生效；也可 `magpie plugin options magpie-12zx '<json>'`（key 为 `auto_update_balance`/`auto_update_api_key`/`auto_renew_balance`）：

- **自动更新余额**：Magpie 每次读取额度时实时调 api 站余额汇总 `/api/user/self/public-quota/summary` 刷新公益余额显示（字段宽容解析，解析不到回退 `/api/user/self`；汇总 `balance` 实测为 quota 原始单位，大于 100000 时按 `balance / 500000` 换算美元（581392780 ≈ $1162.79，2026-12-22 实测），小值按美元直用）；有主站 Cookie 时同时显示算力。关闭后额度读取不发请求并明确提示已关闭（只有明确关闭才算关，未保存/未知值按默认开启，开关每次使用时实时读取）。额度主窗口直接显示「$X · X 小时后到期（具体时间）」（到期并入 `balanceText`，拿不到写「到期时间未知」；到期取汇总 `nearest_expiry_at`），签到结果写明「公益余额 $X，X 小时后到期（具体时间），24 小时内到期 $Z」和「API key 剩余 X 小时后到期（具体时间）」（key 到期取令牌列表 `expired_time`，解析不到写未知）。
- **自动更新APIkey**：签到、额度读取、模型列表遇到 key 过期/401 时，用网页登录令牌自动续期已有令牌或新建令牌，并通过 Magpie 保存替换当前 key。关闭后不自动刷新 key。
- **自动续期余额**：签到流程末尾自动续期公益余额 24 小时，签到结果明确报告成功、失败或需人机验证，并显示接口返回的最近一批额度到期时间。关闭后签到不续期并在结果里说明。

## 过期前自动更新

插件拿到登录凭证后启动后台定时器，每 10 分钟检查一次余额与 API key 到期时间（防重复，插件卸载/重载时清理旧定时器）：任一剩余不足 1 小时就提前自动更新——API key 先试续期、失败自动新建并保存替换；余额调续期接口，被 Turnstile 人机验证拒绝时在日志明确提示手动点「公益余额续期 24 小时」。三个开关分别控制：关「自动更新APIkey」不提前换 key，关「自动更新余额」或「自动续期余额」不提前续余额。不再只靠每日签到触发，避免签到间隔内过期。

## 自动签到

Magpie 按北京时间每日调度，配置页也可手动触发。依次做：查用户信息（顺带完成「首次登录」任务）→ 读每日任务状态 → 每日签到 → 「AI 分站文本生成」任务未完成时发一条最短 Responses 调用补上（任务状态读不到时不盲发）→ 把全部算力兑换为 AI 分站代币（1 算力 = 10，幂等请求，结果不明下次确认、不重复扣）。发帖/回复类任务不自动做（社区刷量风险），签到结果里会提示还差几项。兑换的代币 24 小时过期，每日签到兑换即续期；令牌本身续期需人机验证，仍要手动。

签到流程末尾还会自动点 api 控制台的「公益余额续期 24 小时」：用网页登录令牌调真实续期接口 `POST /api/user/self/public-quota/renew`，把快到期的余额批次延长 24 小时。该接口控制台带 Turnstile 人机验证头，插件尝试无验证调用，被拒时在签到结果里明确提示手动点续期。没有网页登录令牌时跳过并在结果里提示；续期失败只写进结果消息，不影响签到兑换成败。

## 网络与重试

面板/主站请求超时 30 秒。连接失败（DNS、代理、连接重置、超时）时，幂等请求（GET 等）自动重试 2 次（间隔 1 秒、3 秒）；POST 不自动重放，避免令牌新建、兑换等动作重复执行。重试仍失败时，报错带底层原因码（如 `ECONNRESET`、`ETIMEDOUT`）和尝试次数，方便区分代理问题与站点问题。代理由 Magpie 宿主决定，插件不读代理环境变量。

### 推理请求的 HTTP 429

在 12ZX 供应商设置页的 Plugin options 中开启 **自动重试429**，可等待并重试推理接口返回的 HTTP 429，包括“当前线路类型的普通并发保留额度已用尽，请稍后重试”。该开关默认关闭，开启后默认最多重试 9999 次，包含首次请求共最多发送 10000 次。

次数和等待时间在“插件 → 已安装 → magpie-12zx → Options”中设置。也可在终端保存以下 JSON。

~~~sh
magpie plugin options magpie-12zx '{"自动重试429":true,"retry429":{"maxRetries":9999,"initialDelayMs":10000,"maxDelayMs":30000,"heartbeatMs":5000}}'
~~~

Magpie 原生开关已保存时，以供应商编辑页中的开关为准。“自动重试429”也接受英文键 autoRetry429。数值配置采用毫秒，maxRetries 为 0 时关闭重试。

等待时间默认依次为 10 秒、20 秒，之后每次 30 秒。上游通过 Retry-After 秒数、HTTP 日期或 retry-after-ms 要求更长等待时，遵守上游时间。等待中的流式请求会发送 SSE 注释保持连接，收到成功回复后转发上游 SSE 数据。取消请求或客户端断开后停止等待及上游请求。

此设置作用于插件 auth.loader.fetch 发送到 12ZX 的推理 POST。首次收到其他 HTTP 错误时直接返回。流已开始后遇到错误，以对应协议的 SSE 错误事件返回。推理连接失败按错误返回。面板、签到、兑换、令牌新建与余额续期使用各自的请求处理。

等待期间需要保持 Magpie 和客户端连接开启，插件宿主重启会结束正在等待的请求。

## 未实测项

- 每日任务状态接口路径为推断（`src/12zx.mjs` 的 `ZX.taskPaths`，仅 404 时换候选）；读不到只跳过 AI 生成任务，不影响签到兑换。
- api 面板令牌列表接口已实测（2026-12-22）：`GET /api/token?p=0`，返回的 `key` 为裸密钥（插件自动补 `sk-` 前缀），只选启用且未过期的令牌；Bearer 被拒时经 `/api/user/self` 带 `New-Api-User` 头重试。无可用令牌时自动新建（`POST /api/token`，推断未实测，不传过期时间让服务端固定 24 小时），新建失败报错附服务端 message；登录错误区分令牌无效与面板无可用令牌，不影响已存凭证。
- 续期接口已扒前端 bundle 实测（2026-12-22）：余额续期 `POST /api/user/self/public-quota/renew`、令牌续期 `POST /api/token/{tokenId}/renew`、余额汇总 `GET /api/user/self/public-quota/summary`。续期需 Turnstile 人机验证头，插件无验证尝试，被拒需去 api.12zx.net 手动点续期；汇总字段名未知，宽容解析失败回退 `/api/user/self`。续期失败只提示，不影响签到兑换。
- 额度换算 `500000 quota = $1` 为 new-api 惯例常量（`QUOTA_PER_USD`），12ZX 上未实测；若显示与面板不一致，以面板为准。

## 测试

```sh
npm test   # node --test，mock fetch
```

MIT License。非官方插件，与 12ZX 无关；公益站可能记录会话，敏感代码不要发送。
