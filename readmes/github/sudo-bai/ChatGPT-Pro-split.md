# ChatGPT pro split

chatgpt订阅额度切分

[在 Magpie 中打开](https://usemagpie.ai/p/github/sudo-bai/ChatGPT-pro-split) · [下载发布包](https://github.com/sudo-bai/ChatGPT-pro-split/releases/latest) · [查看窄屏面板](docs/panel-mobile.png) · [反馈问题](https://github.com/sudo-bai/ChatGPT-pro-split/issues)

把同一账号的周额度分给自己的两台设备。新一周从零用量开始时，Key A、Key B 各有整周的 **50%**。每笔请求结算后，达到上限的 Key 再发模型请求会被拦截（通常为 **HTTP 429**，已开始的流见下文）。另一把 Key 在自己和账号都还有余额时继续使用。两把 Key 不互借余额，也没有本地五小时滚动窗口。为分清每笔消耗，请求串行进行，连续短请求通常需要等待约 30 秒。

**精度边界**　插件能按已确认的账本拦截下一笔请求。Magpie 提供的是账号级已用百分比，无法在请求前得知它会消耗多少。最后一笔可能超过上限，取整和上报延迟也会影响归属。首次启用时如果本周已经用了 20%，两把 Key 各分得整周的 40%。

**使用范围**　[OpenAI 的 Pro 套餐说明](https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers)列明 Pro 100 的 ChatGPT 和 Codex 共享周额度，没有五小时上限。[模型和功能仍可能有各自限制](https://help.openai.com/en/articles/20001516-managing-usage-with-gpt-6-astra-in-chatgpt-and-codex)。[个人账号限本人使用](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy)，[使用条款](https://openai.com/policies/terms-of-use/)禁止把账号提供给他人。两把本地 Key 不产生额外席位或 OpenAI API 额度。多人使用请分别使用自己的账号或获授权的独立席位。

## 用原网关的 HTTPS /v1 切分同一个 Pro

只在运行 Magpie 的机器登录 Codex。两台客户端沿用同一个 HTTPS 网关地址，各自只保存一把 Magpie Key。域名必须已经指向这台 Magpie 的原网关，反向代理需要保留 Authorization 和流式响应。不要公开插件的 3489 端口。此功能不创建域名、隧道或代理规则。

1. 下载 2.3.0 的 ZIP，解压到网关机器的固定位置，在解压出的 `chatgpt-pro-split` 目录运行 `magpie plugin add "$PWD"`。旧版先按下方「更新」说明备份和停用，避免同时加载两个副本。
2. 在 Magpie 登录个人 Pro，刷新 Codex 模型和周额度。在「网关 → 网关 Key」准备两把本人专用的普通 Key，可使用已有自定义 Key。仅支持无分组、无管理权限、无账号限制、无别名和预算的 Key，模型权限应为全部、`codex/*` 或对应的 A/B 供应商。
3. 从侧栏打开插件，展开「绑定账号与 A/B 网关 Key」。选择账号和两把 Key，把「接入方式」设为「原网关 /v1 · 创建 A/B 供应商」，然后保存。插件确认 Pro 周窗口后自动分账，注册两个供应商并收窄权限。新周自动重算，不需要再次登录或重新绑定。已有账本会保留本周用量和暂停状态。
4. 等面板显示「原网关 · A/B 分账」，再分别用两把 Key 查看 `GET /v1/models`，选择列表中的完整模型 ID。不要将 OpenAI 登录文件、Magpie 本机管理凭据或另一把 Key 带到公司电脑。

| 客户端 | 模型 ID 示例 | 认证 |
| --- | --- | --- |
| 个人电脑 | `chatgpt-pro-a/gpt-5.5` | Key A |
| 公司电脑 | `chatgpt-pro-b/gpt-5.5` | Key B |

**保存会修改两把 Key 的原生权限。** 每把只保留自己的供应商模型，同时关闭 MCP、远程记忆、全局用量、账号额度可见性和 Key 签发。CLI 逐条写入，无法一次性回滚。配置失败时插件拒绝分账调用，但尚未修改的 Key 可能仍可直调原始模型，先停用并检查两把 Key，再启用并重新保存。暂停、换绑和卸载都不会恢复原权限。换绑后请停用旧 Key。直接模式不能在面板切回本机模式，退出时先停用专用 Key 和插件，按需在 Magpie 手动重新配置权限。不要重新开放原始 Codex 模型、别名或其他通往该账号的路由，否则这些调用不受分账约束。

**兼容性。** 支持 Responses 和 Chat Completions，请使用无状态请求。Magpie 的插件供应商路径拒绝单独的 `/v1/responses/compact`（HTTP 400），依赖服务端压缩的客户端可能需要另开对话。短请求之间可能等待约 30 秒，请留足超时时间。网关发出 keepalive 后 HTTP 状态可能已经是 200，客户端必须检查 SSE 的 `response.failed` 事件。分账详情从网关机器的插件侧栏查看。模型列表在保存绑定时同步，原账号更新模型后可重新保存。

## 原网关 /v1 权限检查（独立登录的只读工具）

直连原网关的客户端可以沿用现有 Base URL。打开侧栏的「原网关 /v1 · Key 权限与预算」，选择两把不同的普通 Key，再点「检查原网关权限」。无需绑定本机账本或运行初始化命令。检查只读取 Magpie 的账号列表和脱敏 Key 配置，不创建供应商、不改权限，也不会发起模型调用。更改设置后需要重新检查。

两人各自使用获授权的独立登录时，可以在 Magpie「网关 → 网关 Key」核对以下配置。

| 项目 | Key A | Key B |
| --- | --- | --- |
| Codex 账号 | 仅指定 A 自己的登录 | 仅指定 B 自己的登录 |
| 模型权限 | 已有全模型权限时，显式保留 `*/*` | 仅允许 `codex/*`，核对模型别名 |
| 周预算 | 仅统计 `codex/*` | 仅统计 `codex/*` |

指定账号后留空模型规则可能会收窄可用供应商。请保留已有的权限边界，避免给受限 Key 扩权。另请核对 B 的 MCP、记忆、全局用量和账号额度可见性。面板只显示当前配置摘要，无法核实登录归属。权限组、管理 Key、重名账号或复杂规则需要在 Magpie 里核对。

固定的 token 或估算费用预算可分别按 Key 计数。达到预算后，网关拒绝后续匹配该范围的调用，在途请求仍可能超出上限。

- **重置时间**　Magpie 可以让固定预算[跟随指定账号的 Weekly 窗口重置](https://github.com/yetone/magpie/blob/v0.1.7929/internal/access/limit.go#L54-L61)。请分别核对预算所跟随的账号和 Key 指定的登录。选择[自然周](https://github.com/yetone/magpie/blob/v0.1.7929/internal/access/limit.go#L361-L383)时，预算按 Magpie 的时区和每日起始时刻从周一开始，可能和订阅重置时间不同。
- **百分比限制**　固定预算无法直接换算成订阅百分比。[账号停止阈值](https://github.com/yetone/magpie/blob/v0.1.7929/internal/budget/account_stop_test.go#L14-L19)按整个账号的累计用量触发。给同一账号的两把 Key 都设 50%，账号用到一半时两把都会停止。

## 本机额度切分的启用方式

插件现在最大化复用 Magpie 的网关基础设施。

- Codex 登录、账号选择和周额度读取继续由 Magpie 管理。
- 两把 Key 都使用 Magpie 的 Gateway Key，支持自定义和自动生成的密钥，可混合绑定。插件不读取 `caller-keys.json`，也无需在面板粘贴密钥。
- Key 的创建、轮换、停用、模型权限和原生用量记录继续在「网关 → 网关 Key」中管理。
- 插件只额外保存 A/B 绑定、账号级周额度分摊和待结算状态。
- 以下步骤只适用于「本机入口」模式。此模式的两台客户端都需要访问本机插件入口。

### 1. 安装插件

```bash
magpie plugin add github:sudo-bai/ChatGPT-pro-split
magpie plugin list
```

在 Magpie 的插件侧栏打开 ChatGPT pro split。首次打开时，页面会列出当前 Magpie 中已启用、可调用模型的普通 Gateway Key 和 Codex 账号。

### 2. 在面板中绑定

1. 在「网关 → 网关 Key」准备两把已启用、可调用模型的非临时 Key。已有的自定义 Key 可以直接使用，原有模型权限保持不变。
2. 选择一个 ChatGPT Pro 账号。面板按 [Magpie 的套餐标识](https://github.com/yetone/magpie/blob/v0.1.7876/internal/gui/assets/app.js#L16806-L16812)识别 Pro 100（`prolite`）、Pro（`pro`）和 Pro 500（`promax`）。Free、Plus、Business 等其他套餐会显示为灰色，无法选择。账号列表没有等级时，面板显示「待核验」。
3. 分别选择 Key A 和 Key B，点击「开启五五分账」。只有 Magpie 返回的对应账号额度卡明确标记为 Pro 且具有有效的七天周窗口时，才会建账。首次打开只读取列表，绑定过程不发起模型请求。

下拉框显示名称、类型和 Key ID 末六位，密钥尾号不会传给面板。首次绑定时，从 Magpie 其他页面返回会重新读取列表，并保留仍可用的选择。也可以点「刷新列表」。

**自定义 Key 的识别**　请求由 Magpie 的 `/v1/magpie/me` 验证，插件将返回的名称与 `magpie gateway-key list` 的脱敏记录匹配。Magpie 对 8 至 11 个字符的自定义 Key 只显示省略号，对更长的自定义 Key 显示末四位。若两把自定义 Key 同名且脱敏显示相同，插件无法区分它们，请先在 Magpie 把名称改成不同的值。只读、仅限浏览器、仅限 MCP、可签发子 Key 或已停用的 Key 不参与绑定。

**额度切分开关** 位于面板顶部。首次绑定成功后开启。关闭时，切分入口对两把 Key 的新请求和排队请求返回 `403 split_disabled`。已经发出的请求会继续完成并结算。暂停状态、绑定和用量保存在本机账本中，重启、刷新或换 Key 都不会解除暂停。重新开启需要核验新的 Pro 周额度读数，受 Magpie 刷新间隔影响，可能需要约 30 秒。核验失败会保持暂停。

每次转发前都会复查订阅。账号列表明确显示其他套餐，或额度卡未能确认 Pro 时，插件停止转发。套餐变化的检测时间取决于 Magpie 的额度缓存。开关只控制插件入口，不修改 Magpie 原网关、账号或 Key 的启用状态。

### 3. 设置两个客户端

| 设置项 | 值 |
| --- | --- |
| Base URL | 面板底部显示的 `http://127.0.0.1:<port>/v1` |
| API Key | 绑定的 Magpie Key A 或 B 的完整值 |
| 模型 | `GET /v1/models` 返回的一个 `codex/...` ID |

切分入口只接受选定账号和当前 Key 都允许的 Codex 模型。同一把 Key 仍然可以在 Magpie 原网关使用其他获授权模型。直连原网关的 ChatGPT 请求无法按 A/B 归账。

插件不提供 Key 明文复制和恢复功能。丢失或泄露时，在 Magpie 轮换对应 Key 并更新客户端。只要 Key ID 不变，就会保留原绑定和本周用量。

## 计量规则

所有百分比都以整周为 100%。每把的上限为 `(100% − 其他用量) ÷ 2`，剩余取本 Key 的剩余额度和账号总余额中的较小值，最低为零。停用另一把不会增加自己的份额。

| 本周情况 | A 剩余 | B 剩余 | 下一笔请求 |
| --- | ---: | ---: | --- |
| 从 0% 开始 | 50% | 50% | 两把均可用 |
| A 已用 50%，B 已用 12% | 0% | 38% | A 返回 429，B 可用 |
| 第一次同步时，网页已经用掉 20% | 40% | 40% | 从当时的余额开始均分 |
| A 最后一笔从 49% 到 52%，B 已用 10% | 0% | 38% | A 被拦截，B 受账号总余额约束 |

1. **确认周窗口。** 只读取选定的本机 Codex 账号。通过 `X-Magpie-Account` 绑定它的稳定 ID。插件接受单独的七天主窗口，也能从多个窗口中识别唯一的账号级七天窗口。忽略五小时、按模型划分、图片和余额窗口。读数已过期、倒退或账号被暂停时不放行。
2. **串行转发。** 同一账本一次只允许一笔模型请求，每把 Key 最多另排一笔。排队期间会重新验证 Key。请求发出前先把待结算归属写入 SQLite。客户端断开、上游失败或进程重启后仍会检查实际用量。插件不自动重发模型请求，客户端超时后应先查账。
3. **等待结算。** [Magpie 刷新接口](https://github.com/yetone/magpie/blob/ce9dc79de58a776b9de7019cb6b757e76b050253/internal/gateway/gateway.go#L1949-L2007)对同一账号有 30 秒间隔。短请求的下一笔通常要等约 30 秒，流式请求需先结束，期间若又有人刷新额度，可能更久。结算需要请求完成之后的新 `readAt`，单次读数最多接受 35 秒前的快照。失败时保留待结算记录。若只需查看快照，用 `status` 或面板，不要频繁轮询上游。
4. **分摊增量。** 正常结算把周用量增量记给正在结算的 Key。若多笔小请求后才观察到最小刻度变化，且两把都发过成功请求，按这段期间成功请求数分摊，记录为 `mixed`。例如 A、B 各发一次才跳了 1 个百分点，各记 0.5。不同请求的成本不同，这只是估算。`unreflected_turns` 表示自上次读数增长以来该 Key 尚未看到变化的成功请求数，不代表免费。
5. **外部用量。** 首次读数和无待结算请求时发现的增量计入“其他用量”。在插件请求期间或读数缓存期使用网页、原网关，消耗可能记到正在结算的 Key。上报延迟也可能使增量记到下一笔。若需要尽量接近五五分，同一时段尽量只使用这一个账本，核对 Magpie 的自动预热、额外 credits 与自动重置设置。插件不主动购买额度或触发额外重置。若上游已启用额外计费，正在执行的请求仍可能产生费用。
6. **更新周期。** 本地时钟走到重置时间只会使旧快照失效。读数时间跨过旧截止点，且新截止点至少比原来晚七天减 90 秒时，才建立新周。新周首个读数中已有的用量算作其他用量，包括跨周请求无法拆清的部分。全空闲账号允许在首次使用时推迟截止点，不丢掉第一笔。提前恢复额度、换套餐或重置日期异常时，可能暂停到正常周窗口重新确认。

## 本机入口的接口与管理

| 方法与路径 | 行为 |
| --- | --- |
| `GET /` | 无需 Key 的本机只读面板。显示两份用量、整周余额、重置时间和最近 8 条结算。刷新按钮只重读本机账本 |
| `GET /v1/quota` | 仅返回所用 Key 的读数。模型请求进行中可能返回先前快照，可检查 `pending` 和 `read_at` |
| `GET /v1/models` | 返回选定账号的模型列表，不发送模型请求 |
| `POST /v1/responses` | 无状态 Responses，支持 JSON 和 SSE |
| `POST /v1/responses/compact` | 上下文压缩，计入同一份周额度 |
| `POST /v1/chat/completions` | Chat Completions，支持 JSON 和 SSE |

除面板外都使用 `Authorization: Bearer <本地 Key>`。模型可以是列表里的完整 ID，也可以省去 `codex/`。只接受未压缩的 `application/json`，请求体最多 16 MiB，普通 JSON 响应最多 32 MiB。单个 SSE 事件最多约 1600 万个 UTF-16 代码单元。模型转发超时为 15 分钟，排队和额度同步另计。插件会设定 `store=false`，隔离显式的 `prompt_cache_key`，不继承客户端的其他认证和账号路由头。支持客户端函数和自定义工具。后台任务、关联服务端会话、托管工具、WebSocket、其他供应商和 Magpie 管理接口不在开放范围内。会发送 `Origin` 的浏览器请求会被拒绝。

| 操作 | 位置 |
| --- | --- |
| 创建、轮换、停用 Key | Magpie「网关 → 网关 Key」 |
| 选择账号和绑定 A/B | 插件侧栏面板 |
| 查看分账状态 | 插件侧栏面板，或 GET /v1/quota |
| 查看本地历史 | node cli.mjs history |
| 查看本地账本状态 | node cli.mjs status |

旧版本的 node cli.mjs init、sync、accounts、select 不再用于新安装。升级旧版时，面板会显示迁移提示。迁移会把旧账本切换为两把已有的 Magpie Key，保留已记录用量。确认迁移前请备份 weekly-split/，迁移后旧的 sk-ws- Key 不再作为新入口使用。



### 路径与端口

- 默认账本在 `~/.config/magpie/weekly-split/`。若设置了绝对路径 `XDG_CONFIG_HOME`，使用其下的 `magpie/weekly-split/`。便携版可给每条管理命令附加 `--config-dir`，指向 **Magpie 配置目录本身**，例如 `node cli.mjs status --config-dir "$HOME/portable-magpie/config"`。宿主按 Magpie 提供的 `input.directory` 定位，CLI 与宿主必须指向同一份账本。
- `ledger.sqlite` 保存账号绑定、Magpie Key ID、当前状态及最近 2000 条结算。只有未迁移的 1.x 账本保存旧插件 Key 的摘要。`gate.sqlite` 只用于跨进程排他锁。请使用本机磁盘。插件不记录密钥明文、提示词或模型回复，Magpie 自身的日志与历史记录由它的设置控制。
- 插件服务只监听 `127.0.0.1`。同机能访问此端口的程序可查看汇总面板，汇总面板不显示账号、原始 Key 或聊天内容。获授权的 Magpie 侧栏还会显示账号、Key 名称和 ID 末六位。不要直接暴露此服务和原始网关到公网。
- 上游使用本机 HTTP，默认 `MAGPIE_ADDR=127.0.0.1:3425`，只写主机和端口。宿主由 Magpie 传入地址和本机凭据。若管理 CLI 需要认证，它优先读取 `MAGPIE_LOCAL_KEY`，然后读取 `MAGPIE_KEY`。这是原网关的配置，不能填入 A 或 B。自定义上游地址时，确保 CLI 与宿主连接同一个实例。

若 3489 已被占用，可等正在处理的请求完成后运行下列命令，随后同步修改客户端的 Base URL 和面板地址。插件端口不能与原网关端口相同。下文的插件管理命令以 GitHub 安装为例，本地目录安装时请在插件目录中将 `github:sudo-bai/ChatGPT-pro-split` 替换为 `"$PWD"`。

```bash
magpie plugin options github:sudo-bai/ChatGPT-pro-split '{"port":33489}'
```

### 错误排查

| 错误码 | 应对 |
| --- | --- |
| `429 weekly_quota_exhausted` | 本地账本已到上限，停止自动重试。`Retry-After` 给出距离重置的秒数，`/v1/quota` 可查 `reset_at` |
| `upstream_rejected` | Magpie 拒绝、响应格式异常、或上游另有 429。检查本机 Magpie 状态。已开始的 SSE 可能在 HTTP 200 内出现失败事件 |
| `401 invalid_api_key` | 检查 Key 是否已停用或已轮换。丢失时只轮换对应的一把 |
| `400 invalid_request`、`404 not_found`、`413 body_too_large`、`415 unsupported_media_type` | 检查模型、路径、参数、大小与 Content-Type。不支持自定义查询参数 |
| `403 pro_required` | 当前套餐不符合要求。请在 Magpie 检查已选账号的订阅等级 |
| `503 plan_unavailable` | 额度卡未提供可确认的套餐，等待 Magpie 刷新后再试 |
| `403 split_disabled` | 切分已暂停。在插件面板顶部重新开启 |
| `403 forbidden` | 仅支持本机 Host。使用本机原生客户端，确认地址与端口匹配 |
| `busy`、`pending_quota`、`no_reading` | 等上一笔请求和额度刷新完成，再到插件面板刷新账本 |
| `not_initialized` | 在 Magpie 插件侧栏完成首次绑定 |
| `bindings_changed` | 刷新面板，确认没有其他人同时修改绑定 |
| `key_list_unavailable` | 检查 Magpie 版本、宿主路径和网关 Key 列表 |
| `account_unavailable`、`account_bound`、`account_changed` | 核对 `accounts` 和账号绑定。不要删除账本重置份额 |
| `gateway_unavailable`、`account_held` | 检查本机地址、认证、账号状态、上游限制或暂停设置 |
| `no_card`、`no_week`、`quota_unavailable`、`invalid_quota`、`stale_quota` | 没有唯一可信的账号级周读数。核对 Magpie 的额度页、系统时间，等待刷新后再点击面板刷新 |
| `quota_regression`、`window_changed` | 用量回退或截止点异常。核对实际订阅的重置日期，等待上游确认有效窗口 |
| `invalid_ledger`、`unsafe_path`、`meter_failed` | 检查数据库、所有者及文件权限，必要时停用插件并从已知完好的备份恢复。不会以空账本自动放行 |

### 备份、更新和卸载

先停止发新请求，在插件面板刷新并确认没有待结算记录。下列命令分别用于停用、重新启用和移除插件，按需要单独执行。本地目录安装时在插件目录中将插件标识换为 `"$PWD"`。

```bash
magpie plugin off github:sudo-bai/ChatGPT-pro-split
magpie plugin on github:sudo-bai/ChatGPT-pro-split
magpie plugin rm github:sudo-bai/ChatGPT-pro-split
```

更新或备份前，确认 Magpie 宿主与 CLI 都已停止访问账本。将整个 `weekly-split` 配置子目录复制到私有备份位置。GitHub 安装可在 Magpie 的已安装插件页检查更新。本地目录安装请先停用，在原路径放置完整的新插件目录，再启用并打开插件面板核对状态。直接改动已加载的本地插件文件会触发宿主重载，可能打断在途请求。移除插件会保留账本。旧备份可能缺少新用量，并使备份时有效的旧 Key 重新生效，恢复后应先核对记录、轮换 Key，再恢复调用。

## 开发验证

在插件目录执行。前两行分别使用 Node.js 和 Bun，测试均用临时目录及本机模拟服务。Node.js 22 的 `node:sqlite` 可能打印 `ExperimentalWarning`。

```bash
node --test --test-reporter=spec test/*.test.mjs
bun test test/*.test.mjs
```

完整联调需要匹配的 Magpie 源码和 CLI（[v0.1.7876](https://github.com/yetone/magpie/tree/v0.1.7876) 或 [v0.1.7929](https://github.com/yetone/magpie/tree/v0.1.7929)）、Go、Node.js、Bun 和该版本的 Go 依赖。第二个参数省略时使用 PATH 中的 `magpie`。脚本通过 Go overlay 临时加载测试，不改动上游源文件。测试使用本机模拟账号和供应商，请勿在测试期间改动插件文件。

- `TestDirectSplit` 用原生网关验证 A/B 供应商、跨 Key 和原始 Codex 拦截、Key 轮换、流式失败、独立超限和用量归属。
- `TestNativeSeparateAccounts` 在原网关分别测试自然周和账号 Weekly 窗口，验证两份独立登录、按 Key 生效的 Codex 周预算和其他供应商权限。此路径由 Magpie 执行限额。
- `TestWeeklySplitPlugin` 在 Bun 宿主中验证只读检查不会改动 Key 或调用模型，再验证原有本机分账入口的三条模型路径、额度结算和超限拒绝。真实刷新节流需要约 91 秒，首次编译另计。

```bash
bash test/integration/check.sh ../magpie /path/to/magpie
```

代码采用 [MIT 许可](LICENSE)。
