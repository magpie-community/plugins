# 百轮守护 (`xingchi-turn-guard`)

百轮守护是 Magpie 网关插件。可以为每个供应商独立选择按 token 压缩、按轮数压缩，或按调用轮换会话键。

## 选择策略

| 配置区 | 触发条件 | 处理方式 |
| --- | --- | --- |
| 按 token 压缩（如 OpenMinds） | Responses 请求的预估上下文超过 26 万 token | 每批折叠约 5 万 token 的早期历史，按需重复 |
| 按轮数压缩（如星驰） | 模型回复超过 85 轮 | 可选锚点摘要或轻量交接，默认分别保留至少 30 或 12 轮 |
| 按调用轮换（如 Pirten） | 每满 75 轮回复（默认关闭按时间切分） | 确定性轮换标准 UUIDv7 会话标识（`prompt_cache_key`、`client_metadata` 并联动 `${threadId}` 请求头模板），稳落在 15–100 轮合格区间并留足重试余量；长会话在轮换边界折叠历史且不再因折叠切碎会话 |

在任一策略卡片内点击供应商即可选中。在其他卡片点击同一供应商会切换策略，再点已选标签可取消选择。手填的供应商 ID 也会出现在三张卡片中。升级时保留已选范围，默认将 `openminds` 分到 token 策略、`pirten` 分到调用轮换策略，其余供应商分到轮数策略。

每个供应商只使用一套规则。按 token 压缩仅处理 Responses 请求，Chat Completions 和 Anthropic Messages 请求原样通过。按轮数压缩支持这三种协议。

- 点选供应商或切换策略后自动保存，连续操作会合并写入。看到「已自动保存」后，下一个请求就会使用新配置。
- 按供应商 ID 匹配时可留空域名。插件会同步已知域名或名称、ID 中可识别的域名。Magpie 未提供的自定义上游地址仍需手动填写。
- 暂停任一策略会保留分组。总开关和日志设置由三套策略共用；按调用轮换策略会自动轮换会话键，Pirten 携带 Responses `compaction` 项时则为保护服务端 vault 引用而原样透传该请求。
- `providers` 和 `hostPatterns` 决定生效范围。`tokenProviders` 指定按 token 压缩的 ID（默认 `["openminds"]`），`callProviders` 指定按调用轮换的 ID（默认 `["pirten"]`），其余匹配供应商按轮数压缩。域名匹配独立生效，取消 ID 后如需完全停用，请检查是否仍有域名命中。

> 离线图文版完整手册请直接用浏览器打开同目录下的 [`manual.html`](./manual.html)。

## 为什么采用 Magpie 网关中间件方案

1. **精确对口限制机制**：星驰按每次 `/v1/responses`（或 `/v1/chat/completions`）请求体中的连续模型回复块计数，满 100 轮即返回 `HTTP 400 当前会话模型已回复 100 轮`。而 Codex 原生自动压缩仅按 Token 阈值触发，工具密集型长任务往往未达 Token 阈值就先撞上 100 轮红线。
2. **按实际供应商匹配**。Magpie 完成路由后，插件在 `onProvider` 阶段用最终供应商 ID 和目标域名匹配配置。即使使用 `group/*`、`auto/*` 等路由组，也能应用对应策略。未匹配的请求原样通过。插件仅处理内存中的请求副本，保留 Codex 本地会话记录。
3. **按轮数压缩时有两种模式可选**
   - **锚点摘要压缩续跑 (`checkpoint`，默认推荐)**：当轮数超过 `maxTurns`（默认 `85` 轮）时，保留全部 `system`/`developer` 提示词与初始任务，把前 `55` 轮折叠为结构化交接摘要（完整保留全部用户中途补充指令、最新 `update_plan` / `goal` 状态、已改文件清单、子代理汇报与关键命令结果），并原样保留最近 `30+` 轮完整工具上下文与 `call_id` 配对。采用固定步长分段锚点，后续连续 55 轮前缀完全固定，最大化命中上游 Prompt Cache。
   - **轻量新会话交接 (`handoff`)**：快到上限时自动生成精简会话交接单、轮换 `prompt_cache_key` 会话缓存键，并仅携带最近 `12` 轮活跃工具链，等效无感开启新会话继续任务。
4. **已卡死在 100 轮的旧会话可直接复活**：开启插件后，此前已经报 100 轮错误的会话直接点重试或发送“继续”即可自动折叠并恢复执行。

## OpenMinds 的 32 万 token 上限

在「按 token 压缩」中选择 OpenMinds，无需填写域名。触发阈值可设为 10–30 万 token，每批折叠量可设为 1–8 万 token。该组共用原有参数 `openMindsEnabled`、`openMindsTokenBudget` 和 `openMindsFoldStep`，默认开启，后两项默认分别为 `260000` 和 `50000`。

插件会按完整轮次折叠携带 `input` 历史的 Responses 请求，保留初始任务、系统与开发者指令、最新用户消息及最后一轮工具交互。日志中的 `epoch tokens-…` 表示触发了这项保护。

估算会有误差。插件只处理经过网关的请求，不会修改本地会话或重试已失败的请求。若单次输入过大、缺少可折叠的历史或仍超限，可先尝试 `/compact`，必要时用 `/new` 新建会话并分批提供材料。

## Pirten 的单会话 100 次累计调用上限

v1.3.11 修复「接口代码里有认证头」的两种残留情况。开启脱敏后，插件在发往 Pirten 的上下文副本中整项清理常见认证头（如 Authorization 和 X-API-Key），包括空值及旧版脱敏留下的占位凭据。实际 HTTP 鉴权由网关处理。会话轻提醒按当前轮换段估算助手回复和用户互动次数，历史已结算记录由 Pirten 管理。

v1.3.10 默认开启 Pirten 敏感信息自动脱敏（pirtenRedactionEnabled）。开关位于「按调用轮换」，对已启用守护的 pirten 各策略有效。折叠前在请求副本中替换历史文本、指令和工具数据中的常见密钥、令牌、数据库密码与 PEM 私钥。开启日志时仅记录脱敏类别和次数。不会修改网关实际发送的 HTTP 认证头或本地文件。原生压缩请求及带 compaction 的历史仍整包透传，二进制、加密字段不扫描。规则可能漏检或误判，不能代替凭据隔离；若仍报错，请清理敏感内容或新建会话。

从 v1.3.9 起，「按调用轮换」中的 Pirten 最大输出开关默认开启，仅对供应商 ID 为 `pirten` 的普通 Responses 请求设置 max_output_tokens = 65535，覆盖客户端原值。关闭后保留客户端设置。含 compaction 标记的请求和 /compact 仍原样透传。该值是请求上限，不保证上游一定支持，也不能恢复已经截断的回复或解决 429。

Pirten 会按会话标识统计单会话累计调用次数（包括 503 重试、499 中断和子代理并发请求），满 100 次会返回 `本会话累计调用已达 100 次上限`，且不支持原生上下文压缩。Codex Desktop / CLI 除了在请求体携带 `prompt_cache_key` 与 `client_metadata` 外，还会在 HTTP 请求头透传 `Session-Id`、`Thread-Id`、`X-Client-Request-Id`、`X-Codex-Window-Id`、`X-Codex-Turn-Metadata`（旧版 CLI 为 `Session_id`、`Conversation_id`、`X-Codex-Session-Id`）。仅修改 `prompt_cache_key` 后缀无法阻断旧请求头继续累计计数。

群置顶公告的规则有过渡：12 月 25 日曾宣布近 20 条窗口内「廉价纯短对话同比例豁免」，12 月 27 日又预告约 12 月 28 日 04:20 切换按实际用量权重的通过率。管理员没有在群里公布新权重公式；此前邮件/面板规则仍明确列出每个独立会话的最低互动要求。因此插件保留保守提醒，不把任何短会话说成必然豁免。12 月 25 日公告还推荐 `https://api.pirten.com` 作为高速 Responses/WebSocket 线路，并将 `free.pirten.com` 保留为备用；这属于 Magpie 供应商连接配置，不由本插件改写。

在「按调用轮换」中选择 `pirten` 后，插件会在多 VM 池下按稳定轮数步长（默认每 `75` 轮，`callRotateMinutes = 0` 默认关闭时钟切分；若手动开启定时兜底也会在当前段满 15 轮前暂缓切换）确定性生成全新 RFC 9562 UUIDv7，同步替换 `prompt_cache_key` 与 `client_metadata` 中的会话字段（保留其余元数据并隔离不同子代理线程）。这能降低过早切分和单会话累计调用触顶的风险，但不保证 Pirten 判卷通过：每个实际会话仍需满足 **15–100 轮助手回复**、**≥2 轮有效用户提问**，并完整结束；插件不会合并独立会话，也不能代替用户发起有效提问。

Codex 压缩可能让可见轮数归零。对于除 Pirten 外按调用轮换的 Responses 供应商，插件会用最新的 `compaction` 项区分压缩前后的会话，优先使用 `encrypted_content`，缺失时使用该项 ID。同一标记下继续按原步长轮换。Pirten 的 `compaction` 项可能带有服务端 vault 引用，改写会话元数据或缓存键会使引用失效；因此任何携带该项的 Pirten 请求都会在统计、折叠、会话 UUID 和缓存键改写前原样透传。该请求暂不执行本插件的调用轮换/折叠；不含 `compaction` 的后续请求仍按正常策略处理。日志会记录安全透传事件，不输出对话正文或加密内容。

同时，长会话折叠点严格对齐到轮换边界且**不再因折叠触发切换会话 ID**（默认每段稳定保留 `20..94` 轮完整上下文，遇到超大工具输出超过 `24` 万 token 触发紧急兜底时最小保留下限锁定为 `15` 轮，且修正了 `encrypted_content` 导致的 token 高估误折叠），折叠时会过滤过期提醒并去重重复的开发者指令，同时优先保留早期真实用户提问以帮助满足 **≥2 轮有效用户提问** 的合格条件。沿用 `v1.3.0`/`v1.3.1` 旧默认（`15` 分钟 / `20` 轮）以及 `v1.3.2` 旧默认（关闭定时切分 / `60` 轮）的配置会在运行时和面板中自动迁移到新推荐值。

> **Pirten 合格率使用建议**：
> 1. 每个独立会话尽量完成 **15–100 轮助手/工具回复**并包含 **≥2 轮有效用户提问**，避免单轮发问即结束。子代理本身允许使用，但每个独立子会话单独计分；尽量将完整长任务交给子代理，不要把短活频繁拆开，也不要向多个子代理派发重复任务或相同提示词。
> 2. 等待模型输出完整结束后再取消、关闭或重试，避免中途断流（`499`）或截断触发「回复未完整结束」。
> 3. 可并行使用子代理，但请给各代理分配不同的完整模块；不要复制同一提示词并行下发。按 Pirten 管理员最新回复，免费站无需绑卡、不按固定金额扣额度；额度提示或 `429` 通常属于短期并发/限流保护，先查看 `/usage`，稍等后重试。管理员称 14:21 已修过一轮额度预占异常；若仍持续每次立即 `429`，不要连续重试，请保存报错截图供 Pirten 排查。该答复没有要求降低 `max_output_tokens`，插件不再主动建议调整它。
> 4. Pirten 仅支持 OpenAI Responses 协议（`/v1/responses`）和纯文本，不支持图片/视觉输入；不要通过插件自动删图来规避拒绝，图片任务请改用支持图片的供应商。Pirten 会扫描会话上下文和历史记录；怀疑误判时，发邮件申诉前先将真实密钥打码。
> 5. 群管理员提到计划切换「按实际用量权重」通过率，但未在相关答复中披露权重公式。插件仍按已明确的单会话最低条件提示，不推测新算法或保证通过率。

`v1.3.6` 更新 Pirten 专属 429 指引：按管理员最新回复，不再把大 `max_output_tokens` 作为常见原因或建议用户调低；改为先查看 `/usage`、等待后重试，持续立即 429 时停止连续重试并留报错截图。管理员称 14:21 已修过一轮额度预占异常，但插件不会保证所有限流都已消失，也不能读取 `/usage` 或判断服务端实际状态。此前的子代理规则、Responses 纯文本边界及其他供应商配置保持不变。

`v1.3.7` 修复 Codex 原生 Responses 压缩后可见轮数归零、会话轮换可能复用旧会话 ID 的情况。`v1.3.8` 针对 Issue #6 的 Pirten `invalid_vault_reference`：只要 Pirten 请求输入含 `type: "compaction"`，便跳过该请求的全部插件守护处理并原样透传，避免重写引用关联的会话元数据或缓存键；其他供应商仍保留 v1.3.7 的压缩后会话区分行为。

为确保透传的 HTTP 会话头也一并切换且无原 UUID 残留，首次启用后需执行一次请求头模板同步（支持热加载，无需重启 Magpie；也可在「百轮守护」面板的「按调用轮换」卡片内一键复制命令）：

```bash
# 本地目录安装：一键同步当前配置的按调用轮换供应商（默认 pirten）
./ctl.sh sync-headers pirten

# 或 GitHub 安装（跨平台通用）：直接调用 Magpie 原生命令
magpie provider set pirten \
  'header.Session-Id=${threadId}' \
  'header.Session_id=${threadId}' \
  'header.Conversation_id=${threadId}' \
  'header.Thread-Id=${threadId}' \
  'header.X-Codex-Session-Id=${threadId}' \
  'header.X-Client-Request-Id=${threadId}' \
  'header.X-Codex-Window-Id=${threadId}:0' \
  'header.X-Codex-Turn-Metadata={"session_id":"${threadId}","thread_id":"${threadId}","window_id":"${threadId}:0"}'
```

> 提示：macOS 若终端提示 `command not found: magpie`，可将命令中的 `magpie` 替换为 `/Applications/magpie.app/Contents/MacOS/magpie`（`./ctl.sh` 会自动探测该路径）。

完成后，即使已经撞上 100 次上限的旧会话直接重试也会立即恢复；若日后停用插件，`${threadId}` 会自动回落到客户端原始会话 ID，或执行 `./ctl.sh clear-headers pirten` 一键移除上述模板头。

## 安装方式

### 方式一：从 GitHub 仓库直接安装（跨平台通用：macOS / Windows / Linux）
任何平台（macOS / Windows / Linux）只需执行一行命令即可安装：
```bash
magpie plugin add github:q80480305/xingchi-turn-guard
```
也可以在 Magpie 桌面端 **扩展 › 插件** 中填入 `github:q80480305/xingchi-turn-guard` 直接安装。

### 方式二：从离线压缩包 / 本地目录安装
从 [GitHub Releases](https://github.com/q80480305/xingchi-turn-guard/releases/latest) 下载离线包并解压，在包含 `xingchi-turn-guard` 文件夹的目录执行以下命令。
```bash
# macOS / Linux 一键安装并热加载启用
./xingchi-turn-guard/ctl.sh install

# 或使用 Magpie 原生命令（macOS / Windows / Linux 通用）
magpie plugin add ./xingchi-turn-guard
```

## 如何更新

- **从 GitHub 默认分支安装**时，Magpie 检测到新提交后会在「插件 › 已安装」显示更新。可在该页更新，或用 `magpie plugin update` 更新所有可更新的插件。此插件默认手动更新，按需在插件页面开启自动更新。
- **从 ZIP 或本地目录安装**时，请下载新包并替换原目录中的插件文件。固定到特定提交的安装也不会跟随默认分支更新。
- **自动审查与短后台请求**：插件只能改写送往供应商的单次请求，不能把 Codex 自动审查/回顾或其他后台请求合并为用户会话，也不能让服务端把它们重新分类。群里有人提到自动回顾出现「用户 2 轮、助手 0 轮」记录，但我们未看到管理员对这一具体来源的答复，不能断定一定由自动回顾造成。若 Magpie/Codex 将这类独立请求路由至 Pirten，它们仍可能成为独立短会话；请检查相应的审查/子代理模型路由，必要时改走其他供应商。不要让插件伪造轮次或静默丢弃请求。
- **桌面端界面刷新说明**：Magpie 后端会立即热加载修改后的中间件代码，但桌面端对已打开过的插件页会保留 `<iframe>` 缓存（离开页面 10 分钟后才会自动卸载）。本地更新文件后若左侧「百轮守护」页仍显示旧界面，在 **扩展 › 插件** 把「百轮守护」先关再开（约 2 秒，不断网关），即可立刻看到标题旁的新版本号（如 `v1.3.8`）与最新界面。

详见 [Magpie 插件更新说明](https://usemagpie.ai/docs/zh/plugins)。

## 快速管理（图形界面 & 命令行双支持）

### 1. Magpie 图形界面操作
- **可视化配置面板**：打开 Magpie 主窗口 → 左侧边栏点击 **「百轮守护」**，可直接切换启用/暂停、压缩或交接模式、触发轮数阈值及生效供应商。
- **一键启用 / 关闭 / 卸载**：打开 Magpie → **扩展 › 插件**（或 **设置 › 插件 › 已安装**）→ 在 `xingchi-turn-guard` 行直接拨动开关启停，或点击移除卸载。

### 2. 命令行一键操作
```bash
# 安装并启用
./ctl.sh install

# 查看状态与微秒级耗时统计
./ctl.sh status

# 临时关闭 / 重新启用
./ctl.sh disable
./ctl.sh enable

# 切换为「轻量新会话交接」模式（85 轮触发，保留最近 12 轮）
./ctl.sh mode handoff 85 12

# 切换回「锚点摘要压缩」模式（85 轮触发，保留最近 30 轮）
./ctl.sh mode checkpoint 85 30

# 为 Pirten 等「按调用轮换」供应商写入 / 清理 HTTP 会话轮换请求头模板（热加载生效）
./ctl.sh sync-headers pirten
./ctl.sh clear-headers pirten

# 生成干净的可分享离线分发包（自动排除 .DS_Store / .git 等无关文件）
./ctl.sh pack

# 干净卸载（清除 Magpie 内全部注册项、选项与备份引用，不留任何残留）
./ctl.sh uninstall

# 彻底卸载并连同本插件文件夹自身一并删除
./ctl.sh uninstall --purge
```

## 开源协议

MIT License，不含任何私有密钥、账号凭据或本地绝对路径，可直接公开上传至 GitHub 或打包分享。
