# AnyRouter 余额、今日消耗与签到插件

适用于 [magpie](https://usemagpie.ai/docs/zh/plugins) 的余额、北京时间今日消耗与可选每日签到供应商。首次在 Any Router 创建安全访问令牌并导入；插件会验证并保存令牌，无需重复填写。

余额查询读取 `GET /api/user/self`；今日消耗优先读取 `GET /api/log/self/stat?type=2`，该路径被 WAF 拦时自动回退到 `GET /api/log/self` 的消费日志分页汇总；签到先检查 `GET /api/user/checkin` 状态，再按需调用 `POST /api/user/checkin`。不注册模型、不需要模型 API Key，不能作为聊天模型供应商。登录验证、余额查询和今日消耗统计都不会触发签到。

## 安装

先在插件目录安装依赖：

```powershell
cd D:\github\magpie-anyrouter-balance
bun install --ignore-scripts
```

然后在 magpie 的「插件 → 添加插件」中填写文件夹路径：

```text
D:\github\magpie-anyrouter-balance
```

如果将插件复制到其他机器，先在插件目录执行：

```powershell
bun install --ignore-scripts
```

也可使用 magpie CLI：

```powershell
magpie plugin add "D:\github\magpie-anyrouter-balance"
magpie plugin login anyrouter-balance
magpie quota
```

应用内修改插件源码后，关闭再开启该插件以重载。CLI 每次启动都会读取当前文件夹代码。

## 首次登录

1. 在 Any Router 网站登录，进入安全设置创建个人访问令牌（Personal Access Token / 安全访问令牌）。
2. 只查询余额和用量时，选择最小权限 `profile:read`、`usage:read`。启用签到还需要 `wallet:read`（读取签到状态）和 `wallet:write`（执行签到）。令牌只在创建时显示一次，建议设定过期时间。
3. 先在 magpie 中设置全局代理或该供应商的代理；插件不写死端口，也不自行覆盖账号代理。
4. 在「AnyRouter 余额与签到」选择「导入安全访问令牌（只读验证）」，粘贴完整 `nap_` 令牌。令牌输入为密码型，不会回显；验证只读查询余额，不会签到。

旧版插件保存的浏览器 Cookie 不再兼容。升级后为每个账号重新创建并导入安全访问令牌；已有账号和代理配置保留，无需删除账号。不要提供 `sk-` 模型 API Key、浏览器 Refresh Cookie 或短期登录 JWT。

## 显示及状态

- 余额/累计消耗需 `profile:read`；今日消耗与日志回退需 `usage:read`。令牌缺少所需 scope 时显示权限错误，不标记为过期。
- 每账号保存一份版本化凭据：Bearer 安全访问令牌及可选风控 Cookie 状态。401 `ACCESS_TOKEN_EXPIRED` 表示令牌过期或撤销；403 `ACCESS_TOKEN_SCOPE_DENIED` 单独提示缺少权限。
- 风控 CookieJar 与 PAT 分开保存，接收服务器下发的站点 Cookie 并处理已知 `arg1` 挑战；PAT 本身不会绕过站点 WAF。

## 今日消耗

卡片顶部只显示独立美元余额，今日消耗显示在单独一行（附日期、北京时间及日志汇总来源），「累计消耗」仍是账号历史总用量，两者互不混用。余额另外通过数值钱包窗口返回，支持新版 magpie 的余额历史趋势和多账号「全部 N 个账号」总余额汇总；汇总由宿主完成，至少两个账号成功读取余额时显示。读取失败的账号不按零余额计入。卡片样式、折叠及趋势图由 magpie 控制，插件不能覆盖宿主 CSS，也不伪造历史曲线。余额没有已知额度上限，因此不会显示图二中的额度百分比和进度条。

- 统计口径：以北京时间 00:00:00 到当前秒为窗口，`type=2` 仅计消费日志。优先用统计接口的 `sum(quota)`；不使用余额差值、首次读取基线或累计消耗差值推算，因此签到赠送、充值、其他账号不会污染今日消耗。
- 自动绕路：`/api/log/self/stat` 可能被独立 WAF 规则拦截并返回 HTML。插件在统计接口不可用时改用 `/api/log/self` 分页消费日志求和：100 条/页、最多 20 页，仅累加今日范围内、类型有效的 `quota`。汇总成功时标记「消费日志汇总」，余额与签到不受影响。超过 2000 条或分页不完整时明确显示不可用，不返回部分汇总值。
- 边界与日期：服务端时间过滤包含起止秒。日期在用户信息请求返回后重新计算，慢请求跨过北京时间午夜时切到新的一天；年界、闰日已覆盖测试。
- 可靠性：统计与日志两条路径都失败时，保留余额并明确显示「今日消耗 不可用：…（仅影响今日消耗；余额与签到不受影响，可稍后重试）」，绝不把未知消耗显示成 `$0.00`；真正的 `401` 才标记登录失效。零消耗必须是明确的空日志页或 `quota: 0`。


## 每日签到

1. 在该供应商的设置中打开签到开关。按每个北京日调度；插件本身不创建定时器，不在登录或查余额时偷偷签到。
2. 执行签到先调用 `GET /api/user/checkin`：站点关闭签到时直接提示，不会 POST；已签到则返回 `done`。只有服务端明确报告今日未签到后，才调用一次 `POST /api/user/checkin`。
3. 签到接口使用 `wallet:read` 和 `wallet:write` scope。服务端若启用 Turnstile，签到 POST 仍要求有效的人机验证结果；PAT 不绕过验证码，插件报告 `captcha`，请在官网完成验证。

| 结果 | 含义 |
| --- | --- |
| `claimed` | 服务端确认签到成功；仅从 `data.quota_awarded` 读取奖励，不从余额差值推算。 |
| `done` | 服务端报告今日已签到；不重复计算奖励。 |
| `captcha` | Turnstile 验证或风控拦截；请在原站浏览器完成验证。 |
| `failed` | 签到未启用、令牌无效、服务端拒绝、网络失败或响应格式不正确。 |

签到 POST 绝不自动重试，也不跟随重定向。服务端确认成功时，即使本地凭据保存失败也保留成功结果，并附带警告，避免误把已确认操作标记为失败。

供应商 ID 仍为 `anyrouter-balance`，已有账号和代理配置继续使用；每个账号需要重新导入安全访问令牌。


## 配置

非秘密插件选项：

```json
{
  "baseURL": "https://anyrouter.top",
  "userAgent": "浏览器的实际 User-Agent（可省略）"
}
```

`baseURL` 默认为原站。远程地址必须使用 HTTPS；仅回环地址允许 HTTP 用于本地测试。改变服务地址后必须重新导入安全访问令牌，已有凭据不会自动发送到新地址。不要填写未经验证的第三方博客代理。

不要将访问令牌放入普通插件选项。magpie 的 API 代理用于本插件请求；回环地址按 magpie 规则直连。

## 凭据与安全

安全访问令牌连同版本化凭据作为不透明 API 类型凭据保存在 magpie `plugin-auth.json` 的 `key` 字段。账号元数据只保存服务地址及用户 ID，不保存令牌明文。风控 Cookie 状态与 Bearer 令牌分开保存。

服务器更新风控 Cookie 后，插件通过账号作用域的 `client.auth.set` 保存完整凭据对象，保留其他已有字段。Unix 下 magpie 文档规定认证文件权限为 `600`；Windows 还需依赖本机文件 ACL。这不代表凭据经过加密。

插件不打印访问令牌、挑战 HTML 或可能包含凭据的原始异常。但插件宿主有本机权限，其他已安装插件也需可信。不要分享认证文件或完整 cURL 命令。

## 验证

```powershell
bun test
```

当前行为测试以虚拟 `nap_` 令牌和模拟服务验证认证头、令牌失效/权限不足、余额与今日消耗、WAF 风控 Cookie 轮换、签到状态预检、结构化奖励以及无重试。未使用真实账号查询，也未向真实 Any Router 发送签到 POST。

## 实现依据

- [magpie 插件、认证、代理与用量协议](https://usemagpie.ai/docs/zh/plugins)
- [官方插件宿主](https://github.com/yetone/magpie/blob/main/internal/plugin/host.js)
- [New API 安全访问令牌与 scope 认证](https://github.com/QuantumNous/new-api/blob/main/docs/authentication.md)
- [new-api 日志统计接口与消费类型](https://github.com/QuantumNous/new-api-docs/blob/main/docs/api/fei-log.md)
- [new-api 日志分页、统计类型与 SumUsedQuota 实现](https://github.com/QuantumNous/new-api/blob/main/model/log.go)
- [公开的 AnyRouter JavaScript 挑战算法](https://github.com/paceaitian/anyrouter-balance/blob/master/app.py)

0.4.0：迁移到 New API 安全访问令牌 Bearer 认证及 profile/usage/wallet scope；旧版 Cookie 凭据需重新导入令牌。签到改用 `/api/user/checkin` 状态预检和 `quota_awarded` 结构化奖励字段。保留原供应商 ID、余额和北京时间今日消耗统计。
