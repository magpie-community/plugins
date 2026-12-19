# magpie-fusion

Lead/sidekick 融合插件：**写受限的 lead 会话**负责规划、状态与验收，**执行者（sidekick dynamic workflow run / 子代理）**负责实际动手；Brief 冻结与收据门禁在插件侧，token 预算刹车**默认关闭**（只计量，不拦派发）。

- 版本：`0.11.4`（**0.11.4：delegation_lane 默认 `"workflow"`→`"agent"`**——CreateWorkflow 确认窗使 workflow 车道无人值守不可达，且 agent 车道的前置（allow_agent_tools、P1-D 归属探针、advisory subagent readout）均已就位；车道只决定 delegate 响应的指引文案，CreateWorkflow 契约与插件行为不变，显式设回 `"workflow"` 仍是合法取值。**0.11.3：overlay 悬浮窗线整体拆除**——用户 2026-11-18 决定：界面终态 = 供应商选择器里的 Fusion 条目 + 网关设置页，面板/细条/独立按键全部移除。① 删除 `hostpatch/overlay.js`、`hostpatch/inject-main.cjs`、`hostpatch/ui-prefs.mjs` 与四个浮层测试文件；`bridge-actions.mjs` 的 `readPrefs`/`writePrefs` 一并退役（七动作 + `patchStatus`），它仍是程序化动作面。② `patch.mjs` 只留 `status`/`uninstall`（install / dry-run / sidecar-only 退役——没有载荷可装）；新增 `hostpatch/uninstall.mjs`：默认 dry 打印，`--yes` 才把 app.asar 换回最近的 `app.asar.bak-fusion-*`（先留 `.pre-restore-*` 安全副本）。③ 版本面 `0.11.3`：`.zcode-plugin/plugin.json`、`mcp/server.mjs`、`bridge-actions.mjs`（`HOSTPATCH_VERSION`）；`patch.mjs` 的版本改读 manifest。④ 测试：四个浮层文件删除（HEAD 中 53 条 `test` 声明）、bridge 里 3 条 prefs 用例移除，`hostpatch-usage-probe.test.mjs`（5 条）与 `hostpatch-uninstall.test.mjs`（4 条）补位；bridge 版本断言改为「实际文件集 + manifest 相等」，全量 **554 通过 / 0 失败**。⑤ 未动真实 app.asar / provider_config.json、未跑真注册。**0.11.1：浮层头部的品牌图标**——两个相叠的圆（大圆 = 主力 lead，小圆 = 副手 sidekick），置于标题前、状态点原样（状态信号不挪）。① **家规不变**：图标按本仓规则用 `document.createElementNS` 逐节点构建，不用 zusage 那种 markup 字符串（SVG 元素必须走 SVG 命名空间，普通 createElement("svg") 造出的是未知元素）；`aria-hidden="true"` 纯装饰，stroke `currentColor` 随 `--fg` 继承，applyTheme + `:host` 重置下深浅主题自动正确。② **幂等**：头部只在 IIFE 顶层构建一次，render() 只改文本；二次注入被版本守卫拦下，绝不追加第二个图标。③ **立即可见**：`node hostpatch/patch.mjs sidecar-only` 对齐 sidecar 版本即生效——注入行是动态 `import`，宿主每次启动从磁盘读 loader，无需重写 384 MB asar。④ 版本面八处同步 `0.11.1`；测试 **537 → 540** 全绿（新增 3 例：头部顺序/图标几何行为例、同 context 二次注入不重复例、SVG 源码钉死静态例），RSI runner 24/24，`validate-manifest` exit 0。**0.11.0：宿主侧子代理工具活动的只读、按父会话、按时间窗的 advisory 读数（P1-4 替代路径，裁决中立）**。① **默认关闭**：config 新键 `subagent_evidence: "off"|"advisory"`（默认 `"off"` = 零宿主查询、载荷通常无该块；**仅当 config 不可读时**出现带 `config_unreadable` note 的降级块——0.10.x 行为不变）；默认值走 `OMIT_DEFAULT_KEYS` 不落盘，回滚到 0.10.x 仍能加载 config.json。② **作用域**：子会话按 `session.parent_id = ?` **且** `session.task_type = 'subagent_child'` 解析（785/1108 个父 id 在 `session` 里没有行——绝不要求父行存在；同父下的 `workflow_child`/`selection_side_chat` 不纳入；`trace_id` 可跨约 275 个会话，不作作用域键）；工具调用只认 `started_at` 落在 [上次进入 DELEGATED, 现在] 内的行（开始时在窗外、结束在窗内的调用排除），命令原文经 `part.data.callID` join、新者胜。③ **载荷纪律**：只回计数、id 与截断命令（≤200 字符，`command_truncated` 标出被截断），`state.output`/stderr/stdout 一律不返回（可能含密钥、撑爆 MCP）；被截断的 argv 仍可能含密钥，该块只作 advisory 展示、永不作为证据；调用上限 200（保留**最新**）、会话上限 500，`part.time_updated` 缺失时按 id 排序并记 `part_time_updated_missing`。④ **裁决中立**：块只挂在 `stats.subagent_evidence`，verdict/gaps/state 与 off 深相等（测试钉死）；每一条 return 路径（accept、indeterminate、accepted_unverified、gate_rework 的 `details.stats`）都继承；宿主表/列缺失回具名 `available:false`（`host_session_table_missing`、`host_session_parent_id_missing`、`host_tool_usage_column_missing:started_at`、`host_db_unreadable` 等），无子会话是合法空结果。⑤ 版本面八处同步 `0.11.0`；测试 **521 → 537** 全绿（新增 16 例：无跨会话泄漏、混合父会话只取 `task_type='subagent_child'`、四种 schema 降级 + 查询抛错报 `host_db_unreadable`、off/advisory 深相等裁决中立、坏宿主裁决不变、`gate_rework`/`accepted_unverified` 携带块、合法空结果、无 DELEGATED 转换、config 不可读降级块、incomplete 行（含 status `error`）、窗口边界、join 失败四形态、`part.time_updated` 缺失、config 校验/默认不落盘、最新调用优先的 cap/截断，以及 p0 的门禁集成例），RSI runner 24/24，`validate-manifest` exit 0。**0.10.3：`parser_failed` 证据放宽、TAP 指令排除、per-command 去重**。① **`parser_failed` 放宽（rework）**：声明了 parser 且**无 baseline** 的命令，此前只有 `failed > 0` 才返工；reporter 不打 `fail N` 汇总（或汇总与点名行矛盾）时，点名了至少一个**非指令**失败 id 同样返工——TAP `not ok N - name` / spec `✖ name (1.2ms)` 行本身就是证据，计数只是汇总。`failed > 0` 沿用原句式；无计数时文案如实写「未报告失败计数」、`fail 0` 与点名矛盾时如实报 `failed: 0` 与点名数量，`failed` 原样保留（`null` 仍是 `null`，`null≠0`）；extras 增 `receipt_id`（与 `exit_nonzero`/`baseline_exit_conflict` 同形），`!wanted.baseline` 与「同收据已报 `exit_nonzero` 不重复报」两个原条件不变。② **TODO/SKIP 指令排除（门禁与 phase-0 两端同时）**：抛异常的 `{todo:true}` / `{todo:"not ready yet"}` 测试产出 exit 0 + `fail 0` + `not ok 1 - todo test # TODO`（TAP；带 reason 时是 `# TODO not ready yet`）或 `✖ todo test (1.0151ms) # TODO` / `✖ todo with reason (1.4432ms) # not ready yet`（spec reporter 用 reason **替换** tag），按协议就是绿（node 记在 `todo`/`skipped`）；门禁 `parseTestCounts` 与 `sidekick.dwf.ts` 的 `parseFailingIds` 用同一组正则（TAP 认**未转义**的 `/(?<!\\)#\s*(?:TODO|SKIP)\b/`（i），spec 认「时长之后跟 `#`」；裸 tag 规则只对**不含时长**的行生效）先剥指令再取名字，只剩指令的行整条丢弃——否则放宽后的触发会让绿仓永远返工；**名字里带 `#` 的真失败仍算 id**（TAP 把名字里的 `#` 转义成 `\#`，spec 把它原样打在时长之前，只有时长之后的 `#` 才是指令），否则「无计数 + 真失败」这一形态会假绿；旧冻结基线若含指令 id 只会成为超集（`newFailureIds` 的安全方向）。**诚实边界**：node 的 spec reporter 把测试里的 `console.log` 原样**不加前缀**打进输出，绿测试打印出 `✖ name (…ms)` 形状的普通文字会被读成失败 id——验收命令优先用 TAP reporter（或避免这类打印）；另外 spec 的 todo 若带**字符串 reason 且时长 falsy/缺失**，会打成 `✖ name # <reason>`（既无 TODO token 也无时长），这一形态**不排除**、按 rework 处理（实际时长都是正数，属理论边界）；vitest/jest 的 `FAIL`/`●` 只在真失败才出现是**假设**（按各自 reporter 的常见输出），不是核实过的事实。③ **per-command gap 去重**：去重键由 `code+path+receipt_id` 扩为 `code+path+receipt_id+command`，同一 order 里两条各自失败的验收命令不再互相吞掉（`parser_failed` / `parser_indeterminate` / `baseline_new_failure` / `baseline_unavailable` / `forbidden_action` / `untrusted_world_run` 一并受益；没有 `command` 的 gap 行为完全不变；键用 payload 里 160 字符截断后的命令文本，只差截断之后部分的命令仍会合并）。④ **`cost_estimates` 注释**：`estimateSavingsVsLeadSolo` 注明是「同工作同 token」假设下的估算（真实 lead-solo 的 token 分布可能不同），纯注释、零行为。⑤ 版本面八处同步 `0.10.3`；测试 **510 → 521** 全绿（A5–A14：无计数点名、spec 变体、全绿不可数仍是 `parser_indeterminate`、`fail 0` 照旧 accept、双命令各出一条 gap、`fail 0` 与点名行矛盾、TODO/SKIP 四种指令形态端到端 + 单元、A12 真失败不被指令过滤误杀、A13 两条不可数命令各留一条 `parser_indeterminate`、A14 名字里带转义 `\# SKIP` 的真失败不被过滤；`gate.test.mjs` 追加 phase-0 与门禁在四种指令形态 + 两种名字带 `#` 形态上的一致性断言），RSI runner 24/24，`validate-manifest` exit 0。**0.10.2：`parser_failed` 与 errored-baseline fail-closed；baseline 改按最新可计数收据裁决**。① **`parser_failed`（rework）**：声明了 parser 且**无 baseline** 的命令，**最新可计数**收据的输出报 `failed > 0` 即返工——非把关包装器（`cmd | tee`、`cmd > log`）报的是自己的退出码，exit 0 而计数里有失败此前会滑过；文案带该收据自己的 `exit_code`、`failed: N` 与最多 3 个失败 id（未点名时写「N failing test(s)」），同一收据已报 `exit_nonzero` 时不重复报（一个失败收据只给一条 rework 指引）。② **errored phase-0 → 单条 `baseline_unavailable`**：`baseline_json` 条目带非空 `error`（`sidekick.dwf.ts` catch 的 `{failing_ids: [], error: "…"}`）不再是「phase 0 全绿」，按 `baseline_unavailable`（indeterminate，extras 带错误原文）fail-closed，**只报这一条**并跳过失败 id 比对与 `baseline_exit_conflict`（两个 indeterminate 会互相矛盾）；`error` 为空/纯空白才等同于无错。③ **baseline 裁决改用最新可计数收据**：N3 与失败 id 比对同源，更新的不可数收据不再抹掉较早可数收据点出的新失败（此前可静默 accept）；最新一条不可数而较早可数 → `parser_indeterminate`（较早证据不能替代最新一次运行）。④ 版本面八处同步 `0.10.2`；测试 **498 → 510** 全绿，RSI runner 24/24，`validate-manifest` exit 0。**0.10.1：sweep 收口波 —— `baseline_exit_conflict`、spec reporter id 对齐、`baseline_unavailable` fail-closed、Windows 锁 EPERM 重试**。① **`baseline_exit_conflict`（最窄触发）**：baseline 命令 + **最新**收据 exit≠0 + 输出**可计数** + 失败 id 集**为空** → `indeterminate`；`failed>0` = reporter 没点名（换 `--test-reporter=spec`/tap 重跑）、`failed==0` = 计数全绿但退出非零、`failed` 未报告则文案如实说未报告——三者都不是 pass、也不是可证明的回归，指引是**重跑**而不是返工。② **spec reporter id 对齐**：门禁与 `sidekick.dwf.ts` phase-0 的失败 id 解析同时认 `✖ name (1.2ms)`（剥时长；`✖ failing tests:` 这类无时长段标题不算 id，带时长的同名测试仍算），两边对同一份输出给出同一组 id，spec-frozen 基线不再把每个既有失败误判成 `baseline_new_failure`。③ **`baseline_unavailable` 真正接线**：该命令无基线条目、也无顶层 `failing_ids`/`failures` = 没有基线数据 → `indeterminate`（fail-closed）；`failing_ids: []` 仍是「phase 0 全绿」的有效数据，不冒充缺失。④ **Windows 锁 EPERM/EACCES 重试**：`wx` 建锁的 EPERM/EACCES 与 EEXIST 同属争用，走同一有界重试预算并最终报同一个 `config_locked`（两写入者用例此前约 2/11 偶发失败）。**文档**：actor 会话 hook 覆盖给出 2026-11-17 本机实测结论（一个子代理会话、一次 Bash 调用：宿主 `tool_usage` 有行，fusion.db **0 事件 0 收据**；主会话每次 Bash 均触发 PostToolUse）并删掉旧的「子代理收据记 `receipt_orphan`」说法；TODO-2026-11-15 P1-4 改写为「受阻 + 只读替代路径」（宿主 `tool_usage` 的 `sess_subagent_*` 行按 `trace_id` 归父会话，命令原文仍需 `part.data.callID` join），复选框保留未勾选。测试 **510 例全绿**（0.10.0 时 492，+18）；RSI runner 24/24；`validate-manifest` exit 0。**0.10.0：borrow-design 四波收口（Devin Fusion + dsh-model-fusion 借鉴实施）**。**P0 验收与证据核心**：`review_only` 零机检诚实模式（无冻结命令 → `verification:"unverified"`，不再走「所有命令 exit 都判」保守回退）；`check_command_unavailable` 判别（POSIX 126/127 或 win32 `MODULE_NOT_FOUND`/`Cannot find module`/`not recognized` → 专属 gap，`fusion_rework({checks})` 修正命令文本不占 `max_rework`）；`acceptance_commands[].parser`（node-test/vitest/jest 计数，无计数结构 `indeterminate` 不假绿）；`baseline:"no-new-failures"`（phase 0 冻结失败 id 集，越出即 rework；**0.10.0 收口修正：baseline 命令豁免 exit-0 证明**——真实失败 runner exit 1 是预期形态，裁决是失败 id 比对，豁免 `exit_nonzero`/`receipt_failed`/`command_mismatch`，从未运行仍是 `command_mismatch`）；`definition_paths[]`（字节冻结 + `definition_tamper`）；coverage 五段式三方核对（lead reviews ↔ coverage ↔ receipts，`UNRESOLVED` 非空阻断）；`fusion_read_evidence`（receipt_bodies 侧表分页读收据原文，旧收据 `unavailable_body` 不伪造）；`forbidden_actions[]`；TIMEOUT 重试必须带 `inspection_note`。**P1 观测/成本/协议**：`cost_estimates`（`estimated_savings_vs_lead_solo` + `cache_expiry_reread_estimate`，纯展示估算、null≠0）；usage purpose 维度（query_source → conversation/compaction/review/routing，不可得全 null）；`budget_usd`（十进制字符串，与 `budget_tokens` 任一触发 degrade/stop，成本按**会话作用域**估算——FIX 2 修正了误用全库Lifetime spend 的缺陷，fusion_on/auto-on 前置闸同样 USD-aware 并点名真实原因）；事件 `cause_id`（payload 级、无 schema 迁移，`causal_chains` 因果链）；`stage_brief`（本轮阶段说明，不进 digest，`brief_appended` 事件）；`fusion_rework mode:"dictate"`（逐字补丁，占 max_rework）与 `escalate:"takeover"`（换执行者不放宽验收）；`delegation_lane` 配置。**P2 模式与入口**：`mode:"explore"` 只读探索车道（explore.dwf.ts，1–12 段 path:line 引用由插件从磁盘逐条回填核对，编造即 `blocked`）；auto-on（无活跃任务时 `fusion_delegate` 自动承担 fusion_on，`auto_on` 事件）；`pair_profiles[]` 版本化（digest/quality/调参项）；写闸运行时自检（SessionStart 探针 + canary deny → `write_guard_verified`，滑过 → 红警告）。**P3 文档**：`docs/COMPATIBILITY.md`（C1–C15 硬契约 + 降级表 + 升级 runbook）与 `docs/BENCHMARK.md`（预注册评测协议，非结果）。**收口修正**：gate 注释/receipt_class_mode 残留清理；RSI 语料 r07b/r16 对齐 P0-1 语义并新增 r21（24/24 全绿）。测试 **492 例全绿**（0.9.4 时 411，+81）；RSI runner 24/24；`validate-manifest` exit 0。**0.9.4：sidekick 的写入变成可引用收据**。`workflow/sidekick.dwf.ts` 原本就有一条 `git status --porcelain`，但它只喂 gate 的 `dirty` 与验收员提示词，**不进返回体**，且把重命名行读成 `old -> new`。现在那条命令的结果同时进 run 的返回值：`changed_paths`（剥掉 porcelain 状态码前缀、`R  a -> b` 取新路径、去 CRLF、空树给空数组、超 4000 字符按整行截断）与 `receipt_error`（命令本身失败时带 stderr 尾部）。`changed`（实现者自称）与 `changed_paths`（工作树事实）并列，accept 侧终于有机器可读的写入清单；**gate 仍不据此判越界**，越界判定照旧走 evidence 形态，这条只是把事实暴露出来。顺带丢掉旧命令的 `output:{tail:8000}`，`dirty` 因此看到完整 porcelain。测试 **411 例全绿**（+1 条不变量：脚本文本里必须存在该命令与两个字段）。**0.9.3：`patchStatus` 不再误报版本漂移**。asar 里注入的不是代码而是一行动态 `import("file:…/hostpatch/inject-main.cjs")`，loader 每次启动都从磁盘读，所以 sidecar 记的版本号证明不了运行时行为；旧实现把「sidecar 版本 ≠ 当前 `HOSTPATCH_VERSION`」直接判成 `version_drift`，于是每升一次常量都要重打 384 MB 的 asar 才能消警，而运行中的宿主独占 asar、`install` 必 EPERM。现在从同一趟扫描里带回命中行、取出 `import` 目标路径：目标等于当前插件根的 loader → **不报漂移**，版本旧只记一条信息性 `sidecar_stale`；目标不一致（换了插件根 / 行指向别处）才报 `version_drift` + `plugin_root_moved`；读不出目标（裸 marker 等老格式）沿用旧的版本比较，不猜「没事」。返回体新增 `injectionTarget`；`drifted` 现在由「版本不一致 ∨ 根移动 ∨ 行目标移动」三者共同决定。验收：`node --test test/*.test.mjs` **410 例全绿**（0.9.2 时 405，+5：漂移修复 4 条 + 防复发守卫 1 条；守卫扫 `test/` 全部 .mjs，禁止出现与 manifest 相同的 semver 字面量，命中报 file:line，`version-literal-allowed` 可豁免——升版模拟到 1.0.0 与 2.10.3 均 410/410），`patchStatus` 对活宿主实跑得出 `drifted:false` + `notes:["sidecar_stale"]` + 正确的 `injectionTarget`。**0.9.2：订阅制成本口径 + lead 只读闸的引号剥离修复（升级自 0.9.1）**。① **订阅制成本口径**：`config.json` 新增 `subscription_providers: string[]`（默认 `[]` = 与 0.9.1 **数值**一致，只多三个常驻字段：每组 `subscription:false`、`subscription_tokens:0`、`subscription_models:[]`；空数组按内容比默认值、不落盘，回滚到 0.9.1 只需删该键）。列进去的 provider，其模型（`<provider>/…` 第一段命中；裸 id 取该行 `provider_id`）按 **0** 计入 `estimated_cost_usd`，token 累加进 `subscription_tokens`、来源模型列在 `subscription_models[]`——`fusion_status` / `fusion_budget` 顶层与 usage 块都带，面板成本 chip 的 tooltip 在 `>0` 时加一行点名，chip 文本与布局不动。`cost_estimated` 语义不变（仍有按 token 计价的部分才可能为 true，订阅组不计入 `cost_unmatched`）；**不替用户猜哪家是订阅、不编价格**，不写这条配置就是旧数字。② **lead 只读闸的引号剥离修复**：`lead_bash_write` 的变异扫描改为**先剥引号再判**（引号体换占位符，与门禁 redirect 解析器同一思路），`grep -n "a|b -> c" f`、`rg 'a\|b'`、`grep -e "p|q"`、`sed -n`、`awk` 的模式参数一律按数据（`git grep` 与 `-e`/`--regexp` 同理），旧实现因 `|` 把搜索段切在引号中间而把 `->`/`rm`/`tee` 读成写操作；反例（`> f`、`>> f`、`sed -i`、`cat a | tee b`、`bash -lc "… > f"`、`python -c "open(...)"`、`awk '{print > "out"}'`）仍判写。③ **版本面六处同步 0.9.2**：`.zcode-plugin/plugin.json`、`mcp/server.mjs` 的 `serverInfo.version`、`hostpatch/overlay.js` 与 `hostpatch/inject-main.cjs` 的 `VERSION`、`hostpatch/bridge-actions.mjs` 的 `HOSTPATCH_VERSION`（sidecar 版本由它写入）、以及市场清单 `plugins/marketplace.json` 的 `version`（仓外文件，归属见上文「归属」段）；测试 pin 同步 6 处（`core.test.mjs` ×2、`panel-v05.test.mjs`、`settings.test.mjs`、`config-lock.test.mjs`、`hostpatch-bridge.test.mjs`）。验收：`node --test test/*.test.mjs` **405 例全绿**（0.9.1 时 398，本轮 +7：订阅口径的 pricing/config/探针/端到端各一例 + 面板行为一例，引号剥离一例 + 其复审跟进一例），`scripts/validate-manifest.mjs` exit 0。**复审收紧（P1-1/P1-2/P2-1，同一轮内修完）**：引号剥离不得隐藏仍会执行的东西——解释器白名单补上 `cmd`/`powershell`/`pwsh`（`-Command` 不是 `-c` 形状，且 `-NoProfile`/`-ExecutionPolicy Bypass` 这类开关会挡在中间）、`"$(…)"`/反引号/`eval` 的体回填、以及「重定向黏在模式 token 上」（`grep p>out`、`rg pat>>log`、`grep -e p>out`）不再被整 token 抹掉；13 条旧版可拦的形态全部仍判写（`test/hooks.test.mjs` 的「B1 follow-up」用例钉死），差分见 `git show d400101:src/hooks/common.mjs` 对比：`old=true → new=false` 只剩 10 条，全部是本次要修的读命令误报。**注**：注入（`patch.mjs install`）与 asar 未在本轮执行——`inject-main.cjs`/`bridge-actions.mjs` 的改动要宿主重启才生效，在此之前 `patchStatus` 会报 `version_drift`（这是诚实结果，非故障）；`overlay.js` 走 `pumpWindow` 热重载，面板改动即生效。**0.9.1：0.9.0 复核后的三处修正**。① **`fusion_pair` 不再回显没有落盘的 lead**——只有 task pair 真的被写（`apply_to_task:true` 且有活跃任务）才回 `lead_model`，否则回 `lead_model:null` + 新增的 `lead_recorded:false` + 一条备注，`no_active_task` 的 `pair_applied` 事件也只带 sidekick；纯预算调用（没有 task 可写）同样按这条口径，不再把「调用方传了但谁都没存」的值报成 `lead_source:"recorded"`。② **面板「回退配对」只写 sidekick**——`pairs.jsonl` 的历史行可能带着旧 lead，转发进 `writePair` 就等于重新写 `config.lead_model`，现在回退只提交 `{sidekick_model}`，面板因此再也碰不到 lead。③ **桥清掉「文件里已记录且等于新 sidekick」的 lead**——旧行为只是跳过 patch，把 `lead == sidekick` 的 config 与历史行原样留下来（正好是每个读者都拒绝的那个值），现在与 `src/pending-pair.mjs` 同一规则直接清空；调用方显式传入的 lead 等于 sidekick 时仍只做到「不存、保留文件原值」。**0.9.0：Lead 改为宿主观测值，面板不再切模型**。① 面板的 Lead 行是**只读读数**——显示宿主当前会话模型与一行提示，**没有下拉、没有 ⇄ 互换**；切模型是宿主自己的模型选择器的职责，面板只应用 Sidekick（Apply 的可用条件 = 有 Sidekick 选中）。② `fusion_pair` 的 `lead_model` 变为**可选**；`lead == sidekick` 不再报 `pair_conflict`，改为成功并返回 `same_model:true`，且不记录 lead（lead 相等不是一对，且 lead 现在是观测值）。③ `fusion_status` / `fusion_read_state` 的 `pair` 增加 `lead_source: "observed" | "recorded" | "unknown"`：`observed` 是从宿主 `model_usage` 该会话最新 `main_turn` 行读到的 provider/model（只读 DB），`recorded` 是 config 里的历史值（0.8.x 文件回滚兼容，`recorded_lead_model` 带出原值），`unknown` 表示两者都没有；`pair.lead_model` 因此是**观测到的**值，不是插件设置。④ `pending-pair.json` 不再写 `lead_model`（只有 `{sidekick_model, at, source}`）；旧文件里 lead == sidekick 不再被判 `pair_conflict` 卡在盘上，而是丢掉 lead、记一条 note 后正常生效并消费文件。⑤ `ui-prefs.json` 删除 `pendingLead` 键（旧的带键文件在下一次归一化时静默丢弃该键）。⑥ **决策留档**：`writeConfig`（v0.6 交接动作）仍会把 lead 写进 `pending-pair.json`，面板从不调用它。**0.8.4：brief 路径根 lint**——`allowed_paths` 与 `acceptance_commands[].args` 里像路径的参数都按冻结的 `brief.cwd` 解析，插件根写法（如 `src/x.mjs`）现在在 `fusion_delegate` 阶段直接报 `path_root_mismatch` / `acceptance_path_root_mismatch`，消息给出实际存在的路径与应改成的写法；待创建的新文件、绝对路径、glob、含 `..` 的条目一律不拦，匹配到两处及以上只回一条 `path_lint` 提示、不报错。**0.8.3：实机验收暴露的六处真缺陷 + 一条文档澄清**（证据见 `D:/ZCodeData/workspace/666/todos/TODO-2026-11-16-fusion-live-defects.md`）。① **P0 run 归属带派发纪元**：`REWORK→DELEGATED` 现在连同 `run_id` 一起清掉 `created_run_id` / `created_run_call_id`（同一事务，事件记 `created_run_cleared`）；`TIMEOUT→DELEGATED` 也清同一对指针——call-id 联结不带纪元，超时重试会把刚超时的 run 重新认回来。`fusion_read_state` 的解析与晋升都带 `sinceMs`（本任务最后一次进 `DELEGATED` 的时刻），**晋升的 run 一律是 host 查询真正返回的那个**——查到的 id 与依据不同就采用新 run 并把 `tasks.run_id` 改指向它（`dispatch_observed` 里同时记下被替换的 `basis_run_id`），旧 run 再也不能被当成这一轮的派发（实机 task_635dd244：`seq17` 清掉 `run_id`，`seq23` 仍用旧 stored run 晋升，而跑绿的是另一个 run，因此收据被永久判 stale）；`resolveTaskRunWithHost` 的 `created_run_id` 分支与 `findRunForTaskResult`（晋升路径）共用同一个判定：run 时间不可解析时，只有任务**已两次**进过 `DELEGATED`（真发生过 rework）才 fail-closed；首次派发保持「不可证伪即采纳」，否则无时钟 host 连第一轮都解析不出 run。② **门禁的重定向扫描不再读引号内的文字**：`node -e "const f = (a) => { return a; }"` 里的 `=> {` 不再被当成写目标（原先报 `path_out_of_scope: …/{`）；**没有**「跳过 `-e`/`-p` 后面那个参数」这种粗暴规则，`sed -i -e 's/a/b/' file.txt`、`cp -p a b` 的真目标照旧检查，引号包起来的重定向目标（`> "out.txt"`）也照旧解析，占位符嵌在 token 中间（`>"out".txt`）也按整词解析；但 `bash -lc "echo hi > out.txt"` 的引号体是 shell 源码，解释器 + `-c`/`-lc`/`-ic` 后面的那段会再扫一遍重定向（0.8.2 能看见 `out.txt`，0.8.3 的占位符扫描一度漏成 fail-open）。③ **文档澄清验收命令的路径语义**：验收命令的比对按 `sha256(normalizeCommand(命令))` 精确匹配、**不解析路径**（`path_out_of_scope` 这类改写范围检查当然解析路径，这句只针对验收命令），所以 `acceptance_commands` 必须是 argv 且能在 run 的 cwd 原样跑通（本机写绝对路径 `D:/ZCodeData/workspace/default/plugins/zcode-fusion/test/...`）；「优先绝对路径」是使用规则，不是门禁能力。④ **浮层展开不再溢出**：`applyPosition()` 按面板自己的 `top` 算出 `--panel-max-h`（`calc(max(160px, 100vh - top - 8px))`——`max` 下限是必须的：存下的 top 掉到视口底部时上限会变 0，面板量到高度 0，什么都不渲染；无位置时仍是 `calc(100vh - 96px - 8px)`），`.panel` 与 `.body` 都消费它，`setCollapsed()` 与视图切换各重测一次；**只读**，不写 `state.pos`、不 `savePosition`、不 clamp，拖动过的面板展开后状态行不会被挤出窗口）。**0.8.2 可选接入 SCNet 余额（只读、不拦）**：`fusion_budget({include_scnet:true})` 才读，默认关；**不加配置键**，触发就是这一次调用的入参。只复用**已经打开**的 `www.scnet.cn` 页面（CDP `127.0.0.1:9222`，页面内 `fetch('/acx/charge/flow/current-user-balance', {credentials:'include'})`），**绝不导航 / 开新标签 / 启动浏览器**，不读 cookie、不存凭据；没有这样的标签就是 `{ok:false, code:"cdp_unavailable"}`（或 `console_tab_missing`），读到了也只附在 `scnet` 字段，**不参与刹车**，整个读取共用一个 3.5 s 截止时间，每次 await 都跟计时器赛跑）。**0.8.1 从 zusage 1.5.19 搬三件**：① 用量刷新降载——面板收起或 `document.hidden` 时不再发 `readUsage`（闸门只在 `refreshUsage()` 一处，展开时补一次，桥侧 30 s TTL + 单飞缓存本就存在、未改）；② 证据缺席宽限——`no_session`/`timeout`/`probe_unavailable`/`bridge_timeout` 失败保留上次成功值最多 2 次连续失败或 60 秒（先到先清；60 秒从 bridge 响应的 `asOf` 起算，30 s 缓存命中不会把数据年龄说轻），chips tooltip 标「上次成功 HH:MM:SS」，`bad_args`/`disposed` 与真错误立即清空，换会话时计数与时间戳归零；③ 更新检查镜像回退——可选 `update_mirror`（https + `{repo}` 模板，空=关闭，本仓库当前未配镜像所以仍是 unknown），只有网络类失败（fetch 抛错 / 5xx / 超时 / 403/429 限流）才走镜像，**404 永不回退**，结果带 `source:"github"|"mirror"` 与 `mirror:boolean`；镜像 URL 由 `guardedFetch` 的显式解析允许列表把住（https、无 userinfo、host 必须等于解析出的模板 host、`redirect:"manual"` 防重定向越权），不发送任何凭据）。**0.8.0 对齐 Devin 原版**：① 撤默认治理——`budget_tokens` 默认 `0`（只计量不刹车）、`allow_agent_tools` 默认 `true`（子代理即执行者）；② **brief 解冻**——已有工单后再改 brief 不再抛 `brief_frozen`：任务在 `DELEGATED/DISPATCHED/REVIEWING` 时由 `fusion_delegate` 新建 order 修订（`revision+1`，旧 order 标 `superseded`），发 `order_rework`（带新 `order_id`，作收据 cutoff）与 `brief_refrozen`（`cause`/`diff`/`relaxed_verbatim`），**自身不产生 rework 事件**（修订计数是独立的 `brief_refrozen` 事件数；`fusion_rework` 按**真实 rework 轮次**判耗尽——只数未标 `consumes_max_rework:false` 的 `order_rework` 事件，brief 修订因此完全不占 `max_rework`）；`PAUSED` 下要先 `fusion_on`（PAUSED→PAIRED/`BRIEFED`）再重冻（PAUSED 直接 delegate 报 `invalid_state`），`NEEDS_DECISION/TIMEOUT` 仍要先显式收口；被 `superseded` 的 order 拒绝验收；③ **接管**——新工具 `fusion_takeover`：`takeover`/`takeover_end` 是**事件**、不改任务状态，接管期间 lead 可写、lead 收据记 `order_id NULL`（可审计、门禁不可见），`fusion_accept` 照常可用；④ **续跑**——`fusion_delegate` 返回 `next_action: create | resume | amend`，`resume` 复用已停止/Interrupted 的 run 且**不写任何状态**（零 transition），`amend` 用 `AmendWorkflow` 承接已完成 run 的缓存；新增 `handoff`（lead 压缩上下文，按整段截到 40000 字节、不进 digest）；⑤ **按对调优**——`pair_profile: auto|frontier|balanced|cheap` 只改 `instructions` 文本（不进 digest）；⑥ accept 默认严格，显式 `strict:false` 才把 indeterminate 收为 `accepted_unverified`（任务终态 `ACCEPTED_PARTIAL` + `accept_unverified` 事件，绝不声称已验证）；schema v7（`briefs` 增 `handoff`/`handoff_bytes`/`handoff_omitted`/`pair_profile`/`relaxed_verbatim`）；工具面 11 → 12）。**0.7.1 状态机接线 + 异步桥**：`DELEGATED→DISPATCHED` 由 `fusion_read_state` 在 run 可证实时晋升并在同一事务归零 `wait_count`（派发纪元）；`reconcile` 在 `wait_count>2` 且 run 查不到时把任务停进 `TIMEOUT`（`reason:"run_missing"`），查 run 改三态 `found|missing|error`，`error` 永不当作「没有 run」；`fusion_delegate` 对 `TIMEOUT` 复用已冻结 Brief 重派（`TIMEOUT→DELEGATED`）；`fusion_accept` 允许从 `DISPATCHED` 验收（`DISPATCHED→REVIEWING→ACCEPTED`）；Stop hook 也拦 `DISPATCHED`，并补上 `DISPATCHED→NEEDS_DECISION` 声明边；`patchStatus` 改为异步——asar 扫描移到子进程 `hostpatch/asar-scan.mjs`（父侧 `path+size+mtime` 缓存、失败回退进程内扫描并记 `scan_inline_fallback`）；用量 chips 改成一次 `sessionsUsage()` 分片聚合（1 主 + N 子会话从 1940 条语句降到 2 条，口径不变）；浮层设置视图可滚动（panel 视口上限 + 只有 `.body` 滚动）且状态行内联「上次应用 结果」。**0.7.0 宿主浮层成品化**：拖动与位置记忆、跟随宿主主题（`theme-zai-light` 也算浅色）、目录驱动的 Lead 下拉（绝不自动预选）、九项设置视图、宿主 DB 用量 chips（含 `parent_id` 子代理）、配对历史 / 回退 / 互换、更新检查（404 = 无法匿名确认 release，不伪装已是最新）、中英双语、`overlay.js` 热重载（带 `dispose()` 与世代守卫）、桥抽成可单测的 `hostpatch/bridge-actions.mjs`。**0.6.0 移除死面板，Sidekick 改由浮层落盘**：删除 `ui/`、`ui-src/`、`scripts/build-ui.mjs`、`src/panel.mjs`、`test/support/panel-page.mjs`；清单去掉 `ui.surfaces`；MCP server 不再注册 resources（`resources/list` / `resources/read` 一律 `-32601`）。浮层（宿主侧 overlay）选中 Sidekick 后写 `${ZCODE_PLUGIN_DATA}/pending-pair.json`（`{sidekick_model, lead_model?, at, source:"overlay"}`），插件在 `fusion_status` / `fusion_delegate` / `fusion_budget` 入口消费：合并写 config.json、更新唯一活跃 task 的 pair、记 `pair_applied`（source `overlay`）后原子删除；非法 JSON / 未知模型只记 note，不删文件、不抛错。历史：0.5.1 面板改用官方 MCP Apps 客户端；0.5.0 面板会话层重做 + `fusion_lead_hint`；v0.3 设置页 / `fusion_list_models`；0.4.0 判据与机检命令拆分；0.4.1 `world.run` 收据回读；0.4.2 收据尾部重定向规范；0.4.3 门禁只判验收与署名副作用）
- 状态：**已通过 CLI 安装并启用**（市场 `dev-zcode-fusion`，2026-11-14）；真实 CLI 会话已验证 MCP 工具注册与两个钩子（UserPromptSubmit 落盘、PreToolUse deny）。v0.3 设置页在本机做过 MCP 层实测；v0.6.0 的浮层握手是文件协议，已由 `test/pending-pair.test.mjs`（含跨进程单次生效）验证；v0.7.x 的宿主浮层与桥当时由 `test/hostpatch-overlay*.test.mjs` 与 `test/hostpatch-prefs.test.mjs` 验证；**0.11.3 已把这些文件随浮层一起删除**，保留的桥动作面继续由 `test/hostpatch-bridge.test.mjs`（临时目录夹具，含异步 `patchStatus` 的 `path+size+mtime` 热缓存与 `scan_inline_fallback`）、`test/hostpatch-asar-scan.test.mjs`（10 例，含 1 MiB 块边界的跨块 marker 与 CLI 退出码）与 `test/hostpatch-usage-probe.test.mjs`（`node:sqlite` 宿主库夹具）钉死；v0.8.0 的 brief 修订 / 接管 / 续跑 / handoff / pair_profile / strict accept 各自有断言；v0.9.0 的 Lead 改动由「面板 Lead 行只读、无 `<select>`、`switchModelConfig`/`applyLead`/`leadPick`/`pendingLead` 已消失」的静态断言 + `pair.lead_source: observed|recorded|unknown` 三例 + 「`fusion_on` 在无 `lead_model` 时仍成功」覆盖，`node --test test/*.test.mjs` 全绿（**405 例**）；v0.9.2 的订阅口径由 `test/usage-v05.test.mjs`（pricing 公式 + 探针载荷两例）、`test/config-lock.test.mjs`（配置层 + `fusion_status`/`fusion_budget` 端到端两例）、`test/hostpatch-overlay-behavior.test.mjs`（成本 chip tooltip 一例；该文件已于 0.11.3 随浮层删除）覆盖，引号剥离由 `test/hooks.test.mjs` 的 13 条正例 + 11 条反例覆盖，其复审跟进由同文件的「B1 follow-up」用例覆盖（13 条旧版可拦的必判写 + 16 条同类邻接 + 12 条仍应放行的读）。0.11.3 起浮层已整体拆除，桌面端实机只需验证供应商选择器的 Fusion 条目与网关设置页（不再有拖动/主题/设置十项/Lead 只读行）。未验证项见文末。
- 运行时：Node.js ≥ 22.5（使用内置 `node:sqlite`，零第三方依赖）
- 许可证：Apache-2.0

## 作为 Magpie 插件安装（magpie-fusion）

本仓库同时是一个 Magpie 插件包：根目录 `package.json` 的 `main` 指向
`gateway/plugin/index.mjs`，并把 Fusion（Lead + Worker）作为 Magpie 供应商
`fusion/*` 暴露（内置 `fusion/auto`，也可在侧边栏 Fusion 页面 / 供应商面板里配置组合）。

```bash
magpie plugin add github:lwj19959632901-alt/magpie-fusion
magpie plugin login fusion
```

也可以在 Magpie 的 **插件 → 发现 → Unofficial, on GitHub** 里找到 Fusion 直接安装
（仓库带 `magpie-plugin` topic）。安装后 `curl http://127.0.0.1:3425/v1/models | grep fusion`
应出现 `"id":"fusion/auto"`。详细说明与选项见
[gateway/plugin/README.md](gateway/plugin/README.md)。

## 安装（本地开发市场）

源码目录（可直接编辑）：

```
D:\ZCodeData\workspace\default\plugins\zcode-fusion
```

市场根目录（添加市场时粘贴这个目录，**不是**插件子目录）：

```
D:\ZCodeData\workspace\default\plugins
```

市场清单文件：`D:\ZCodeData\workspace\default\plugins\marketplace.json`（市场名 `dev-zcode-fusion`，只含 `zcode-fusion` 一个条目，`source` 为 `./zcode-fusion`）。该文件里的 `name`/`version`/`description` 与 `.zcode-plugin/plugin.json` 逐字一致；升级插件时两处版本要同步改。若清单被删除或路径变化，按同样的条目格式补回即可。

**归属（v0.9.2 明确）**：`marketplace.json` 是**工作区级**的插件市场清单，位于本仓**之外**（`D:\ZCodeData\workspace\default\plugins\` 目录下、与插件目录同级），因此**不在本仓版本控制内**（`git ls-files` 零命中），也**不搬进本仓**——搬进来就会有两份真源，升级时必然漂移。它由**手动维护的工作区配置**（这台机器目前就是本目录的这份文件）维护，读者是 **ZCode 自己的市场加载器**（`plugins marketplace add <目录>` 时读它），不是插件代码：仓内没有任何运行时路径读该文件（`src/` / `hostpatch/` / `mcp/` / `scripts/` 与 `test/` 全无命中），所以它缺失或格式坏掉**不会**影响插件运行，只会让「市场里看到并安装/刷新该插件」这一步失败——那时的降级行为就是 `plugins list` 里没有这个市场，按上面的格式补回清单再 `marketplace add` 即可。

### 方式 A：CLI（已实测，2026-11-14）

ZCode 自带 CLI 入口（桌面版资源目录内）：

```
node D:/ZCode/resources/glm/zcode.cjs plugins marketplace add "D:\ZCodeData\workspace\default\plugins"
node D:/ZCode/resources/glm/zcode.cjs plugins install zcode-fusion@dev-zcode-fusion
node D:/ZCode/resources/glm/zcode.cjs plugins enable zcode-fusion@dev-zcode-fusion
```

实测输出：`Added marketplace dev-zcode-fusion (1 plugins)` → `Installed plugin zcode-fusion@dev-zcode-fusion (0.1.0) [enabled]` → `plugins list` 显示 `skills: 1, commands: 1, hooks: 6, mcp: plugin:zcode-fusion:fusion`。命令面用 `commands list` 核对：实际注册名是 `/fusion`。

### 方式 B：桌面 UI

手动添加与安装（在 ZCode 桌面端完成，插件本身不自动注册市场）：

1. 打开 **插件市场 / Plugin Marketplace**。
2. 点击 **添加 / Add → 添加插件市场 / Add Plugin Marketplace**，粘贴上面的市场根目录 `D:\ZCodeData\workspace\default\plugins`，点 **添加 / Add**。
3. 打开 **个人 / Personal**，找到该市场（名 `dev-zcode-fusion`，以实际保存的名称为准）里的 **zcode-fusion**，核对描述与版本 `0.9.0`。
4. 点击 **安装 / Install**；安装后可在 **设置 → 插件 / Settings → Plugins** 管理。需要时手动启用。
5. 新建任务试用（旧任务可能保留旧的能力目录，不要用旧任务验证）。

更新已安装版本：

1. 在市场页的齿轮按钮打开 **市场源 / Marketplace Sources**，找到该开发市场，点 **刷新该市场 / Refresh this marketplace**。
2. 回到 **个人 / Personal**，打开插件详情点 **更新 / Update**。
3. 确认版本后在新任务里重跑验收提示。

「检查更新」（桥动作 `checkUpdate`）是**匿名**查询（不带 token、不读凭据），而本仓库 `lwj19959632901-alt/zcode-fusion` 是私有仓库，所以调用方拿到「无法匿名查询：仓库可能为私有」（`status:"unknown"` / `reason:"not_public_or_no_release"`）——**这不代表没有 release**，release 照常在发（v0.7.1 存在，带认证的 `gh api .../releases/latest` 可证）。

注意：源码改动不是热加载。修改 `hooks/` 或启用/禁用插件后，**新开一个会话**——插件 hooks 在会话启动时快照。第三方插件的 hooks 会执行本地代码，启用前先审 `hooks/`。

当前状态：**已安装并启用**。若在别的机器上重装失败，先核对市场目录、`marketplace.json` JSON 与相对 `source` 路径。

## 配置

### 设置页（v0.3）

清单里的 `userConfig` 会在宿主设置页渲染成表单，并通过 `${user_config.*}` 注入 MCP server env（`ZF_*` 前缀）：

| 设置项 | 类型 | 默认 | 注入 env | 落到 config.json |
| --- | --- | --- | --- | --- |
| `sidekickModel` | string | `""` | `ZF_SIDEKICK_MODEL` | `sidekick_model` |
| `budgetTokens` | number | `0` | `ZF_BUDGET_TOKENS` | `budget_tokens` |
| `maxRework` | number | `3` | `ZF_MAX_REWORK` | `max_rework` |
| `allowAgentTools` | boolean | `true` | `ZF_ALLOW_AGENT_TOOLS` | `allow_agent_tools` |

同步规则（P0-2/P0-3）：**服务启动时一次性**把非空 env 值写进 `config.json`，且**只写该键为空的情况**；之后 `config.json` 是唯一事实源，`loadConfig` 不再叠加 env——所以在工具里改过的值不会被一个旧 env 覆盖。env 全是字符串，布尔只认 `true`/`false`（`"false"` 解析成 `false`，`"0"`/`"yes"` 一律拒绝），整数只认纯数字（`1.5`/`-3`/`12abc` 拒绝）；非法值跳过并记原因，不写坏文件。

### Sidekick 交接文件（v0.6.0 交接；0.11.3 起无浮层）

插件不自带 UI，也**不再有宿主侧浮层**（0.11.3 整体拆除；用户 2026-11-18 决定，界面终态 = 供应商选择器里的 Fusion 条目 + 网关设置页）。旧的 Apply 路径作为**程序化动作面**保留在 `hostpatch/bridge-actions.mjs` 的 `writePair` 里：**与 `fusion_pair` 同一条写路径**（`src/config.mjs` 的校验 + 跨进程锁 + 原子写）写 `config.json`，追加一行 `pairs.jsonl`，再写下面的 `pending-pair.json` 作为 v0.6 交接兼容；它只提交 Sidekick，不写 lead。`hostpatch/ui-prefs.mjs` 与设置视图已删除。下面的文件格式与消费语义保持不变（`source` 仍写线格式 `"overlay"`，兼容既有调用方）。

```json
// ${ZCODE_PLUGIN_DATA}/pending-pair.json
{
  "sidekick_model": "scnet/SCNet-Max",
  "at": "2026-11-15T02:10:00.000Z",
  "source": "overlay"
}
```

- `sidekick_model` 必填；`at` 可选（回显到事件里）；`source` 必须是 `"overlay"`。**v0.9.0 起没有 `lead_model`**：写这份文件的动作面只写 sidekick，不把第二个（可能已经过期的）lead 写进交接文件。
- 消费点：`fusion_status` / `fusion_delegate` / `fusion_budget` 的入口。消费顺序是「校验 → 合并写 `config.json` → 更新唯一活跃 task 的 pair → 追加 `pair_applied`（`source:"overlay"`）→ 删除文件」。
- **恰好一次**：读、校验、删除都在 `pending-pair.json.lock` 锁内完成，多个进程（两个 server、server + hook）抢同一份交接时只有一个生效。
- **不猜**：多个活跃 task 时只写 config、不动任何 task（另一份交接文件可能属于别的会话），并记 note + 全局事件；终态任务（`ACCEPTED`/`ACCEPTED_PARTIAL`/`CANCELLED`）的旧 pair 是历史，绝不改写。
- **容错**：非法 JSON、缺 `sidekick_model`、来源不是 `overlay`、工作区目录里查不到的 **sidekick** id，都只返回 reason + note，**不删文件、不写配置、不抛错**；修好后下一次工具调用照样生效。
- **legacy 文件里 lead == sidekick（v0.9.0）**：不再判 `pair_conflict`。旧判定会把文件留在盘上，于是同一份「有毒」的 pair 让之后每次 status/delegate/budget 都失败；现在改为**丢掉 lead、记一条 note、照常应用并消费文件**（没有 lead 的 pair 是合法的）。
- **legacy 文件里 lead 未知（一直如此）**：只丢掉 lead 并记 note，sidekick 仍然生效。
- **本文件不是 Lead 的通道**：Lead 的显示与切换都在宿主自己的模型选择器里，插件只**观测**（`fusion_status.pair.lead_model` + `lead_source`）。

### Lead / sidekick 模型

模型 id **由用户在本轮对话里点名**，插件不做目录查询（MCP 侧没有 `ListModels`），也不提供默认模型。**v0.9.0 起只配对 sidekick**：`fusion_pair({sidekick_model})` 是主路径。Lead 是**最后一次主回合实际用的模型**（从宿主观测，**不是**宿主模型选择器当前选中的值）——旧浮层曾显示它（0.11.3 已删），`fusion_status` / `fusion_read_state` 的 `pair.lead_model` 报告它（并带 `lead_source: observed|recorded|unknown`），但插件既不设置也不切换它；要换 Lead 请用宿主自己的模型选择器。`lead_model` 参数仍接受（可选，只记到活跃 task 的 pair 上供审计/回滚），**与 sidekick 相同不再报错**：返回 `same_model:true` 且不记录 lead。配对只写配置；真正开始任务走 `fusion_delegate`——0.10.0 起无活跃任务时它自动带 `fusion_on` 全部语义（token+USD 预算闸、配对闸、`auto_on` 事件）；显式 `fusion_on({user_requested:true})` 是恢复/特殊场景手段（工作流必须由用户明确授权这一授权要求不变）。

`fusion_list_models` 只读解析工作区的 `.zcode/v2/provider_config.json` 给出候选清单（`{id, providerId, modelId, providerName, efforts[]}`），**不返回任何密钥**、不解析 `reasoningLevel.map`（那是宿主自己求值的 JS 表达式字符串）；文件缺失/损坏返回空列表 + `reason`，不崩。

配置文件：`${ZCODE_PLUGIN_DATA}/config.json`（原子写，缺失时用默认值）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `lead_model` | `null` | **v0.9.0 起是 advisory、只读**：`fusion_pair` 不再写它，门禁/brief/budget/delegate 都不读它。字段保留只为 0.8.x 文件的回滚兼容；真正的 Lead 从宿主 `model_usage` 的最新 `main_turn` 行观测（`pair.lead_source: observed`），观测不到才回落到这里的 `recorded` 值。 |
| `sidekick_model` | `null` | sidekick（workflow run）模型 id。 |
| `budget_tokens` | `0` | 本任务预算上限。**`0` = 不设限**（默认）：用量与成本照常统计，但没有任何 degrade/stop 闸；显式设正整数才开刹车。 |
| `degrade_ratio` | `0.8` | 达到该比例进入 `degrade` 档（建议并发 1）；仅在 `budget_tokens > 0` 时生效。 |
| `stop_ratio` | `1.0` | 达到该比例进入 `stop` 档，PreToolUse 拒绝派发类工具；仅在 `budget_tokens > 0` 时生效。 |
| `max_rework` | `3` | 超过后转 `NEEDS_DECISION`。 |
| `allow_agent_tools` | `true` | 允许 lead 调 `Agent`/`Task`（子代理即执行者，含动态工作流）。**默认打开**；显式设 `false` 才回到「只能走 fusion_delegate」的严格模式。 |
| `pair_profile` | `"auto"` | 委派指令档位：`auto` 按 sidekick id **子串**推断（含 `flash`/`mini`/`lite`/`eco`/`free`/`small` → `cheap`；含 `opus`/`pro`/`max`/`gpt-6`/`sonnet-5` → `frontier`；否则 `balanced`），显式值优先。子串匹配有副作用：`gemini` 含 `mini`，会被判成 `cheap`——要固定档位就显式设。只改 `instructions` 文本，**不进 Brief digest**（翻转档位不会被当成 brief 变更）。 |
| `execution_backend` | `"local"` | v0.1 只支持 `local`；`box`/`scnet` 会报 `backend_not_configured`。 |
| `subscription_providers` | `[]` | **v0.9.2 订阅制成本口径**：`string[]`，列出按套餐/台费计费的 provider（匹配模型 id 的 provider 段，如 `commandcode-goat`；大小写不敏感、去重）。命中者的 token 按 **0** 计入 `estimated_cost_usd`，并单列 `subscription_tokens` / `subscription_models[]`；`[]`（默认）= 仍按公开价表逐 token 计价（数值与 0.9.1 一致）。插件不猜哪家是订阅、不编价格；空数组不落盘。 |

### 存储归档（SCNet）

`storage` 块控制 Brief 元数据、验收报告与收据摘要的归档；默认只写本地：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `storage.backend` | `"local"` | `local` 写 `${ZCODE_PLUGIN_DATA}/archive/<task>/`；`scnet` 上传到 SCNet 家目录 `fusion/<task>/`。 |
| `storage.required` | `false` | `false`：归档失败记 `storage_degraded` 并继续；`true`：该次 accept 报 `storage_upload_failed`。 |
| `storage.aksk_file` | `""` | AK/SK 文件路径（形如 `{user,accessKey,secretKey}`）。**config 里不允许出现 `access_key`/`secret_key` 这类键**，出现即 `config_invalid`。 |
| `storage.cluster_id` | `""` | 区域必须显式 pin（如 `20091` 华中一区）；不写会报 `storage_not_configured`（缺区域 pin）；区域匹配到多个或零个 efile 时才是 `storage_region_ambiguous`，绝不按 token 顺序猜。 |

凭据来源只有两个：环境变量（`SCNET_USER` / `SCNET_ACCESS_KEY` / `SCNET_SECRET_KEY` / `SCNET_CLUSTER_ID`）或 `aksk_file` 指向的文件。日志与错误只出现变量名、区域 id 与 `~/` 相对路径，不出现 token/secret/完整家目录。

上传内容做最小化：`brief.<digest>.meta.json` 只放 task/order/digest/条数与 allowed_paths；`acceptance.<digest>.json` 只放 verdict/revision/stats/有界 evidence 与收据哈希；`receipts.<digest>.json` 只放 tool_call_id/exit_code/命令哈希/时间。**不传 requirements/acceptance 原文，也不传整份 prompt。** 只在 `verdict==="accept"` 且状态已提交后归档；rework/indeterminate 不写远端。

⚠ 真实 SCNet 端点尚未在本插件里跑过（全部是注入 fetch 的假服务测试）；协议取自本机 `666/SCNET-STORAGE-PROBE-2026-11-14.md` 的实测探针。

### 环境变量

| 变量 | 来源 | 用途 |
| --- | --- | --- |
| `ZCODE_PLUGIN_ROOT` | 宿主注入 | 插件安装根；manifest 与 hooks 的路径模板基准。 |
| `ZCODE_PLUGIN_DATA` | 宿主注入，且必须在 `.zcode-plugin/plugin.json` 的 `mcpServers.fusion.env` 里声明 | 数据目录：`fusion.db`、`config.json`、`runs/<task_id>/`。MCP 侧缺失会报 `missing_plugin_data`，不静默回退。 |
| `ZCODE_PROJECT_DIR` | 宿主注入 | 项目目录，用于委派 cwd。 |
| `ZCODE_SESSION_ID` | 宿主注入（hook 子进程） | 当前会话 id，供 hooks 关联任务。 |
| `ZF_SIDEKICK_MODEL` / `ZF_BUDGET_TOKENS` / `ZF_MAX_REWORK` / `ZF_ALLOW_AGENT_TOOLS` | 宿主按 `userConfig` 注入（`${user_config.*}`） | 设置页播种通道：每次服务启动时把 env 与 `config.json` 里的播种快照 `_seeded_env` 比较。**env == 快照** = 设置页没动（宿主回显），不写，工具写入的值保留；**env != 快照** = 设置页改了，写入并更新快照（**改回默认值也算**，如 `allow_agent_tools=true`、`budget_tokens=0`），此时以设置页为准；**无快照时**默认值不写、不建快照，非默认值写入并建快照。例：工具写 750000 而快照仍是 500000 时，未改动的设置页（env 500000 == 快照）不会回退该值；把设置页改成 900000（!= 快照）才生效并更新快照。回滚到 <0.3.0 前先删 `config.json`（旧版不认识 `_seeded_env`）；**回滚到 <0.5.0 需删 `config.json` 里的 `update_check` 与 `pricing_overrides`**（`update_check` / `pricing_overrides` 是 v0.5 新键，0.4.x 会报 `unknown config key`；0.5 只在值非默认时才写这两个键，所以默认配置一般不用删，非默认值需手删或连同文件一起删）。**回滚到 0.8.0 同理只看 `update_mirror`**：v0.8.1 只在非空时写它（`""` 是默认，不落盘），所以默认安装回滚无需手改；配过镜像的要先删该键（0.8.0 会报 `unknown config key`）。**回滚到 0.9.1 同理只看 `subscription_providers`**：v0.9.2 只在非空时写它（`[]` 是默认，不落盘），列过 provider 的要先删该键（0.9.1 会报 `unknown config key`）。 |
| `ZCODE_FUSION_BOX_ID` / `ZCODE_FUSION_BOX_TOKEN` | 用户提供（预留） | 仅在 `execution_backend:"box"` 时需要；v0.1 未实现，配置后直接拒绝。 |
| `ZCODE_FUSION_SCNET_ENDPOINT` / `ZCODE_FUSION_SCNET_TOKEN` | 用户提供（预留） | 仅在 `execution_backend:"scnet"` 时需要；v0.1 未实现，配置后直接拒绝。 |
| `ZCODE_HOST_DB` | 用户/测试提供（可选） | 宿主 SQLite 路径。`fusion_*` 工具、门禁与两个钩子用它读 `dwf_run`/`dwf_actor`/`model_usage`/`tool_usage`；缺失时一律按「宿主不可读」处理（不猜 run、不猜用量），用法见 `fusion_read_state` 的 `reconcile.host_db`。 |
| `ZF_NODE_BIN` | 用户提供（可选） | 桥的子进程（`hostpatch/usage-probe.mjs`、`hostpatch/asar-scan.mjs`）优先使用的 node 可执行文件；不设时依次尝试 `node` 与宿主自带的 Electron node（后者只在 `ELECTRON_RUN_AS_NODE=1` 下可用，且可能缺 `node:sqlite`，所以排在最后）。 |
| `SCNET_USER` / `SCNET_ACCESS_KEY` / `SCNET_SECRET_KEY` / `SCNET_CLUSTER_ID` | 用户提供 | 仅在 `storage.backend:"scnet"` 时使用；`SCNET_CLUSTER_ID` 必填，用于区域 pin。 |

所有插件写入只落在 `${ZCODE_PLUGIN_DATA}`，不写安装目录。

## 命令与工具

命令的注册名是 `/fusion`（2026-11-14 在真实宿主用 `zcode commands list` 实测；不同版本若显示带插件前缀的形态，以实际显示为准）。

| 子命令 | 作用 |
| --- | --- |
| `/fusion status` | 查看配对、任务状态、未验收工单、预算档位。 |
| `/fusion pair <lead> <sidekick>` | 用用户点名的两个模型 id 配对。 |
| `/fusion on [目标]` | 用户明确授权后开始任务。 |
| `/fusion delegate <目标>` | 冻结 Brief 并取得委派参数。 |
| `/fusion off [--cancel]` | 暂停；`--cancel` 关闭任务。**暂停只解除 Stop 门禁，不解除 lead 的写锁**——写锁要 `--cancel` 或验收才释放。 |
| `/fusion models` | 只读列工作区已配置模型（候选，仍需用户点名才能配对）。 |

MCP 工具（server 名 `fusion`；宿主注入后形如 `mcp__plugin_zcode-fusion_fusion__<name>`，**以宿主实际注入为准**）：

| 工具 | 用途 |
| --- | --- |
| `fusion_status` | 状态/pair/待验收/预算/降级说明。`pair` 带 `source: "task" \| "config"`（下一个 delegate 真正会用的模型），**`pair.lead_model` 是最后一次主回合实际用的模型**（宿主请求日志 `model_usage.query_source='main_turn'` 最新一行；**不是**宿主模型选择器当前选中的值），配套 `lead_source: "observed" \| "recorded" \| "unknown"`、`recorded_lead_model`（config 里的历史值）与 `lead_observed_at`。顶层 `estimated_cost_usd` 旁并列 `cost_estimated`（布尔）与 `cost_unmatched`（未命中价表的模型 id 数组）；v0.9.2 起同一层还有 `subscription_tokens`（按订阅口径排除的 token 数，默认 0）与 `subscription_models[]`（这些 token 来自哪些模型，默认空）。 |
| `fusion_pair` | 写入 sidekick（始终写 `config.json`）；`apply_to_task:true` 同时更新活跃任务 pair 并追加 `pair_applied` 事件（Brief 不重冻结）。可选 `budget_tokens`；**只发 `budget_tokens` 时走纯预算分支**（返回 `budget_only:true`，不改 pair，也不接受 `lead_model`/`apply_to_task`）。**`lead_model` 可选**：插件不设 Lead（Lead 是宿主观测值），这个参数只把值记到活跃 task 的 pair 上（**要 `apply_to_task:true` 才真的写**；没写成时回 `lead_model:null` + `lead_recorded:false` + 备注，不谎报 recorded）；省略就沿用已记录的 lead（**哪里都没有也合法**——没有 lead 的 pair 是合法的）；**与 sidekick 相同则成功并返回 `same_model:true`**，且不记录 lead。 |
| `fusion_on` | 建任务；需要 `user_requested:true`。**显式手段，不是首任务必经步骤**（0.10.0 起）：无活跃任务时 `fusion_delegate` 自动带 on 语义（`auto_on:true`）；on 的独立用途是 `PAUSED` 恢复（`PAUSED→PAIRED`）与预算调整后的重启。 |
| `fusion_off` | 暂停或取消。**暂停只解除 Stop 门禁**：lead 的写锁（以及 `allow_agent_tools:false` 时的 Agent 锁）一直保留到 `cancel:true` 关闭任务或 `fusion_accept` 验收——返回的 `note` 会把这点说清楚，不再暗示「pause 就能写」。接管是否结束也由这里兜底：`cancel:true` 直接关任务；正常收口是 `fusion_takeover({end:true})` 再 `fusion_accept`。 |
| `fusion_takeover` | **v0.8.0 新工具**：lead 从 sidekick 手里接管任务（Devin 的 take-control-back）。`{session_id, reason?, end?}`：start 追加 `takeover` 事件、**不改任务状态**，期间 lead 可 Write/Edit/Agent/js/变异 Bash/MCP 写，lead 自己的收据记 `order_id NULL`（`takeover_receipt` 事件留痕，**门禁不可见**）；`end:true` 追加 `takeover_end`（幂等）。重复 start 报 `takeover_active`。**不解 Stop 门禁**：任务状态没变，Stop 仍会拦，收口靠 `fusion_accept` 或 `fusion_off({cancel:true})`。 |
| `fusion_read_state` | 恢复快照与排障提示。返回 `pair` 块，字段语义与 `fusion_status` 一致（`lead_model` 是观测值、`lead_source: observed\|recorded\|unknown`、`recorded_lead_model` 是 config 历史值）。 |
| `fusion_delegate` | 冻结 Brief、复制 workflow 脚本、返回委派参数（不创建 run）。**0.10.0 起无活跃任务时自动带 `fusion_on` 语义**（token+USD 预算 stop 闸、`pair_required`、IDLE→PAIRED、`auto_on` 事件、响应 `auto_on:true`）；`PAUSED`/`NEEDS_DECISION` 任务不自动开（`invalid_state`）。`acceptance_commands:[{cmd,args}]` 是机检门禁（cmd 限 node/npm/pnpm/git），`acceptance` 只给人看。v0.8.0：`handoff` 承接 lead 的压缩上下文（整段截到 40000 字节、不进 digest）；返回 `next_action: create \| resume \| amend`（`resume` 不写任何状态，只给 `ResumeWorkflowRun(run_id)`；`amend` 给 `AmendWorkflow`）；已有 order 时改 brief 会新建 order 修订（旧 order `superseded`），不再报 `brief_frozen`；`TIMEOUT` 重试只接受**逐字相同**的 brief，改了会带 `ways_out` 拒绝。 |
| `fusion_accept` | 收据门禁的唯一验收判定；evidence 必须匹配证据正则且是收据**输出**的子串（输入不算）。默认 `strict:true`：`no_receipt`/`evidence_unbound`/`evidence_text_unavailable` 一律阻断；只有显式 `strict:false` 才收成 `accepted_unverified`（order `accepted_unverified`、任务 `ACCEPTED_PARTIAL`、事件 `accept_unverified`，**不声称 verified**）。被 `superseded` 的 order 报 `order_superseded`。 |
| `fusion_rework` | 打回并给出具体缺口。 |
| `fusion_budget` | 预算用量、档位与建议动作；同样带顶层 `estimated_cost_usd` / `cost_estimated` / `cost_unmatched`（v0.9.2 起还有 `subscription_tokens` / `subscription_models[]`）。可选 `include_scnet:true`（默认 false）额外附只读的 `scnet`：需要已有一个 CDP 浏览器（`127.0.0.1:9222`）开着登录中的 `www.scnet.cn` 标签页，**不启动/不导航**，读不到就是 `{ok:false, code:"cdp_unavailable"}`；余额**不参与**档位判定。 |
| `fusion_list_models` | 只读枚举工作区已配置模型 `{models:[{id,providerId,modelId,providerName,efforts[]}], source}`；不返回密钥，读不到时返回空列表 + `reason`。 |
| `fusion_lead_hint` | **只读**：从宿主 `model_usage`（`query_source='main_turn'` 最新一行）推断该会话当前模型，返回 `{lead:{model,provider_id,model_id,at,inferred,source}, change_hint, can_switch_from_panel:false}`。不写配置、不调宿主；`change_hint` 固定指「到宿主模型菜单切换」。 |

## 工作流委派链路

```
Lead 会话（写受限；接管期间临时可写）
  └─ fusion_delegate           冻结 Brief；复制 sidekick.dwf.ts 到 ${ZCODE_PLUGIN_DATA}/runs/<task_id>/
       │                       返回 next_action = create | resume | amend（下一步的唯一依据）
       ├─ create ─ Skill(dynamic-workflows)   必须在当前会话可见历史里先加载（否则 428）
       │            └─ CreateWorkflow({path, args, subagent_model, max_concurrency})
       │                 └─ 【用户确认窗】必须由用户确认
       ├─ resume ─ ResumeWorkflowRun({run_id})        停止/Interrupted 的 run 原地续跑（插件零写入）
       └─ amend  ─ AmendWorkflow({run_id, path})      已完成 run 的成果当缓存导入；args 变了走 CreateWorkflow
                      └─ workflow run（sidekick）执行
                           ├─ PostToolUse / PostToolUseFailure → receipts
                           ├─ fusion_takeover({reason}) / (…, {end:true})   lead 临时接管（事件，不改状态）
                           └─ fusion_accept / fusion_rework → 验收或打回
```

约束：

- **插件从不创建 run**；`CreateWorkflow` 由主代理在用户授权后调用，且只在用户明确要求 workflow 时可调。`resume`/`amend` 同属宿主 run 控制，也要用户明确要求才做。
- `CreateWorkflow` 确认窗被拒或未启动时，任务回 `BRIEFED` 并提示，不要反复重试。
- `execution_backend` 不是 `local` 时 `fusion_delegate` 直接抛 `backend_not_configured`，并列出缺失的环境变量；不回退本地。
- 接管期间 lead 可写但 **Stop 门禁照旧**，且 lead 收据 `order_id NULL`（门禁看不到）；干完 `fusion_takeover({end:true})` 交还，再 `fusion_accept` 或 `fusion_off({cancel:true})` 收口。

### 验收判据 vs 机检命令（v0.4）

`acceptance` 是**给人看的判据**（验收员逐条核对），`acceptance_commands` 才是**机器门禁**——两者不能混用：

| 字段 | 谁用 | 是否参与哈希 |
| --- | --- | --- |
| `acceptance[]` | 验收员 / 用户逐条核对 | **否**。自然语言判据对不上收据命令，v0.4 前门禁拿它求哈希，导致必然 `command_mismatch` |
| `acceptance_commands[{cmd,args}]` | `sidekick.dwf.ts` 执行 + `gate.judge` 哈希 | **是**，逐组要求命中 |

- **白名单**：`cmd` 只接受 `node` / `npm` / `pnpm` / `git`；其它（`bash`、`sh`、`pwsh`、`python`…）在冻结时报 `brief_invalid` / `delegation_invalid`，不会写进 Brief。`args` 是 argv 风格，禁止 shell 运算符、换行与 NUL。
- **v0.8.3 澄清「路径怎么解析」**：**验收命令的比对**不解析任何路径（`path_out_of_scope` 这类改写范围检查当然会解析路径，这句只针对验收命令匹配）。它比对的是 `sha256(normalizeCommand(整条命令))`（trim + 连续空白折叠），所以 `acceptance_commands` 是 **argv 形式 + 命令文本精确比对**，不是「给个相对路径门禁自己去找」。因此每组命令**必须在 run 的 cwd 下原样跑得通**，而且侧车真正执行的那条命令要与冻结的逐字一致；「优先绝对路径」是**使用规则**，不是门禁规则——门禁不会把 `test/x.test.mjs` 补成插件根或 workspace 根的绝对路径，工作区一搬家，相对路径就静默变成另一条命令。本机写法用绝对路径最稳：`{cmd:"node",args:["--test","D:/ZCodeData/workspace/default/plugins/zcode-fusion/test/gate.test.mjs"]}`（或任何侧车会逐字执行的等价写法）。改成 `args` 就是新的 Brief 内容：`AmendWorkflow` 不携带 args，**args 变了只能 `CreateWorkflow`**（同上文续跑/修订一节）。
- **冻结**：命令写进 `briefs.acceptance_commands_json`（schema v5）；非空时进入 Brief digest，事后改列会触发 `brief_digest_mismatch`。
- **执行**：`workflow/sidekick.dwf.ts` 按 `args.acceptance_cmd` 逐条用字面量分支跑 `world.run("<cmd>", spec.args)`，**全部 exit 0 才算通过**。不再硬编码 `node --test`（那会在 workspace 根扫到无关套件，实测 `ztus-audit` 让 `node --test` exit 1）。
- **门禁**：`gate.judge` 对每组 `(cmd,args)` 求命令哈希，要求至少一条 join 成功且 **exit 0** 的收据命中；缺任何一组 → `command_mismatch`（`missing_commands` 列出缺的）并判 `rework`。收据命令带 `cd … &&` 时按 shell 段分别哈希。
- **v0.4.2 尾部重定向**：比较前只对**收据侧**命令剥掉尾部重定向（`2>&1`、`2>/dev/null`、`1>&2`、`>/dev/null`，可连续多个，容忍空格），所以 hook 记下的 `node --test … 2>&1` 与冻结的 `node --test …` 同哈希（真机 `0d5759e7` vs `1b7c786c` 的失配由此修掉）。**冻结命令本身不规范化**：Brief 里写成 `node --test … 2>&1` 就仍按字面哈希。管道 `|` 不再算命令段边界——管道 exit 码属于最后一段，`node --test … | tee log` 不能证明测试跑绿；`&&`/`||`/`;` 仍分段。
- **v0.4.2 探针写权限**：`sidekick.dwf.ts` 的 implementer 与 verifier 提示词都写明「任何写操作只能落在 `allowed_paths` 内，包括为了测试门禁造的探针文件；要验证越界判定就只在报告里描述」。此前验收员为测门禁往 `/tmp/acc-test-*.txt` 写探针，被门禁记成自己的 `path_out_of_scope`，accept 永远过不了。可执行证据改用 `world.run("git", ["status","--porcelain"])` 或其它只读命令。
- **v0.4.1 脚本级收据**：`world.run(...)` 是脚本级执行，**不触发 PostToolUse**，命令只落在宿主 `dwf_node`。`judge` 只读该表，按 `run_id = tasks.run_id` 且 `kind='world-run'`、`status='completed'`、`result_json.exitCode` 有值取行，用 `input_json` 里的 `{op:'run', args}` 重建命令行（宿主写的是 `[cmd, [argv...], {options}]`，扁平与对象形态都兼容），构造 `tool_call_id='world:<node id>'` 的收据并入池（与 hook 收据按 `tool_call_id` 去重）。命令行走**同一个 `normalizeCommand`**（trim + 连续空白折叠），v0.4.2 起收据侧再剥尾部重定向，所以 `node --test plugins/...` 两边哈希一致。安全：argv 含 shell 运算符（`&&` `||` `;` `|` 反引号 `$(` ）一律忽略并报 `untrusted_world_run`；只认本任务 run，绝不用别的 run 凑证据。`world-run` 的 exit 码**只在命令本身就是某条验收命令时**参与判定——探索性探测失败（如 `git status` 在非仓库里 exit 128）不否决交付，而验收命令 exit≠0 仍然 `exit_nonzero`。`stats` 里对应 `world_run_total` / `world_run_receipts` / `world_run_untrusted` / `world_run_skipped` / `world_run_ignored_exits` / `world_run_reason`。
- **v0.4.3 门禁语义（验收 vs 探索）**：`judge` 先把收据分成三类——**验收类**（命令工具，且命令按 shell 段命中某条冻结 `acceptance_commands`；收据侧先剥尾部重定向，也接受 token 前缀，所以 `node --test x --flag` 仍算验收类）、**探索类**（其余命令：探测、读、implementer 自己的排查）、**写类**（`Write`/`Edit`/`MultiEdit`/`NotebookEdit`/`ApplyPatch`，没有 exit 码，按路径判作用域）。**只有验收类的 exit≠0 才 `exit_nonzero`（rework）**；探索类 exit≠0（`grep ... | head` 无匹配 exit 1、`ls` 不存在的文件 exit 2、`git status` 在非仓库 exit 128）记成 `stats.exploratory_failed` 并附带一条 advisory `exploratory_failed` gap，不阻断 accept，也不会再报 `receipt_failed`。**副作用照旧判**：能解析出且落在 `allowed_paths` 外的路径仍 `path_out_of_scope`（测试文件则 `test_tamper`），验收命令失败仍 `exit_nonzero`/`command_mismatch`。**变异命令解析不出目标**（`git apply`、`patch`、`node -e`、`python -c`）从阻断降为 advisory `unverifiable_effect`（计入 `stats.unverifiable_effects`）——它看得见的 redirect/`tee`/`rm`/`sed -i` 目标仍会被作用域检查；**显式写工具例外，不能放松**：`Write`/`Edit`/`ApplyPatch` 解析不出目标路径仍判 `path_unverifiable`（rework），因为那是协议规定的写入通道，属于必须署名的副作用。引号内的文字不再被当成变异迹象（`grep -n "mkdtemp\|mkdir" test/*.mjs` 是读，不是写）。Brief 完全没有机检命令时（`acceptance_commands` 为空且 prose 里没有反引号命令）没有「验收命令」可比对，门禁回退保守规则、所有命令 exit 都判，`stats.receipt_class_mode="conservative"` 标注该选择；有冻结命令时为 `frozen_commands`（旧 Brief 走 prose 反引号规则时为 `legacy_commands`）。
- **旧数据回退**：Brief 没有 `acceptance_commands`（v0.4 前冻结）时，`judge` 退回旧的「acceptance 反引号命令」规则匹配，并在 `stats.legacy_acceptance=true` 标注（实测见 RSI r20）。

## 验证

在 `D:\ZCodeData\workspace\default` 下运行：

```shell
node plugins/zcode-fusion/scripts/validate-manifest.mjs
node --test "plugins/zcode-fusion/test/*.test.mjs"
node plugins/zcode-fusion/test/rsi/runner.mjs
```

- 校验器输出一个 JSON：`{ok, root, manifest, hooks, failures}`，`ok=true` 时退出码 0，否则 1。检查清单必填字段、`skills`/`commands` 路径、MCP `command`/`args` 文件、`hooks/hooks.json` 形状与每个 hook 脚本路径、模板白名单（只允许 `${ZCODE_PLUGIN_ROOT}` `${ZCODE_PLUGIN_DATA}` `${ZCODE_PROJECT_DIR}` `${user_config.*}`；其它 `${...}` 与 `TBD`/`待填` 判失败），以及 v0.3 的 `userConfig` 形状与 `${user_config.<key>}` 声明。`ui.surfaces` 校验仍在（清单若声明就要合法），但**本插件 v0.6.0 起不再声明**。
- 测试用 glob 传文件：Node 22.23.3 上 `node --test <目录>` 会报 `MODULE_NOT_FOUND`，不要用目录形式。
- RSI runner 逐条跑 `test/rsi/corpus.mjs` 的 23 条对抗用例，stdout 只输出一个 JSON（`{passed,total,failures,detail}`），全过退出 0、否则 1。r01/r02 优先读本机真实库；真实库不存在（异地检出或 `ZCODE_FUSION_RSI_FUSION_DB`/`ZCODE_FUSION_RSI_HOST_DB` 指向缺失路径）时自动回退 `test/rsi/fixtures/` 的合成 fixture，23 条照样跑完，`detail` 会注明用的是 live 还是 fixture。

手动冒烟（可选）：

```shell
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"manual","version":"0"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"resources/list"}' \
  | node plugins/zcode-fusion/mcp/server.mjs
```

`resources/list` 现在返回 `-32601 method not found`（v0.6.0 不再发布 resources），`initialize` 的 `capabilities` 只有 `tools`，`serverInfo.version = 0.11.3`，`tools/list` 12 个（含 `fusion_lead_hint` 与 `fusion_takeover`）。交接文件可以离线冒烟：往 `${ZCODE_PLUGIN_DATA}/pending-pair.json` 写一份合法 JSON（`{sidekick_model, at?, source:"overlay"}`，v0.9.0 起没有 `lead_model`），再调一次 `fusion_status`，响应里会出现 `overlay_pair`，文件与 `pending-pair.json.lock` 都不再存在。

## 已知限制

- **Lead 只写到调用点为止，执行者默认放行**：ZCode 不能在能力面裁剪工具；PreToolUse 只能按工具名/入参启发式 deny。`Write`/`Edit`/`MultiEdit`/`ApplyPatch`、`NotebookEdit`、`js`/`node_repl`、名字含写动词的 MCP 工具、Bash 变异正则都可能漏拦；`Agent`/`Task`/`CreateWorkflow` 是**默认允许**的（`allow_agent_tools: true`），因为子代理就是执行者。
- **子代理的写入现在可见，但门禁仍不据此判越界**：`Agent`/`Task` 派生的子代理会话不是 lead 会话，它们的工具调用**不触发** PreToolUse（`common.mjs` 的 lead guard 只对 lead 会话生效），PostToolUse 收据也归不到任务上——**2026-11-17 单探针实测：actor 会话的 Bash 在 fusion.db 里 0 事件 0 收据**（旧文案「记 `receipt_orphan`」是错的：`receipt_orphan` 只用于主会话收据找不到活跃任务；归不到任务的真实原因是 hook 链根本没观察到触发）——`attributeReceiptTask` 只认 `tasks.session_id` 与宿主 `dwf_actor` 里的 exact 匹配；而 `changedPathsFromFacts`/`fusion_accept` 只用本任务收据判 `allowed_paths`。**现在 run 自己交一张收据**：`sidekick.dwf.ts` 在验收阶段跑一条字面量 `git status --porcelain`，把 worktree 实际改动的文件写进 run 返回值的 **`changed_paths`**（数组：剥掉 porcelain 状态码、重命名取新路径、stdout 截到 4000 字符且不留半行；树干净就是空数组，不算失败），`git status` 本身失败时另给 **`receipt_error`**（含 exit 码与 stderr）——所以「它到底动了哪些文件」现在可读、可引用。**但 gate 仍不据此判越界**：`changed_paths` 是 run 的报告字段，不是 hook 收据；门禁的 `stats.changed_paths`/`path_out_of_scope` 仍只从本任务收据里取，越界仍由 accept 的 evidence 形态检查负责。缓解照旧：把子代理会写的路径照常全部写进 `allowed_paths`，并只把本 run 自己的收据当证据；真正的修法（按 `dwf_actor` 给子代理收据归属）记在 `todos/TODO-2026-11-15-fusion-defaults-fix.md`。
- **浮层 UI 已整体拆除（0.11.3）**：v0.6.0 先删了 `ui.surfaces` 与插件内面板，v0.7.x 把 UI 放到宿主侧 overlay；0.11.3 按用户 2026-11-18 的决定把 overlay 线整体拆掉，界面终态 = 供应商选择器里的 Fusion 条目 + 网关设置页。插件只消费 `${ZCODE_PLUGIN_DATA}/pending-pair.json` 里的 `sidekick_model`（交接文件格式不变）。**插件仍然不能切运行中会话的模型**：`@zcode-dev/plugin-api` 的 sessions 只有 `createSession` / `setPermissionMode` / `answerInteraction`，`switchModelConfig` 在 renderer/CLI 协议层，那条协议 v4 的切换路径也已随浮层删除。交接文件没有 session_id，因此多个活跃 task 时插件只写 config、不动任务（宁可少改，不猜错会话）。设置页 → `ZF_*` env 每次启动比对快照：env 变了才热更新（改回默认值也生效），工具写入优先于未变的 env。
- **`fusion_list_models` 是只读解析，不是宿主 API**：兼容 `config.providerConfigRules.providerRules` 与扁平 `providerRules` 两种形态，账号型 provider 只在 `providerModelRules`；未知形态返回空列表 + `reason:"parse_error"`，且始终不返回密钥。
- **box/SCNet 未配置即拒绝**：v0.1 仅 `execution_backend:"local"`；其他值抛 `backend_not_configured`，不回退。这两个后端**至今未实现**，卡在凭据上（缺 Box token / SCNet 端点），不是缺代码位置：新增后端要连凭据校验、超时与回执一起做，属子系统级改动。
- **`writeConfig` 仍在桥的白名单里，但现行代码从不调用它**：保留只为 v0.6 客户端兼容（旧浮层会直接写整份 config），删掉会破老客户端。现行写配对路径一律走 `writePair`（与 `fusion_pair` 同一条 `src/config.mjs` 写路径：同一套校验、同一把跨进程锁、同样的原子写 + `pairs.jsonl` 历史行 + `pending-pair.json` 交接），所以「写整份 config」这条路只有旧客户端在用。**v0.9.0 决策留档**：`writeConfig`（v0.6 交接动作）仍会把 lead 写进 `pending-pair.json`（那是它当年的语义，老客户端据此交接），**浮层（已删）与工具都不调用它**；新的 `writePair` 只写 sidekick，所以现行路径不会在盘上留下第二个 lead。
- **`patchStatus` 是异步的，asar 扫描在子进程里**：`hostpatch/asar-scan.mjs` 用同一个 1 MiB 分块规则扫注入标记，父进程按 `path+size+mtime` 缓存（同一份未变的 asar 不会每 30 s 起一个进程），冷启动不再让 Electron 主线程一次性读完 384 MB。子进程起不来或答不出（缺 node、权限、非预期 stdout）时回退到进程内扫描，并在 `notes` 里记 `scan_inline_fallback`——功能不丢，但**结果里能看出走的是哪条路**。0.11.3 起 loader 已删除，任何残留注入行都记 **`injection_retired`**，`version_drift` / `plugin_root_moved` 不再由注入行触发，`drifted` 恒为 false（没有可漂移的运行时对象；清理走 `patch.mjs uninstall` 或 `uninstall.mjs`）。
- **用量 chips 的口径是「本会话 + 后代会话」**：一次 `sessionsUsage()` 分片聚合（同一段 SQL、同一批 shard，只是把「每会话一次查询」换成「一次查询按 session 分组」），口径是会话本身加上经 `session.parent_id` 可达的子代理会话（深度 ≤5、最多 200 个 id，被截断时 `truncated:true`，tooltip 显示 `≥N`）。**不是**项目级聚合（那是 `projectUsage`），也不是任务窗口（那是 `fusion_budget` 的窗口）；三种口径不要互相替代。
- **用量读取只剩动作面（0.11.3）**：`readUsage` 仍保留 30 s TTL + 单飞缓存，且刻意只按 `sessionId` 做键——宿主库是 WAL 模式，`(path,size,mtime)` 只在 checkpoint 时变动，拿它做键会把「库没变」误判成「数据没变」。旧的 chips 收起/隐藏优化（`refreshUsage` / `setCollapsed` / 15 s seam / 失败留旧值）随浮层一起删除。
- **更新检查可以走镜像，404 不行（v0.8.1）**：`config.update_mirror` 是一个可选模板（https、可含 `{repo}`/`{tag}`，空 = 关闭）。只有**网络类失败**（fetch 抛错、超时、5xx、以及 GitHub 对匿名请求的 403/429 限流）才会用镜像重试一次；`404` 是「无法匿名确认」（私有仓与无 release 同形）的确定答案，**永不回退**，仍是 `unknown / not_public_or_no_release`。镜像成功时结果带 `source:"mirror"` 与 `mirror:true`，且写进 `update-check.json` 缓存，所以缓存命中不会把镜像答案改标成 GitHub 的。安全约束：镜像 URL 只允许 https、不带 userinfo，host 必须等于解析出的模板 host（同 host 不同子域不放行），并且强制 `redirect:"manual"`——fetch 默认跟随重定向，跟一次就跳出了允许列表，等于 SSRF 绕行。**本仓库当前没有配镜像**（`update_mirror:""`，默认不落盘），所以默认路径仍是 `unknown`；要启用只需填这一项，无需改代码。
- **actor 会话 hook 覆盖（2026-11-17 本机实测，一个有界探针）**：一个子代理会话、一次 Bash 调用（单探针）——子代理会话 `sess_subagent_agent_3d7744ca…` 的 Bash 在宿主 tool_usage 有行（call id `call_00_757l9e7vsc20bg8fvhr2sgxr`），但 fusion.db 对其 **0 事件 0 收据**；对照：主会话每次 Bash 均触发 PostToolUse（无活跃任务时落 receipt_orphan）。=> 插件 hook 链在本次探针**未被观察到覆盖** Agent-tool 子代理会话（scope: single subagent session, single Bash call, not observed to fire）；PreToolUse deny 对子代理的覆盖属同样机制（推断，未逐一测 hook 类型）。实现仍按「不假设一定触发」写，deny 只在 lead 会话生效，避免误伤。
- **已实测（2026-11-14，真实 CLI 会话）**：MCP 工具以 `mcp__plugin_zcode-fusion_fusion__fusion_status` 注册并被模型成功调用；`UserPromptSubmit` 把用户原话逐字写入 `prompts` 表（含 session_id/cwd/offset/digest）；配对后 lead 会话的 `Write` 被 `PreToolUse` 拒绝，文件未生成。这三条是真机证据，不再是合成夹具。
- **委派最后一跳需要「有 workflow 能力的会话 + 用户点确认」**（2026-11-14 实测）：headless `zcode -p` 会话里没有 `CreateWorkflow` 工具，`Skill(dynamic-workflows)` 返回 `Skill not found`；即使换到桌面会话，启动 run 也会弹确认窗。无人值守时任务会停在 `DELEGATED`，Stop 门禁第二次后转 `NEEDS_DECISION`（实测行为正确）。「完全无人值守跑完 Fusion」在当前宿主上做不到。
- MCP 无模型目录查询：模型 id 只能由用户点名。
- Stop hook 的连续 block 计数由插件自记，最多 3 次，第 3 次转 `NEEDS_DECISION` 并放行。
- `test/**` 基线最多 200 个文件；超大仓库的测试篡改检测是尽力而为。
- **不可当安全边界用**：详见 `skills/fusion/SKILL.md` 的「安全边界」——门禁是证据链启发式，不是沙箱。
- **验收证据必须绑定验收项**：evidence 只能是 (1) `path:line` —— 文件存在、行号不超过文件行数、路径在 `allowed_paths` 内，且该 token 以数字边界出现在某条收据输出里（`file.js:1` 不匹配 `file.js:12`）；或 (2) 反引号（或 `$ `）命令 + 结果 —— 命令与某条验收命令去空白后相等/前缀相等，且存在本 order 一条 exit 0、命令哈希相同、其 output 含剩余文本的收据。**v0.4 起验收命令只取 `acceptance_commands`**（旧 Brief 才回退到 acceptance 反引号）。其余（`echo passed`、Write 入参内容、伪造路径）一律 indeterminate，永不 accept。
- **cwd 在 Brief 冻结时固定（v0.8.4 起根错位当场报错）**：`allowed_paths` 与 `acceptance_commands[].args` 里的路径参数**一律相对冻结的 `briefs.cwd` 解析**；换 workspace 要重新冻结。本机 `brief.cwd` 是 `D:/ZCodeData/workspace/default`，插件在 `plugins/zcode-fusion/`，所以正确写法是 `plugins/zcode-fusion/src/...`；写成 `src/...` 会在 `fusion_delegate` 阶段（brief 冻结前）直接报 `path_root_mismatch`，命令参数报 `acceptance_path_root_mismatch`，消息里点名「按 cwd 解析到哪（missing）」「实际存在于哪」「应改成什么」。判定只在**按 `brief.cwd` 不存在、但在 `cwd/plugins/<name>/…`、`cwd/packages/<name>/…`（两者各再带一层子目录）或 `cwd/<name>/…` 里恰好存在一处**时成立：待创建的新文件（哪里都没有，**或其父目录真实存在**——根对、文件可能是侧车要新建的）、绝对路径、glob、含 `..` 的条目都不拦；匹配到两处及以上只回一条 `fusion_delegate` 结果的 `path_lint` 提示（文案是 `≥2`：探测到两个候选即停），不报错。**未变更的 Brief 与 `amend` 路径都不复判**（amend 复用前一个 run 的冻结 args，改过的路径根本到不了侧车）。**验收命令的匹配本身仍不解析路径**（按 `sha256(normalizeCommand(命令))` 比对文本），这条 lint 只对 argv 里「看起来像路径」的参数做启发式提醒，不会替侧车重定根。
- **存在工单后改 Brief = 新 order 修订（v0.8.0）**：不再有 `brief_frozen` / `confirmation_required`。任务在 `DELEGATED`/`DISPATCHED`/`REVIEWING` 时再 `fusion_delegate` 会新建 order（`revision+1`），旧 order 标 `superseded`，发 `order_rework` + `brief_refrozen`（带 `cause`/`diff`/`relaxed_verbatim`），**不产生 rework 事件**（`fusion_rework` 按真实 rework 轮次判耗尽，brief 修订不占 `max_rework`）；只有新 order 能被验收，对 `superseded` 的 order 调 `fusion_accept` 报 `order_superseded`。`PAUSED` 下不能直接重冻：先 `fusion_on`（PAUSED→PAIRED）再 `fusion_delegate`（PAUSED 直接 delegate 报 `invalid_state` 并给出 `fusion_on`/`fusion_accept`/`fusion_off({cancel:true})` 三条出路）；`NEEDS_DECISION`/`TIMEOUT` 同样要先显式收口。重冻时「prompt 逐字子串」规则放宽（`relaxed_verbatim:true`），**机器验收命令仍必须可跑**。曾被放宽的 Brief 会把 `relaxed_verbatim` 记在 `briefs` 行上：原样再次派发（requirements/acceptance/acceptance_commands/allowed_paths 四项内容未变）直接沿用放宽，不再报 `brief_not_in_prompt`；只有首次冻结与严格冻结的行仍走逐字校验。**注意 digest 不是内容身份**：`prompt_digest` 每来一条用户消息就变，所以「原样重派」按四项内容判定，不按 digest——否则用户随口一句「继续」就会被误判成改 Brief，把在飞 order 顶掉、清掉 `run_id` 并产生空 diff 的 `brief_refrozen`。
- **接管（v0.8.0）不等于收口**：`fusion_takeover` 只追加 `takeover` 事件、**不释放 Stop 门禁**——任务状态没变，`DELEGATED`/`DISPATCHED`/`REVIEWING` 仍会在 Stop 被拦；收口靠 `fusion_takeover({end:true})` 后再 `fusion_accept`，或 `fusion_off({cancel:true})`。接管期间 lead 的收据**记 `order_id NULL`**（`takeover_receipt` 事件留痕），所以它们**对验收门禁不可见**：门禁不会把这些写入算成 sidekick 越界，也不会拿它们当验收证据；旧的浮层只反映 `task.takeover`（桥的 `readConfig` 从 `fusion.db` 只读回该标记，0.11.3 随浮层删除），不能替用户开始/结束接管。
- **接管对面可能还有一个在写的 run**：`DELEGATED`/`DISPATCHED`/`REVIEWING` 是「回合」状态，不证明 sidekick 进程已停。`fusion_takeover` 会先查宿主 run：`found` 且状态未终结（`completed`/`cancelled`/`failed` 等之外）时，`note` 以 `run <id> is still <status>; the sidekick may be writing the same files — stop it first` 开头，并返回 `run:{id,status}`。**只警告不拒绝**——状态在跑不等于它在写，宿主表也可能还没盖章，拒绝会让接管在最需要时不可用；先停掉 run（或确认它没在写）再改文件。宿主库缺失/不可读时静默放行（与 `fusion_read_state` 同口径）。
- **续跑是给宿主 run 用的，不是新 run**：`next_action:"resume"` 时 `fusion_delegate` 不写任何状态（零 transition、零 brief 重冻、零新 order，**也不消费交接文件 handover**），lead 必须用 `ResumeWorkflowRun(run_id)`；Brief 有变化时不会给 resume，而是 `amend`（`AmendWorkflow` 复用已完成 run 的缓存；args 也变了则应改走 `CreateWorkflow`）。`resume:false` 是文档化的「强制 create」开关（跳过 resume/amend 判定）；`true`/省略保持自动。`handoff` 整段截到 40000 字节、**不进 digest**，但**截断前**超过 `HANDOFF_INPUT_MAX_BYTES`（4 MiB）直接拒绝（`brief_invalid`，不偷偷截掉 99%）；被截断时 `handoff_omitted` 按整段计数，**最新一段若单独超预算则保留其尾部、该段也计入 `omitted`**。`pair_profile` 的子串匹配有副作用（`gemini` 命中 `mini` → `cheap`）：要固定档位就显式设。
- **accept 默认严格**：不加 `strict:false` 时 `no_receipt`/`evidence_unbound`/`evidence_text_unavailable` 一律阻断；显式放宽得到的 `accepted_unverified` 是**未验证验收**（任务 `ACCEPTED_PARTIAL` + `accept_unverified` 事件），不要向用户说成「已验证」。
- **预算默认不设限，只计量**：`budget_tokens` 默认 `0`，此时 `degrade`/`stop` 闸全部失效，`fusion_status`/`fusion_budget` 照常报用量与成本。cap 以 config 为准（`0` 也以 config 为准，不会被旧发行版写进 `budget` 行的 2000000 复活）；显式设正整数才有刹车，调高后再调一次 `fusion_budget` 即可离开 stop 档。
- **SCNet 余额是可选只读附加项（v0.8.2），读不到就是 `cdp_unavailable`**：只有显式传 `fusion_budget({include_scnet:true})` 才会读，**没有配置开关、默认路径完全不碰浏览器**。SCNet 的 OpenAPI（AK/SK）没有余额端点（`quota/user-member`、`resources/accelerators` 报未知错误，`parastor/quota` 空表），控制台又把金额渲染成滚动条，所以唯一可行的读法是在**用户已经打开并已登录**的控制台页面里跑它自己的 XHR（`POST /acx/charge/flow/current-user-balance`，`credentials:'include'`）。因此：插件**绝不**导航、开新标签或启动浏览器，也不读 cookie、不存凭据；没有 CDP 浏览器（`127.0.0.1:9222`）报 `cdp_unavailable`，有 CDP 但没有 `www.scnet.cn` 页面报 `console_tab_missing`，页面停在「登录 / 注册」报 `not_logged_in`。读取共用一个 3.5 s 截止时间、每次 await 都与计时器赛跑，失败一律落在 `scnet` 字段里，**绝不影响** `budget.level`/`degrade`/`stop`，也绝不进任何门禁。它与下面那条 `execution_backend:"scnet"`（仍在拒绝、未实现）是两回事：这里只读余额用于显示，不承接任何执行。
- **stop 档只在显式设了上限时存在**：`budget_tokens > 0` 且到阈值时 `fusion_on` 报 `budget_stop`、PreToolUse 拒派发类工具；把 `budget_tokens` 设回 `0` 即关闭刹车。
- **成本是估算，不是账单**：`estimated_cost_usd` 按 models.dev 快照（2026-11-02，US D/百万 token）算；未命中价表的模型走 `DEFAULT_RATES`，只当数量级用——`cost_estimated:true` 与 `cost_unmatched[]` 会点名具体模型（本机当前是 `SCNet-Max`、`open-design-cloud/deepseek-v4.1-flash`、`commandcode-goat/deepseek/deepseek-v4.1-flash`）。更要注意：**订阅制**（Command Code GOAT、Open Design Cloud、SenseNova Token Plan、MiniMax M Plan、WorkBuddy 等）在套餐内的边际成本≈0，按 token 计价会把它们算成现金支出。**订阅口径已实现，默认关闭**：`config.json` 的 `subscription_providers: string[]`（默认 `[]` = 与按 token 计价的**数值**完全一致；载荷另加三个常驻字段：每组 `subscription:false`、`subscription_tokens:0`、`subscription_models:[]`）列出 provider 后，模型 id 的 provider 段（`<provider>/...` 的第一段；裸 id 用该行的 `provider_id`）命中列表时按 **0** 计入 `estimated_cost_usd`，其 token 单独累加到 `subscription_tokens`，命中的模型列在 `subscription_models[]`（`fusion_status` / `fusion_budget` 顶层与该 usage 块都有，面板成本 chip 的 tooltip 会点名这两个数）；`cost_estimated` 语义不变——只要还剩按 token 计价的部分就可能为 true。插件**不替用户猜**哪家是订阅、也**不编价格**：不写这条配置就是今天的数字。
- **PAUSED 可恢复**：对已暂停任务再调 `fusion_on({user_requested:true})` 会走 `PAUSED→PAIRED`（同一 task）；**PAUSED 下不能直接改 Brief**（`fusion_delegate` 报 `invalid_state`），先 `fusion_on` 回到 `PAIRED`/`BRIEFED` 再重冻；要换 order 修订得等任务重新进入 `DELEGATED` 之后。
- **`world-run` 是执行日志，不是免检通行证**：`dwf_node` 行只在「命令本身就是某条 `acceptance_commands`」时才算验收证据；argv 里带 shell 运算符的行一律忽略（gap `untrusted_world_run`），所以若唯一跑过验收命令的那一行是 `bash -lc "… && …"`，门禁仍判 `command_mismatch`——宁缺毋滥，改派时让 sidekick 用具名 argv 形式即可。
- **真机核对（2026-11-15，order_455b38d2 / run dwfrun-20e04578）**：v0.4.2 对该 order 的只读副本判 `rework`，7 条 gap 全是误判——两条探索性命令 exit 1/2 被记 `exit_nonzero`+`receipt_failed`（`grep ... | head` 无匹配、`node --version; ls <缺失文件>`），三条 `path_unverifiable` 里两条是 grep 的**模式文本**里出现了 `mkdtemp`/`mkdir`、一条是 `node -e "console.log(tmpdir())"`。v0.4.3 对同一副本判 `accept`：验收命令（`world-run#2`，`node --test plugins/zcode-fusion/test/*.test.mjs`）exit 0 命中，`exploratory_failed=3`（两条 hook 收据 exit 1/2 + 一条 world-run `git status` exit 128）、`unverifiable_effects=1`，两类都是 advisory，`changed_paths` 全在 `allowed_paths:["out/"]` 内、无越界。
- **真机核对（2026-11-15，order_ba41bf36 / run dwfrun-53f3273a）**：v0.4.1 补上 world-run 收据后 `command_mismatch` 已消除（`world_read#2` 的 `node --test plugins/zcode-fusion/test/*.test.mjs` exit 0 命中，`world_run_receipts=2`、`world_run_ignored_exits=1`）；该 order 最终仍是 `rework`，因为 sidekick 的两次 Bash 把输出重定向到 `/tmp/acc-test-*.txt`，落在 `allowed_paths:["out/"]` 之外（`path_out_of_scope`）。v0.4.2 后对同一 order 只读复跑 `judge`，剩下的 gap 就只剩这两条旧探针收据（历史证据不会被追溯修改，重判旧 order 不会变绿）；新 run 才检验修复——模板提示词已禁止探针越界，收据命令也容忍尾部重定向。
- **accept/rework 的源状态是白名单**：accept 从 `REVIEWING/DISPATCHED/DELEGATED/REWORK` 进入（v0.7.1 起 `DISPATCHED` 也可直接验收，走 `DISPATCHED→REVIEWING→ACCEPTED`），但 `superseded` 的 order 直接拒绝（`order_superseded`，v0.8.0）；rework 另含 `PAIRED/BRIEFED`。`PAUSED/NEEDS_DECISION/TIMEOUT` 必须先显式迁移（否则 `invalid_state`），不能再借状态图 BFS 绕回 `ACCEPTED`。唯一例外是用户显式决定：`fusion_rework({user_confirmed:true})` 会走声明的 `NEEDS_DECISION→REWORK` 边后再回到 `DELEGATED`。
- **状态机接线（v0.7.1）**：`DISPATCHED` 由 `fusion_read_state` 晋升（run 可证实 + `wait_count` 归零），`TIMEOUT` 由 `reconcile` 在 `wait_count>2` 且 run 确实查不到时写入；`ACCEPTED_PARTIAL` 现在只由显式 `fusion_accept({strict:false})` 产生（`accepted_unverified`，v0.8.0）；除此之外门禁没有「部分验收」语义，读到它而没有对应事件说明有人绕过门禁写了状态，按 SKILL.md「状态机」一节的说明处理。
- **路径作用域按真实路径判定**：变更路径与 `allowed_paths` 都做 realpath（不存在的按最近存在祖先展开），前缀按路径分段比较；经 junction/符号链接逃出工作区（即使字面在前缀内）判 `path_out_of_scope`，gap 带 `real_path`/`escaped`。
- **收据窗口含两个维度**：`created_at` 之外还看宿主 `tool_usage.started_at` —— rework 之前启动、之后才落账的调用属旧轮证据，被剔除并报 `stale_receipt`；exit 码按 `(session_id, tool_call_id)` 精确取，不再被他会话同 callID 覆盖。
- **宿主库不可读不会把 stop 降回 ok**：`refreshBudget` 保留上一次 `used_tokens` 并标 `degraded:true`；只有读得到宿主时才重算（cap 仍以 config 为准）。
- **`writeConfig` 是 v0.6 遗留在白名单里的动作**：`hostpatch/bridge-actions.mjs` 的 `ACTION_NAMES` 仍留着它；现行路径改走 `writePair`（带本地文件锁与原子替换），`writeConfig` 保留只为兼容旧客户端，新代码不应调用它。

## 目录结构

```
plugins/zcode-fusion/
├── .zcode-plugin/
│   └── plugin.json              # 清单（name/version/description/license、skills/commands/mcpServers）
├── hooks/
│   └── hooks.json               # 自动加载的 hooks 配置（6 个事件）
├── mcp/
│   └── server.mjs               # stdio JSON-RPC MCP server（12 个工具；v0.6.0 不注册 resources）
├── src/
│   ├── paths.mjs                # 路径与错误码
│   ├── config.mjs               # 配置读取/原子写
│   ├── state.mjs                # SQLite schema、状态机（迁移白名单）、事件
│   ├── brief.mjs                # Brief 冻结、acceptance_commands 白名单校验与 test 基线
│   ├── tools.mjs                # 12 个 MCP 工具的实现与分发（含 _meta.ui）
│   ├── pending-pair.mjs         # sidekick 交接：pending-pair.json 的校验/加锁/应用/删除
│   ├── gate.mjs                 # 收据门禁：judge / accept / rework / test 篡改
│   ├── receipt-class.mjs        # 工具分类单源：命令/写工具=收据，meta 不入池，bookkeeping 只记账
│   ├── budget.mjs               # token 预算快照与 ok/degrade/stop 刹车
│   ├── delegate.mjs             # 委派装配：复制脚本、返回 CreateWorkflow 参数
│   ├── recover.mjs              # 恢复快照与 reconcile（F8）
│   ├── models.mjs               # 只读解析 .zcode/v2/provider_config.json（fusion_list_models）
│   ├── session.mjs              # 只读宿主事实：最新 main_turn 模型 / 会话用量（复用 usage.mjs）
│   └── hooks/                   # SessionStart/UserPromptSubmit/PreToolUse/PostToolUse/PostToolUseFailure/Stop
├── workflow/
│   └── sidekick.dwf.ts          # 委派给 dynamic-workflows 的脚本（含 zcode-workflow 元数据块）
├── hostpatch/                   # 0.11.3：overlay 线已拆除，只剩动作面与收尾工具
│   ├── README.md                # 动作面/诊断契约与两条卸载路径
│   ├── bridge-actions.mjs       # 可单测的动作表（7 个 + patchStatus）
│   ├── usage-probe.mjs          # 子进程：会话 + 后代用量的 JSON 探针
│   ├── asar-scan.mjs            # 子进程：app.asar 注入标记扫描（1 MiB 分块）
│   ├── patch.mjs                # status / 外科式 uninstall
│   └── uninstall.mjs            # 备份还原式 uninstall（默认 dry，--yes 才写）
├── commands/
│   └── fusion.md                # /fusion
├── skills/
│   └── fusion/
│       └── SKILL.md             # fusion 技能
├── scripts/
│   └── validate-manifest.mjs    # 清单/hooks/模板校验器
├── test/
│   ├── core.test.mjs            # 状态机/配置/工具面/MCP 握手
│   ├── gate.test.mjs            # 门禁、预算、委派、恢复（含派发纪元/超时阈值/从 DISPATCHED 验收）
│   ├── hooks.test.mjs           # 6 个钩子的真实子进程测试
│   ├── invariants.test.mjs      # §8.8 源码不变量（不建 run、不写宿主表）
│   ├── ux.test.mjs              # 清单/命令/skill/README 校验
│   ├── settings.test.mjs        # v0.3：env 播种/模型目录/apply_to_task
│   ├── pending-pair.test.mjs    # v0.6：交接文件（校验/合并/终态/并发一次生效）
│   ├── panel-v05.test.mjs       # v0.5：pair 与 session 只读事实（面板断言已于 v0.6 删除）
│   ├── usage-v05.test.mjs       # v0.5：用量口径 + v0.7.1 sessionsUsage 批量等价与探针形状
│   ├── hostpatch-bridge.test.mjs      # 动作表（含异步 patchStatus 缓存/回退、文件集）
│   ├── hostpatch-asar-scan.test.mjs   # 子进程扫描（跨块 marker、CLI 退出码）
│   ├── hostpatch-usage-probe.test.mjs # usage-probe 契约（node:sqlite 夹具）
│   ├── hostpatch-uninstall.test.mjs   # 备份还原式 uninstall（dry / --yes / 无备份）
│   └── rsi/
│       ├── runner.mjs           # RSI 语料执行器（23 条，stdout 一个 JSON，退出码 0/1）
│       ├── corpus.mjs           # 23 条对抗用例；r01/r02 真实库优先、缺失时用合成 fixture
│       └── fixtures/            # real-smoke-host.json（宿主行快照）、synth-fusion.json（最小合成库计划）
└── README.md
```

## 许可证

Apache-2.0。
