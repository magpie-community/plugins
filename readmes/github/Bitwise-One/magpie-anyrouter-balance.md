# AnyRouter 模型、用量与签到插件

适用于 [magpie](https://usemagpie.ai/docs/zh/plugins) 的 AnyRouter 供应商插件。可在同一条账号中导入多个已有模型 API Key，合并发现实际可用的文本模型并在 magpie 中按模型路由调用；可选导入 PAT 查询账号余额、北京时间今日消耗和签到。

模型请求使用 API Key；账号监控使用 `nap_` 安全访问令牌（PAT），两者不互相替代。支持 OpenAI Chat Completions、Responses、Anthropic Messages 和 Gemini 原生协议及流式回复。模型清单来自 `GET /v1/models`，不内置虚构模型。同一模型由多个 Key 提供时，使用导入列表中靠前的 Key，单次请求不会跨 Key 自动重试。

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

## 导入模型 Key

推荐按账号导入，不必手工复制 `sk-` Key：

1. 在 magpie 的「AnyRouter 模型与用量」中选择「从账号读取模型 Key（推荐）」。CLI 可执行 `magpie plugin login anyrouter-balance` 后选择第一个方式。
2. 粘贴 `nap_` 安全访问令牌（PAT）。插件只读验证 PAT，再列出该账号已有的模型 Key；不会创建、轮换或删除 Key，也不发送付费模型请求。
3. Key 名称或 ID 留空时，自动读取并导入该账号全部可用 Key。也可填写一个或多个名称/ID，使用逗号分隔，只导入指定 Key。名称留空时使用官网账号名。
4. PAT 需要 `profile:read`（验证身份）、`api_key:read`（列出 Key）、`api_key:reveal`（读取 Key）。缺少时插件会列出缺少的权限。
5. 更新文件夹插件后关闭再开启，刷新模型列表；在 magpie 模型选择器中选择 `anyrouter-balance/<实际模型 ID>`。账号和供应商代理继续由 magpie 管理。

其他导入方式：

- 「导入模型 API Key（可选 PAT 监控）」：手动粘贴已有的 `sk-` Key，适合由他人创建、或不愿授予 `api_key:reveal` 的 PAT。输入框每行一个 Key，可同时导入多个。
- 「导入安全访问令牌（仅监控与签到）」：只查余额、今日消耗和签到，不启用模型调用。

已过期、额度耗尽或已禁用的 Key 不会被 PAT 自动读取。导入后刷新模型列表时，插件会逐个读取每个 Key 的 `GET /v1/models`，合并模型清单，并保存每个模型对应的 Key。多个 Key 都提供同一模型时，由导入顺序靠前的 Key 处理该模型。

已登录账号需要更新或追加 Key 时，使用 CLI 的 `--account` 指定原账号并重新执行 PAT 读取。`--account` 可填写账号列表显示的名称或账号 key；留空 `keyName` 会按当前官网状态重新读取全部可用 Key。PAT 账号按用户 ID 识别为原账号，即使旧 Key 已被删除、替换或全部更换，也会原地更新凭据，不会新增重复账号。

```powershell
magpie plugin login anyrouter-balance "从账号读取模型 Key（推荐）" --account "账号列表中的名称"
```

如果不确定账号名称或 key，可先查看：

```powershell
magpie plugin list --json
```

在 `providers` 中查找 `"id": "anyrouter-balance"`，其 `accounts` 数组列出可传给 `--account` 的账号 `key` 和 `accountId`。界面没有「重新登录」按钮时也可使用上述命令，不需要先登出。

## PAT 监控账号

仅需要余额与签到时，继续使用「导入安全访问令牌（仅监控与签到）」；现有 0.4.0 PAT 账号无需迁移，保持只监控用途，不会被当作可调用模型的账号。

PAT 的最小权限：余额/累计消耗 `profile:read`；今日消耗 `usage:read`；签到状态 `wallet:read`，执行签到 `wallet:write`。按账号读取模型 Key 时另需 `api_key:read` 与 `api_key:reveal`；插件只读取账号已有的 Key，不创建、不轮换、不删除。

同一条记录可保存模型 API Key 与 PAT，但它们可能对应不同账号。PAT 监控字段明确标为「PAT 账号」，不推断其余额就是模型 Key 所属账号余额。PAT 校验或监控失败会明确提示，但不阻止已验证模型 Key 的导入与调用。旧版浏览器 Cookie 登录仍需重新导入凭据。

## 模型与协议

- 依据服务端 `supported_endpoint_types` 选择 Anthropic、Responses、Gemini 或 Chat 适配器；没有协议元数据时使用标准 Chat。仅声明图片、向量等非文本接口的模型不冒充聊天模型。
- 响应正文直接交给 magpie 流式传输，不缓冲整段回答，不自行重试付费 POST，不跟随重定向。原生模型不可用、额度不足、限流等错误交由 magpie 处理。
- 只向凭据绑定站点的模型路由发送 API Key；去掉调用方 Cookie、旧认证头及 URL 中的认证参数。PAT 和风控 Cookie 不进入模型请求。
- 默认保守处理 Responses 的命名空间空描述、完整工具定义的 `defer_loading` 和已完整配对的历史工具检索；保留普通消息、自定义工具、加密推理和压缩检查点。不完整/歧义历史不强行改写，可用 `responsesCompat: false` 关闭处理。
- 模型上下文、输出上限、价格及推理/多模态能力只采用服务端或用户显式配置。未提供的限制为未知；可通过 `models` 选项补充已核实的描述。文本和函数工具采用 magpie 通用转发默认值，显式 `tool_call: false` 会禁用工具；不猜测模型大小或编造价格。

## 显示及状态

- API Key 额度使用 `GET /api/usage/token/`：多 Key 账号逐个显示各 Key 累计消耗、余额及是否无限额。单个 Key 查询失败时保留其他 Key 的结果，并明确标记失败项；有限额 Key 的余额合计只累加成功读取的有限额 Key，不把无限额虚构为零。接口失败不伪造零余额。
- Key 无限额不表示所属账号余额无限；接口未返回账号余额时不输出假钱包。如果同时返回 Key 额度和所属账号余额，以两者较小值作为可调用余额，其他金额作为辅助信息，不相加。
- PAT 的账号余额与今日消耗单独显示；PAT 401/权限不足不误标模型 Key 失效。PAT-only 账号保留原来的美元余额窗口与宿主余额趋势。
- 新增查询时间、已发现模型数量、低余额提醒。低余额阈值默认 $5，可配置；只提醒，不擅自停止模型调用或自动充值。
- 支持卡片「官网控制台」「检查模型」「连接诊断」「手动签到」操作，按账号能力显示，最多四个。检查与诊断只调用只读接口，不发送付费模型请求；旧 magpie 不支持卡片操作时不显示按钮。

## 今日消耗

PAT 账号监控保持独立美元余额、今日消耗和累计消耗，不混用。API Key-only 账号没有全账号今日消耗权限时不伪造该值，也不把最近若干条 Key 日志冒充完整今日统计。钱包趋势、多账号聚合、卡片样式由 magpie 控制，插件不覆盖宿主 CSS 或伪造历史曲线。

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

供应商 ID 仍为 `anyrouter-balance`；现有 PAT 账号和代理配置保留。需要调用模型时选择模型 API Key 导入方式。


## 配置

非秘密插件选项：

```json
{
  "baseURL": "https://anyrouter.top",
  "userAgent": "站点查询的 User-Agent（可省略）",
  "lowBalanceUSD": 5,
  "responsesCompat": true,
  "models": {}
}
```

`baseURL` 默认为原站。远程地址必须使用 HTTPS；仅回环地址允许 HTTP 用于本地测试。改变服务地址后必须重新导入安全访问令牌，已有凭据不会自动发送到新地址。不要填写未经验证的第三方博客代理。

不要将访问令牌放入普通插件选项。magpie 的 API 代理用于本插件请求；回环地址按 magpie 规则直连。

## 凭据与安全

版本化凭据保存在 magpie `plugin-auth.json` 的 `key` 字段：可包含一个或多个模型 `apiKey`/`apiKeys`、模型到 Key 的 `modelRoutes`、账号 `accessToken` 和站点风控 `wafCookies`。账号元数据只保存站点、用户 ID、Key 摘要和显示名，不复制密钥明文。模型请求与站点监控始终选择各自的凭据。多 Key 凭据中的 Key 明文保存在本机认证文件中，必须保护该文件。

服务器更新风控 Cookie 后，插件通过账号作用域的 `client.auth.set` 保存完整凭据对象，保留其他已有字段。Unix 下 magpie 文档规定认证文件权限为 `600`；Windows 还需依赖本机文件 ACL。这不代表凭据经过加密。

插件不打印访问令牌、挑战 HTML 或可能包含凭据的原始异常。但插件宿主有本机权限，其他已安装插件也需可信。不要分享认证文件或完整 cURL 命令。

## 验证

```powershell
bun test
```

行为测试使用合成密钥和本地服务验证多 Key 导入与模型路由、同名模型优先级、逐 Key 用量汇总、模型发现、四种协议转发、流式传输、请求取消、错域阻断、凭据隔离、Responses 工具历史处理、可选 PAT 降级和卡片操作。原余额/今日消耗/签到回归继续保留。未读取真实账号凭据，未向 AnyRouter 发送真实模型或签到 POST。

已在独立认证目录、合成 Key 和本地上游夹具下验证 magpie 0.1.5899 官方插件宿主：供应商加载、模型清单、Key 额度、Chat/Responses/Messages/Gemini 四条模型请求均成功。没有更改用户现有认证目录；真实 AnyRouter 模型调用及应用窗口尚未使用真实账号验证。

## 实现依据

- [magpie 插件、认证、代理与用量协议](https://usemagpie.ai/docs/zh/plugins)
- [官方插件宿主](https://github.com/yetone/magpie/blob/main/internal/plugin/host.js)
- [New API 安全访问令牌与 scope 认证](https://github.com/QuantumNous/new-api/blob/main/docs/authentication.md)
- [new-api 日志统计接口与消费类型](https://github.com/QuantumNous/new-api-docs/blob/main/docs/api/fei-log.md)
- [new-api 日志分页、统计类型与 SumUsedQuota 实现](https://github.com/QuantumNous/new-api/blob/main/model/log.go)
- [公开的 AnyRouter JavaScript 挑战算法](https://github.com/paceaitian/anyrouter-balance/blob/master/app.py)

0.7.0：同一账号可同时保存和导入多个模型 API Key；PAT 留空时读取全部可用 Key，也可用逗号指定多个名称/ID；合并所有 Key 的模型清单并按模型选择对应 Key，同名模型由靠前 Key 提供；逐 Key 汇总额度，部分失败不覆盖其他结果。0.6.1：保存 Cookie 轮换结果时合并模型 Key 与 PAT，阻止旧快照删除已有模型 Key；缺少 Key 或没有可调用文本模型时显示明确原因，不再静默返回空模型表。0.6.0：新增「从账号读取模型 Key（推荐）」：用 PAT 列出并读取该账号已有 Key，唯一可用时自动选用，多个时要求指定名称或 ID；过期、耗尽、禁用 Key 不自动选用。0.5.0：新增模型 API Key 导入、真实模型发现、magpie 原生模型调用及流式转发；保留 PAT-only 监控账号。新增 Key 额度/到期、独立 PAT 监控、低余额提示、查询时间、卡片诊断和 Responses 工具兼容。0.4.0：迁移到 PAT 认证及新版签到接口。
