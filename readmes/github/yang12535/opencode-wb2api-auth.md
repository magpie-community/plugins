# wb2api 自建网关 · Magpie 插件

[在 Magpie 打开](https://usemagpie.ai/p/github/yang12535/opencode-wb2api-auth) · [使用说明](#快速开始) · [MIT](LICENSE)

Connect a self-hosted wb2api gateway to Magpie. Discover chat models, track CN and Global credits separately, and optionally prioritize expiring grants.

把你已部署的 [workbuddy2api-panel](https://github.com/misakano7545/workbuddy2api-panel) 接入 [Magpie](https://usemagpie.ai/)。一个 Magpie 账号对应一个网关。插件从网关获取聊天模型、分区余额和最近到期的积分。WorkBuddy 登录、令牌刷新和账号调度继续由网关处理。

如果你想直接登录 WorkBuddy，可以使用社区插件 `@magpie-community/opencode-workbuddy-auth`。本插件需要一个可访问的 wb2api 实例和它的 API key。

## 快速开始

在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中搜索 `wb2api`，安装后在供应商列表选择「wb2api 自建网关」。也可以在终端执行以下命令。

```bash
magpie plugin add github:yang12535/opencode-wb2api-auth
magpie plugin login wb2api
```

1. 填写网关根地址或以 `/v1` 结尾的地址。本机默认 `http://127.0.0.1:7863/v1`，远程可用 `https://gateway.example.com/v1`。请填写实际端口。
2. 填写网关对外服务的 API key。若部署时设置了 `WB2A_API_KEY`，请使用该配置实际生效的值。
3. 用 `magpie models` 查找 `wb2api/` 开头的模型，执行 `magpie quota wb2api --json` 查看积分。这两步无需发起模型生成请求。

**登录报重定向错误时**，请检查端口、HTTP 或 HTTPS 以及反向代理的目标路径。插件读取模型和用量时拒绝跟随跳转。请直接填写最终地址，确保站点根目录下的 `/healthz`、`/v1/models` 和 `/status` 都由 wb2api 提供。

已登录的用户更新插件后，可直接执行 `magpie provider refresh wb2api`。如果同时装了本地开发版，请只启用一个版本。

## 分区用量与并发

### WB 积分

在 Magpie 侧栏打开「WB 积分」。这个页面和内置用量页并存。页面服务随插件宿主启动，只监听本机 `127.0.0.1:17864`，同机程序可以访问。通过 Magpie Web 打开时由登录后的页面转发。只读查询不调用模型。

- **请求明细** 每 15 秒读取本机 Magpie 日志的新增记录，取当前日志末尾 32 MiB 内至多 5,000 条 wb2api 请求。积分取自请求记录的 `credits`，区域取自实际模型前缀。免费显示 0，缺失显示 —，不估算。顶部按区域汇总，底部合计随筛选变化。每条请求只提取时间、模型、状态、输入输出量、耗时与积分。多个网关的请求按区域合并。
- **限流映射** 读取 `/panel/api/model_limits`，展示用量、单号及池配额、滚动窗口、账号可用数、降级和兜底。受限模型的状态也显示在 MG 标签和用量卡中。推算额度和最早滚出时间只作参考。限流、账号分配、跨模型降级由 wb2api 执行，插件不回写策略。
- **模型与档位** 读取 `/panel/api/models`，保留同名变体、能力标签、倍率、活动、固定档和可关思考。网关拒绝面板接口时仍可使用基础聊天目录。只提供折扣文案时保留原倍率，明确免费时才标记为免费。

页面开启期间约每分钟更新网关数据，点「刷新」立即重读。MG 提供给客户端的模型目录随宿主重新列举时更新，可用 `magpie provider refresh wb2api` 立即更新。已选择的模型和手动路由上限仍由 MG 管理。

### 并发

每个网关按 `/status` 的账号状态汇总各域 `in_flight_max`。禁用、暂停、冷却、保底受限和达到每日积分上限的账号不计入。已占用的槽位不会重复从上限中扣掉。不同单号上限按实际值相加。网关未提供有效上限时该域交由网关调度。

MG 的 `maxConcurrency` 只接受一个供应商级数值，列举模型时报告网关总上限。多个网关取各网关总上限的最大值。插件在每个宿主进程内独立按网关和区域排队，同一区域的模型共享容量，流结束或取消时释放。活跃请求触发约每分钟一次的后台更新。其他客户端和其他宿主进程仍由 wb2api 统一约束。

## 模型

模型名保持 `cn:` / `global:` 前缀。插件读取上下文和输出限制、视觉与工具能力、推理档位及 `credits` 倍率，过滤生图和视频模型。生图、视频等能力仍可接 wb2api 自己的 `/mcp`，本版本不把它们注册成聊天模型。

Magpie 默认向客户端展示前 24 个模型。可以在供应商页面调整勾选，或用 `magpie provider models wb2api +<model>` 加入目录中的模型。

## 积分到期和自动路由

用量卡从 `GET /status` 读取总余额和 CN、Global 各自最近到期的积分。全池合计在卡片底部，分区额度有效时各自显示进度条和走势。历史曲线沿用 Magpie 已保存的分区读数，旧版没有上报比例的时段可能仍显示 100%。缺少有效总额度时只显示余额。

路由页的临期明细按区域显示最近一批的分值、北京时间和其余积分。标题取自该次路由决策，明细随用量刷新，两次采样之间有扣费时数字可能不同。Magpie 自带的到期提示按设备时区显示。执行 `magpie quota wb2api --json` 可查看 `runsOutAt` 和 `runsOut`，时间带 Z 表示 UTC。积分到期不会重置整个余额。

- 默认按 `cn:` 和 `global:` 分开计算。Smart 在其他排序条件相同时可参考到期时间。直接选择固定模型的请求仍发给该模型。
- `pace` 按当前读数比较到期速度。例如某区总额度 1,225 分、余额 1,178 分、9 小时后到期 3 分，插件上报已用 47 分、到期 3 分、其余 1,175 分。到期权重约为每小时 0.0272%。总额度缺失或低于余额时，以余额作分母。额度刷新有延迟，无法保证严格只扣 3 分。
- `pace-drain` 选中后会持续使用该候选，直到额度用尽、请求失败等条件触发重选。临期批次扣完不会强制换模型。插件不会更改分组策略。
- 零倍率模型按完整模型 ID 匹配 `/panel/api/model_limits` 的 Token 池，单独显示剩余量和上限。M 表示百万，推算上限会注明。缺少有效读数、达到估算上限、受限或降级时，回退显示本区目录中的免费模型数。该数量只说明目录里有多少个免积分模型。零倍率模型不参与积分到期排序，插件不会把推算的 Token 上限当作停用条件。用量刷新时最多每分钟重新读取一次模型目录。
- 若确认临期积分都是赠送的，可在供应商的插件选项中开启 **24 小时内到期的赠分优先**。该选项影响本机所有 wb2api 实例。用量刷新时，只有未来 24 小时内到期且可调度的那一区会得到 `free` 标记。使用“免费额度按到期时间优先”（`expiring`）分组才有明确的赠分优先顺序。
- wb2api 没有在到期批次里标明赠送或购买。混合付费积分时建议保持关闭。标记作用于整个区域，到期批次用完与下一次刷新之间可能继续消耗其他积分。Magpie 根据已有请求选路，不会自动发请求消耗积分。
- 分组需包含两区候选，且允许请求在两区间切换。下面以 Hy4 为例，先确认两个模型都已添加，分组名尚未使用。第三条命令创建新组，只在客户端选中 `group/wb-hy4-expiry` 时生效。

```bash
magpie plugin options wb2api '{"expiring-free":true}'
magpie quota refresh wb2api --json
magpie group add wb-hy4-expiry models=wb2api/cn:hy4std,wb2api/global:hy4std routing=expiring stays=off
```

关闭赠分标记可执行 `magpie plugin options wb2api '{"expiring-free":false}'`，再刷新用量。分组仍然保留。Magpie 负责选模型和区域，wb2api 负责选账号。后端的 `pool.prefer_expiring` 可以给临期账号加权。插件不会改动服务器配置。

### 到期数据的口径

优先使用 `accounts[].credits_expiry_buckets`。wb2api 按账号、北京时间自然日汇总，时间取当天最早截止点，分值为该日合计。同区域内仅合并可调度账号中截止时间相同的最早一批，分值不超过剩余余额。满并发不会清掉到期时间。禁用账号、已过期和零余额批次跳过。没有可调度的有效批次时，推算或暂不可调度的记录只展示提示。

当账号的到期字段暂时缺失，插件在同一进程内最多复用 3 分钟的有效读数，并在余额旁标明缓存。网关、凭据、区域、账号、账号余额和区域余额都要匹配。新批次、明确清零、空列表或已过截止时间立即停止使用旧读数。整个 `/status` 请求失败时由 Magpie 自身的用量缓存处理。

旧版只有 `credits_earliest_expiry` 和 `credits_earliest_remaining` 时使用这两个字段。只有总余额时保留总余额显示，不猜测到期时间。详见 [Magpie 用量字段](https://usemagpie.ai/docs/zh/plugins) 和 [wb2api 账号状态](https://github.com/misakano7545/workbuddy2api-panel/blob/409d86f89a7e5399d44593e3273da36e6b45273c/internal/pool/entry.go)。

## 安全与限制

- 只连接你信任的网关。插件读取模型和积分时会向所填地址发送 API key。网关会收到所选模型的请求内容。Magpie 在本机插件登录配置中保存网关地址与密钥，插件不另建凭据文件。
- 推荐使用 HTTPS。回环、私有地址、Tailscale 和部分本地域名允许 HTTP。地址检查基于主机名，不验证 DNS 解析结果。请自行确认网络可信。
- 地址与 key 按 Magpie 账号保存，可登录多个 wb2api 实例。不要在 Magpie 里重复导入 wb2api 池内的底层 WorkBuddy 账号，否则会变成双层账号池。
- 模型目录请求失败时抛错，让 Magpie 保留上一次列表；成功返回空列表时会如实显示空列表。
- 上游固定走 Chat Completions。Claude Code 的 Messages、Codex 的 Responses 等客户端协议由 Magpie 转成 Chat，插件不增加第二条上游协议路径。

## 本地开发

在仓库目录运行 `magpie plugin add "$PWD"` 可加载本地版本。移动目录后需重新安装。

需要 [Bun](https://bun.sh/)。仓库根目录包含可直接加载的 `index.mjs`，无需构建，也没有运行时依赖。在仓库目录执行以下命令。

```bash
bun test
magpie plugin add "$PWD"
```

用量卡、临期优先和插件选项依赖 Magpie 的宿主接口。测试基于 Magpie 0.1.6872。单元测试使用模拟数据，不需要真实账号或密钥。

## 许可

本插件使用 [MIT 许可证](LICENSE)。这是独立开发的非官方插件。
