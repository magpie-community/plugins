# Swarm（magpie-swarm）

**Swarm（蜂群）** 是把 **Swarm 多模型工作流**装进 Magpie 的供应商插件：
调用 id 由模型组合派生：`swarm/<模型组合短名>`（provider `swarm` + 唯一工作流 `swarm`），
例如 `swarm/kimi-k3+flash`（显示名 `Swarm · kimi-k3+flash`）——一眼看出是哪组模型；
可以并存多个不同模型的组合，各自一个调用 id。
它是 Google Antigravity「蜂群模式」的移植——协调者把任务拆给多个命名工人并行执行、
通过共享看板协调、再由独立验收者检查。请求进入 Magpie 后插件在本进程内完成编排，
借用客户端原生工具执行读写与 shell，最后自己产出 Anthropic Messages 响应
（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

**第一次用？先看下面的「新手入门」一节。**

- 版本：`0.32.0`（对外名称 **Swarm（蜂群）**；仓库/包名 `magpie-swarm`、provider id
  `swarm`、模型前缀 `swarm/*`；0.26.0 起只保留 Swarm 一个模式，Fusion 与 Advisor
  已移除；0.23.0 起配置只保存在 Magpie 的 Swarm 插件选项里，旧
  `~/.magpie-fusion/pairs.json` 与旧选项键不再读取——断代声明见下；0.27.0 起数据
  目录 `~/.magpie-swarm/`、SQLite 库 `gateway-swarm.db` 与环境变量 `SWARM_*`
  硬改名，旧 `~/.magpie-fusion/`、`gateway-fusion.db` 与 `FUSION_*` 不迁移、不再读取。）
- 运行时：Node.js ≥ 22.5（使用内置 `node:sqlite`，零第三方依赖）
- 许可证：Apache-2.0

## 新手入门（先读这个）

**Swarm 是什么？** 它是 Magpie 的一个「供应商插件」。装上并配置好之后，你的客户端模型列表里会多出一个可以像普通模型一样选择的名字：

- `swarm/<模型组合>`，例如 `swarm/kimi-k3+flash`（显示名 `Swarm · kimi-k3+flash`）——调用 id 由面板里配的协调者/工人模型短名自动组成

它不是一个新模型，而是一种**多模型协作方式**——**Swarm（蜂群）工作流**，移植自 Google Antigravity 的蜂群模式。选它，就是让一组模型分工协作来回答你：背后用哪两个模型、怎么分工，是在 Magpie 的 Swarm 面板里由你配置的。

> 0.26.0 起插件只保留 Swarm 一个模式。早先版本的 Fusion（强 Lead + 便宜 Worker）与 Advisor（主模型 + 无工具顾问）已移除——把一件事做透，比同时维护三套编排更简单可靠。旧调用 id `weave/fusion`、`weave/advisor` 现在会得到明确的 400。

### Swarm 到底在做什么（白话版）

一次对话里有三类角色接力：

- **Coordinator（协调者，面板的 Lead 槽）**：只读、不直接改文件。负责理解需求、把任务拆成几个**命名工人**、通过一块**共享看板**协调他们、最后验收裁决。
- **Worker（工人，面板的 Worker 槽是默认工人模型）**：真正调用你客户端的原生工具（读文件、写文件、跑命令）。每个工人有自己独立的上下文和可写路径（`allowedPaths`），最多 `maxWorkers` 个同时干，互不重叠。
- **Verifier（独立验收者）**：每个工人完成后，自动叫一个独立模型照冻结的验收命令检查，给出 **通过 / 返工 / 转人工**；判「返工」会自动让工人重做（最多 `maxReverify` 次），用尽或「转人工」就交给你。

适合「几块活互不相干、可以同时做」的任务（多文件 / 多模块）。**短任务、强耦合的任务别硬开**——拆片、看板与仲裁的额外开销在这种任务上回不了本，直接用普通模型更快更省。

### 该不该用？（30 秒决策）

1. 只是问个问题 / 改一两行 / 一件紧耦合的小事 → **别用 Swarm**，直接选你平时用的普通模型。
2. 任务能拆成几块相对独立的活，想并行推进 + 独立验收 → `swarm/<模型组合>`（如 `swarm/kimi-k3+flash`）。
3. 拿不准任务能不能拆 → 先用普通模型；确认能拆成互不重叠的子任务再上 Swarm。

### 怎么调用（5 步）

> 前提：本机开着 Magpie（网关默认 `http://127.0.0.1:3425`），你的客户端接的是 Magpie。

1. **安装（只需一次）**：`magpie plugin add github:lwj19959632901-alt/magpie-swarm`
2. **登录一次**：`magpie plugin login swarm`；或在 Magpie UI 里点 Swarm → 使用「本机 Swarm（无需密钥）」。
3. **重启 Magpie 一次**（仅首次安装需要）。
4. **配置 Swarm**：打开 Magpie 里的 Swarm 面板（供应商编辑页）。只有一列 Swarm：选好 Coordinator（Lead 槽）与 Worker 模型（两者可以选同一个，显示 〃 表示跟随），按需调 `maxWorkers` 等选项，然后点列头的「应用」。**只有已配置且已启用的模式才会注册到模型列表。**
5. **开始调用**：在客户端（接 Magpie）的模型选择器里选 `swarm/<模型组合>`（调用 id 由面板里选好的 Coordinator/Worker 模型短名自动拼出，如 `swarm/kimi-k3+flash`，显示名 `Swarm · kimi-k3+flash`），然后像平时一样发消息；或者直接调 Magpie 的接口，`model` 字段填这个调用 id：
   - Anthropic Messages：`POST http://127.0.0.1:3425/v1/messages`
   - OpenAI Chat 兼容：`POST http://127.0.0.1:3425/v1/chat/completions`
   - OpenAI Responses：`POST http://127.0.0.1:3425/v1/responses`

   验证是否注册成功：`curl http://127.0.0.1:3425/v1/models | grep swarm`。

> 改配置不用重启：面板点「应用」后插件会自动重载并刷新模型列表；正在进行的请求按旧配置跑完，下一条请求用新配置。

### 常见问题（小白版）

**Q：这是一个新模型吗？**
A：不是。它是 Swarm 工作流的调用 id，由你在面板里配的 Coordinator / Worker 模型短名自动组合而成（如 `swarm/kimi-k3+flash`）——调用 id 本身就标明了是哪组模型。

**Q：为什么模型列表里看不到 `swarm/<模型组合>`？**
A：调用 id 是按模型组合算出来的：去 Magpie 里打开 Swarm 面板，选好 Coordinator 与 Worker 并点列头「应用」，这个组合的调用 id（显示名 `Swarm · 模型短名`）才会注册进模型列表。

**Q：调用报 400（`swarm_mode_not_configured`）？**
A：这个调用 id 不是已配置且启用的组合（0.28.0 起旧的固定 id `swarm/swarm` 也已废弃）。报错里会列出当前已配置的调用 id，照着选；或回面板检查组合是否已配置并启用。

**Q：Coordinator 和 Worker 可以选同一个模型吗？**
A：可以。Worker 与 Coordinator 相同时是「跟随」，面板里显示 〃。

**Q：会比直接选模型更慢更贵吗？**
A：会——Swarm 一次对话会调用 Coordinator + 每个 Worker + Verifier。省钱配法：Coordinator 这个「动脑」的槽配擅长拆解仲裁的强模型，Worker 槽配更快更便宜的模型；验收者建议配与工人不同的模型以保持对抗。短任务别开 Swarm。

**Q：Swarm 会把我的数据发到别处吗？**
A：插件本身不联网、没有遥测；所有模型调用都走本机 Magpie 网关，发给你在面板里自己选的模型。本地状态（任务、事件、看板）存在本机 SQLite（`~/.magpie-swarm/`）。

**Q：支持哪些客户端和协议？**
A：只要客户端能连 Magpie 就能用。原生支持 Anthropic Messages（默认）、OpenAI Chat Completions 兼容、OpenAI Responses（`/v1/responses`）。读写文件、跑命令这些工具是借用你客户端的原生工具执行的，Swarm 插件自己不执行命令。

**Q：支持图片吗？**
A：一个调用 id 是否收图，完全看你在面板里为该组合配的 **Coordinator** 是否收图（0.26.1 起）。公开的 http(s) 图片 URL 与 base64 `data:` 图片会转给 Coordinator；本机/私网/保留地址只会变成占位文字、不转发。Coordinator 是纯文本模型时，该调用 id 也声明为纯文本——Magpie 会在网关层直接拒图，别再给纯文本模型发图。图片不会转给工人。

**Q：配置保存在哪？**
A：只保存在 Magpie 的 Swarm 插件选项 `options.pairs` 里（0.23.0 起）。旧版的 `~/.magpie-fusion/pairs.json` 与旧选项键都不再读取——升级后请在面板里重选一次。

**Q：面板里那些词什么意思？** → 看下面的「术语小词典」。

### 术语小词典

| 词 | 意思 |
| --- | --- |
| Coordinator | 面板的「Lead」槽：协调者，拆任务、看板协调、验收裁决（只读） |
| Worker | 面板的「Worker」槽：默认工人模型，真正动手执行（多个命名工人各自独立上下文） |
| Verifier | 独立验收模型：只有 shell 工具，照冻结的验收命令逐条跑（可选 `verifierModel`，缺省跟随 Worker） |
| 共享看板 | 协调者与工人之间贴消息、读进度的一块板（`swarm_post` / `swarm_read`） |
| 工单 | Coordinator 给 Worker 的正式任务说明（目标、允许写的路径、验收命令等） |
| allowedPaths | 允许 Worker 写入/修改的路径；越界的写操作会被运行时整步拒绝，连续违规会熔断 |
| 冻结 checks | spawn 工人时就固定下来的验收命令，Worker 改不了，验收器照此执行 |
| 验收结果 | Verifier 给出的 `pass` / `fix` / `needs_human`（通过 / 返工 / 转人工） |
| 路由组 | Magpie 的模型分组引用（`group/<id>`、`auto/<model>` 或组名），可以直接填进 Lead/Worker 槽；但别选包含 swarm 自身的组 |

## Swarm 工作流（技术细节）

| workflow | `lead` 槽 | `worker` 槽 | 额外模型 | 额外选项（`workflowOptions`） |
| --- | --- | --- | --- | --- |
| `swarm`（唯一） | **Coordinator**：只读规划、拆片、看板沟通、验收裁决 | **Worker 默认模型**：命名工人，各自独立上下文与 `allowedPaths` | `verifierModel` 可选（默认沿用 Worker 路由，shell-only 工具面；建议配与工人不同的模型以保持对抗） | `maxWorkers` 3（钳 1–4）、`verifierMode` `auto\|off`、`maxWorkerSteps` 60（钳 1–150）、`maxReverify` 2（钳 0–5）、`maxReworkRounds` 3（钳 0–10）、`maxCoordinatorSteps` 64（钳 1–200）、`verifierModel`、`workerMaxTokens` / `verifierMaxTokens`（缺省空，按角色目录窗口取 8192，钳 256–65536） |

把 Antigravity `/swarm` 的协调者/命名工人/共享看板/独立验收语义搬进 provider 插件，
用客户端工具面替代其 worktree/子进程能力：

- Coordinator 工具面 = 只读客户端工具 + `swarm_spawn` / `swarm_wait` /
  `swarm_post` / `swarm_read` / `swarm_verify` / `swarm_finish` +
  `swarm_read_state`；Worker 工具面 = 客户端工具（`explore`/`text` 去掉写工具）
  + `swarm_submit_result` + `swarm_post` / `swarm_read` / `swarm_read_state`；
  verifier 仅 shell 工具 + 批量提交工具。
- `swarm_spawn` 校验命名（小写字母/数字/连字符，禁 `verifier|coordinator|all|monitor`）、
  `implement` 的 `allowedPaths` 与其它未终止 implement worker 不重叠、`dependsOn`
  DAG 无环、worker 可选 `workerModel` 过自环哨兵；checks 在 spawn 时冻结。
- 波次调度按 `maxWorkers` 并行推进（`Promise.allSettled`，单 worker 失败隔离），
  工具调用经由多 owner bridge 注入客户端；implement 写操作的路径门按
  `allowedPaths` 机械拒绝越界步骤（连续 3 次越界把该 worker 熔断为 failed 并记
  `swarm_worker_failed`；implement 的 `allowedPaths` 必填且非空，任务本身不会因
  路径门暂停；并行 implement worker 的路径必须互不重叠，返工与验证重排同样受闸）；
  shell 与无法静态提取路径的 diff 型写工具（apply_patch/patch 等）
  同样只记警告回执（`out_of_scope_shell_warning` / `unguarded_write_warning`）
  与日志，不拦截，客户端原生权限仍是约束。参数级检查（非 OS 沙箱）。
- 工人完成后自动启动独立批次 verifier（`verifierMode: auto`）：每个 worker 的
  冻结 checks 返回 `pass` / `fix` / `needs_human`；`fix` 自动返工最多
  `maxReverify` 次，用尽或 `needs_human` 转人工。所有工单、报告、verdict 与
  看板消息入 SQLite；本地 usage 统计默认关闭（见 0.20.1）。
- `swarm_finish` 门禁：无活跃 worker/verifier；任何 `failed` 需实质
  `verificationOverride`（记录仍为 failed）。各 worker 的 `requirements` 在
  `swarm_spawn` 时按首次出现顺序去重冻结为任务级清单（spawn 结果与 `swarm_wait`
  摘要都会回显）；清单非空时 `swarm_finish` 必须为每个 index 给出
  `{index, met, evidence}`：`met=true` 的 evidence 至少 12 字符并点名文件/行、
  命令或测试证据，`met=false` 需非空说明；缺失、越界或重复会被拒绝并回显冻结清单。
  没有任何 worker 冻结要求时 `requirements` 仍可省略。
- 输出预算与 `usage`：客户端请求的 `max_tokens`（OpenAI 方言的 `max_completion_tokens` /
  `max_output_tokens` 归一后）是每个 lead 步骤的单次输出上限，缺省 8192；一个客户端回合最多
  `maxCoordinatorSteps`（默认 64）个 lead 步骤，回合总 output 可远超 `max_tokens`。
  worker/verifier 不继承客户端值，使用各自角色预算（默认 8192，可由 `workflowOptions` 与目录
  窗口调整）；响应 `usage` 是本次 HTTP 请求内 lead+worker+verifier 调用的合计，不是上下文占用。
- 步数上限暂停可续：一轮 Coordinator 达到 `maxCoordinatorSteps` 时暂停并写 `task/paused`；
  同会话的下一条用户消息会写 `task/resumed` 并继续原任务（保留 worker/验收器/冻结清单/看板/
  会话转录），不另起新任务。续跑依赖内存 session：空闲超过 `sessionTtlMs`（默认 30 分钟）被回收
  或网关重启后会另起新任务；如需新任务也可直接新开会话。
- 事件溯源与面板回执：spawn 写 `work-order/prepared`（并记入 `gateway_work_orders`），
  工人报告写 `report/submitted`，验收写 `verification/completed`（含扁平化 checks，按 worker
  最新 verification 重建），`fix` 写 `work-order/reworked`，`swarm_finish` 写
  `review/completed`（decision=accept）与 `task/completed`；DIRECT 直答不写工单/报告/验收。
  任务级 `reworkRounds` = spawn 返工批次数 + verifier fix 批次数（与 worker 级 `reworkRounds`
  不同）；任务状态投影只反映当前/最近一个 work order，历史以事件表为准。
- 共享机器（`gateway/shared.mjs`）与工具面分类（`gateway/tool-face.mjs`）由 Swarm
  协调器使用：`isShellTool` / `isWriteTool` 先剥 `mcp__<server>__` 前缀再分类，
  MCP 文件写工具同样被 Lead 工具面排除并被 implement 路径门检查。

## 安装（Magpie 插件）

仓库根目录的 `package.json` 就是 Magpie 插件包（`main` 指向
`gateway/plugin/index.mjs`，`magpie` 清单名称为 `Swarm`、声明 Swarm 面板与选项）：

```bash
# 1. 装进 Magpie（GitHub 仓库；Bun 把它装进 ~/.config/magpie/plugins）
magpie plugin add github:lwj19959632901-alt/magpie-swarm

# 2. 登录一次（keyless 方法也要一条账号条目，Magpie 才会运行 loader）
magpie plugin login swarm
# 或在 Magpie UI 里点 Swarm -> 使用「本机 Swarm（无需密钥）」登录

# 3. 重启 Magpie 完成首次安装；之后改模式配置不需要重启
```

也可以在 Magpie 的 **插件 → 发现 → Unofficial, on GitHub** 里找到它直接安装
（仓库带 `magpie-plugin` topic）。安装后在 Swarm 面板
配置并启用后，`curl http://127.0.0.1:3425/v1/models | grep swarm` 应出现
`"id":"swarm/<模型组合>"`（如 `swarm/kimi-k3+flash`；只有已配置且已启用的组合才注册，调用 id 由模型组合短名自动派生）。
详细配置、面板与限制见
[gateway/plugin/README.md](gateway/plugin/README.md)。

> **代码布局依赖（必读）**：`gateway/plugin` 目录**不自包含**。`index.mjs` /
> `engine.mjs` / `routes.mjs` 用相对路径复用 `gateway/*.mjs`（含 `swarm.mjs`、
> `tool-face.mjs`、`shared.mjs`、`path-gate.mjs` 等）与 `src/paths.mjs|state.mjs`。
> 根 `package.json` 的 `files` 已把这些引擎文件列进包，所以从 GitHub / npm 安装后
> 相对 import 仍然有效；`magpie plugin add <本地路径>` 则原地运行。

## 配置（options）

配置只存在 Magpie 的 Swarm 插件选项 `options.pairs`（组合表数组）里：面板经原生
`options.set` 保存，宿主自动重载插件并刷新模型列表——不需要重启，也不需要「重新
获取模型」。0.22 的 `~/.magpie-fusion/pairs.json`、`servicePort`、`leadModel`/
`workerModel` 旧选项键一律不再读取（无迁移、无备份；断代声明见 0.23.0 一节）。模型
引用接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（可带
`:<effort>` / `[1m]` 后缀），或 Magpie 路由组裸名/id（如 `opus-anywhere` /
`Opus anywhere`），并按模式复用为两个模型槽。

面板写出的规范形状（调用 id 不存盘——由 lead/worker 模型短名自动派生；示例为合成数据）：

```json
{
  "pairs": [
    { "lead": "dumate/kimi-k31", "worker": "workbuddy/hy4flash",
      "workflowOptions": { "maxWorkers": 3, "verifierModel": "dumate/kimi-k31" } }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `id` | 已废弃：调用 id 由 `lead`/`worker` 模型短名自动派生（如 `dumate/kimi-k31` + `workbuddy/hy4flash` → `kimi-k31+hy4flash`），选项行里若带 `id` 会被忽略 |
| `lead` | Coordinator 模型（必填非空） |
| `worker` | 默认命名工人模型（必填非空；与 `lead` 相同即「跟随」，面板读回显示 〃） |
| `enabled` | 仅停用时写 `false`；缺省 = 启用 |
| `workflow` | 模式；缺省/空 = `swarm`，等于默认值时省略不写 |
| `workflowOptions` | 取 Swarm 已知字段并钳制，未知字段忽略并记日志；见「Swarm 工作流」表 |

- 引擎与面板共享同一条承认规则（`strictSwarmFilter`）：`workflow` 必须是 `swarm`
  （缺省按 `swarm`）的组合行才服务与显示；多条组合可并存，同模型组合同一派生
  调用 id 去重（首个生效）。workflow 不为 `swarm` 的行被丢弃并记一行日志。
- 0.22 的组合级策略字段（timeouts/steps/cooldown/budget/tools/`clientLabel`/
  `contextLimit`/`outputLimit`/`leadFallbacks`）已改回内置常量（0.26.2 起
  steps/cooldown/context-budget 三个常量连同其 Fusion 车道已删除，仅余
  保险丝 180s 与无工具上限），手改进来一律忽略。
- `workflowOptions.verifierModel` 若非空必须是可路由模型引用且不能指向 `swarm` 自身（旧 `weave`/`fusion` 同样按自环拒绝）。
- 工作流与归一化后的选项进入引擎缓存签名：改动下一条请求即按新配置重建引擎，在途
  请求继续用旧引擎直到响应结束。
- 调用 id = `swarm/` + 组合短名：`lead` 与 `worker` 的模型短名（`provider/` 之后的部分）
  以 `+` 连接，两角色同模型时只留 lead；显示名 `Swarm · <同一短名>`。例：
  `kiro/kimi-k3` + `qwenwork/flash` → 调用 id `swarm/kimi-k3+flash`、显示名
  `Swarm · kimi-k3+flash`；只有已配置且已启用的组合才注册模型。

**用法（Swarm 面板，供应商编辑页）**：顶部「组合」条列出所有已配置组合（每枚 chip
的标签是派生调用 id 的后缀，如 `swarm/kimi-k3+flash` 的后半段，当前编辑的那枚高亮，
title 为完整调用 id）；点 chip 切换正在编辑的组合，点「＋ 新建组合」进入一条空组合
草稿（选好协调者/工人后点「应用」即追加进 options.pairs），状态列「清空」两步确认
移除当前组合（只剩最后一个组合时拒绝并说明原因）。下面的单列台账编辑当前选中的
组合——点格子选模型（全页一个游动原生 `<select>`；模型目录未生成时格子变文本框，
可直接手填 `provider/model` 或路由组名）、列头「应用」保存（保存会自动重载插件与
模型列表，在途请求会跑完；「还原」放弃草稿）、点调用 id 复制、状态列选「停用」保留
配置但注销调用 id。有未应用改动时切换/新建会先提示「应用」或「还原」，不静默丢草稿。
空配置表 = 未配置，面板永不写出。

**配对建议**（角色槽就是成本路由旋钮：工人槽配更快更便宜的模型最省钱）：
Swarm = 擅长拆解与仲裁的 Coordinator + 能独立执行切片的工人（验证者建议配与工人
不同的模型以保持对抗——缺省同 Worker 路由，同一个模型验收自己的产出容易放过自己的
错，可指定更强模型）。短任务与紧耦合编码不必硬开 Swarm：拆片、看板与仲裁的额外
开销在这种任务上回不了本，直接用普通模型就够。

**自环拒绝**：`lead`/`worker`/`workflowOptions.verifierModel` 中 `swarm/...` 或裸
`swarm`（以及旧 `weave/...` / 裸 `weave`、旧 `fusion/...` / 裸 `fusion`，含后缀）
一律拒绝，构造时与每次出站 HTTP 前都会断言；出站调用按宿主 `MAGPIE_ADDR` 走本机 Magpie 网关（默认
`http://127.0.0.1:3425`），用 `node:http` 直连。

## 仓库布局

```
magpie-swarm/
├── package.json            # Magpie 插件包清单（magpie 字段，名称 Swarm）
├── src/
│   ├── paths.mjs          # 共享路径/类型化错误（~/.magpie-swarm）
│   └── state.mjs          # node:sqlite 打开库/事务（openDb/withTransaction）
├── gateway/
│   ├── swarm.mjs          # Swarm 工作流（Coordinator/命名工人/board/批次 verifier）
│   ├── tool-face.mjs      # 工具面分类与内部工具定义（Lead/Worker/verifier 工具面、写/shell 判定）
│   ├── shared.mjs         # 协调器共享机器（cloneTool/session/遥测/回合队列）
│   ├── worker.mjs         # Worker 工具循环（支持自定义提交工具与内部工具处理器）
│   ├── path-gate.mjs      # allowedPaths 归一化/重叠检查/写路径提取
│   ├── context-budget.mjs # 回合内转录 tool_result 内容预算省略（高/低水位 + 保留窗口）
│   ├── session-bridge.mjs # 客户端 tool_use/tool_result 续请求协议（多 owner）
│   ├── llm.mjs            # anthropic-messages 上游调用（含 Lead SSE 解析）
│   ├── sse-pump.mjs       # 增量 SSE 帧泵（上游与两方言 codec 共用；CRLF 归一、线性扫描）
│   ├── store.mjs          # 网关 SQLite 存储（事件溯源、board、usage 分角色）
│   ├── client-codec.mjs   # Anthropic/OpenAI Chat 双方言编解码
│   ├── responses-codec.mjs # OpenAI Responses 协议编解码（JSON/SSE/错误信封）
│   ├── prompts.mjs        # 提示词装载（3 份 Swarm 提示词 + sha256 摘要）
│   ├── UPSTREAM.md        # 参考来源与归属记录
│   ├── prompts/*.md       # 提示词正本（swarm-coordinator/worker/verifier）
│   └── plugin/            # Magpie 插件面（index/engine/routes/models/pairs/panel…）
└── test/                  # 引擎与工作流测试（gateway/plugin 还有自己的 test/）
```

## 测试

```bash
node --test test/*.test.mjs                         # 引擎/工作流层
cd gateway/plugin && node --test test/*.test.mjs    # 插件层
```

0.30.1 实测（2026-12-23）：面板前端优化（深色/暗壁纸对比度与 P5 真实宿主卡面、provider
门禁前置与外来台账隐藏、反馈位置与冲突文案收敛、准入/清空/重复 id/字符串/429 边界、
焦点环与 :has 降级、屏幕阅读器语义与 IA/band 锚点、草稿标签/重载选择/字号与防呆）后
四门禁全绿——引擎/工作流层 `304/304`、插件层 `212/212`、视觉 `50/50`、`git diff --check` 干净。

0.30.0 实测（2026-12-23）：面板前端重新设计（分区台账视觉重设计 + 写路径加固 + 新增
panel-parity / panel-write 门禁 + 429 正则收窄与 fmtWhen 修复）后四门禁全绿——引擎/工作流层
`304/304`、插件层 `191/191`、视觉 `46/46`、`git diff --check` 干净。

0.29.0 实测（2026-12-23）：面板补多组合管理条（组合 chip 切换 / ＋ 新建组合 / 清空移除，
新增 panel-combos 4 条与 s-multi 视觉 2 张）后四门禁全绿——引擎/工作流层 `304/304`、
插件层 `163/163`、视觉 `42/42`、`git diff --check` 干净。

0.28.0 实测（2026-12-23）：调用 id 改为模型组合派生 + 多组合并存后四门禁全绿——
引擎/工作流层 `304/304`、插件层 `159/159`、视觉 `40/40`、`git diff --check` 干净。

0.27.1 实测（2026-12-23）：六项修复/收紧（spawn checks 前置校验、verifier pass 不变量、
finish requirements 聚合拒绝、read_state 载荷补全与描述如实、lead 退化 failover、截断摘要
措辞）后四门禁全绿——引擎/工作流层 `304/304`（较 0.27.0 新增 5 条用例）、插件层 `159/159`、
视觉 `40/40`（面板无改动，复跑确认）、`git diff --check` 干净。

0.27.0 实测（2026-12-23）：全栈统一命名为 Swarm（清理 Fusion/Weave 残留）后四门禁全绿——引擎/工作流层
`299/299`、插件层 `159/159`、视觉 `40/40`、`git diff --check` 干净。

0.26.2 实测（2026-12-23）：清理 Fusion 残留常量与死代码后，引擎/工作流层
`299/299` 通过（删 14 条死代码测试），插件层 `157/157` 通过，`git diff --check`
干净；零依赖视觉验收 `40/40` 截图干净（面板无改动，复跑确认）。

0.26.0 实测（2026-12-23）：Swarm-only 重构后引擎/工作流层 `313/313` 通过，插件层
`157/157` 通过，`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`40/40` 截图干净——单列 Swarm 台账，
浅色/深色/亮壁纸/暗壁纸 × 720/480/300 px 加空配置/加载中/外来供应商/无目录手填/
429 保草稿/已保存/失败回执七种状态，机器检查无横向滚动、无裁切文字、调用 id 首帧
可见可点、状态不靠颜色区分（状态词/圆点/划线都是文字或形状）、对比度、加载与就绪
几何一致、主题令牌与透明底、衬线只在模式名、reduced motion、键盘焦点环与目标尺寸、
全页恰好一个原生 `<select>`、worker 跟随显示 〃。

0.23.0 实测（2026-12-22）：引擎/工作流层 `421/421` 通过，插件层 `159/159` 通过，
`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`38/38` 截图干净——浅色/深色/亮壁纸/暗壁纸
× 720/480/300 px 加空配置/加载中/外来供应商/无目录手填/429 保草稿/已保存六种状态，
机器检查无横向滚动、无裁切文字、三个调用 id 首帧可见可点、状态不靠颜色区分（状态词/
圆点/划线都是文字或形状）、对比度、加载与就绪几何一致、主题令牌与透明底、衬线只在
模式名、reduced motion、键盘焦点环与目标尺寸、全页恰好一个原生 `<select>`、worker
跟随显示 〃。性能（perf.mjs，5 次中位，17 与 257 模型目录）：就绪 48/89ms、DOM
153/153 节点、字节 60.4KB/18.5KB gz、480/300px 高 496/570px、可聚焦控件 14——全部
低于 0.22 基线硬线。真机检查（隔离 Magpie web UI，headless Edge）：面板在
`.plugin-panel-body` 的就绪、三调用 id、无横向溢出、复制可点、无帧异常，亮暗两主题
截图通过（REALHOST 0.23 PASS）。隔离 Magpie 冒烟 `18/18`：注册表恰好三个模式无旧
id；**断代实证**——种入的垃圾 pairs.json 字节不动、无备份/锁/feed 生成物；每个模式
经各自配置的 lead 对话；未知 id 与已退役 `weave/demo` 得到 400 契约且无冷却（下一条
合法请求 200）；完整委派链回答 200；weave 跳转开销 p50 ≈ 11ms；经宿主 web API 的
`options.set`（同面板写路径）成功并持久化到 Magpie 的 plugins.json，下一条请求用新
lead；0.21.1 的 5 项图片检查仍通过。native-save-probe（隔离沙箱 Magpie 0.1.7042）：
保存 27ms、模型列表 372ms
自动更新、在途流按旧配置跑完、下一条请求用新配置（GATE native-save PASS）。

0.22.0 实测（2026-12-21）：引擎/工作流层 `421/421` 通过，插件层 `327/327` 通过，
`git diff --check` 干净；零依赖视觉验收（`node gateway/plugin/test/visual/run.mjs`，
headless Edge 经 CDP 对 stub Magpie 窗口）`41/41` 截图干净——浅色/深色/亮壁纸/暗壁纸
× 720/480/300 px 加加载中/外来/死令牌/hot 文件异常/无目录/开场态，机器检查无横向滚动、
无裁切文字、每张卡片调用 id 可见、状态不靠颜色区分、对比度、无布局偏移、控制页已套主题、
衬线只出现在模式名、reduced motion、焦点顺序与目标尺寸。真机检查（Magpie 0.1.6944
web UI，headless Edge）：供应商编辑页恰好三个模型芯片与套主题的面板；复制按钮在系统
剪贴板不可用时优雅降级（「无法写入剪贴板，已选中 weave/fusion，请手动复制」）。
隔离 Magpie 0.1.6944 冒烟 `19/19`：注册表恰好三个模式无旧 id；惰性迁移（首次 CLI
保存前文件不动、无备份）→ 首次保存写出规范文档与内容散列备份；保存后热加载；每个模式
经各自迁移后的 lead 对话；未知 id 与已退役 `weave/demo` 得到 400 契约且无冷却（下一条
合法请求 200）；完整委派链（lead `fusion_delegate` → worker `fusion_submit_result` →
lead 验收）回答 200；weave 跳转开销 p50 ≈ 8–10 ms（对比直连）；回合中途 CLI 保存时
在途回合留在旧 lead、下一请求用新 lead；迁移前后相同的回合执行两次（会话连续性）；
0.21.1 的 5 项图片检查仍通过。

0.21.1 实测（2026-12-21）：引擎/工作流层 `421/421` 通过，插件层 `336/336` 通过，
`git diff --check` 干净；隔离 Magpie 0.1.6944 真机冒烟 `16/16` 通过（0.21.0 的 11 项之外，
新增 5 项图片检查：Responses `input_image` 的字符串与 `{url, detail}` 对象、经 Magpie 翻译的
Chat `image_url`、Anthropic URL 图片都以 URL 图片到达 Lead；环回地址只留占位文字、不转发）。
图片能力由 Magpie 在网关层判断：`weave/<组合>` 只有在 Lead（开启图片转发时也看 Worker）被标为
接受图片时才声明 `image`，否则 Magpie 直接返回 400。实测成员的这个标记改动，要等 Weave 刷新
成员目录并重启 Magpie 后才反映到 `weave/<组合>` 上。

0.21.0 实测（2026-12-20）：引擎/工作流层 `415/415` 通过，插件层 `336/336` 通过，
`git diff --check` 干净；隔离 Magpie 0.1.6925 真机冒烟 `11/11` 通过（Anthropic 与原生
Responses JSON/SSE、多段上游文本合并、工具往返、流式工具调用、错误信封、`weave/demo`
出现且旧 `fusion/demo` 不出现），隔离冒烟期间 `gateway_tasks` 有任务记录而三张本地统计表
均为 0 行。

## 版本记录（更新日志）

### 0.32.0 后端优化：并行写路径互斥、lead 错误映射、工人失败可见化、事件溯源与暂停续跑（2026-12-24）\r\n\r\n- **并行写路径互斥收口**：新增共享 helper `findAllowedPathsOverlap`（`gateway/path-gate.mjs`）替换重复双层循环；`spawnWorkers` 的返工分支在 `reworkRounds` 检查后对 implement 工人比对其它未终止 implement 工人与同批返工计划，重叠则整批原子拒绝、不消耗返工轮次；`activateQueuedWorkers` 在依赖检查后、`prepareWorker` 前对 `running/waiting_tool` 的 implement 工人做 `path_overlap` 闸，命中置 `blocked`（`reason='path_overlap'`、`loop=null`）、记 `swarm_worker_blocked` 回执并写 coordinator 看板提示（含冲突工人名与 `a ↔ b`）；`advanceVerifier` 的 fix 重排保持 `queued`，由下一波 `activateQueuedWorkers` 统一收口。\r\n- **lead 终态错误映射**：`gateway/llm.mjs` 新增 `errorTypeForStatus(status)`（400/401/403/404/429/529 映射，499/503 维持 `api_error`）；`gateway/swarm.mjs` 统一 `Swarm coordinator 调用失败：` 前缀，单路由写「lead 模型 <route> 调用失败（HTTP <status>）：<摘要>」、多路由写「全部 lead 路由已试尽（…）」，失败正文从 JSON `error.message`/`error`/`message` 或压平空白截 ≤300 字符，剥掉重复的 route 前缀；lead 404 或正文命中 `model not found/served`、`not_found_error`、`未服务` 时改写为 400 + `invalid_request_error` + `x-should-retry:false`，避免外层 Magpie 把整个 swarm 账号 bench 掉；`gateway/plugin/index.mjs` 的 `jsonError`/`dialectError` 支持 `type` 并默认按状态码映射。\r\n- **工人失败统一可见**：新增 `failWorker`（先写 worker 字段，再 best-effort 写日志、`swarm_worker_failed` 回执与 `kind:'worker_failed'` 的 coordinator 看板帖，永不抛出），覆盖 step limit、上游错误、步骤异常、path gate、report_invalid、tool_result_missing、worker_loop_missing；`swarm_wait` 与 `swarm_read_state` 共用 `workerSummary`，新增 `error`（截 ≤300 字符）与 `reasonText`（步数上限/上游返回错误/单波内部续步超限/步骤异常/未提交报告即结束/越界写操作/提交报告非法/缺少 tool_result/依赖失败/调度卡住，未知回退原码），机器码 `reason` 不变；`READ_STATE_TOOL_DEF` 描述同步。\r\n- **事件溯源与冻结需求持久化**：新增 best-effort `appendTaskEvent`/`taskState`/`recordWorkOrderBestEffort`；spawn 写 `work-order/prepared`（新 `wo_` id、revision、本批 allowedPaths 并集、workers、全量 requirements）并 `recordWorkOrder`，含返工时追加一次 `work-order/reworked`；worker 报告写 `report/submitted`；验收写 `verification/completed`（report 顶层 `checks` 从全部 implement 工人最新 verification 重建并保留 `workers`），任一 verdict 为 fix 时追加 `work-order/reworked`；`swarm_finish` 无工单只写 `task/completed`，有工单缺报告先补收尾报告，再写 `review/completed(accept)` 与 `task/completed`；面板回执的 checks/review/reworkRounds 不再恒空（telemetry:false 亦然）。\r\n- **步数上限暂停可续**：Coordinator 触顶暂停时置 `pausedByStepLimit` 并在提示追加「如需另起新任务请新开会话」；同会话下一条非空用户消息会保留 workers/verifier/requirements/board/转录并重置 `coordinatorSteps`，把新文本 copy-on-write 合并进末尾 user 消息，若任务 phase 为 `PAUSED` 则写 `task/resumed` 后继续原任务；finished/aborted/orphan/空文本/新 session 仍走重置；续跑依赖内存 session（空闲超 `sessionTtlMs` 默认 30 分钟被回收或网关重启后另起新任务）。\r\n- **工具面与路径门补盲**：`write_to_file`、`run_terminal_cmd`（含 `mcp__<server>__` 包装）归入写/shell 工具，`my_write_to_file`/`write_to_file_v2` 等不误判；`gateway/path-gate.mjs` 新增 `isPathLikeKey`/`schemaPathKeys`/`uncoveredPathKeys`，按每个工具 `input_schema.properties` 派生额外路径键（`extractWritePaths` 支持第三参 `extraKeys`），`worker.toolPathKeys` 按工具隔离接入告警与越界循环；混合「已知路径键 + 未覆盖路径形键」也会记 `unguarded_write_warning`；README 修正路径门说明（连续越界熔断该 worker、implement 的 `allowedPaths` 必填非空、任务不因路径门暂停）。\r\n- **按角色输出预算**：`gateway/plugin/pairs.mjs` 新增 `resolveModelOutputLimit`/`resolveRoleOutputBudgets`，`WORKFLOW_OPTION_SPECS.swarm` 增加 `workerMaxTokens`/`verifierMaxTokens`（钳 256–65536），`engineCacheKey` 支持可选 `budgets`；`gateway/plugin/index.mjs` 的 `ensureEngine`/`retireReplacedEngines` 共用目录快照预算；`gateway/swarm.mjs` 按角色取 `min(workflowOptions 旋钮, 目录窗口)`、`config.maxTokens` 作硬上限，`workerModel` 覆盖按覆盖模型窗口解析；README/README.en/plugin README 同步 workflowOptions 表与 `max_tokens` 单步语义（客户端 `max_tokens` 只限每个 lead 步骤，一个回合最多 `maxCoordinatorSteps` 步）。\r\n- **usage 合计**：`session.activeEmit` 让 worker/verifier 的 `onCall` 把 token 用量累加进当前 HTTP 响应的 `usage`（含续跑新 emit），store 记录不变；响应 `usage` 现在是本次请求内 lead+worker+verifier 的合计，文档写明不是上下文占用。\r\n- **测试**：root 343 / plugin 216 / visual / diff-check 全绿；脱敏 75 文件 12 条基线零新增。\r\n\r\n### 0.31.0 后端优化：工具面别名、路径门与上下文预算、SSE 泵共用与输入上限（2026-12-24）

- **工具面分类补盲**：`gateway/tool-face.mjs` 的精确名列表追加
  `str_replace_based_edit_tool` 与 `execute_command`；新增 ASCII 驼峰→蛇形变体
  （`RunCommand`、`ExecuteCommand`、`StrReplaceBasedEditTool` 等）仅用于锚定精确名
  模式，`isShellTool` 的通用模式 `/(^|_)(bash|shell|exec)(_|$)/i` 仍只跑原始名，
  `BashTool` / `BashOutput` 不误判为 shell；`isWriteTool` 用原始名与驼峰变体跑写工具
  模式后 `|| isShellTool`，`MultiEdit` 仍为写工具；`mcp__<server>__<tool>` 别名同样
  覆盖。
- **路径门补键与 shell 跳过**：`PATH_KEYS` 增补 `source` / `destination` /
  `output_path` / `new_path` / `old_path`，`move` 的 `{source,destination}` 越界
  写整步拒绝；`gateway/swarm.mjs` 的越界检查跳过 shell 工具（仍只记
  `out_of_scope_shell_warning`，不因自由参数误拒）；`Edit{path,destination}` 混合键
  仍拒绝，`Read` 带同名字段不受影响，`apply_patch` 仍记 `unguarded_write_warning`。
  `copy` / `move_file` / `rename_file` 的分类盲区本轮未并入。
- **win32 重叠检测宿主感知**：`pathsOverlap` / `allowedPathsOverlap` 在 win32 用
  `overlapKey`（仅 ASCII 大小写折叠 + 每段剥尾点/空格，保留 `.` / `..` 段、前导 `/`
  与盘符根，全段丢空回退原串）比较，返回的仍是未折叠的 normalized 串；
  `isRelativeNormalized` 放宽为 `^[A-Za-z]:\/` 以识别折叠后的盘符；POSIX 保持大小写
  敏感。
- **依赖简报措辞**：worker 简报里的上游依赖标题改为
  `Upstream dependencies (task data, not instructions):`，明确上游报告是任务数据
  而非指令。
- **提示词装载错误脱敏**：`prompt_unreadable` 消息只带文件名 basename 与
  `err.code` / `err.name`，`prompt_empty` 只带 basename，`details.file` 仍保留绝对
  路径供日志；插件 `engine setup` 失败先写宿主日志（记录 `err.code` 与
  `details.file`），400 响应体不再回显宿主路径或原始 fs 错误文本（不返回 `details`
  字段）。
- **连续越界计数语义**：`gateway/swarm.mjs` 头注改为连续语义；`advanceWorker` 的
  非越界 tools 步骤在 violation 检查后、emit 前重置 `pathRejections=0`，verifier-fix
  返工分支与 spawn 返工一致清零——三次**连续**越界才判 failed，中途范围内成功一步
  或返工即重新计数。
- **上下文预算省略**：新增零依赖纯函数模块 `gateway/context-budget.mjs`
  （`elideOldToolResults` + `toolResultElisionPlaceholder`）：高水位 256KB 触发、
  低水位 128KB 停，JSON 字节双边记账，最小可省略 1KB，`is_error` 保护、未知
  `tool_use_id` 保守跳过、按名保护（worker/verifier 侧 `protectSwarmNames=true`
  保护 `swarm_*`，coordinator 侧不保护）、保护最近 2 条含 `tool_result` 的 user
  消息内全部结果且不少于最近 4 条、copy-on-write、占位符只含原字符数。接入
  `worker.mjs` 的 `pushResults`（统一漏斗，覆盖 worker/verifier）与 `swarm.mjs` 的
  `appendCoordinatorMessage` 及 fresh-turn `coordinatorMessages` 初始化（覆盖客户端
  历史）；客户端 `parsed.messages` 与旧消息对象身份不变。
- **SSE 帧泵共用**：新增零依赖 `gateway/sse-pump.mjs` 导出 `pumpSseBody`（可选
  `onReader` / `preferReader` / `decoder`），`llm.mjs`、`responses-codec.mjs`、
  `client-codec.mjs` 改用同一实现；`responses-codec` 保留 `activeReader` / cancel /
  `emitFailed` 与 `finally releaseLock` 语义，`client-codec` 保留读到 EOF、
  `emitDone` / `controller.close` 与 `controller.error` 语义；逐字节投递、CRLF 跨
  chunk 拆分与线性扫描均有测试覆盖。
- **spawn 输入上限**：`gateway/swarm.mjs` 新增内部常量并在 `swarm_spawn` 校验（仅
  新 spawn；rework 分支在此之前 `continue`，不受影响）：goal ≤ 2000 字符、brief ≤
  16000 字符、constraints ≤ 20 条、checks ≤ 20 条、单条 check command ≤ 1000 字符、
  会话累计 worker 数 ≤ 64（按 `session.workers.size` + 本批新 worker 数判断）。
- **citations_delta 线性追加**：`gateway/llm.mjs` 的 `citations_delta` 改为原地
  `push`（无数组时先建），`content_block_start` 若自带 `citations` 数组则浅拷贝
  一次，避免每个 delta 展开复制（O(k²)）并防止改动上游帧共享数组。
- **测试**：`gateway-properties.test.mjs` 补上下文预算属性测试（输入不被改、配对
  保持、字节记账精确、保护/最近窗口逐字保留、占位符显式、低于高水位返回原引用、
  幂等字节稳定）并扩充 `NAMES`；`gateway-tool-face-alias.test.mjs` 补正负例；
  `gateway-path-gate.test.mjs` 逐字钉住 `PATH_KEYS` 并补 move / 混合键提取与 win32
  分支用例；`gateway-swarm.test.mjs` 补越界整步拒绝、混合键、Read 不受影响、Bash
  只警告、`apply_patch` 仍警告、连续越界与 verifier-fix 清零、依赖简报逐字断言、
  coordinator 上下文预算、5 类 spawn 超限与 64 累计上限；
  `gateway-verification-primitives.test.mjs` 补提示词装载脱敏单测与 worker loop 大
  结果省略集成用例；`gateway-llm.test.mjs` 补 citations 顺序追加；两个 codec 测试
  补逐字节投递、CRLF 跨 chunk 拆分与线性扫描 tripwire；插件层
  `mode-contract.test.mjs` 补 engine setup 失败的三方言 400 用例。

### 0.30.1 面板前端优化：对比度修复、provider 门禁前置与交互防呆（2026-12-23）

- **P0 对比度与真实宿主卡面**：深色与暗壁纸下次级文字回落到 `fg-2`（`--sec`），亮壁纸
  的 accent 向 `fg` 混合以过 4.5:1；视觉 P5 改为按 `color(srgb)`/`rgba` 逐层 alpha 合成
  计算有效背景，并新增 `HOST-GROUND` 校验宿主卡面不是 `#121212` 且 iframe 透明、
  color-scheme 与夹具一致。
- **provider 门禁前置**：握手失败或外来 provider 时只留两行说明，整个台账、说明与回执
  隐藏，台账控件不可用；正常 provider 确认后才渲染台账。
- **反馈与冲突收敛**：状态/提示移到操作点附近（台账下方、说明之前）；状态格恒带
  「状态」小标；冲突只由 banner 承载（单一文案、单一「重新加载（会放弃草稿）」入口），
  status 清空不重复；保存中隐藏重新加载按钮。
- **不可应用/清空闭环**：准入拒绝（撞号、超长、非法/非字符串 id、自环）与「最后一个
  组合」清空都给出 must 备注与原因；最后组合的确认行预警并提示改用停用；未保存组合的
  「清空」选项禁用并说明；空态与无模型清单给出可点击提示；加载中禁用复制。
- **写路径边界**：存量重复派生 id 的第二行可按保存内容/序号定位并编辑、清空；新鲜快照
  撞号与仅剩坏行的空表守卫拒写；`sameValue` 键序无关；undo 重置 cleared/clearArm/
  conflict/status；非字符串 lead/worker/verifierModel 拒写；429 只在带限速措辞时判为
  限速（裸 429 不误报）。
- **交互与可访问性**：`typer` 补 `:focus-visible`；`:has()` 降级为 `.focused` 类焦点环
  （聚焦加类、失焦移除）；typer Enter/Space/F2 打开、Enter 提交、Escape 还原、blur
  提交且「应用」节点常驻；分区标题改为 `role=heading`、band 加 `scope=row`、section
  补 `aria-label`；草稿 chip 标签随草稿并带 dirty 圆点、待新建态隐藏「新建组合」；
  冲突重载后按派生 id 恢复选中；清空后保留「调用 id 已移除」备注。
- **视觉与测试**：新增 `s-off`、`s-cleared` 夹具（视觉 46→50 张）与 `FOREIGN-ONLY` /
  `LAST-COMBO` / `TYPER-BAD` / `HOST-GROUND` 断言，P4 命中停用/清空划线，P7 等待加载
  骨架并稳定 frame 高度；插件层 191→212（+21 条）。
- **验证**：门禁 root 304 / plugin 212 / visual 50/50 / diff-check 全绿。

### 0.30.0 面板前端重新设计：分区台账、写路径加固与机械对拍门禁（2026-12-23）

- **分区台账**：单列台账重组为五个分区——组合管理 / 当前组合 / 选项与状态 /
  最近一次运行 / 说明，每区带小标题与右侧摘要；台账与回执装进 `.card` 卡片，
  台账内新增「角色」「选项与状态」两条分区分隔带，状态格补上「状态」小标；
  说明区用用户语言写清调用 id 派生规则、〃 语义、停用与清空的区别、永不写空表、
  保存会重载插件。补上 `.hd` 的 `:focus-visible` 焦点环（原先缺），窄屏 <400px
  与宽屏 ≥600px 两档重排间距与字号。加载态几何与就绪态一致（0 位移），无横向
  溢出、无裁切，四档主题对比度全过。
- **清空改为可见确认按钮**：状态下拉仍是三个选项（文案不再改写，第三项恒为
  「清空（移除这个模式）」）；选「清空」只进入待确认态（不暂存、不出「应用」），
  台账内出现可见的「确认清空（移除这个模式）」与「取消」两个 24px 按钮，点确认
  才暂存整列划线，取消或改选其它词即复原。
- **写路径加固**：「应用」先 `await options.get` 取新鲜快照再重建 `pairs`（不再
  用加载期快照，不吞宿主并发新增的行）；目标行按保存态派生 id 定位，绝不用跨
  get 的对象引用；同组合在别处被改或删 → 拒写（不触发 `options.set`）、草稿保留，
  status 与 banner 都给出「重新加载（会放弃草稿）」入口；其它行（其它 swarm 行与
  非 swarm 行）原样带过；空表守卫改为「结果 swarm 行数 === 0 即拒」；新建组合走
  显式 append 分支；`workflowOptions` 整份透传（`verifierMode` / `maxWorkerSteps` /
  `maxReverify` / `maxReworkRounds` / `maxCoordinatorSteps` 不再被吞）。准入规则
  前置到面板：派生 id 撞号（含 slug 折叠）、派生 id 超 64 字符、非法 id、自环 →
  行内备注 + 「应用」置灰 + 不触发 `options.set`。
- **新增门禁**：`gateway/plugin/test/panel-parity.test.mjs`（10 条）用源码提取面板的
  派生 id / 自环 / 准入函数与 `pairs.mjs` 对拍，全部 SAME；`gateway/plugin/test/panel-write.test.mjs`
  （15 条）覆盖写路径（新鲜快照、非编辑行带过、并发改/删拒写与重新加载入口、
  `workflowOptions` 透传、撞号/超长拦写、外来行在场时最后组合清空仍拒、新建 append、
  429 文案正反例、冻结时钟回执时间、畸形时间戳、退化行原地修复）。
- **视觉 42→46 张**：新增 `s-arm`（清空确认行可见）与 `s-conflict`（并发拒写 +
  重新加载入口）两个夹具共 4 张图；P12 扩到 `role=button` 的 `.v`；新增
  `IA-SECTIONS` / `ARM-VISIBLE` / `CONFLICT-REFUSED` 断言。
- **修复与清理**：429 判定收窄为 `/429|once a second|每秒/i`（「at most 4 workers」
  「too many」不再误报限速）；`fmtWhen` 加 try/catch（宿主无可用 Date 构造器或
  时间戳畸形时只丢时间，不整块面板挂掉）；复制兜底不再往 `.t` 插 `<wbr>`；删除
  `gateway/plugin/test/visual/tokens.mjs` 中未被引用的过期死代码
  `base64UrlEncode` / `themeFragment`。
- **验证**：门禁 root 304 / plugin 191 / visual 46/46 / diff-check 全绿。

### 0.29.0 面板多组合管理条 + 对照 Antigravity 官方文档核对（2026-12-23）

- **组合管理条**：面板顶部新增「组合」条——每个已配置组合一枚 chip（标签是派生调用
  id 的后缀、title 是完整调用 id、选中高亮），点 chip 切换正在编辑的组合；「＋ 新建组合」
  进入一条空组合草稿，选好协调者/工人并「应用」后追加进 options.pairs；「清空」两步确认
  移除当前组合（只剩最后一个仍拒绝）。有未应用改动时切换/新建会提示先应用或还原，
  不会静默丢草稿；单列台账只编辑当前选中的组合，其它组合行原样保留。
- **对照 Antigravity 官方 Swarm 文档（学习记录）**：核对 `antigravity.google/docs/swarm`
  与 Gemini 4 Carbon / `/swarm` 发布博文——Coordinator 不下场只派活/裁决、命名 Worker
  各自独立上下文与公开 brief、每 2–4 个 worker 配 `@verifier`、`@monitor` 静默监控、
  append-only 共享看板 + `@name/@all` 提及、idle 零 token 等待、per-worker 模型与独立
  workspace、Swarm pane 的 Board / Members / Graph 三视图。核对本插件：已具备命名
  worker、共享看板与未读提及注入、verifier 批次与 rework、per-worker `workerModel`、
  `verifierModel`、冻结 `checks`；差距记录：monitor 看门狗、独立 workspace、实时
  Graph 视图未做。本轮管理条沿用其「列表可分辨、状态词明示、按钮 ≥24px、无横向滚动」
  的交互约束。
- **验证**：门禁 root 304 / plugin 163（+4 条 panel-combos）/ visual 42/42（+ s-multi
  浅/深两张）/ diff-check 全绿。

### 0.28.0 调用 id 改为模型组合派生、多组合并存（2026-12-23）

- **调用 id 由模型组合派生**：不再固定 `swarm/swarm`——每个组合的调用 id 是
  `swarm/<模型组合短名>`，由 lead 与 worker 的模型短名以 `+` 连接（同模型只留 lead），
  与显示名 `Swarm · …` 的后缀一致（例：`kiro/kimi-k3` + `qwenwork/flash` →
  `swarm/kimi-k3+flash`、`Swarm · kimi-k3+flash`）；看一眼调用 id 就知道是哪组模型。
  选项行里的 `id` 字段废弃并被忽略；旧 `swarm/swarm` 调用会收到 400
  `swarm_mode_not_configured`，错误消息列出现有已配置的调用 id。
- **多组合并存**：`options.pairs` 可配置多条模型组合，每条一个调用 id，各自注册为模型、
  各自路由与引擎缓存；`strictSwarmFilter` 从「只准 `id=swarm`」放宽为「workflow 必须是
  swarm」，同派生 id 去重（首个生效）。校验错误文案同步改为派生 id 形式。
- **面板**：调用 id 格按当前草稿的模型组合实时显示并复制（未配置时显示 `swarm/…`）；
  「应用」只改面板正在编辑的第一条组合，其它组合行原样保留；清空当前组合时若还有
  其它组合则允许移除。
- **行为验证**：多组合实测两条组合各自注册（`swarm/kimi-k3+flash` 与 `swarm/kimi-k3+deepseek-v4.1-flash`）并路由到各自引擎；旧 id `swarm` 400。门禁 root 304 / plugin 159 / visual 40/40 / diff-check 全绿。

### 0.27.1 校验收紧与 lead 退化 failover 恢复（2026-12-23）

- **`swarm_spawn` checks 前置校验（收紧 normalizeChecks 生效契约）**：新建 worker 路径在
  `normalizeChecks` 之前预检 `checks`——非数组、条目非对象、`command` 非字符串/空/纯空白
  均点名 worker 与条目序号（如 `checks[1]`），跨 worker/跨错误类型一次原子聚合拒绝；
  非法条目不再被静默丢弃（静默丢弃会丢失工人的验收意图）。`checks:null`/缺省视同未提供
  （与 `mode`/`dependsOn`/`workerModel` 惯例一致）；rework 分支先于校验 continue，冻结
  checks 不受影响。`CHECKS_SCHEMA` 与 `normalizeChecks` 本身未动——schema 并未把
  `command` 声明为必填/非空，这是生效契约的收紧而非 schema 强制。同轮 `requirements`
  校验失败（`requirements_invalid`）文案追加「收到 N 条（，其中一条长 M 字符）」细节，
  mismatch 原文案不变。
- **verifier pass 不变量落到代码**：`normalizeBatchVerificationReport` 强制
  `verdict:"pass"` 时全部冻结 check 必须 `passed`——任一 failed/error/skipped 即抛
  `verification_report_invalid`，文案点名 worker、check id 与非 passed 状态。把
  `prompts/swarm-verifier.md` 已声明的 pass 规则变成机械强制；fix/needs_human 语义与
  finish override 闸门不变，提示词未动。
- **`swarm_finish` requirements 缺陷一次聚合**：冻结清单的 requirements 校验从「首个
  缺陷即返回」改为 spawn 范本的 errors 数组逐条收集（结构/index/越界/重复/met/evidence/
  12 字符阈值/非空说明/覆盖缺失），一次拒绝点名全部缺陷，不再一个缺陷烧一轮 lead。
  各文案片段逐字保留；结构合法的 index 即计入覆盖（证据非法不产生伪缺失）；门禁阈值、
  占位符拦截与无冻结清单旧契约分支未动。
- **`swarm_read_state` 载荷补全、描述如实**：`stateInfo` workers 视图新增 `reworkRounds`，
  顶层新增 `requirements`（与 `swarm_wait` 摘要同形 `[{index,text}]`，无会话默认 `[]`）——
  压缩上下文后的协调者不用再来一轮 wait 就能找回 finish 闸门清单。工具描述改为如实枚举
  载荷（冻结验收清单、worker 状态/步数/验证/返工轮数、验收器批次、看板进度、用量），不再
  承诺载荷没有的「工单、报告、Worker 调用」。纯增量字段，未加 report/goal/brief 全文。
- **lead 退化响应 failover 恢复**：`callCoordinatorStep` 复用 `llm.mjs` 现有
  `response.degraded` 判定——非最后一路退化（200 但空答复）不写 sticky、记 `lead_degraded`
  回执后切下一路由；健康成功保持 sticky；最后一路也退化则如实透传空响应（不编造内容）并记
  `to:null` 回执。恢复 0.26.0 移除 Fusion 后丢失的保护：退化路由不再毒化 sticky 让后续
  每步重撞。错误 failover、sticky 排序与 usage 记账未动。
- **截断摘要措辞**：verifier 未提交报告的截断摘要「可能被截断：max_tokens」改为「可能被
  截断：输出达到长度上限」——面向用户的摘要不再暴露内部参数名；`truncated`/`lastText`/
  `reason` 结构化字段与 worker 侧日志枚举不变。
- **验证**：见「测试」一节 0.27.1 实测（四门禁全绿 304/159/40/40）。

### 0.27.0 命名统一：Fusion/Weave 残留全部改为 Swarm（2026-12-23）

- **公开身份**：仓库/包名 `magpie-weave` → `magpie-swarm`（GitHub 仓库改名，旧地址
  由 GitHub 重定向；安装命令 `magpie plugin add github:lwj19959632901-alt/magpie-swarm`）；
  插件显示名 Weave（织流）→ Swarm（蜂群）；provider id `weave` → `swarm`；唯一
  调用 id `weave/swarm` → `swarm/swarm`（provider `swarm` + 唯一工作流 `swarm`）；
  不可达哨兵 `http://127.0.0.1:1/weave` → `http://127.0.0.1:1/swarm`；错误码
  `weave_mode_not_configured` → `swarm_mode_not_configured`；登录方式标签「本机
  Weave（无需密钥）」→「本机 Swarm（无需密钥）」；provider `website` URL 同步改为
  `https://github.com/lwj19959632901-alt/magpie-swarm`。
- **代码符号**：`FusionError`/`fusionError` → `SwarmError`/`swarmError`、
  `fusionCallerError` → `swarmCallerError`、`createFusionEngine` → `createSwarmEngine`、
  `FusionPlugin` → `SwarmPlugin`、`fusionDataDir` → `swarmDataDir`、
  `PAIRS_DIRNAME` → `SWARM_DATA_DIRNAME`；日志前缀 `[fusion]`/`[fusion-plugin]`/
  `[fusion-gateway]` → `[swarm]`/`[swarm-plugin]`/`[swarm-gateway]`，SQLite
  savepoint 前缀 `fusion_sp_` → `swarm_sp_`。
- **数据目录与 SQLite**：`~/.magpie-fusion/` → `~/.magpie-swarm/`，
  `gateway-fusion.db` → `gateway-swarm.db`。硬改名、不迁移、不再读取旧目录
  （旧 `~/.magpie-fusion/` 原样保留，不会自动搬迁）。
- **环境变量**：`FUSION_MAGPIE_DATA_DIR` → `SWARM_MAGPIE_DATA_DIR`、
  `FUSION_GATEWAY_DB` → `SWARM_GATEWAY_DB`、`FUSION_RETENTION_DAYS` →
  `SWARM_RETENTION_DAYS`、`FUSION_GATEWAY_WORKER` → `SWARM_GATEWAY_WORKER`、
  `FUSION_GATEWAY_WORKER_TOOLS` → `SWARM_GATEWAY_WORKER_TOOLS`。
- **模型可见内部工具名**：`fusion_submit_result` → `swarm_submit_result`、
  `fusion_read_state` → `swarm_read_state`、`fusion_submit_verification` →
  `swarm_submit_verification`；`fusion_delegate` / `fusion_takeover` /
  `fusion_finish_direct` 已随 0.26.0 的 Fusion/Advisor 删除，不再列入内部工具面。
- **协议头**：`x-fusion-client` → `x-swarm-client`、`x-fusion-dialect` →
  `x-swarm-dialect`、`x-fusion-session` → `x-swarm-session`。
- **ID 与默认值**：`msg_fusion_*` → `msg_swarm_*`、
  `toolu_fusion{w,l,v,s}_` → `toolu_swarm{w,l,v,s}_`、`chatcmpl-fusion` →
  `chatcmpl-swarm`、`resp_fusion` → `resp_swarm`；默认错误文案
  「Fusion 内部错误」→「Swarm 内部错误」。
- **生成物全局名**：`MAGPIE_FUSION_MODELS` → `MAGPIE_SWARM_MODELS`、
  `MAGPIE_FUSION_RECEIPT_<MODE>` → `MAGPIE_SWARM_RECEIPT_<MODE>`。
- **仓库元数据与许可**：GitHub About description 改为 Swarm 描述，topics 含
  `swarm`、`multi-agent`、`coordinator` 等、不再含 `fusion`（仓库改名
  `magpie-swarm`）；LICENSE 版权主体 `magpie-fusion contributors` →
  `magpie-swarm contributors`（第三方归属附录原样保留）；`.gitignore` 注释改为
  Swarm（ignore 规则不变，保留 legacy `pairs.js`）。
- **保留的兼容边界**：自环拒绝覆盖当前 `swarm` 与旧 `weave`、`fusion`（provider
  段与裸名，含后缀）；`normalizePairId` 剥掉 `swarm/` 以及旧 `weave/`、`fusion/`
  前缀；旧调用 id `weave/fusion`、`weave/advisor` 等仍返回 400；旧 `weave/swarm`
  不再注册，客户端需重新选择 `swarm/swarm`；旧 `magpie-weave` 安装需按新仓库重装为
  `magpie-swarm`、重新登录 `swarm` 并在面板重配组合（旧插件选项不随包名/provider id
  改名自动迁移）；上游 `dsh-model-fusion` 归属
  （`gateway/UPSTREAM.md`）与历史 changelog 条目里的 Fusion/Weave/Advisor 叙述和
  旧名保留不变。
- **验证**：见「测试」一节 0.27.0 实测（四门禁全绿 299/159/40/40）。

### 0.26.2 清理 Fusion 残留：步预算/冷却/上下文老化常量与死代码（2026-12-23）

- **删除 vestigial lead 常量**：`pairs.mjs` 的 `DEFAULT_MAX_LEAD_STEPS`(8)、
  `DEFAULT_LEAD_COOLDOWN_MS`(60000)、`DEFAULT_LEAD_CONTEXT_BUDGET_BYTES`(1000000)
  与 `resolveMaxLeadSteps` / `resolveLeadCooldownMs` / `resolveLeadContextBudgetBytes`
  三个解析器——它们原驱 Fusion `driveLead`，Swarm 用自己的 `maxCoordinatorSteps`
  （默认 64）从未读取，0.26.0 后仅作 engineCacheKey 分量；现连同
  `engineCacheKey` 的三个槽位、`index.mjs` 传给协调器 config 的
  `maxLeadSteps`/`leadCooldownMs` 键一并删除（`leadTimeoutMs` 180s 保险丝与
  `leadTools`/`workerTools` 保留——Swarm 实际使用）。
- **删除随之失效的 session-bridge 死代码**（只被测试调用）：
  `elideOldToolResults` + `toolResultElisionPlaceholder`（Fusion Lead 上下文
  1MB 省略车道）、`stripClientImages` + `imageStubText` + `IMAGE_STUB_PREFIX`
  （Fusion 图片转发暂存/桩）。改测试：删 14 条死代码测试（root 313→299），
  `pairs.test.mjs` 策略常量与 `engineCacheKey` 断言、`lead-failover.test.mjs`
  (h)/(i) config 断言同步（`{leadTools:null, workerTools:null}`）。
- 文档：插件 README「Lead 保险丝、步预算与路由」改为「Lead 路由与保险丝」并
  注明 0.26.2 删除项；根 README/README.en.md 更新 0.22 策略字段说明与 0.26.2
  changelog 条。
- 验证：四门禁全绿 root 299/plugin 157/visual 40/40/diff-check；脱敏同 12 条
  预存合成夹具命中、零新增。

### 0.26.1 图片声明收敛到 Coordinator 模态（2026-12-23）

- **修掉 0.26.0 减法的第一处已知后果**：`weave/swarm` 声明的 `modalities.input`
  现在严格等于 Coordinator（Lead 槽）在目录快照里的输入模态（查不到 =
  `["text"]`）。0.26.0 删除 Fusion 的图片转发车道后，旧的
  `resolveImageForward`（Coordinator 纯文本 + 工人收图 ⇒ 声明追加 `image`）
  已经名不副实——Swarm 运行时从不把像素转给工人，声明却是收图的，等于邀请
  客户端把图发给纯文本 Coordinator、由其上游拒绝。
- **随之删除**：`pairs.mjs` 的 `resolveImageForward` 与 `catalogInputHas`；
  `engineCacheKey` 的 imageForward 分量；`index.mjs` 路由缓存里的 imageForward
  字段与目录模态翻转触发的引擎重建（引擎行为不依赖目录模态，翻转只影响
  `provider.models()` 的声明）；`ensureEngine` config 的 `imageForward` 键。
- **行为变化**：目录模态翻转不再重建引擎（原 lead-failover 测试 (h) 的「翻转
  重建」断言反转为「翻转不重建」）；纯文本 Coordinator + 视觉工人的组合从
  声明 `["text","image"]` 变为如实声明 `["text"]`。
- 图片到达 Coordinator 的规则不变：公开 http(s) URL 与 base64 `data:` 转发、
  本机/私网/保留地址占位化、Weave 从不下载；图片不转给工人。

### 0.26.0 只做 Swarm：砍掉 Fusion 与 Advisor（2026-12-23）

- **断代减法**：Weave 现在只服务一个调用 id `weave/swarm`，定位为 Google
  Antigravity 蜂群模式的移植。删除 Fusion 编排核心 `gateway/coordinator.mjs`
  （3,439 行）与 Advisor 工作流 `gateway/advisor.mjs`（1,302 行）、6 份
  Fusion/Advisor 提示词（model-lead/worker/verifier、compact、advisor-main/advisor）、
  10 个根测试文件。旧调用 id `weave/fusion`、`weave/advisor` 与任何自定义 id 得到
  明确 400（`weave_mode_not_configured`，`x-should-retry: false`），无静默回落。
- **共享机器抽出 `gateway/tool-face.mjs`（188 行）**：原本住在 coordinator.mjs 的
  工具面分类（`isShellTool`/`isWriteTool`，含 MCP 别名归一）、内部工具定义与
  Lead/Worker/verifier 工具面构造、要求逐字引用校验等被 Swarm 复用的部分独立成模块，
  Swarm 协调器改接它；`gateway/shared.mjs` 保留协调器共享机器。提示词只剩 3 份
  （swarm-coordinator/worker/verifier）。
- **配置/面板/文案收敛到单模式**：`pairs.mjs` 的 `WORKFLOWS=["swarm"]`、承认规则
  改名 `strictSwarmFilter`；面板重写为单列 Swarm 台账；`receipts.mjs` 只记 swarm；
  模型显示名 `Swarm · lead+worker`；两个 `package.json` 与三份 README 改为 Swarm-only
  叙述（新手入门/技术细节/术语表）。数据目录 `~/.magpie-fusion/`、`FUSION_*` 环境变量、
  内部 `fusion_*` 工具名与 `MAGPIE_FUSION_*` 生成物全局名是协议/数据名，保持不变。
- **体量**：引擎源码（`gateway/`+`src/`，不含测试）17,333 → 12,711 行（−27%）；
  整仓 diff 50 文件 +843/−17,329。测试随之收敛：引擎/工作流层 313、插件层 157、
  视觉 40/40 全绿（见「测试」一节）。「删掉一半代码」的字面量在源码层未达到
  （−27%），但产品从三套编排收敛为一套，复杂度与维护面实质性下降。

### 0.25.1 简化、修复与属性测试（2026-12-23）

- **插件每回合开销 11.5ms → 2.8ms（4.1×；200 回合假模型实测）**：0.25.0 的回执快照每次回合都先 `readFileSync` 比较再原子写（Windows 上一次比较读 ~6.5ms，占插件开销 85%）；`receipts.mjs` 改为按路径记住本进程最后写入的内容、目录只建一次——内容相同只查存在，不同直接写，不再读整文件。
- **修复 `normalizePath` 对形似盘符的相对路径不幂等**（新属性测试找到的反例：`".\C:"` → `"C:"` → `"C:/"`）：相对路径首段为 `C:` 时输出加 `./` 前缀，二次调用不再被当盘根。
- **清理死代码与重复文档**：删除 1,073 行 `src/state.mjs` 旧状态层（自 `store.mjs` 独立后只保留 `openDb`/`withTransaction` 57 行）、`scripts/` 两个一次性脚本（214 行）、只在测试里调用的 `adminSnapshot` API（120 行）、插件 README 与根 README 重复的 changelog（837→644 行）。
- **属性测试**：新增 `test/gateway-properties.test.mjs`（15 个固定种子的属性/不变量测试：路径门边界与穿越、要求逐字引用、委托摘要稳定性、探索轨迹字节预算、工具面写工具互斥、stop_reason 映射、上下文省略不触碰最近/受保护结果、事件 reducer 守卫、workflowOptions 幂等）。

### 0.25.0 全栈收口：运行回执、验证面与话术（2026-12-23）

- **面板「最近一次运行」回执条（只读）**：每个模式在回合收尾时把本回合任务状态的**元数据**（phase、验证状态与检查通过/失败计数、审查结论、reworkRounds、updatedAt；绝不含 goal / summary / sessionKey / 报告正文）原子写入插件目录 `.generated/receipt-<mode>.js`（内容不变不重写，写失败静默降级）。面板启动时尽力加载三份快照，在台账下方按模式显示一行用户语言摘要（如「已完成 · 自动检查全部通过 · 自动检查共 2 项，通过 2 项 · 审查已通过」）；没有快照的模式不显示。不新增 HTTP / 控制服务 / 协议。
- **Fusion 非流式答复只留用户语言**：非流式路径不再把含 `fusion_*` 编排调用的中间步骤叙述拼进最终答复（流式路径保持原有分段语义），结果与流式一样只剩直答/交付步骤的纯文本。
- **最终答复话术统一**：Swarm 与 Fusion 的提示词与工具回执去掉「把 verified / failed / unverified、工单、验收命令、verification 字段名复述给用户」的措辞，统一为正面用户语言（如「自动测试已全部通过」「已人工核对、未运行自动测试」），同时保留如实披露验证状态、不得声称未跑的测试通过的底线。
- **主回复截断透传**：三协调器在最终纯文本步骤上游返回 `max_tokens` 时，把 stop_reason 透传给客户端（Anthropic `max_tokens` / OpenAI `length` / Responses `incomplete`），并写默认可见日志与回合回执的 `truncated` 标记；合成的步数上限/直答文本不受影响。
- **路径门审计告警**：Fusion 与 Swarm 对不可静态提取路径的写工具不再静默放行——Fusion 补齐 shell 的 `out_of_scope_shell_warning` 回执与日志，两边对 diff 型写工具（`apply_patch`/`patch` 等）写 `unguarded_write_warning` 警告回执（参数只留截断预览，不硬拒绝）；README 说明 shell/补丁不在参数级路径闸覆盖内，客户端原生权限仍是最终约束。
- **MCP 写工具别名归一**：`isWriteTool`/`isShellTool` 先剥掉 `mcp__<server>__` 前缀再分类，`mcp__filesystem__write_file` 等 MCP 文件写工具现在会被 Lead 工具面排除并被 implement 路径门检查。
- **Swarm `swarm_finish` 冻结要求清单**：各 worker 的 `requirements` 在 `swarm_spawn` 时按首次出现顺序去重冻结为任务级清单（spawn 结果与 `swarm_wait` 摘要回显）；清单非空时 `swarm_finish` 必须为每个 index 给出 `{index, met, evidence}`——`met=true` 的 evidence 至少 12 字符并点名文件/行、命令或测试证据，`met=false` 需非空说明；缺失、越界或重复会被拒绝并回显冻结清单。没有任何 worker 冻结要求时 `requirements` 仍可省略（自由传入时保持旧契约：`met=true` 需非空 evidence）。
- **Advisor 审阅事件留存**：Advisor 的每次回执记录（咨询/审阅以及 kind=`turn`、`advisor_error` 等）除 telemetry 开启时写 `gateway_receipts` 外，还向 `gateway_events` 追加一条只含元数据的 `receipt/recorded` 事件（kind/stage/status/chars/truncated/noConcerns/durationMs；建议正文绝不入库），默认配置下也能看到审阅次数与结果类型。
- **Worker / Verifier 截断结局带出**：Swarm 未提交报告的 worker 保留末段输出（4000 字符上限）与 `truncated` 标志，在 `swarm_wait` 摘要的 `workers[]` 暴露并写日志；Fusion 的 incomplete 分支按 `outcome.truncated` 精确措辞；两边 verifier 未提交报告时把验收器末段输出（标注未提交、可能被截断）带进 `unverified` 摘要；`worker_failed` 回执同带 `truncated`。

### 0.24.0 委派探索轨迹与仓库改名（2026-12-22）

- **委派探索轨迹（Cognition 原则① / Ask Devin 配方）**：`fusion_delegate` 的 Worker 简报此前只有用户原文、Lead 压缩后的 goal/brief 与冻结工单；现在 `assembleBrief` 额外带上 Lead 委派前用只读客户端工具（Read/Grep 等）做过的探索——Lead 的叙述、工具调用与返回结果，按转录顺序原文渲染（`renderLeadExploration`，默认 12000 字节预算，超出时保留最近部分并标「已省略」）。rework 重建 Worker 时同样重发（`worker.start` 重置上下文后不会丢）。没有任何探索时该段不出现，直连委派的简报逐字节不变；网关内部 `fusion_*` 调用与用户原文不进轨迹段（前者是编排本身，后者已在 Original 段）。
- **仓库/包名改为 `magpie-weave`**：0.21.0 把 provider id 与调用 id 前缀改成 `weave` 时保留了仓库/包名 `magpie-fusion`，读起来像 Fusion 专属插件；0.24.0 补完公开层改名（GitHub 仓库 + 两个 `package.json` 的 name + 安装命令 + 文档标题）。数据目录 `~/.magpie-fusion/`、`FUSION_*` 环境变量与内部 `fusion_*` 工具名是协议/数据名，保持不变；旧 GitHub 地址由 GitHub 自动重定向。

### 0.23.0 原生 options 配置与断代（2026-12-22）

- **配置只剩一条事实源**：三个模式的组合表现在只存在 Magpie 的 Weave 插件选项
  `options.pairs` 里，由面板经 Magpie 原生 `options.set` 保存——宿主随即自动重载插件
  并刷新模型列表（真实宿主实测：保存约 300ms、模型列表约 0.6s 自动更新——隔离沙箱
  为 27/372ms，见「测试」一节——在途请求按旧配置跑完、
  下一条请求用新配置，证据脚本 native-save-probe）。0.22 的整套自建保存链路随之删除：
  `~/.magpie-fusion/pairs.json` 热文件、跨进程写锁、revision 协议、惰性迁移与
  `.legacy-*.bak` 备份、`servicePort` 控制服务、`pairs-cli`、`leadModel`/`workerModel`
  旧选项键、`.generated/pairs.js` 与 `.generated/control.js` 生成物。**断代无迁移无
  备份**：0.23 不读取上述任何一项（断代时已核实没有需要保留的用户配置）；旧
  pairs.json 里的配置请在面板里重选一次。数据目录 `~/.magpie-fusion` 只剩引擎的
  SQLite 事件库。
- **组合字段收敛**：每条组合只剩 `id`（恒等于模式）/ `lead` / `worker` /
  `enabled`（仅停用时写 `false`）/ `workflow` / `workflowOptions`。0.22 的组合级
  策略字段（`leadFallbacks`、`leadTimeoutMs`、`maxLeadSteps`、`leadCooldownMs`、
  `leadContextBudgetBytes`、`leadTools`、`workerTools`、`clientLabel`、`contextLimit`、
  `outputLimit`）全部改回内置常量（180s 熔断 / 8 步预算 / 60s 冷却 / 1MB 上下文
  预算 / 无工具上限 / 目录窗口→默认窗口），引擎行为与 0.22 默认组合逐字节一致；
  手改进来的旧字段被忽略，不进引擎缓存签名。
- **面板重写成三列台账**：Fusion / Swarm / Advisor 三列就是三个模式的全部配置——
  调用 id（点击复制）、两个角色槽、该模式的工作流选项、状态（在线/停用/未配置/
  草稿）与「主机模型列表需要什么」备注。全页只有**一个游动的原生 `<select>`** 跟随
  指针或焦点落在格子上；保存是逐列显式的列头「应用」（应用前重新 `options.get`，
  非 pairs 键原样写回；429 限速时草稿保留）。`worker` 与 lead 相同即「跟随」，读回
  显示 〃；「清空」是两步确认；清空最后一个已配置模式会被拒绝并解释——空配置表
  等于未配置，面板永不写出。
- **引擎与面板同一条承认规则**：只有 `id === workflow`（fusion/swarm/advisor）的行
  才服务与显示；手改的 `id: "auto"` 或 id/workflow 不符的行两边都被丢弃（引擎侧记
  一行日志），不可能被改名后偷偷注册。
- **未配置模式的 400 文案指向断代**：「请在 Weave 面板配置后再试；0.23 起配置只保存
  在 Magpie 的 Weave 插件选项里，旧 pairs.json 与旧选项键不再读取」——升级用户得到
  的失败信号是「配置搬家了」，不是「从未配置」。

### 0.22.0 三种固定模式与全新面板（2026-12-21）

- **三个固定调用 id**：Weave 现在只服务 `weave/fusion`、`weave/swarm`、
  `weave/advisor` 三个调用 id，每个模式一组 Lead+Worker 组合，模式即身份。随之
  删除：最多 12 条的用户自建组合、可编辑的组合 id、`-2`/`-3` 自动后缀、
  新建/复制/删除行、幽灵 id，以及未知 id 静默回落到第一个组合的旧行为。
- **显式 400，不再静默重定向**：旧调用 id（`weave/auto`、`weave/demo`、任何自定义
  id）现在得到明确错误——HTTP 400，OpenAI/Responses 错误体带
  `weave_mode_not_configured`，插件返回 `x-should-retry: false`（Magpie 消费该头后
  再序列化，客户端看到的是普通 400），无 failover、无模型冷却。错误文案列出已配置的
  调用 id、绝不回显请求里的 id：未知 id 得到「Weave 只有 weave/fusion、weave/swarm、
  weave/advisor 三个调用 id，请求里的 id 不是其中之一。已配置的调用 id：<list>。」；
  已停用模式得到「…模式已停用…请在 Weave 面板启用后再试。」；未配置模式得到
  「…模式还没有配置…请在 Weave 面板配置后再试。」。只有**已配置且已启用**的模式才
  注册到 Magpie（健康态下注册表恰好等于已启用模式；hot 文件异常等降级态保持旧的
  只增行为）。
- **pairs.json 与惰性迁移**：文件仍是 `{schemaVersion: 2, hot, pairs: [...]}`，无
  schema 升级；写入是严格的——最多 3 条、`id === workflow`、固定 fusion/swarm/advisor
  顺序、可选布尔 `enabled`（只在停用时写 `false`）。旧文件（`auto` 行、超过 3 条、
  重复 workflow、任意 id）在读取时**在内存中**归一化，读永不写盘：每个模式里 id 等于
  模式名的行胜出，否则该 workflow 的第一条行改名胜出，其余行丢弃（每次丢弃/改名都
  打日志）；旧式非 hot 文件的 `leadModel`/`workerModel` 插件选项仍在显式 `auto` 行
  并入 fusion 槽位之前覆盖它。第一次严格写入（面板保存或 CLI）非空且非规范的文件时，
  原始字节备份到 `pairs.json.legacy-<原字节 SHA-256 前 12 位 hex>.bak`（wx + fsync
  创建，永不覆盖；已有相同字节的备份算成功，不同字节以 `pairs_backup_conflict`
  中止写入）。**旧调用 id 只在用户重新选择模式之后才失效**——升级后请把客户端里的
  `weave/auto`、`weave/demo` 等旧选择重新选为三个模式 id 之一。
- **不再有派生 fallback 与自定义名字**：`leadFallbacks` 改为仅显式——没有显式列表的
  组合只有自己的 lead 一条路由，旧的「卡住就换到另一组的 lead」跨组合派生已删除。
  每组合的自定义 `name` 字段删除：Magpie 模型列表显示计算出的显示名（如
  「Fusion · lead+worker」），存储的名字永远是计算值，不由用户设置。
- **异步保存锁**：控制服务的保存/重置改为定时器等待，不再忙等。2026-12-21 实测：
  一次有竞争的保存曾把整个插件宿主事件循环冻结完整等待时长（另一进程持锁 2 秒时约
  1.9 秒，Node 22 与 Bun 1.4.5 同样），而 Magpie 把所有插件跑在同一个 Bun 进程里，
  每个插件的流都会一起冻结。CLI 保留同步锁。协议不变，超时仍是 `PAIRS_LOCK_BUSY`。
- **目录新鲜度**：成员模型目录快照（`gateway/plugin/.generated/models.js`）现在自我
  刷新：拉取失败按 1s/2s/4s/8s/16s 退避后每 30s 重试；成功后按 TTL 重新拉取，TTL 从
  10 分钟降到 60 秒。实测原因：宿主启动时首次拉取曾与网关竞争失败（ECONNREFUSED），
  没有重试时一个模态修复 209+ 秒都不可见；Magpie 只在启动、每小时或手动刷新时重读
  `provider.models()`，Weave 声明的能力因此落后于成员变化。
- **全新面板**：供应商面板改为三张固定模式卡片（Fusion / Swarm / Advisor），每张卡片
  就是该模式的编辑器：Lead/Worker 选择器、该模式的工作流选项、启用开关、「清空此模式」
  按钮，以及带「复制」按钮的调用 id `weave/<模式>`。卡片状态：加载中 / 未配置 / 草稿 /
  已保存 / 停用 / 错误 / 不可用。面板在浅色、深色与壁纸模式都跟随 Magpie 主题令牌
  （`--magpie-*`）——包括导航到控制页之后（此前控制页完全没有主题）：启动器通过 URL
  fragment 把主题交给控制页，实时主题监听随后重新应用变化。复制在启动器用
  `magpie.copy`、控制页经 text.copy 中继，失败时退化为选中该 id。id 输入框、新建/删除
  行按钮、12 条上限与 `-2` 后缀全部移除。衬线字体只用在三个模式名上；强调色只出现在
  小面积（rail、开关、焦点环、主按钮）；所有动效 ≤ 400 ms 并带 prefers-reduced-motion
  降级；无内部滚动。
- **CLI**：

  ```bash
  node gateway/plugin/pairs-cli.mjs list
  node gateway/plugin/pairs-cli.mjs set <fusion|swarm|advisor> --lead <provider/model> --worker <provider/model> \
    [--workflow-options <json>] [--verifier-model <m>] [--fallback <m>]... [--timeout <ms>] \
    [--lead-steps <n>] [--context <n>] [--output <n>]
  node gateway/plugin/pairs-cli.mjs remove <fusion|swarm|advisor>
  node gateway/plugin/pairs-cli.mjs enable <fusion|swarm|advisor>
  node gateway/plugin/pairs-cli.mjs disable <fusion|swarm|advisor>
  ```

  三个模式以外的 id 是用法错误；`--workflow` 被拒绝。CLI 保留同步锁、套用同一份
  迁移备份；归一化带 `auto` 行的文件时会警告（CLI 看不到插件选项，套不上选项覆盖）。

### 0.21.1 图片 URL 转发（2026-12-21）

- **图片 URL 交给 Lead**：Responses `input_image` 与 Chat `image_url` 里的公开 http(s) 图片 URL（字符串或对象 `{url}`，`detail` 丢弃）现在转成 Anthropic URL 图片块 `{type:"image",source:{type:"url",url}}` 交给 Lead，与 Magpie 0.1.6940（#10872）对齐；此前所有非 `data:` URL 都变成文字占位，模型看不到图。base64 `data:` URL 的处理不变；图片转发开启时，URL 图片与 base64 图片一样转给 Worker。
- **Weave 仍不下载**：插件本身从不取图，只把 URL 交给 Magpie 网关 `/v1/messages`，由网关自己的下载防护在取图时判定解析后的地址。
- **显式占位**：本机、私网与保留地址（`localhost` 及 IPv4/IPv6 字面量，地址表与 Magpie `netguard.Public` 一致）、URL 里带用户名或密码、非 http(s) 协议、非 base64 的 `data:` URL 继续替换为明确的文字占位，不转发；`file_id` 占位不变。

### 0.21.0 调用 id 前缀改名（2026-12-20）

- **provider id 与调用 id**：Magpie provider id 从 `fusion` 改为 `weave`，每条组合的模型调用 id 统一为 `weave/<pair id>`（面板、`/v1/models`、模型选择器、错误文案与日志前缀 `[weave]`/`[weave-plugin]` 同步）；不可达哨兵改为 `http://127.0.0.1:1/weave`，登录方式标签改为「本机 Weave（无需密钥）」。`workflow` 枚举 `fusion`/`swarm`/`advisor` 与显示名 `Fusion · ...` 保持不变。
- **兼容边界**：数据目录 `~/.magpie-fusion/`、环境变量 `FUSION_PAIRS_FILE` / `FUSION_MAGPIE_DATA_DIR`、SQLite 库名与 schema 不变（仓库/包名见下一条）；请求里的旧 `fusion/<pair id>` 仍会被规范化到同一组合，但出站模型引用里的 `fusion/...` 与裸 `fusion` 继续按自环拒绝，避免旧配置递归回本插件；模型目录同时过滤 `weave/*` 与旧 `fusion/*`。
- **仓库/包名（0.24.0）**：GitHub 仓库与包名由 `magpie-fusion` 改为 `magpie-weave`（旧地址由 GitHub 重定向）；安装命令改为 `magpie plugin add github:lwj19959632901-alt/magpie-weave`。数据目录 `~/.magpie-fusion/`、`FUSION_*` 环境变量与内部 `fusion_*` 工具名是协议/数据名，保持不变。
- **升级**：现有 Magpie 模型选择器/客户端里保存的 `fusion/<pair id>` 需要改为 `weave/<pair id>`；插件账号条目需用 `magpie plugin login weave` 或在 Magpie UI 用「本机 Weave（无需密钥）」重新登录一次。

### 0.20.1 移除旧 auto 默认车道与关闭本地遥测（2026-12-20）

- **不再内置/强制 `auto`**：`pairs.mjs` 不再要求或注入 `auto` 行；hot 文件里的
  `pairs: []` 是合法空组合表，缺失/损坏文件在未设旧 `leadModel` 时也返回空组合表。
  `auto` 只是普通显式 id，可编辑、可删除、无特殊徽章或不可删限制（仅旧式非 hot
  文件仍保留旧选项 `leadModel`/`workerModel` 覆盖显式 auto 行的兼容规则）；未知或
  已删除的模型 id 仍回落到当前第一个可用组合（组合表为空时请求返回 400：未配置
  `leadModel`）。面板每行
  都可删除，旧版 options 保存会清空 `leadModel`/`workerModel`，CLI 可删除任意 id；
  三张模式卡片按实际组合统计（显式 auto 行算 Fusion）。旧版 options 保存至少保留
  一条组合，避免写出 `[]` 意外触发「回到 pairs.json」。
- **关闭本地遥测写入**：Weave 引擎创建 store 时默认 `telemetry:false`，不再向
  `gateway_usage`、`gateway_worker_calls`、`gateway_receipts` 三张本地统计表写新行，
  对应读模型返回空/全零；任务状态、事件溯源与 Swarm 看板仍照常持久化。插件仍无
  任何外发遥测；`createFusionEngine({telemetry:true})` 可显式恢复本地统计，直接
  `createGatewayStore` 默认仍为 `true` 以保持库 API 兼容。历史统计行不会自动删除。
- 新增/更新测试覆盖无默认 auto、空组合表、可删除 auto 与 telemetry 默认关闭。

### 0.20.0 全栈优化（2026-12-20）

针对 Magpie 0.1.6912–0.1.6923 复核（该区间插件侧仅新增文件夹型插件发现 `magpie-plugin.json`，插件运行时契约、`also` 路由与协议映射无变化；0.1.6923 release 仅 TUI 渲染改动（tuidrive 屏幕读取优化）；隔离网关按最新 release 0.1.6923 实测）：

- **OpenAI Responses 原生协议**：每个模型在原有 `npm: "@ai-sdk/anthropic"`（Anthropic Messages）之上声明 `also: ["@ai-sdk/openai"]`，Magpie 将 `/v1/responses` 原样 relay 到插件 `fetch`；`/v1/models` 的 `weave/<id>.native_endpoints` 同时出现 `/v1/responses` 与 `/v1/messages`。新增 `gateway/responses-codec.mjs`：请求归一化（`instructions` / `input` / `tools` / `function_call` / `function_call_output` / `max_output_tokens`）、非流式 Responses JSON、SSE 事件流（`response.created` / `in_progress` / `output_item.*` / `content_part.*` / `output_text.*` / `function_call_arguments.*` / `completed` / `failed`，`sequence_number` 单调递增）、Responses 错误信封与取消/499/503/500 处理；方言识别优先级为显式头/body → Responses 标记 → OpenAI 标记 → 路径（`/responses`、`/chat/completions`）→ Anthropic 默认。宿主不支持 `also` 或未声明时，`/v1/responses` 仍走 Magpie 翻译回 Anthropic 的兼容路径（已实测）。不声明 `compaction` / `seals`（Weave 不实现该能力）。
- **三模式显式面板入口**：Weave 面板顶部新增 Fusion / Swarm / Advisor 三张模式卡片：显示每模式状态（未配置 / 已保存 / 草稿）、该模式已保存或草稿组合及调用 id `weave/<id>`，点击定位编辑；仅当该模式尚无具名组合时提供「一键创建」草稿（克隆首个可用组合或旧选项的角色模型，新 id 同面板会话内永不复用，保存后才生效）。组合行内 workflow 由下拉改为三选一分段控件；新增未保存更改提示、重置二次确认、加载中状态与窄屏布局。
- **控制服务与引擎生命周期**：控制服务 `probeFusionService` 总超时覆盖连接/响应/慢速响应体；控制页模板结构自检、只对 JSON API 放开 `Origin: null`、错误信息脱敏、请求体中止/过大处理。引擎 `dispose()` 幂等且拒绝新租约（503）、中止活跃回合并按有界 drain 等待后强制关闭；租约在 `onSettled` 释放；配置签名包含 `leadModel` / `workerModel` / `pairs`，仅选项变化即重建引擎，路由推导缓存按签名复用；控制服务端口校验 fail-fast、元数据写失败不阻断、占用时健康探测/只读 standby、指数退避重试；流式 SSE 边界、迟到 JSON 错误、中止 499、通用 500 文案、响应头与 content-length 重算。
- **后端可靠性**：协调器中止与逐出安全；会话桥取消判定与 CoW 下游修复；存储幂等上限、状态缓存、索引、`PAUSED` opt-in 与 `error` 列；pairs/models 缓存 revision TTL、`engineCacheKey` 防碰撞、模型刷新 close 中止；LLM SSE 增量解析改为游标扫描。
- **验证**：见下方「测试」；隔离 Magpie 0.1.6923 真机冒烟 10/10（Anthropic 非流式/流式回归、Responses 非流式/流式、多段上游文本合并、工具调用/结果往返、流式工具调用、错误信封）。

### Magpie 网关流式提交适配（0.19.0）

针对 Magpie 0.1.6873（#10269）按候选遵循上游 `X-Should-Retry: false` 与远程 Magpie 会话上限（#10166）的行为：

- **流式响应延迟提交**：`respond(stream: true)` 不再在 0 ms 后抢先提交 SSE 200，而是等首个真实输出字节（首个 `text_delta` / 错误响应体）或回合结束/中止。首个输出前到达的任意延迟拒绝，都会以真实 HTTP 状态码、`Retry-After` / `Retry-After-Ms` / `X-Should-Retry` 与 JSON 错误体返回给外层 Magpie，因此 #10269 的“本候选不原地重试、其他候选仍可接替”对流式请求同样生效。
- **提交后的流边界不变**：一旦已有 SSE 输出，后续失败仍只能以流内 `event: error` 结束（无法再改状态码/响应头）；正常提交的流仍以 `event: ping` 开头，随后 `message_start` → 内容事件 → `message_stop`。
- **等待期保活归外层网关**：首个输出前插件不再提前发 ping；Magpie 自己的 held-stream 保活（`keepHeldAfter`，未设置时默认 3 s）会在等待上游响应期间向客户端发送 SSE 注释。若宿主把 `keepHeldAfter` 设为负数（`heldNever`），客户端会等到首个真实输出或终态错误才收到字节。

### Magpie 网关重试契约适配（0.18.0）

针对 Magpie 0.1.6860–0.1.6870 网关的模型未服务拒答缓存（#2780）与统一重试提示：

- **响应头透传**：`httpJsonFetch` 把上游响应的原始 headers 一并返回（缓冲与 SSE 流两条路径），`callMessages` 从 `Retry-After`（秒或 HTTP-date）、`Retry-After-Ms`（优先）与 `X-Should-Retry` 解析重试提示，写入 `llm_upstream_status` 的 `retryAfterMs` / `shouldRetry` / `retryHeaders`（仅白名单三项）。
- **Lead 冷却与终态错误**：可切换失败的冷却时长取 `max(leadCooldownMs, Retry-After)`；`leadCooldownMs: 0` 仍完全关闭冷却。全部 Lead 路由失败时，终态错误保留最后一条路由的真实上游 HTTP 状态码和重试头（无状态时仍 502）。
- **Advisor / Swarm**：Main 与 Coordinator 的终态调用失败同样把真实上游状态码与重试头写回响应；Swarm 多路由失败透传最后一条路由的状态码与重试头。
- **Worker 重试**：有界传输重试遵循网关提示——`X-Should-Retry: false` 或正数 `Retry-After` 时不再重试；无提示的 5xx/超时/不可达仍重试一次。
- **OpenAI 兼容方言**：`adaptResponse` 改写 JSON 错误体时保留原有响应头（含 `Retry-After` / `X-Should-Retry`），仅更新 `content-type` / 移除 `content-length`。
- **边界**：SSE 流已启动后的错误只能以 `event: error` 结束，无法再改 HTTP 状态码/响应头；0.19.0 起首个输出前的任意延迟失败都返回带真实状态码与重试头的 JSON 错误。

### Magpie 0.1.6852–0.1.6855 适配（0.16.0）

- 本地化面板标题（`titles`）与登录方式标签（`labels`，zh / zh-TW / en）；清单新增内嵌 SVG `magpie.icon`，provider 配置带 `website` 官网链接（已有用户配置可覆盖）。
- 模型条目透传 `maxContext`（仅当目录快照中主 Lead 的 `maxContext` 为正且大于该 pair 的 `limit.context` 时输出，按上下文范围钳制，否则省略）。
- 懒加载面板尺寸监听：可选 `ResizeObserver` 观察 `documentElement`/`body` 并按帧合并回调；无 `ResizeObserver` 时不报错、保持原行为。
- **路由与网关地址**：出站内部调用与模型目录刷新都按宿主注入的 `MAGPIE_ADDR` 定位网关（默认 `http://127.0.0.1:3425`；`0.0.0.0`/`[::]` 归一回环，非法值回落默认）。Magpie 路由组 id（`group/<id>`）可直接用作 lead/worker/verifier 模型。
- **会话与负载**：请求头 `x-magpie-session` 透传到内部 Lead/Worker/verifier 调用，Magpie 的路由视图、会话亲和与 `stays=session` 路由组都能追踪实际执行模型；按 pair 模型 id 用 `input.magpie.load` 上报并发占用（`magpie.maxConcurrency = 2` 记 100%，空闲 0%），供「Busy models last」路由读取，宿主无该钩子或上报失败不影响请求。0.1.6854 / 0.1.6855 为宿主侧过时配置与路由视图修复，无新增插件契约字段。

### Magpie 路由组适配（0.17.0）

- **模型引用**：`leadModel` / `workerModel` / pair 的 `lead` / `worker` / `leadFallbacks` / fusion、swarm 的 `verifierModel` 接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（支持 Magpie 的 `:<effort>` 与尾部 `[1m]` 后缀），以及 Magpie `GroupFor` 接受的裸组名/id（如 `Opus anywhere`、`opus-anywhere`）或裸模型 id（如 `glm-5.3`）。畸形斜杠形式（`dumate/`、`/x`）仍拒绝。
- **目录元数据**：`/v1/models` 解析新增 `max_context_window` 回退（顺序 `maxContext` → `max_context` → `max_context_window`）；路由组条目按去后缀的精确 id、裸 id/名、slug、`auto-<slug>` 与显示名/slug 匹配主 Lead 的上下文、输出、`maxContext` 与输入模态，歧义时不猜测、回落默认。
- **面板**：`/v1/models` 中的 `group/*`、`auto/*` 条目在模型下拉里集中到最前的「路由组」`optgroup`，其余仍按 provider 分组；手填与保存接受裸组名，校验/占位提示同步。
- **自环边界**：`weave/...`、裸 `weave`（含 `:<effort>`/`[1m]` 后缀）以及旧 `fusion/...` / 裸 `fusion` 一律按自环拒绝。⚠ Magpie `/v1/models` 不暴露路由组成员，插件无法在运行时判断某个路由组是否包含 `weave/*`（或旧 `fusion/*`）；若把含 Weave 模型的路由组再配成 Lead/Worker/verifier，请求会回连本插件并递归，配置时请让路由组排除 `weave` 与 `fusion`。

## 状态

生产路径为 Magpie 插件（0.27.0 起 provider id 为 `swarm`，面板名称 `Swarm`；0.26.0
起只保留 Swarm 一个模式，旧 `weave` 与 `fusion` 仅作兼容自环拒绝；0.27.0 起数据目录
`~/.magpie-swarm/`、SQLite 库 `gateway-swarm.db`、环境变量 `SWARM_*` 与内部工具名
`swarm_*` 统一为 Swarm 命名，旧 `~/.magpie-fusion/`、旧库与
`FUSION_*` 不迁移、不再读取）。历史交付细节见各文件头注释与
`gateway/UPSTREAM.md`（归属记录与显式偏差）。
