# TokenBank · Magpie / OpenCode

TokenBank 的 Magpie/OpenCode 供应商插件：支持邀请浏览器登录、邮箱密码登录与 API Key，自动续登，实时模型与协议，余额/托管收益/MT 行情与持仓、每日签到。Provider ID：`tokenbank`。

## 功能

- 浏览器登录默认打开邀请页 `https://bank.skillpie.cn/i/pd9d`；`invite` 默认 `true`，关闭则打开普通门户。
- 使用独立 Chromium 配置目录；注册/登录后验证账户身份、读取该账户已有 API Key。支持 Chrome、Edge、Brave。不会读取日常浏览器的其他账户。
- 邮箱密码登录支持自动续登：只有明确选择“保存并自动续登”才在宿主凭据中保存密码，默认不保存。续登重新调用服务器 login，验证同一 `user.id` 后才写回。
- 也可粘贴 `sk-gl-...` 或 `sk-...` API Key。可选填写 `tb_portal_session` 的**纯值**，用于余额和签到；插件逐把取回本人 key 验证其与粘贴的 key 一致，不匹配不保存。
- 实时列出 `/v1/models`；门户可用时补充显示名称、上下文、输出上限、推理档位及逐组协议。不按模型名猜协议或能力。
- 用量窗口：账户余额、今日用量、托管累计收益/收益率、MT 价格、较四小时前变化、MT 持仓。今日用量读取余额流水：今天最后一笔余额减去今天之前（昨天最后一笔）的余额。行情与投资窗口为 `aside`，不影响调用额度判断。
- 每日签到（上游开放时）：先查状态，已签到不重复领取；按官方客户端发送无请求体 POST，并优先采用领取接口确认的结果，避免成功后查询失败被误报。奖励仅以真实余额差读取，不硬编码 `$0.10`。接口返回 404/405/410 或明确停用时显示活动未开放，不反复报失败；会话过期则提示重新登录。

## 安装与使用

本项目通过 GitHub 发布，**npm 尚未发布**，不能通过 npm 搜索安装。可从 `https://github.com/yuexian7/magpie-tokenbank-auth` 获取源码并将本目录作为本地插件添加；GitHub 发布后也可使用该仓库地址安装。然后在供应商页面选择 TokenBank 的浏览器、邮箱密码或 API Key 登录。

本包 `main` 是函数导出入口，供 Magpie / OpenCode 1.x 使用；`exports["."]` 是沿用邻居插件的 OpenCode 2.x 适配入口。2.x 不提供 Magpie 的用量、签到、选项等扩展。

需要 Node.js 22 或更新版本。无运行时 npm 依赖。

```sh
npm run check
npm test
```

## 接口与计算（已核验上游源码）

默认门户 **https://bank.skillpie.cn**；网关 **https://bank.skillpie.cn/v1**。此前候选 `api.skillpie.cn/v1` 不是上游确认的默认地址，插件不使用它。

| 请求 | 认证与用途 |
| --- | --- |
| `GET /v1/models` | `Authorization: Bearer <key>`，可调用模型列表 |
| `POST /api/portal/login` | 邮箱密码，Set-Cookie 会话与 `session_expires_ms` 时长 |
| `GET /api/portal/me` | `Cookie: tb_portal_session=<value>`，`user` 与 `account` |
| `GET /api/portal/models` | 门户会话，`groups[].protocol` 与模型能力目录 |
| `GET /api/portal/access-keys` | 门户会话，`keys` 列表 |
| `GET /api/portal/access-keys/{id}/key` | 门户会话，仅本人密钥明文 |
| `GET /api/portal/checkin/status` | `enabled`、`checked_today`、`streak` |
| `POST /api/portal/checkin` | 领取签到；不是 `/checkin/claim` |
| `GET /api/portal/wordcoin/market?history_buckets=245` | `quote_micros`、`wc_per_mt`、`history` |
| `GET /api/portal/wordcoin/account` | `balance_nano_wc`，MT 持仓 |
| `GET /api/portal/ledger?page=1&page_size=100` | `entries[].balance_after_nano_usd`、`created_at_ms`，计算今日用量 |

门户信封 `{code,message,data}` 的 `code=0` 表示成功；API key 和门户会话是两种独立凭据，绝不把 cookie 当 Bearer key。

- 美元余额：`account.balance_nano_usd / 1e9`；托管收益：`account.total_earned_nano_usd / 1e9`。
- 托管收益率：`(deposit_rate_micros / 1e6 - 1) * 100%`。这是按上游消耗返还，不是定期存款利息。
- MT/$：`quote_micros / wc_per_mt / 1e6`；例如 `621829110 / 40 / 1e6 = 15.5457`，窗口显示 `15.55 MT/$`。
- MT 持仓：`balance_nano_wc / wc_per_mt / 1e9`。未提供换算单位时使用上游默认 `40 WC/MT`。
- 四小时变化：当前 `quote_micros / 基线quote_micros - 1`。基线取当前市场桶前四小时、最多允许相差一个采样间隔的最近真实报价；沿用上一报价的桶仍是真实有效的当时价格。不足四小时显示未知，不用更短历史替代、不反转 nanoUSD 价格方向。
- 今日用量：`今日最后一笔 balance_after_nano_usd / 1e9 - 今日零点前最后一笔 balance_after_nano_usd / 1e9`。没有今日流水时为 `$0`，缺少历史基线时显示未知。
- 模型 `cost` / `rate` / `free` 只接受接口明确提供的数据。当前实测目录未提供价格或倍率，上游没有已确认的价格接口；插件不硬编码 0.4x，也不把未知/倍率 0 当免费。未公开的倍率不显示标签。

## 会话、并发和限制

浏览器/邮箱登录保存 OAuth `access` 为网关 access key（保留 OAuth 类型以启用续期）；手工 API Key 登录保存 `key`，`metadata.portalSession` 为纯 cookie 值，另存可验证 `userId` 与独立 `profileId`。每个插件实例捕获自己的注入 fetch；每次用量从当前账号读取，不存在跨账号的全局 fetch 或 cookie 缓存。

浏览器续期调用 `browser.renewSession`，必须原 profile 且验证 `user.id` 相同，再验证门户账户；只有取得比已保存时间更晚、真实有效的到期时间才写回。读取 cookie 本身不代表服务端延长会话；没有新到期时间返回 `undefined`，不制造生命周期。API key 手工登录没有专用 browser profile，因此不会尝试此续期。邮箱密码登录在用户明确允许保存密码时会重新调用 `/api/portal/login`：仅采用 Set-Cookie 中的 `tb_portal_session`，把服务端 `session_expires_ms` 时长加到当前时间；验证码/错账号都不写回。浏览器登录没有服务端 refresh 端点，过期后仍可能需要用户重新登录。

门户 `/me.account` 未返回余额过期时间；显示“未提供到期时间”，不假定永不过期或填入虚构 `until`。没有门户会话时，API Key 仍可对话，但不能查询余额、读取持仓或签到。行情接口暂不可用时显示未知，不污染账户余额。

没有账户已有 key 时请先在门户创建。本版不自动创建/删除密钥，不调用买卖、充值或托管操作；本版未实现配对码方式。邮箱密码方式默认不保存密码；明确启用保存时密码会留在宿主凭据文件中，仅用于同账号续登。验证码需用户在门户完成，不破解或绕过。

门户请求 20 秒超时；网关 fetch 120 秒响应超时并保留调用者取消信号。请求拒绝重定向及非门户源；网关不发送门户 cookie。错误不输出原始响应、key、cookie、密码或请求对象。

浏览器模块具有独立测试；完整网络登录、真实签到与 OpenCode 2.x 宿主集成需用户凭据和对应宿主验证。不要把离线测试当作线上账号验证。

## 开发

### 0.2.1 修复说明

- 修复签到成功后额外状态查询失败导致的误报；补齐停用接口、仅 API Key、会话过期、错账号等回归测试。
- 当前线上门户前端未提供签到按钮及签到 API 调用，官方插件源码仍保留旧签到接口，因此保留兼容而不假定活动持续开放。未取得账号凭据实测，不能断言登录自动赠送 $0.10；是否有奖励请核对门户余额流水。
- GitHub Topics 与同系列供应商插件补齐 `magpie`、`magpie-plugin`、`opencode`、`opencode-plugin` 等标签。

`buildPlugin(input, options)` 支持 `input.fetch` / `options.fetch` 与 `options.browserModule` 注入；API 导出 `callJSON`、`portal`、`getMe`、`buildUsage`、`marketStats`、`toModel` 等可独立测试函数。

核验依据：
- https://github.com/skillpie/dsh-plugins/blob/main/dsh-tokenbank/lib/tb.js
- https://github.com/skillpie/dsh-plugins/blob/main/dsh-tokenbank/lib/index.js
- https://github.com/skillpie/dsh-plugins/blob/main/dsh-tokenbank/lib/client.js
- 本地 Magpie 插件文档与邻居 Kapibala / Kira 插件。

许可证：MIT。OpenCode 2.x 适配器来自同一工作区的 MIT 许可 Kira 插件。
