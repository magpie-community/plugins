# @eya46/magpie-traecli-usage

把直接在 TRAE CLI 使用的模型调用计入 Magpie 的「用量 → 请求」。在「插件 → TRAE CLI 统计」可以按日期、模型和项目查看会话，点开会话查看每次调用的时间、模型、推理强度、输入、输出和缓存读数。原有 TRAE 供应商和路由设置保持不变。

> 非官方插件，与 TRAE / 字节跳动无隶属关系。功能依赖 TRAE 本机日志、状态库和非公开账单接口，可能随 TRAE 更新失效；请自行评估接口变动及相关使用风险。

## 安装

在 Magpie「插件 → 发现」中安装，或执行：

```sh
magpie plugin add @eya46/magpie-traecli-usage
```

本地源码开发时也可在插件目录执行 `magpie plugin add ./`，或在 Magpie 的「插件 → 添加插件」选择本目录，并保留该目录。Magpie 的 Bun 宿主直接加载插件，不需要另装 Node.js、Python、数据库驱动或常驻脚本。已在 Magpie 0.1.8045 上验证，最低支持版本为 0.1.8045。

**安装后默认会补录历史用量。** 插件每 120 秒扫描一次，关闭看板后继续运行。Magpie 只接受追加和按请求 ID 去重，已经接受的历史无法通过本插件覆盖或撤回。停用插件或关闭 `sync` 只会停止后续同步。

## 查看和核对

- 打开「插件 → TRAE CLI 统计」。时间范围有今天、近 7 天、近 30 天、全部和自定义日期，按宿主所在时区分日。点击柱子选择某一天，点击模型条筛选该模型。可搜索项目文件夹名、会话 ID 或 `acp` 等来源。
- 会话按最近调用或总用量排序。统计只覆盖筛选范围内有调用的会话和轮次。一个会话可包含多个模型，一轮对话可包含多次调用。
- 在 Magpie「用量 → 请求」筛选 Agent `traecli`，或执行 `magpie usage --csv --agent traecli all`。上报使用 `provider=trae` 和 `source=reported`，保留原始会话 ID，并携带实际模型（`served`）、耗时（`ms`）、首字耗时（`ttft_ms`）和估算美元费用（`cost`）。插件页从 TRAE 本机记录计算，账本包括已导入后又从本机删除的记录。
- [Magpie 的内置会话汇总](https://github.com/yetone/magpie/blob/3c6f0fc239ba54f9781af7a1476802aabe4d2623/internal/usage/gateway_sessions.go#L608)会跳过 `reported` 请求。会话统计在插件页查看。插件不创建虚拟 Codex 历史，也不提供聊天原文、搜索对话内容或恢复会话功能。

## TRAE CN 桌面端

切换到「TRAE CN 桌面端」，点击右上角「查询桌面端」并确认。需要在 Magpie 登录 `trae-cn` 主账号。插件通过 Magpie 宿主的 `client.auth.lock` 取得当前账号登录状态，释放锁后向 TRAE 的 `get_session_usage` 账单接口逐笔只读查询。不会启动另一个 TRAE 客户端、打开调试端口或修改原会话。

- 从 TRAE CN 本机应用数据目录的 `logs/<启动时间>/window*/renderer.log` 提取已结束轮次的时间、`sessionId` 和 `userMessageId`。后者才是每轮账单 ID。只向 TRAE 发送该 ID 和查询所需的身份验证信息。登录令牌和返回的对话预览不会进入插件缓存、日志、页面或 Magpie 账本。
- 一轮可能包含多次底层调用。按该轮结束时间归类，有实扣的取消轮次也会计入。没有独立账单的轮次显示在未取得账单列表，缺失模型显示「未知模型」。账单未提供可靠缓存或推理明细时显示未知。统计只能覆盖留存日志中能匹配到账单的记录。
- 已查账单按账号在本机缓存，页面轮询不触发联网查询。再次查询会补查缺失和近期未稳定的记录。默认不写入 Magpie 原生账本，若开启 `syncDesktop`，开始查询后会把已结束至少两分钟的已知用量按每轮一条、Agent `trae-desktop` 上报。请勿把桌面端记录条数当作模型请求次数。

## CLI 积分和费用

点击「查询缺失积分」并确认，或在会话明细里单独查询。批量操作涵盖所有未查询、上次查询失败或用量已变化的会话。需要已登录的 TRAE CLI 国内个人版以及支持 `thread/creditsUsed` 的版本。正常刷新不启动 TRAE CLI。

查询失败时，页首会列出项目、完整会话 ID、最近调用时间、模型和失败原因。「查看会话」可跨越当前筛选定位到该会话，「重试」只查这一条。失败状态保存在 `billing-status.json`。如果完整查询返回空，且账单引用数与日志中开始的轮次一一对应，插件会按引用写入顺序，在新建的副本内排除已正常结束且无调用的轮次后重查。原始数据库保留全部引用。若有日志缺损、活动轮次无法匹配、引用数不符，插件会保留未知状态。

查询时通过 Bun 只读打开 `state_5.sqlite`，把数据库快照、选中的会话和必要的 `.artifacts` 复制到系统临时目录。每批最多 5 个会话。插件在临时目录启动 `app-server --stdio`，通过独立 `sqlite_home` 加载副本，关闭 hooks 和 MCP 配置。确认当前账号、token 合计、会话 ID、副本路径和空闲状态后，才通过 CLI 查询账单。正常完成或出错后清理临时副本。CLI 可使用自身登录状态联网，CLI 积分查询不会读取登录令牌或发送模型请求。异常强退时可能留下 `magpie-traecli-*` 临时目录。

- 实扣积分只属于完整会话。筛选命中部分调用时，表格标记「部分」，不将整笔积分计入所选范围。混用多个模型的完整会话会计入总实扣，单模型费率只用完全属于该模型的已查会话计算。
- 「每亿」按已查会话的实扣积分除以同一批会话的 token 数，再乘一亿。设置 `yuanPerCredit` 后显示折合人民币，可用订阅费除以同期可用积分换算。未知账单不计为零。仍在运行、账号不匹配或账单暂未结算时，可稍后在会话明细里重查。
- CLI 上报的美元费用由 `syncCost` 控制（默认开启）。开启时按 models.dev 原厂目录价估算：插件只读 Magpie 本地缓存的 `models.json` 与 `cliHome` 的 `models_cache.json`，优先用 `config_name` 匹配原厂非零价格（支持日期后缀型号与上下文分档价），作为 `cost` 写入账本后按该值展示，不随价格表变化重算；Magpie 界面按你的货币设置（如 CNY）乘汇率显示为 `¥`。注意 TRAE 本地日志不提供缓存命中明细，估算时缓存读取按 0 处理，长上下文下每行估算会偏高（对比 WorkBuddy 本地会话有 `cached_tokens` 明细，大部分输入走低价缓存读取，所以费用低很多）。查不到原厂价的模型省略 `cost`。关闭 `syncCost` 后插件不再写入 `cost`（Magpie 对无 `cost` 的 reported 记录仍可能按自身价格表自动计价）。桌面端记录不受 `syncCost` 影响，仍由宿主按模型定价估算。插件不会把积分当成美元写入；当前 `reported` 接口也无法上报原始积分或缓存未知标记。

## 配置

在 Magpie 已安装插件的选项中修改。网关和页面服务使用不同端口。

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `sync` | `true` | 是否将用量同步到本机 Magpie |
| `syncCost` | `true` | 上报 CLI 用量时是否写入按原厂 API 目录价估算的美元费用（`cost`）。仅对新上报记录生效；TRAE 日志无缓存明细，长上下文估算会偏高 |
| `syncDesktop` | `false` | 另将桌面端账单按轮次上报，依赖 `sync` |
| `gatewayPort` | `3425` | 本机 Magpie HTTP 网关的端口，仅连接 `127.0.0.1` |
| `port` | `3547` | 本地看板服务端口，只监听回环地址 |
| `intervalSeconds` | `120` | 扫描间隔，30 至 86400 秒 |
| `cliHome` | `""` | 数据目录的绝对路径，应直接包含 `sessions`。默认是 `$TRAE_HOME/cli` 或 `~/.trae/cli` |
| `traeExecutable` | `""` | 仅查积分需要。Windows 默认使用 `%LOCALAPPDATA%\Programs\TraeCLI\bin\traex.exe`，其他平台从 PATH 找 `traecli`。自定义路径必须指向受信任的可执行文件 |
| `yuanPerCredit` | `0` | 每积分摊销人民币金额，默认不换算 |
| `excludedThreadIds` | `[]` | 忽略指定会话 ID，适用于自定义转发等已由别处统计的会话 |

## 显示和数据口径

Token 数值跟随 Magpie 的「K / M / B」或「万 / 亿」偏好，悬停可查看完整数值。Magpie 0.1.8045 的[页面桥接接口](https://github.com/yetone/magpie/blob/b2671372a678645b4c1df83fad28d7b3a9208fec/internal/gui/pagebridge.js)没有导出 [fmtN](https://github.com/yetone/magpie/blob/b2671372a678645b4c1df83fad28d7b3a9208fec/internal/gui/assets/app.js#L15823)。插件按照相同的阈值和精度格式化，仅向界面传递设置中的 `chineseUnits` 和语言。设置变化在下次刷新生效。

以下为 CLI 统计规则。

- 读取 `sessions` 和 `archived_sessions` 下的 `rollout-*.jsonl`，支持日期子目录。跳过未变文件。按 `token_usage_record.usage` 逐次计算，忽略轮次和线程汇总。仅当 `token_count` 的累计增量恰好等于本次用量时才补记，明细标记「快照补记」。
- 优先取逐次 `model_identity`，其次取 `turn_context`。Max 在本插件看板模型名中使用 `__max` 后缀；上报给 Magpie 时 `model`（发送模型）为基础模型名，`req`（请求模型）保留原模型名（含 `__max`）。输出包含推理，输入包含缓存，向 Magpie 上报时扣除单列的缓存读写。原生记录未给出缓存时页面显示「未知」，Magpie 可能把缺失字段显示为 0，不宜据此推断真实命中率。
- 同一会话内的 `response_id` 会重用。插件基于会话、轮次和响应 ID 生成稳定 `rid`，缺 ID 时使用累计量、序号或事件时间。重扫、归档、重启、丢失回执后重试均使用原 ID。已确认记录发生变化会提示。标明其他供应商的调用、明确指向 Magpie 或路由组的模型会排除。外部程序若另行上报了同一调用且使用不同标识，无法保证跨来源去重。
- Magpie 账本只追加且跳过已存在的 `rid`：新补的 `served`、耗时、首字耗时与费用**只作用于升级后新上报的记录**，此前已入账的历史记录保持原值，不会重发覆盖或产生变化提示。
- 「实际模型」（`served`）默认取该次调用的基础模型名；插件按 `trae_extra_info.extra_info.model` 的后端接入点 ID 跨会话学习其对应的模型名，若某接入点对应到不同模型（如 `Auto` 回退），则上报实际对应的模型名，Magpie 会按模型更换标黄提示。后端接入点 ID 本身不写入账本。
- 「耗时」（`ms`）取该次 `token_usage_record` 落盘时间（模型响应完成、紧邻工具执行前）减去请求基准时间（轮首取 `turn_context`/`task_started` 时间，轮内后续调用取前次完成或工具执行结束的最晚时间）；「首字耗时」（`ttft_ms`）取该次首个 `Reasoning`/`AgentMessage` 条目 `started_at_ms` 减去同一基准时间。两者均由本地事件时间推算，含少量上下文准备与写盘延迟误差。缺失合理边界时不填，避免负数或倒置时间被账本拒绝。
- 上报接口不支持 `first_reasoning_ms`，而 `reasoning` 字段存在且缺少首文本时间时 Magpie 不计精确速度。因此带 `ttft_ms` 的 CLI 上报在发送给账本时不单独携带 `reasoning`，让宿主按整段输出窗口 `ms - ttft_ms` 对全部输出 token（含推理与工具参数）计速；本插件看板的推理统计不受影响。部分窗口过短或呈突发输出的调用速度仍显示 `—` 或 `≥` 下限。原生记录不提供逐次 HTTP 状态，已有有效用量的调用按 `status=200` 上报，没有用量记录的失败请求不统计。
- 看板仅显示项目末级目录和计量数据，不向账本上报路径、提示词、工具结果或回复。启用 Magpie Web 时，能访问该插件页的用户也能查看统计并操作积分查询。插件状态位于 Magpie 配置目录的 `traecli-usage/`，`receipts-<端口>.json` 保存上报指纹，`credits.json` 保存按计费会话 ID 分块缓存的积分与会话已结算总额。
- 实扣积分只使用 TRAE CLI 自己的本地登录态：在临时目录复制状态库和会话文件后启动隔离的 `traex app-server` 查询，不读取或使用 Magpie 的桌面端登录凭据。查询按计费会话 ID（每 20 个一组加尾部块）增量缓存：已出账的整块不重复查询，长会话新增轮次只补查未缓存的尾部；无新数据的重复查询直接命中本地缓存，不启动进程。没有模型调用的空轮次在本地比对轮次后剔除，不会拖失败整组或触发二轮重试。会话显示最近一次完整结算的总额，部分时间/模型筛选不按比例分摊。

## 参考

[TRAE 官方积分管理说明](https://docs.trae.cn/ide_subscription-management) · [Trae Use Token 的按轮计量说明](https://github.com/firerlAGI/TraeUseToken/blob/HEAD/src/store.mjs) · [Magpie 的 WorkBuddy 会话读取器](https://github.com/yetone/magpie/blob/b2671372a678645b4c1df83fad28d7b3a9208fec/internal/sessions/workbuddy.go) · [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins) · [用量文档](https://usemagpie.ai/docs/zh/usage) · [社区 Amp 用量采集插件](https://github.com/magpie-community/plugins/tree/5ecd00641d54a20567df5581b16bea2c19ef336f/packages/amp-usage) · [社区 TRAE 供应商插件](https://github.com/magpie-community/plugins/tree/main/packages/trae) · [上报接口](https://github.com/yetone/magpie/blob/3c6f0fc239ba54f9781af7a1476802aabe4d2623/internal/gateway/usage_ingest.go) · [caikuner/opencode-traecli-auth](https://github.com/caikuner/opencode-traecli-auth) · [baishaking/traecli-gw-enterprise](https://github.com/baishaking/traecli-gw-enterprise)
