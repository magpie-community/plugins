# Swarm（magpie-swarm）

**Swarm（蜂群）** 是把 **Swarm 多模型工作流**装进 Magpie 的供应商插件：
调用 id 由模型组合派生：`swarm/<模型组合短名>`（provider `swarm` + 唯一工作流 `swarm`），
例如 `swarm/kimi-k3+flash`（显示名 `Swarm · kimi-k3+flash`）——一眼看出是哪组模型；
可以并存多个不同模型的组合，各自一个调用 id。
它是 Google Antigravity「蜂群模式」的移植——协调者把任务拆给多个命名工人并行执行、
通过共享看板协调、再由独立验证者检查。请求进入 Magpie 后插件在本进程内完成编排，
借用客户端原生工具执行读写与 shell，最后自己产出 Anthropic Messages 响应
（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

**第一次用？先看下面的「新手入门」一节。**

- 版本：`0.49.0`（对外名称 **Swarm（蜂群）**；仓库/包名 `magpie-swarm`、provider id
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
- **Verifier（独立验证者）**：每个工人完成后，自动叫一个独立模型照冻结的验收命令检查，给出 **通过 / 返工 / 转人工**；判「返工」会自动让工人重做（最多 `maxReverify` 次），用尽或「转人工」就交给你。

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
4. **配置 Swarm**：打开 Magpie 里的 Swarm 面板（供应商编辑页）。只有一列 Swarm：选好 Coordinator（Lead 槽）与 Worker 模型（两者可以选同一个，显示 〃 表示跟随），按需调 `maxWorkers` 等选项，然后点列头的「应用」。**只有已配置且已启用的模式才会注册到模型列表。**verifierMode、maxWorkerSteps、maxReverify、maxReworkRounds、maxCoordinatorSteps、workerMaxTokens、verifierMaxTokens 面板无控件，要在 Magpie 原生选项 JSON 里手改，面板「应用」会原样保留。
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
A：会——Swarm 一次对话会调用 Coordinator + 每个 Worker + Verifier。省钱配法：Coordinator 这个「动脑」的槽配擅长拆解仲裁的强模型，Worker 槽配更快更便宜的模型；验证者建议配与工人不同的模型以保持对抗。短任务别开 Swarm。

**Q：Swarm 会把我的数据发到别处吗？**
A：插件本身不联网、不向外部发送任何统计；所有模型调用都走本机 Magpie 网关，发给你在面板里自己选的模型。本地状态（任务、事件、看板）存在本机 SQLite（`~/.magpie-swarm/`）；0.36.0 起 usage 与回执统计默认也写入这个本地库，仅用于本机排障、不出本机（0.20.1-0.35.x 默认不写入）。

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
| 路由组 | Magpie 的模型分组引用（`group/<id>`、`auto/<model>` 或组名），可以填进 Lead/Worker 槽（裸组名不在面板下拉里——手改 `options.pairs` 录入，或在模型清单缺失/为空时经面板手填框录入）；但别选包含 swarm 自身的组 |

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
  看板消息入 SQLite；本地 usage 统计 0.36.0 起默认写入（0.20.1-0.35.x 默认关闭）。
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
  cache 用量口径：上游报告的 `cache_read_input_tokens` / `cache_creation_input_tokens` 一并计入
  合计；Anthropic 方言仅在值有限时原样透传这两个字段，OpenAI 方言把 `cache_read_input_tokens`
  映射为 `prompt_tokens_details.cached_tokens`（cache creation 无 OpenAI 对应字段，不透传；
  `cached_tokens` 独立携带、不并入 `prompt_tokens` / `total_tokens`，调用方不要重复累加）。
- 推理档位（0.48.0 起，适配 Magpie 0.1.7503）：调用 id 声明的 `variants` 跟随该组合 Lead 在模型
  目录里的 `reasoning_levels`（缺省读 `supported_reasoning_levels[].effort`），Lead 条目没有档位时
  保持 `{max:{}}`。宿主经请求头 `X-Magpie-Effort` 告知所选档位（无该头时依次读请求体
  `reasoning_effort`、`reasoning.effort`）：`minimal`/`low`/`medium`/`high`/`xhigh`/`max` 统一为
  thinking 开启 + `output_config.effort`，`none`/`off`/`disabled` 关闭 thinking 并去掉
  `output_config.effort`，未知档位原样不动；归一后的档位随 lead、worker、verifier 三路出站
  `/v1/messages` 一起发出，GLM/DeepSeek 等需要 `output_config.effort` 的供应商档位因此真正生效。
- 步数上限暂停可续：一轮 Coordinator 达到 `maxCoordinatorSteps` 时暂停并写 `task/paused`；
  同会话的下一条用户消息会写 `task/resumed` 并继续原任务（保留 worker/验收器/冻结清单/看板/
  会话转录），不另起新任务。续跑依赖内存 session：空闲超过 `sessionTtlMs`（默认 30 分钟）被回收、
  网关重启、配置变更（面板保存触发宿主重载、内存 session 随旧引擎退役）或回合被中止后，暂停的
  任务不可恢复、另起新任务——另起前会向 Coordinator 注入确定提示「上次暂停的任务已不可恢复
  （配置变更、网关重启或会话已回收），已另起新任务。」；如需新任务也可直接新开会话。
- 调用方可读的响应信号头有三个：`x-swarm-turn: paused`（步数上限暂停的回合）、
  `x-swarm-verification`（finish 回合，取最近验证结论，枚举 `verified` / `unverified` /
  `failed`）、`retry-after`（lead 全路由失败且
  最后一个错误自身无 retry 头时，按各失败路由最小正 `retryAfterMs` 聚合成秒、向上取整）。回合内有未 completed 终态
  worker 时，Anthropic 面正文另带 `{name, reason}` 数组——流式 `message_delta` 加 `worker_failures`、非流式
  JSON 加 `workerFailures`，无失败不出现；OpenAI / Responses 方言按有意设计不携带（0.40.0 起钉为契约）。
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

已装过旧版的升级路径：重跑 `magpie plugin update magpie-swarm`（或重跑上面的
`magpie plugin add` 命令）即可拿到新版本；各版本改动见下方「版本记录（更新日志）」。

> **代码布局依赖（必读）**：`gateway/plugin` 目录**不自包含**。`index.mjs` /
> `engine.mjs` / `routes.mjs` 用相对路径复用 `gateway/*.mjs`（含 `swarm.mjs`、
> `tool-face.mjs`、`shared.mjs`、`path-gate.mjs` 等）与 `src/paths.mjs|state.mjs`。
> 根 `package.json` 的 `files` 已把这些引擎文件列进包，所以从 GitHub / npm 安装后
> 相对 import 仍然有效；`magpie plugin add <本地路径>` 则原地运行。

> **有意不声明的两项（0.48.0 起言明，Magpie 0.1.7503）**：两份 `package.json` 的 `magpie` 块
> 与 provider 注册对象都不写 `localFolder` 与 `risk`（宿主从 `magpie.providers.swarm.*` 读这两项）。
> `localFolder: true` 表示供应商只在 Magpie 所在电脑的目录里干活，路由组会对远程 agent（来自另一台
> 电脑或经代理）跳过它、只剩它时直接回 403（`local_folder`）；Swarm 要服务远程 agent，读写与 shell
> 都借客户端原生工具执行，不是本机专用。`risk` 是封号风险标记，面向会封号的风险供应商，Swarm 不声明。
> 理由注释在 `gateway/plugin/index.mjs` 的 provider 注册处（package.json 不能写注释）。

## 配置（options）

配置只存在 Magpie 的 Swarm 插件选项 `options.pairs`（组合表数组）里：面板经原生
`options.set` 保存，宿主自动重载插件并刷新模型列表——不需要重启，也不需要「重新
获取模型」。0.22 的 `~/.magpie-fusion/pairs.json`、`servicePort`、`leadModel`/
`workerModel` 旧选项键一律不再读取（无迁移、无备份；断代声明见 0.23.0 一节）。模型
引用接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（可带
`:<effort>` / `[1m]` 后缀），或 Magpie 路由组裸名/id（如 `opus-anywhere` /
`Opus anywhere`）或裸模型 id（如 `glm-5.3`），并按模式复用为两个模型槽。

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
- 模型目录（面板下拉与 Lead 窗口/档位声明的来源）由插件定时从本机 `/v1/models` 拉取，0.48.0 起
  按 Magpie 0.1.7503 的分页契约读取：每页请求 `limit=1000`，遇 `has_more: true` 用 `after_id`
  续翻，最多 20 页，大目录不再只保留第一页；第 20 页仍 `has_more` 时本次刷新失败、不写半截目录
  （已有目录保留，稍后照常重试）。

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

### 0.49.0 验证失败回执带真实原因与组合名、worker_failures reason 钉 32 值机读词表、组合行全部无法解析拒绝为 swarm_pairs_all_invalid、image 块透传设计理由钉注释（2026-12-25）

- **验证失败的面板回执显示真实原因**：验证报告新增 `reason` 字段
  （`gateway/swarm.mjs` 的 buildVerificationEventReport）——检查失败时为「批次结论 +
  失败检查标识」（形如 `failed: w/check-1`，最多 10 条，只点名工人/检查、不引用检查
  摘要文本），验证器批次失败时为批次失败的机器原因码（从 failVerifierBatch 摘要
  「verification unavailable (<reason>)」解析，如 `verifier_error`）；验证非 verified
  时回执投影带 `failureReason`（截 300 字符），面板「最近一次运行」回执条显示
  「原因 …」。回执只带元数据、绝不带任务内容/报告正文，隐私边界不变。
- **回执按组合命名**：引擎构造带 `comboId`（组合的派生调用 id 后缀），回执投影带
  `combo` 字段，面板回执条显示「组合 <combo>」——多组合并存时能看出回执是哪个组合
  产生的；0.49.0 之前写的旧快照没有该字段，照常不显示。
- **worker_failures 的 reason 钉 32 值机读词表**：新增导出常量
  `SWARM_WORKER_REASONS`（`gateway/swarm.mjs`，冻结 32 值）；`failWorker`（终态
  reason 的唯一漏斗）与三处中止路径直写统一经 `normalizeWorkerReason` 收口——词表内
  原样通过，词表外（如意外的抛出码）一律归一为机读兜底 `worker_error`，原始细节保留
  在 `worker.error`；`worker_failures` 信号不再出现临时词，自报 blocked 的固定
  `"blocked"` 不变。
- **组合行全部无法解析与「完全没配置」区分**：`loadPairs` 返回新增 `droppedCount`；
  选项里已配置组合行、但每一行都无法解析时，拒绝为新错误码
  `swarm_pairs_all_invalid`（「Swarm 已配置 N 个组合，但全部无效、无法解析。请打开
  Swarm 面板，修正各组合的 lead/worker（provider/model 全限定 id 或路由组名）后
  重试。」），与未配置的 `swarm_mode_not_configured` 区分——修法是修正已有组合行而
  不是新建组合；同样走 400 + `x-should-retry: false` 契约（错误体带各自 code），未
  配置与部分畸形的既有报错形状逐字不变。
- **image 块透传设计理由钉注释**：安全复核结论——四条 anthropic 形状 image 块透传
  路径（`gateway/plugin/index.mjs` 的 anthropic 恒等方言、`gateway/client-codec.mjs` 与
  `gateway/responses-codec.mjs` 的已是 Anthropic 形状透传分支）不重复校验 `source.url`
  是有意的：插件从不抓取 image URL，唯一网络出口是回环 Magpie 宿主，抓取时门禁是宿主
  `netguard.Public`（按解析后地址判定），编解码器的 public-URL 检查只是它自己改写的
  `image_url`/`input_image` 字段的提前礼遇、不是重复的安全边界。四条路径各钉一段
  注释；行为零变化。
- **测试**：root 422 → 427（+5：gateway-swarm 115 → 120）；plugin 297 → 303（+6：
  mode-contract 5 → 7、pairs 31 → 32、panel 19 → 20、receipts 8 → 10）；网络一律假
  fetch、文件一律临时目录，不起真实网关；面板仅回执条文本变化（新增组合名与失败原因
  两段）。详见 `gateway/plugin/README.md`「测试（0.49.0）」。
- **文档同步**：`gateway/plugin/README.md` 两处回执字段口径补 `combo` /
  `failureReason`；README.en.md 补「Repository layout」结构节（对齐中文「仓库布局」）；
  `gateway/UPSTREAM.md` 顶部加 0.49.0 注记。

### 0.48.0 Magpie 0.1.7503 适配：/v1/models 分页续翻（每页 1000、上限 20 页）、variants 跟随 Lead 目录档位、X-Magpie-Effort 统一为 thinking + output_config.effort 并贯穿 worker/verifier/lead 出站、有意不声明 localFolder 与 risk 封号标记（2026-12-25）

- **模型目录分页续翻**：`gateway/plugin/models.mjs` 的目录刷新按 Magpie 0.1.7503 的分页契约读取
  `/v1/models`——每次请求带 `limit=1000`，响应 `has_more: true` 时以该页 `last_id`（缺省取最后一个
  非空 `data[].id`）作 `after_id` 续翻，最多 20 页，合并成一份目录后只解析一次，超过 1000 个模型的
  大目录不再只保留第一页；裸数组或没有 `has_more: true` 的响应仍只发一次请求。第 20 页仍
  `has_more`、或续翻页 `data` 为空 / 取不到 id 时本次刷新失败、不写半截目录（已有 `models.js` 字节
  不变，照常退避重试）；所有页共用一个中止信号（8 秒超时与 `close()`），多于一页时记一行「模型目录
  已分页拉取（N 页）」日志。
- **variants 跟随 Lead 目录档位**：目录条目的 `reasoning_levels`（缺省读
  `supported_reasoning_levels[].effort`；去空白、保序、去重）非空时写进快照的 `reasoningLevels`，
  注册时每个组合的 `variants` 按其 Lead 条目的档位生成（如 `{low:{},high:{},max:{}}`）；Lead 无档位、
  查不到条目或没有快照时保持 `{max:{}}`，不借用 Worker 的档位，`AUTO_MODEL` 常量不改；无档位的
  快照与旧形状字节一致。
- **X-Magpie-Effort 档位端到端生效**：新增纯函数 `applyMagpieEffort`（`gateway/client-codec.mjs`，
  不改入参），`gateway/plugin/index.mjs` 在方言归一后、交给引擎前调用。档位来源依次为请求头
  `X-Magpie-Effort`、原始请求体 `reasoning_effort`、`reasoning.effort`（取第一个非空字符串，去空白、
  转小写，未知词不落到后面的来源）；`minimal`/`low`/`medium`/`high`/`xhigh`/`max` 统一为 thinking
  开启 + `output_config.effort`（thinking 已是 `enabled`/`adaptive` 时原样保留，其它值改为
  `{type:"enabled"}`；`output_config` 其它键保留），`none`/`off`/`disabled` 关闭 thinking 并只去掉
  `output_config.effort`，无来源或未知档位时 body 原样。`gateway/swarm.mjs` 把 `output_config` 交给
  worker、verifier、lead 三处调用，`gateway/worker.mjs` 转给 `callLlm`，`gateway/llm.mjs` 出站
  `/v1/messages` 只写 `output_config: {effort}`（`effort` 为非空字符串时；其它键不转发）。GLM/DeepSeek
  等需要 `output_config.effort` 的供应商档位现在真正生效。
- **有意不声明 localFolder 与 risk**：两份 `package.json` 的 `magpie` 块与 provider 注册对象都不写
  这两个键，理由写成 `gateway/plugin/index.mjs` provider 注册处的注释（package.json 不能写注释）——
  Swarm 要服务远程 agent、不是本机专用，`localFolder: true` 会让路由组对远程 agent 跳过它、只剩它时回
  403（`local_folder`）；`risk` 封号标记面向风险供应商，Swarm 不声明。行为零变化。
- **文档同步**：三份 README 补推理档位说明（`gateway/plugin/README.md` 新增「推理档位（variants 与
  X-Magpie-Effort）」小节）、目录分页口径（plugin README「模型清单从哪来」）与「有意不声明的两项」说明。
- **测试**：root 412 → 422（+10：client-dialect 32 → 40、gateway-llm 54 → 55、gateway-worker-retry
  9 → 10）；plugin 289 → 297（+8：models 38 → 46）；网络一律假 fetch、文件一律临时目录，不起真实
  网关；无面板视觉改动。详见 `gateway/plugin/README.md`「测试（0.48.0）」。
- **适配基线**：四条契约依 Magpie 0.1.7482 锁定；7482→7513（上游最新 tag，最新 release 为 0.1.7504）逐项对账，/v1/models 分页、X-Magpie-Effort 与 variants、risk 封号声明、localFolder 四面插件契约零变化；真机验收跑在本机 0.1.7503 上。
- **图标润色**：沿用原版黑底中心枢纽 + 六卫星布局与原配色，仅调比例——连线 2.5→3.2（圆角线帽）、不透明度 0.8→0.85、卫星 r4→r5、枢纽 r6→r7.5、环半径 18→19；16px 下亮点占比 4.9%→12.3%、轮辐中点亮度 0.08→0.13+，小尺寸可读性达标。

### 0.47.0 面板交互收尾：目录「重试」在途反馈与双击防护、保存中「待应用」备注收起、保存中组合切换给状态行反馈、引擎初始化失败 400 文案补 [swarm] 日志指引（2026-12-25）

- **面板目录「重试」加在途反馈与双击防护**：点击「重试」后按钮同步消失、改显
  「正在重试读取模型清单…」，在途期间双击不起并行加载梯；失败复位回原 banner 与
  按钮，成功则清单落地、banner 隐藏。
- **保存进行中收起「待应用」备注**：列头已显示「应用中…」时，「点『应用』保存
  这一列」的备注不再出现，不再指引用户去点一个此刻不可用的动作；保存落地后
  「已保存」备注照常出现。
- **保存中点组合 chip /「＋ 新建组合」给状态行反馈**：分别提示「正在保存，请
  稍候再切换组合。」/「正在保存，请稍候再新建组合。」，不再静默吞掉点击；保存
  落地后回执覆盖提示。
- **引擎初始化失败 400 固定文案补「[swarm] 前缀」指引**：「请检查插件日志」改为
  「请检查主机日志（[swarm] 前缀）」，与 500 文案口径对齐；`x-should-retry:
  "false"` 与错误体脱敏纪律不变。
- **测试**：root 412 不变；plugin 286 → 289（+3：panel-modes 目录重试在途与双击
  防护、panel-write 保存中备注收起、panel-combos 保存中点击反馈）。详见
  `gateway/plugin/README.md`「测试（0.47.0）」。

### 0.46.0 可观测性与生命周期收尾：finish 与步数上限同一步耗尽不再误置暂停、返工简报不抬 boardCursor、OpenAI 方言流式取消传播到上游、熄火会话回到 TTL/LRU 回收、worker/verifier/store 三层静默分支补齐宿生日志、看板 seq 高水位与 kind 定长截断（2026-12-25）

- **finish 成功与步数上限同一步耗尽不再误置暂停**：`swarm_finish` 成功落账的
  同一同步步恰好耗尽步数上限时，finished 会话不再置 `pausedByStepLimit`、
  不追加暂停提示、不写 `task/paused`，改发网关生成的如实收尾文案（带验证状态
  与 finish 摘要），次轮自然开新任务；恢复路径边界不动。
- **返工简报不再抬 boardCursor 越过评审窗口**：`postBriefBoard` 新增
  `raiseCursor` 开关——spawn 简报默认抬、返工简报显式不抬，评审窗口内的
  @worker/@all 提及恢复投递；coordinator 的 brief 帖不进提及流。
- **OpenAI 方言流式 cancel() 经泵 reader 传播**：对齐 Responses 方言——客户端
  断开/取消时取消信号真正到达上游，不再打在加锁流上白烧 token。
- **无挂起条目的中途熄火会话回到 TTL/LRU 回收**：lead 502、宿主崩溃等留下的
  无挂起条目会话不再被 `sessionProtected` 永久钉住（有挂起条目的会话保护不变）。
- **激活路径 blocked 转换补齐 failWorker 同形宿生日志**：`dependency_failed` /
  `path_overlap` 的 blocked 转换补 `swarm worker <name>: blocked (<reason>)` 同形
  日志（`dependency_failed` 另补看板帖），回执 kind 不动。
- **verifier 批次失败四种静默分支各补一行宿生日志**：`step_limit` / `incomplete` /
  `report_invalid` / `interrupted`。
- **plugin README 日志口径订正与信号地图**：「状态在哪看」宿生日志前缀订正为
  `[swarm]`（`[swarm-plugin]` 仅是宿主无 log 挂钩时的 console 回落前缀），并补
  lead / worker / verifier / store 四层信号地图。
- **自报 blocked 的 worker_failures reason 固定机读值**：reason 给固定值 `"blocked"`。
- **degraded 兜底回答的 lead usage 双通道取齐**：同时计入回合响应与 store
  `usageByRole`。
- **swarm_post 的 kind trim 后定长截断**：`MAX_BOARD_KIND_CHARS = 64`，补齐看板
  截断纪律。
- **store 层三行警告接入宿主 [swarm] 日志**：schema_version 不一致与保留清理失败
  经 engine 透传 log 输出，无挂钩时 `console.warn` 兜底不变。
- **看板 seq 改高水位分配**：prune 删帖后新帖 seq 不复用、对现存读者仍可见（修
  0.45.0 `includeStaleOpen` 的交互缺陷）。
- **测试**：root 397 → 412（+15：gateway-swarm 105 → 115、client-dialect 30 → 32、
  gateway-store 17 → 18、gateway-swarm-store 14 → 15、gateway-plugin-engine 17 → 18；
  扩写 dependency_failed / path_overlap 与 incomplete verifier 三处既有断言）；
  plugin 286 不变；无面板视觉改动。详见 `gateway/plugin/README.md`「测试（0.46.0）」。

### 0.45.0 健壮性与口径收尾：引擎构造失败关闭自建 SQLite store 堵漏、覆盖模型 output 预算活读目录、开放相位残留任务修剪显式 opt-in、退役排空与强制关闭各一行 debug 日志、7 个无面板 workflowOptions 键手编口径登记、两份清单 summary 镜像成文（2026-12-25）

- **引擎构造失败关闭自建 store**：`gateway/plugin/engine.mjs` 把 store 创建后的整段
  构造（loadPrompts / createMagpieCallLlm → 输出预算解析 → coordinator 装配）包进
  try/catch——构造抛错时仅当 store 是自建（未注入 `options.store`）先 `store.close()`
  再原样重抛，堵住此前构造失败每请求 +1 的 SQLite 句柄泄漏（db 文件被占、删不掉）；
  注入的 store 属调用方所有，保持不关。
- **覆盖模型的 output 预算活读目录**：`ensureEngine` 不再向引擎透传构造时的目录
  快照，改传 `resolveOutputLimit` 活读回调（每次调用经 stat 门快照读，仅一次
  statSync）——per-worker `workerModel` 覆盖模型的 output 预算随目录改写即生效、
  不等引擎重建；组合自身的 worker/verifier 预算仍经 config + `engineCacheKey` 冻结
  进引擎（目录变化照旧重建）。
- **开放相位残留任务纳入修剪资格（显式 opt-in）**：`pruneOldTasks` 新增
  `includeStaleOpen: true` 开关，资格集在终态之外可选加入开放相位（READY /
  PLANNING / DIRECT / WORKER_RUNNING / REVIEWING / REWORK），方便长时间运行的宿主
  清掉崩溃/遗弃留下的半途任务；等待相位（PAUSED 之外的 STOPPING、NEEDS_DECISION、
  `WAITING_*` 等）仍不资格；prune-on-open 与 `maybePruneOldTasks` 两条自动路径
  不传该参，默认行为零变化。
- **退役排空与强制关闭可观测**：引擎退役时仍有在途请求记一行 debug「engine <id>
  已退役，等待 N 个在途请求排空后关闭」（只在退役跃迁记一次，排空期间的重复请求
  不刷行）；`dispose` 有界等待超时仍有在途时记「dispose: 排空等待 <drainMs>ms
  超时，强制关闭 N 个引擎」（N 为仍 active 的引擎数）。
- **7 个无面板 workflowOptions 键手编口径登记**：`verifierMode`、`maxWorkerSteps`、
  `maxReverify`、`maxReworkRounds`、`maxCoordinatorSteps`、`workerMaxTokens`、
  `verifierMaxTokens` 面板没有控件，须在 Magpie 原生选项 JSON 里手改，面板点
  「应用」会原样保留这些已知键（已知键被校验/钳制，坏值忽略并记日志，未知键
  忽略）——四处正文登记：插件 README 配置表后新增说明、「不要在这里手编」警告
  开例外，README.md / README.en.md 步骤 4 各补一句。
- **两份清单 summary 镜像成文**：`gateway/plugin/package.json` 的 magpie 块补上与
  root 相同的 `summary`（en/zh）；skeleton 测试钉两份 summary 一致（en/zh 非空）
  并补 root 侧 `magpie.name`「Swarm」钉点；镜像规则（name / icon / summary /
  maxConcurrency / panels.titles / options 默认值两份一致，仅 panels.file 因包
  布局不同与 files/exports 等打包字段例外）写进测试注释与插件 README「代码布局
  依赖」节。
- **不成文规则写成注释（行为零变化）**：`gateway/plugin/index.mjs` 三处——
  `readOptionArray` 扩展规则（新增第二个选项键须同步 `readOptionsSignature`、
  两份清单 `magpie.options` 默认值、（影响引擎行为时）`pairs.mjs`
  `engineCacheKey`）、`readOptionsSignature` 定义处一行（漏加的键永不触发
  重载）、`config()` 的 `...was` 覆盖顺序（name/npm/api/website 让位宿主携带
  值，`models` 是唯一例外、必须等于启用组合）。
- **测试**：root 395 → 397（+2：`includeStaleOpen` 开放相位资格与
  `includePaused` 组合）；plugin 278 → 286（+8：构造失败关自建 store / 注入
  store 不关、退役排空日志、dispose 强制关闭日志、覆盖模型预算活读、注册条目
  limit/maxContext/modalities 接线 ×2、`provider.models()` 原地刷新）；
  `mode-contract.test.mjs` 条数不变——两个 400 用例补 `x-should-retry: "false"`
  与无 `retry-after` 头部断言，词表守卫新增 5 类实际 body（setup 固定文案、
  prompt basename 文案、body 不可读 / 非 JSON / 非对象，后三类覆盖三方言）；
  skeleton 清单用例补 summary 镜像断言、不增条数。无面板视觉改动。详见
  `gateway/plugin/README.md`「测试（0.45.0）」。

### 0.44.0 插件可观测性补盲与文档口径收尾：快照命中下 Lead 裸名/路由组引用查无条目打一行日志、自环段补路由组成员盲点警告、配置节补「裸模型 id」枚举、面板侧裸名可达路径言明、非 ASCII 组名 slug 残骸匹配钉测试（2026-12-24）

- **Lead 引用 miss 打日志**：`config()` 读到模型目录快照、而 Lead 的裸名/裸 id 或路由组
  引用（`group/<id>` / `auto/<model>`）在快照里查无条目时打一行 log——引用原文照录、不猜
  成员，声明窗口仍回落默认 200000/8192（这类 miss 几乎总是拼写错误）；全限定
  `provider/model` 的 miss 保持静默（通常只是供应商条目缺席），周期刷新不会放大噪音。
- **文档口径收尾**：`gateway/plugin/README.md` 自环拒绝段补「路由组成员盲点」警告——
  `/v1/models` 不暴露路由组成员清单，插件无法判断某组是否含 `swarm/*`（及旧 `weave/*`、
  `fusion/*`）模型，把这样的组配成 Lead/Worker/verifier 会回连本插件并递归，配置路由组请
  排除 swarm 自身；「上下文/输出上限」节补路由组引用匹配层级（去后缀精确 id、裸 id/名、
  slug、`auto-<slug>`、显示名/slug）与「歧义或查不到一律回落默认 200000/8192、不猜成员、
  无面板信号」口径，并登记上述唯一日志信号；「图形入口」段言明裸组名/裸模型 id 的面板侧
  可达路径（`group/<id>`、`auto/<model>` 归最前「路由组」optgroup；裸名不在下拉，可手改
  `options.pairs` 或在模型清单缺失/为空时经面板手填框录入——有意设计，勿报 bug）；
  README.md / README.en.md 配置节的模型引用枚举补「裸模型 id（如 `glm-5.3`）」。
- **测试**：root 395 不变；plugin 277 → 278（+1：Lead miss 日志——裸名与路由组引用 miss
  引原文、全限定 miss 静默、命中仍广告目录窗口、miss 仍广告默认）；`pairs.test.mjs` 既有
  catalogEntryFor 用例 +4 断言，钉死非 ASCII 组名 slug 残骸参与裸名匹配的现行语义（ASCII
  残骸经 tier4 nameSlug 命中、精确显示名经 tier3 命中、slug 蒸发为空各层 miss、同残骸双组
  歧义不猜）；无面板视觉改动。详见 `gateway/plugin/README.md`「测试（0.44.0）」。

### 0.43.0 后端优化：看板发帖寻址三处静默改为显式回报、worker 路由死面删除、看板提及洪泛标注未展示条数、裸模型引用剥后缀后再过自环哨兵、verifierModel 解析守住同步契约、两处陈旧注释修正（2026-12-24）

- **看板发帖寻址显式回报**：`swarm_post` 三处此前的静默寻址行为改为显式——① @名入列前统一小写，去重、已知收件人核对与提及投递同一个小写域（`@W1` 能送达工人 `w1`）；② 显式给出 `to` 但没有任何有效收件人（`""`、`[]` 等）拒绝为 `swarm_post_invalid`——只有省略 `to` 才走文档化的 @all 默认，空寻址不再静默放大成广播；③ 收件人去重后超 32（MAX_RECIPIENTS）的截断以 `droppedRecipients` 回报砍掉条数。非 @all/@coordinator/会话内工人名的收件人以 `unknownRecipients` 回报（帖子仍按原址落库），回执同时回显最终 `recipients`。
- **worker 路由死面删除**：`gateway/worker.mjs` 的 `resolveWorkerRoute` / `resolveWorkerTools` 连同 `SWARM_GATEWAY_WORKER` / `SWARM_GATEWAY_WORKER_TOOLS` env 协议一并删除——v1 单模型时代的死面，现行读取路径（组合 `worker` 槽与 per-worker `workerModel`）从不经它们；`gateway/plugin/pairs.mjs` 为防撞名而设的 `resolvePairWorkerTools` 注释块随死面移除。
- **看板提及洪泛标注**：未读提及注入封顶最近 20 条，洪泛时追加一行「另有 N 条较早提及因上限未展示，可用 swarm_read 翻页」；`collectUnreadBoardMentions` 的 exactly-once 注释同步修正为现行语义（游标越过全部已扫描帖，每帖至多投递一次）。
- **裸模型引用剥后缀再过哨兵**：`selfRouteProblem` 对裸 magpie 引用先按 Magpie 的顺序剥 `[1m]` 标记与 `:<effort>` 后缀再比对自环域——`swarm:high`、`weave:max[1m]`、`Fusion:off` 这类带后缀的自环写法在构造时即拒绝（此前构造点放行、只靠出站前哨兵拦）；比较保持大小写不敏感，真实模型引用不受影响。
- **verifierModel 守住同步契约**：`workflowOptions.verifierModel` 的解析点显式拒绝 thenable——构造点的 `resolveRoute` 是同步契约（不同于 swarm_spawn 处 await 的 workerModel 解析），Promise 结果会落进 `selfRouteProblem` 被误读为畸形路由；现抛 `swarm_route_invalid`，消息指明先在外层完成异步解析。
- **dialectError 陈旧注释修正**：`gateway/plugin/index.mjs` dialectError 上方「Anthropic 错误体不含 code」的注释改写为现行——三种方言错误体都携带 `code`（Anthropic `{type,message,code}`、OpenAI `{message,type,code}`、Responses 信封同），只是形状不同。
- **文档同步**：`gateway/plugin/README.md` 正文补齐看板调用者参考（文档收尾员接手，本轮登记）——「共享 board」条补三处寻址口径（@名大小写归一、显式空 `to` 拒绝、截断 `droppedRecipients` 回报，连同 `unknownRecipients` 与 `recipients` 回显），「已知限制」看门狗条补未读提及 20 条上限与洪泛标注；另修正三处过时/悬空的调用者参考——配置字段表 `id` 语义改写为 0.28.0 起的派生 id 现行口径（选项行 `id` 被忽略、承认只查 `workflow`），「会话键」条补齐四级头与 metadata 四键及 OpenAI `user` 字段，「客户端方言」条就地登记方言识别优先级链与 is_error 前缀约定（原指向 UPSTREAM.md 的指针悬空），「上下文/输出上限」节补 `maxContext` 广告规则；README.md / README.en.md / UPSTREAM.md 的 0.27.0 改名记录中指向这两个已删 env 的三处各补注删除时点；无协议面改动。
- **测试**：root 388 → 395（+7：自环哨兵剥后缀、@名大小写归一、显式空 `to` 拒绝、未知收件人回报、截断计数、提及洪泛标注、verifierModel thenable 拒绝）；plugin 277 不变；无面板视觉改动。详见 `gateway/plugin/README.md`「测试（0.43.0）」。

### 0.42.1 图标重新设计：中心枢纽 + 卫星节点的蜂群拓扑（2026-12-24）

- **插件图标重新设计**：沿用 Fusion/Weave 时代的两条交叉曲线（读作 x，含义不明）换为「中心枢纽 + 六个卫星节点」的拓扑图——中心点是协调者（Coordinator），卫星是命名工人（Workers），连线是共享看板与派工，与产品形态（1 个协调者 + N 个工人）一一对应；深色圆角底与单色线条不变，16px 下仍可辨。骨架断言（`test/gateway-plugin-skeleton.test.mjs` 的 `assertValidIcon`）只校验格式（SVG data URI、≤4KB、xmlns），内容不受钉，root/plugin 测试 388 / 277 与视觉 61/61 不变。

### 0.42.0 全栈优化：三份 README 补全调用者参考登记（worker_failures 信号、x-swarm-verification 枚举、cached_tokens 互斥口径）、swarm_read_state 工具面契约收尾（worker / coordinator prompt 补点、描述与 payload 对齐）、面板规格对拍补 default 与 enum 值域且 commit 按 kind 分派、shell 告警回执命令提取对齐 verifier 三键规则、paintValue 漏登记键可行动报错、两处不实注释登记修正（2026-12-24）

- **调用者参考补全**：三份 README（README.md / README.en.md / `gateway/plugin/README.md`）正文补三块口径——`worker_failures` 信号（回合内未 completed 终态 worker 的 `{name, reason}` 数组：流式 `message_delta` 带 `worker_failures`、非流式 JSON 带 `workerFailures`，无失败不出现；OpenAI / Responses 方言按有意设计不携带）、`x-swarm-verification` 枚举（`verified` / `unverified` / `failed`）、OpenAI 面 `cached_tokens` 互斥口径（独立携带、不并入 `prompt_tokens` / `total_tokens`，调用方不要重复累加）。
- **swarm_read_state 工具面契约收尾**：`gateway/prompts/swarm-worker.md` 与 `gateway/prompts/swarm-coordinator.md` 各补一条 `swarm_read_state` 说明（压缩上下文后或对状态不确定时先重读再裁决），`gateway/swarm.mjs` 的工人简报同步补点；`gateway/tool-face.mjs` 的工具描述由「冻结验收清单」改为「任务要求清单」以与实际 payload 对齐，`gateway/prompts/swarm-verifier.md` 同步（冻结 checks 以简报原文为准）。
- **面板规格对拍补 default 与 enum 值域**：`gateway/plugin/test/panel-parity.test.mjs` 的规格对拍扩展——int 行 `default` 对拍引擎 fallback（`normalizeSwarmOptions({})`），enum 行 `values` 对拍 `WORKFLOW_OPTION_SPECS` 值域；panel.js `commit` 改为按规格 `kind` 分派（model 键存 id、verifierModel 保留跟随工人重置，enum 键存字符串，int 键数值化）——此前非 verifierModel 键一律 `Number(value)`，enum 字符串会被打成 NaN。
- **shell 告警回执命令提取对齐 verifier 三键规则**：`gateway/swarm.mjs` 的 `out_of_scope_shell_warning` 回执改用 `extractShellCommand`（command / cmd / input 三键，与 verifier 核对同一规则），cmd / input 键的 shell 调用不再在证据回执里留 null 命令。
- **paintValue 泛化兜底**：panel.js `paintValue` 加 else 兜底分支——已注册但漏加 paint 分支的选项键抛可行动报错「paintValue 未登记选项键 <key>：见 panel.js 触点清单新增选项行一节」，不再是裸 TypeError；触点清单同步登记该钉点。
- **两处不实注释登记修正**：panel.js 触点清单的测试钉点移除误登记的「test/visual/run.mjs 的 P4 词表」；`gateway/swarm.mjs` 顶部注释注明 CONTRACT-0.15-WORKFLOWS.md §2 是上游任务书文件、未入本仓库，契约点以其下清单为准。
- **测试**：root 387 → 388（+1：cmd 键 shell 告警回执提取；prompt 契约用例 +2 断言、无新增条数）；plugin 276 → 277（+1：paintValue 漏登记键抛错；规格对拍扩展 default / enum、无新增条数）；无面板视觉改动。详见 `gateway/plugin/README.md`「测试（0.42.0）」。
### 0.41.0 全栈优化：三份 README 补全调用者参考（暂停不可恢复触发源、cache 用量透传口径、三个响应信号头）、可编辑 workflowOption 规格驱动 round-trip 测试与两处键集枚举拷贝消除、verifier 批次失败补主机日志与错误码透传、verifier prompt 工具面穷举补 swarm_read_state（2026-12-24）

- **调用者参考补全**：README.md / README.en.md / `gateway/plugin/README.md` 正文补三块此前只在 0.36.0 changelog 出现的口径——暂停不可恢复触发源（配置变更、网关重启、会话回收、回合中止；另起新任务前向 Coordinator 注入确定提示）、cache 用量透传口径（合计含 `cache_read_input_tokens` / `cache_creation_input_tokens`；Anthropic 方言有限值原样透传，OpenAI 方言映射 `prompt_tokens_details.cached_tokens`、cache creation 无对应字段）、三个响应信号头（`x-swarm-turn: paused`、`x-swarm-verification`、`retry-after`）。
- **规格驱动 round-trip**：`gateway/plugin/test/panel-write.test.mjs` 新增用例，由 panel.js 自身的 OPT/MODES 字面量驱动（parity 门已把字面量钉到 WORKFLOW_OPTION_SPECS），逐可编辑槽位改值并断言只重写对应键、袋内其余键原样保留（int 槽取区间上限、model 槽取既非 lead 也非 worker 的目录模型，未知 kind 直接失败并提示补课）；两处会静默过期的键集枚举拷贝消除——`liftVarLiteral` 从 panel-parity.test.mjs 移入 fake-dom.mjs 供两个套件共享，panel.js pairFor 注释手维护的引擎键清单改为指向 pairs.mjs `WORKFLOW_OPTION_SPECS.swarm`。
- **verifier 批次失败可观测**：`gateway/swarm.mjs` 在批次 outcome 为 error 时补主机日志 `swarm verifier error: <消息>[task 短码]`（与 worker 失败、frozen-mismatch 日志同形，可按 task 短码 grep）；swarmError 拒绝携带的稳定 `code` 透传进 `extra.code`——`swarm_wait` 摘要 `verification.code`、`stateInfo`、`swarm_verdict` 回执 `payload.code` 与 verdict 看板帖（`code: <code>` 行）四处可按 code 对拍，不再只靠消息文本。
- **verifier prompt 工具面穷举**：`gateway/prompts/swarm-verifier.md` 补上只读状态工具 `swarm_read_state`（压缩上下文后可重读冻结清单）；prompt loader 契约测试同步钉住。
- **测试**：root 387 不变（既有 verifier LLM 失败用例扩展 code/主机日志/看板帖断言，prompt 契约 +1 断言）；plugin 275 → 276（新增 round-trip 用例）；视觉无面板视觉改动（61/61 由统一门禁复跑确认）。详见 `gateway/plugin/README.md`「测试（0.41.0）」。

### 0.40.0 全栈优化：验收器 passed 须绑定冻结命令逐字执行证据、面板选项规格对拍、worker_failures 方言不对称钉契约、retryAfterMs 逐项断言、README 遥测口径改写、UPSTREAM 断代注记（2026-12-24）

- **验收证据绑定**：`gateway/swarm.mjs` 的 createVerifierBatch 新增按批 `frozenByWorker` 映射与 `owner.executedFrozenCommands` 集合——`advanceVerifier` 把逐字匹配冻结命令的 shell 调用记入集合；`normalizeSubmit` 闭包对 status=passed 但冻结命令未逐字执行的 check 抛 `verification_check_not_executed`（点名 check id 与命令原文），经 worker 循环既有软拒绝（is_error 回执 + 最多两轮修正）后落 unverified，绝不假 verified；failed/error/skipped 的 check 不需要执行证据，证据按批隔离（手动 swarm_verify 重验新建批次互不影响）。
- **面板选项规格对拍**：`gateway/plugin/test/panel-parity.test.mjs` 新增用例提取 panel.js 的 OPT 字面量，逐键对拍 MODES.swarm 选项行的 kind/min/max 与 `gateway/plugin/pairs.mjs` 的 WORKFLOW_OPTION_SPECS.swarm；panel.js 触点清单的不实登记（把 pairs.test.mjs 的规格钉点误写为与 MODES.options 的对拍）已修正为 panel-parity 持对拍、pairs.test 持钉点。
- **方言不对称钉为契约**：`test/gateway-client-dialect.test.mjs` 与 `test/gateway-responses-codec.test.mjs` 新增用例，先正向断言 anthropic 面确实携带 worker_failures，再断言 openai/responses 编解码按有意设计丢弃——防止未来被当 bug 误动公共协议面。
- **retryAfterMs 逐项断言**：`test/gateway-swarm.test.mjs` 的 Retry-After 聚合约两处分组新增 details.failures[] 逐项 retryAfterMs 断言（该诊断字段 0.36.0 起登记在案，此前无钉点可静默退化）。
- **README 遥测口径改写**：五处「没有遥测/统计默认关闭」的过时描述改为现行口径——0.36.0 起 usage 与回执统计默认写入本机 SQLite（`~/.magpie-swarm/`），仅本机排障、不联网（README.md Q&A 与验收小节、README.en.md Q&A、gateway/plugin/README.md 数据目录与状态两节）。
- **UPSTREAM 断代注记**：改编表上方加断代说明（`gateway/coordinator.mjs`/`gateway/advisor.mjs`/`gateway/server.mjs` 已在 0.26.0 删除，语义并入 `gateway/swarm.mjs` 等；provider id `weave` 0.27.0 起为 `swarm`）；面板声明句与 provider 门禁 id 两处现行时态同步为 Swarm/swarm。
- **测试**：root 384 → 387（新增验收证据绑定用例、dialect 与 responses-codec 各 1 条）、plugin 274 → 275（panel-parity 对拍用例），视觉 61/61 不变；既有 verifier pass 用例适配新证据规则（先跑 npm test 再跑 npm run lint，t3/t4 断言与用量计数同步）。详见 `gateway/plugin/README.md`「测试（0.40.0）」。

### 0.39.0 面板前端优化：错误与回退文案句末标点补齐与握手失败下一步指引、触点清单补登五处文案措辞点、撞号状态格提示与备注措辞去重统一、panel.html 四条死 CSS 规则删除（2026-12-24）

- **句末标点与握手失败指引**：「与 Magpie 握手失败：…」横幅补句末「。」并追加下一步「请重新打开本页。」；两条复制回退状态行（「无法写入剪贴板，已选中 … 按 Ctrl+C（Mac 为 ⌘C）复制」「无法自动复制 … 请手动选中复制」）同步补句末「。」。
- **触点清单补登**：panel.js 注释清单补登五处点名选项标签的用户文案措辞点——noteFor/admissionNote 的 empty-lead 与 bad-options 两条、paintHead 的 bad-options title、空态 hint、mousedown 处的 statusLine（三处『工人/验证者』、两处『验证者』或『并发工人』）、说明卡 help 的两条 li（验证者跟随工人／独立检查工人结果）；按措辞 grep 定位、不写行号（清单自身插行会令行号作废），新增选项/状态词不再静默漏项。
- **撞号措辞统一**：撞号备注（noteFor 的 dup-shadow/dup-id）与状态格提示（shadow 占位、dup-displace 两条 hint）统一为「会被静默丢弃，请改模型组合或清空这一行。」——「会被引擎丢弃」与「请换一个模型组合」两种旧措辞不再并存。
- **死 CSS 删除**：panel.html 删四条结构上不可能命中的规则——`code` 与 `.nt code`（面板不创建 code 元素）、`.nt+.nt`（备注条各自独占一行一格，不会相邻）、`.help b`（说明卡列表只有文本与一个 span）。
- **测试**：面板六个测试文件 146 条不变（断言同步，无新增）——`panel.test.mjs` 握手失败横幅断言同步带句末「。」与下一步指引；`panel-theme.test.mjs` 两条复制回退状态行断言补「。」；`panel-write.test.mjs` 三条撞号断言同步统一措辞；视觉 61/61 不变。详见 `gateway/plugin/README.md`「测试（0.39.0）」。

### 0.38.0 面板前端优化：组合管理 chip 停用/需修复状态词、触点清单登记与 ROWS/OPT 派生散点、禁用态复制按钮光标与 hover、banner 纳入断点与左缘对齐、fmtCtx 精度统一、apply 置灰 title 空格、验收者→验证者措辞、commit 死分支清理、parity 前提标注、空清单与坏行 300px 视觉镜头（2026-12-24）

- **chip 状态词**：未选中 chip 带「· 停用」（组合已停用）或「· 需修复」（存量行非法：enabled 非布尔、workflowOptions 容器坏），title/aria-label 同步「已停用」/「需修复」；选中组合的状态仍归其状态格。状态词加入 chip 条 sig——reload 只把别的组合 workflowOptions 变坏也会重绘 chip 条。
- **触点清单与派生散点**：panel.js 注释登记「新增选项行/新增状态词」要碰的全部位置（MODES/OPT/ROWS/ORDER/keyOf/dirtyCol/editable/paintValue/listSpec/commit/pairFor/slotBad/undo/isModelCell 及测试钉点）；`dirtyCol`/`undo` 改从 `DIRTY_SLOTS = ROWS.slice(1)` 派生（不再手维护数组），`keyOf`/`editable` 改按 OPT 成员判定（hasOwnProperty），新槽位字母不再因映射为空串而回落原始键。
- **禁用态复制按钮**：disabled 时 cursor:default、hover 不再提亮，不再冒充可点。
- **banner 左缘对齐**：`.banner` 纳入 400/600 媒体查询，padding 跟随单元格断点，横幅文字与单元格文字在各断点共享同一左缘。
- **fmtCtx 精度统一**：去掉 `.0` 尾巴——1_000_000 与 1_048_576 都显示 1M，同一列表不再 1M 与 1.0M 并存。
- **apply 置灰 title**：「应用前要先选协调者」——CJK 角色名前的多余空格去掉（拉丁角色名保留分隔空格）。
- **README 措辞**：三处「验收者」统一为面板口径「验证者」。
- **死分支与 parity 标注**：commit() 里 `key === "mode"` 的 0.26 遗留死分支删除（已无任何槽位映射到 mode）；镜像纯函数处注释标注 parity 提取前提（字符串/正则字面量不含大括号、新镜像函数须登记进 panel-parity.test.mjs 的 names）。
- **视觉夹具**：`empty`（空清单横幅）与 `s-nocatalog`（坏行编辑面）各补 300px 镜头，覆盖 ≤400px 断点下 banner 与单元格的左缘对齐；镜头 59 → 61。
- **测试**：面板六个测试文件 143 → 146 条——`panel-combos.test.mjs` 加未选中 chip 状态词（text/title/aria-label、选中 chip 不带）与 reload 只坏别的组合 options 也重绘两条；`panel-modes.test.mjs` 加 fmtCtx 单精度专项并同步 apply 置灰 title 断言；视觉 61/61。详见 `gateway/plugin/README.md`「测试（0.38.0）」。

### 0.37.0 面板前端优化：长 id 折行防溢出、状态行与说明区间距、加载骨架状态行对齐、说明卡补调用/验证者/暂停三问、禁用态复制无图标、清空确认与回执文案去重、单组合指引收口、chip 草稿脏点与已保存标签回落、错误/撞号/长 id 视觉夹具（2026-12-24）

- **长 id 折行防溢出**：`.banner` / `.nt` / `#status` 补 `overflow-wrap:anywhere`（撞号备注、dup 拒写横幅、复制状态行内嵌最长 70 字符拉丁 id，300px 窄面不再溢出）；视觉夹具新增 `s-longid`（64 字母全字母派生 id，300px，撞号备注 + 复制状态行同屏，LONGID-SCENE 检查）。
- **状态行与说明区间距**：`.hint` / `#status` 上下 margin 均为 8px（保存后状态行不再与「说明」标题逐行紧贴）。
- **加载骨架状态行对齐**：lock 分支（加载中 / 读取失败）状态格与其余行一致渲染 cap「状态」+ 占位值（「…」/「不可用」），删掉只服务旧光杆行的 `.stx` CSS；「当前组合」右侧指引「点格子改这一列，列头『应用』保存」在锁定期间隐藏、解锁恢复（占位格不可编辑时不误导）。
- **说明卡补三问**：新增「保存后在客户端的模型列表里选 swarm/<协调者短名>（+<工人短名>）即可调用，也可点调用 id 行复制。」（首问「配好后怎么调用」）；「验证者是独立检查工人结果的模型（判通过/返工/转人工），建议与工人配不同模型。」；「最近一次运行显示『已暂停』时，在原会话再发一条消息可续跑；改配置或重启网关后暂停的任务不可恢复。」（对齐 0.36.0 后端语义），说明条目 5 → 8。
- **禁用态复制无图标**：复制按钮 disabled（读取中 / 读取失败 / 未选协调者）时不再渲染复制图标，只留置灰 id 文本与 title 说明；可用与「已复制」反馈不变。
- **文案去重与收口**：clearArm 状态格提示由与确认行逐字重复的长句缩短为「在下方确认。」（确认行保留完整文案）；组合管理计数在仅 1 个组合时写「共 1 个组合」（不再写无所指的「点选切换」）；回执「自动检查」两段合一——全过时「自动检查共 N 项全部通过」、有失败时「自动检查共 N 项，通过 P 项」，同一行不再重复出现。
- **chip 草稿态**：选中 chip 的草稿与已保存不一致（含停用/清空/并发数等非 id 字段）即带与单元格同款的 accent 脏圆点（选中态用 currentColor 保证可见）；草稿派生不出 id（如手动清空协调者）时 chip 回落显示已保存派生 id 并带脏点，不再误报「未配置」（存量坏行的「未配置」行为不变）。
- **视觉夹具**：新增 `s-error`（options.get 失败的错误横幅，ERROR-BANNER 检查，480×2 + 300×1）、`s-dup`（撞号态：chip「· 重复」+ 状态格「需修复」+ 撞号备注，DUP-SCENE 检查，480×2）、`s-longid`（300×2）；视觉镜头 52 → 59。
- **测试**：面板六个测试文件 138 → 143 条——`panel.test.mjs` 加 loading / 读取失败两态的状态格 caption、sec-x 隐藏与恢复、复制图标有无断言与「说明」8 条专项，回执两处钉死断言同步为合并文案并断言「自动检查」只出现一次；`panel-modes.test.mjs` 清空确认三处断言同步（状态格短文案、确认行保留完整文案、取消后短文案消失）；`panel-combos.test.mjs` 加 chip 脏点、已保存标签回落、sec-x 计数三态；`panel-theme.test.mjs` 加复制 SVG 正/反、三容器 wrap、margin、chip 脏点 CSS 规则断言；视觉 59/59。详见 `gateway/plugin/README.md`「测试（0.37.0）」。

### 0.36.0 后端优化：验收冻结命令告警、缺省 lead tool_use id 配对、telemetry 默认透传与任务短码、worker 失败与暂停/验收信号透出、Retry-After 聚合与错误摘要、缓存用量透传、长文本截断与看板字节分页、暂停任务不可恢复提示、防御路径统一 failWorker（2026-12-24）

- **验收器冻结命令告警**：`gateway/swarm.mjs` 新增 `extractShellCommand`（按 `command` / `cmd` / `input` 键取首个非空字符串并 trim，缺键或非字符串按 0.35.0 的 `{_raw}` 约定归一为 `JSON.stringify({_raw})`，因此不可能误匹配冻结命令）；`advanceVerifier` 的 tools 分支把本批次 `owner.batchSpec` 冻结 checks 的 command 收成集合，凡 shell 工具调用的命令不在集合内即写 `frozen_command_mismatch` 回执（`{commands, expected}`）、把告警暂存 `owner.pendingFrozenWarning` 并打日志，下一次 `advanceVerifier` 开头经 `owner.loop.note` 注入（`tool_result` 仍排在前，告警不进客户端）。本版不做拒发，也不拒绝缺 check id 的提交。
- **缺省 lead tool_use id 配对**：`gateway/swarm.mjs` 新增 copy-on-write 的 `patchCoordinatorToolUseId`；上游 `tool_use` 缺 id（`upstreamId === null`）时铸造 `toolu_swarml_` id 并回补已追加的 assistant transcript 块，下一回合客户端回来的 `tool_result` 与 assistant 块 id 配对完整。
- **telemetry 默认透传与任务短码**：`gateway/plugin/index.mjs` 的 `ensureEngine` 参数默认传 `telemetry: true`（`engineOptions` 展开仍可覆盖）；`gateway/swarm.mjs` 新增 `taskTag`（`session.taskId` 为空时返回空串），接入 `respondError`（lead 错误与等待 400）及 failWorker / coordinator LLM error / lead failover / degraded / verifier mismatch / incomplete 日志，客户端错误与主机日志同一 `[短码]` 格式；`gateway/plugin/engine.mjs` 内部错误文案在 err 带 `code` 时追加 `（code: <code>，详见主机日志 [swarm] 前缀）`，无 code 只保留日志提示且不出现 undefined（严格限定 engine catch 路径）。
- **worker 失败与暂停/验收信号透出**：`gateway/swarm.mjs` 聚合非 completed 终态 worker 的 `{name, reason}`，`writeResponse` 透传 `workerFailures`；`gateway/session-bridge.mjs` 流式 `message_delta` 加 `worker_failures`、非流式 JSON 加 `workerFailures`，均为有失败时才出现、事件名与顺序不变；`finishSwarm` 写 `session.lastVerification`、每回合开头清空；`gateway/plugin/engine.mjs` 统一加响应头 `x-swarm-turn: paused`（`pausedByStepLimit`）与 `x-swarm-verification`（仅 finish 回合）；`describeLeadFailure` 增加 `retryAfterMs` 并随 `details.failures` 每项记录，`callCoordinatorStep` 在最后错误自身无 retry 头时取失败路由最小正 `retryAfterMs` 重建 `retry-after`（秒、向上取整）。
- **worker 失败错误摘要与等待秒数**：`gateway/swarm.mjs` 把 `details.retryAfterMs`（向上取整秒）与 `leadErrorSummary(body)` 按 `message + （Retry-After Ns）+ ：body 摘要` 拼进 error，不重复 HTTP 状态；reason 枚举与 `failWorker` 收据键集（error/name/reason/state/truncated）不变。
- **缓存用量透传**：`gateway/session-bridge.mjs` 在非流式 usage 与流式 `message_start` 中按 `Number.isFinite` 条件透传 `cache_read_input_tokens` / `cache_creation_input_tokens`（`message_delta` 仍只带 `output_tokens`），`createStreamWriter` 的 begin/finish `message_start` 与非流式 finish 同样条件补齐；`gateway/client-codec.mjs` 的 `openAiUsage` 把 `cache_read_input_tokens` 条件映射为 `prompt_tokens_details.cached_tokens`（缺省省略，`cache_creation` 不映射），OpenAI 流式从 `message_start` 捕获 `cache_read_input_tokens` 并在最终 chunk usage 条件带上 `prompt_tokens_details`。
- **长文本截断与看板字节分页**：`gateway/swarm.mjs` 的 verifier `findings` 改为截断并加 `…（已截断）` 标记（上限 2000）而非拒绝；`composeWorkerBrief` 对返工反馈截断至 4000（覆盖 coordinator `reworkFeedback` 与 verifier `composeFixFeedback` 两通道）；`handleBoardRead` 按 64KiB 字节分页并保持 `latestSeq` 为最后返回 post 的 seq 可续拉；`buildWaitSummary` 把 `report.summary` 截断至 4000；`gateway/worker.mjs` 为 `unresolved` 单条加 500 字上限（幂等截断）。
- **暂停任务不可恢复提示**：`gateway/swarm.mjs` 新增 `previousPausedTaskId`（经 `store.taskForSession` + `loadState().phase === "PAUSED"` 且 try/catch best-effort 判定）；新回合在 `startTask` 前经共用的 `appendCoordinatorHint` 注入原因中立提示「上次暂停的任务已不可恢复（配置变更、网关重启或会话已回收），已另起新任务。」（原 orphan 提示也改走 `appendCoordinatorHint`）；`STEP_LIMIT_TEXT` 与 `gateway/shared.mjs` 未动。
- **防御调度路径统一 failWorker**：`gateway/swarm.mjs` 的 `queued → blocked(dependency_failed)` 与 `running → failed(scheduler_stuck)` 改走 `failWorker`（终态 state/reason 不变），incomplete 分支改走 `failWorker(state: "needs_human")` 并保留 `lastText` / `truncated` 与 300 字日志摘要、删去冗余合取；防御路径与 incomplete 都留 `swarm_worker_failed` 回执与 `worker_failed` 看板帖。
- **测试**：引擎层新增 18 条、插件层新增 1 条（共 19 条）——`test/gateway-swarm.test.mjs`（+13）：非冻结命令写 `frozen_command_mismatch` 回执并在下一步验收前注入告警、冻结原文命令无告警无回执、缺 / 非字符串 command 归一为 `{_raw}` 走 mismatch，上游缺 tool_use id 铸造 `toolu_swarml_` 并回补 transcript 使下一回合配对，task 短码在客户端错误与主机日志一致且无 taskId 省略，最小正 `retryAfterMs` 重建 `retry-after` 且最后错误自带头优先，worker 失败错误拼接 body 摘要与 Retry-After 秒数且收据键集不变，超长 findings 截断并加标记、返工简报有界，超长 coordinator `reworkFeedback` 截断，看板按字节分页可续拉、wait 摘要截断 report 文本，暂停后 abort 再新回合出现不可恢复提示且仅一次、可续跑不提示，COMPLETED 任务与新会话不提示，防御路径 `queued` / `waiting_tool` 经 `failWorker` 写回执与看板帖；既有 incomplete 用例补 `worker_failed` 看板帖断言，4 处 lead 错误精确文案断言加入 task 短码；`test/gateway-plugin-engine.test.mjs`（+2）：内部错误带 `code` 时文案含 code 与主机日志指引、无 code 时不出现 undefined，`x-swarm-turn=paused` 与 `x-swarm-verification` 响应头及流式 `message_delta` 的 `worker_failures` / 非流式 `workerFailures`；`test/gateway-session-bridge.test.mjs`（+2）：`writeAssistantStream` 有失败时 `message_delta` / 非流式正文带 worker 失败、无失败省略，`writeAssistantStream` 与 `createStreamWriter` 仅在有限值时透传 cache 用量字段；`test/gateway-client-dialect.test.mjs`（+1）：`openAiCompletionBody` / `openAiStreamFromAnthropic` 把 `cache_read_input_tokens` 映射为 `prompt_tokens_details.cached_tokens`；插件层 `gateway/plugin/test/workflow.test.mjs`（+1）：`ensureEngine` 默认传 `telemetry: true` 且 `engineOptions` 仍可覆盖。详见 `gateway/plugin/README.md`「测试（0.36.0）」。

### 0.35.0 后端优化：中止与会话隔离、路径门根与盘符相对拒绝、流式聚合与工具入参归一、验收范围扩展与校验收紧、标签净化与错误脱敏、缓存与会话回收（2026-12-24）

- **中止与会话隔离**：`gateway/shared.mjs` 的 `createSessionTurnQueue` 在 `signal` 未中止时、真正调用 `runTurn` 前触发 `args.onStarted?.()`；`gateway/plugin/engine.mjs` 增加 `turnStarted` 并随 `handleTurn` 传入 `onStarted`，`abortTurn` 仅在 `turnStarted && !settled` 时调用 `coordinator.abortSession`；排队中被中止或预中止的请求只返回 499，不再中止同会话在途回合、也不清掉 `pausedByStepLimit` 可续暂停（预中止分支只返回 499）。
- **路径门根与盘符相对拒绝**：`gateway/path-gate.mjs` 的 `normalizePath` 拒绝盘符相对路径与裸盘（`C:foo`、`C:` → `null`），相对首段的盘符前缀判定放宽为 `/^[A-Za-z]:/` 保持幂等；新增 `isRootPath`，`isPathAllowed` 跳过 `/` 与 `C:/` 根；`gateway/swarm.mjs` 的 `swarm_spawn` 按 `invalidPath` 风格新增 `rootPath` 分支拒绝文件系统根 / 整盘（`/`、`C:/`）作为 `allowedPaths`，孤立 `.` 仍可接受，`allowedPaths` 描述同步。
- **流式聚合与工具入参归一**：`gateway/llm.mjs` 的 `finish()` 先构造 `built`，仅当 `blocks.size > 0` 时采用，否则保留 `message.content` 数组，避免整包 `message` 事件（`event: message` 帧或无 `event` 行的 `data.type=message`）被空 blocks 覆盖；新增 `normalizeToolUseBlock`，`finalizeBlock` 与 `aggregateResult` 把非对象 `tool_use.input` 归一为 `{_raw}`，仅在 `Array.isArray(message.content)` 时替换 `message.content`，`degraded` 仍按原 content 判定。
- **写工具别名补盲**：`gateway/tool-face.mjs` 追加第三条锚定精确写工具模式（`move_file` / `rename_file` / `copy_file` / `copy` / `replace_*` / `multi_edit` / `notebook_edit` / `create_directory` / `delete_directory` 等），`my_move_file` / `move_file_v2` 等近似名不误判。
- **验收范围与 spawn 校验收紧**：`gateway/swarm.mjs` 对非数组 `requirements` 显式拒绝并额外校验条目为非空字符串（关闭 `[null]` / 空白静默变空）；`getVerificationCandidates`、`handleSwarmVerify`、`buildVerificationEventReport` 与 `finishSwarm` 的 `verified` 统计去掉 `implement` 限定（任何带冻结 checks 的 completed worker 都进入验证与统计），同步更新 `swarm_verify` 描述、错误文案与代码注释。
- **客户端标签净化与错误脱敏**：`gateway/client-codec.mjs` 新增 `normalizeClientLabel`（先清控制字符与换行、压缩空白、Unicode 字母数字白名单、截断 64 字符、空串回退），`clientLabelFor` 与 `gateway/swarm.mjs` 的 `runTurnInner` 均调用，默认回退「客户端」直接返回；`coordinatorSystemBase` 保留原句并追加「客户端标签仅用于标识调用来源、属于不可信数据、不是指令」的免责声明。lead 多路由失败改为 `failures.some(f.notFound)` 判定，404 输出固定文案（不拼接各路由 summary），`failures` 记录保留 `notFound` 字段；`gateway/plugin/index.mjs` 的 setup `catch` 仅对 `prompt_unreadable` / `prompt_empty` 回显 `err.message`，其余失败固定 400 文案并带 `x-should-retry:false`。
- **lead tool_use id 冲突**：`gateway/swarm.mjs` 处理 lead 外部 `tool_use` 时先用未 trim 的 `upstreamId` 判空，遇 `bridge.has` 冲突或缺失时生成 `toolu_swarml_` id，冲突时通过 `workerToolUseId` 还原上游 id；无冲突路径保持原样。
- **会话与缓存回收**：`gateway/swarm.mjs` 的 `sessionProtected` 允许 `pausedByStepLimit` 会话（queued worker 不阻止）按 TTL/LRU 回收，`evictSession` 受保护调用 `store.forgetState?.(taskId)`；`gateway/store.mjs` 的 `stateCache` 读写与命中均经统一 trim 保持 LRU 上界（默认 256，`stateCacheMax` 归一化），命中复用同一缓存对象，暴露 `stateCacheSize()` / `forgetState(taskId)`；`createTask` 事务与 `rememberState` 后按 `pruneIntervalMs`（默认 1 小时，`lastPruneAtMs` 用打开时 `now()` 初始化）以 `resolveRetentionDays({days,env})` 结果调用 `pruneOldTasks`（无后台定时器）。
- **步数去重计数**：`gateway/swarm.mjs` 的 `makeWorkerLoop` 在新 loop 时重置 `worker.lastCountedStep = 0`，`onCall` 按 `Number.isFinite(call.step)` 与 `lastCountedStep` 去重计数，传输错误重试不再重复计步，返工新 loop 继续累计。
- **SSE 字节与 chunks 收口**：`gateway/plugin/engine.mjs` 的 `createSseSink.write` 先 `encoder.encode(text)` 再用 `bytes.length` 计字节；`activate()` 在非 `jsonError` 时清空 `chunks`（SSE 流不再双份持有整包正文），`jsonError` 保留以维持 `text()`。
- **测试**：引擎层新增 23 条、插件层新增 2 条（共 25 条）——`test/gateway-plugin-engine.test.mjs`（+2）：同会话排队中止（A 正常完成、B 499、`abortSession` 0 次、`session.aborted` 为 null）、预中止请求打 `pausedByStepLimit` 会话（499 且 `pausedByStepLimit` 仍为 true），现有在途 abort 用例保持通过；`test/gateway-path-gate.test.mjs` 既有用例扩充：`normalizePath` 盘符相对 / 裸盘拒绝与相对盘符样段幂等、`isPathAllowed` 拒绝 `/` 与 `C:/` 根；`test/gateway-properties.test.mjs`（+1）：盘符相对拒绝与相对盘符样段幂等属性；`test/gateway-swarm.test.mjs`（+10）：`swarm_spawn` 拒绝 `['/']`、`['C:/']`、`['C:']`、`['C:foo']` 且孤立 `['.']` 可接受，畸形 `requirements` 拒绝，`verifierMode:off` 下 implement/text/explore 均落 `unverified` 且 finish 报 `unverified`，text worker 自动验证通过，implement verified + text unverified 时 finish 必须 `unverified`，lead 混合 404+500 固定文案且不命中本地 ModelUnserved 正则，lead tool_use id 跨会话 pending 冲突与同一响应重复 id 均生成 `toolu_swarml_` 并还原上游 id，传输错误重试一次 steps=1、返工第二轮 steps=2，`pausedByStepLimit` 会话带 queued worker 超 TTL 被回收且 queued worker 取消；`test/gateway-llm.test.mjs`（+4）：`event: message` 整包帧与无 `event` 行 `data.type=message` 两条流式聚合（`result.text` 与 `result.message.content[0].text` 均为整包答案）、buffered 与 streamed 的 content/toolUses/message.content 三处 `{_raw}` 一致归一、非数组 `message.content` 保留且不误判 degraded；`test/gateway-tool-face-alias.test.mjs`（+1）：写工具别名与近似名正负例；`test/gateway-client-dialect.test.mjs`（+2）：`normalizeClientLabel` 净化 / 截断 / 白名单 / 回退与 CJK 保留、引擎级直传含换行 `clientLabel` 被净化且 prompt 带免责声明；`test/gateway-store.test.mjs`（+3）：`stateCache` 读写上界 / 命中复用 / `forgetState`、默认 256 上界、`createTask` 按 `pruneIntervalMs` 周期清理（超 1 小时清、10 分钟不清、`env SWARM_RETENTION_DAYS=0` 关闭）；插件层 `gateway/plugin/test/io-sse-sink.test.mjs`（+1 及既有断言补充）：`activate()` 后 `chunks.length===0`、`jsonError` 流 activate 后 `text()` 仍返回正文且按 UTF-8 字节计数；插件层 `gateway/plugin/test/mode-contract.test.mjs`（+1）：三方言非提示词 setup 失败固定 400 且不回显宿主路径 / 数据库名 / 原始错误。详见 `gateway/plugin/README.md`「测试（0.35.0）」。

### 0.34.0 面板前端优化：重复行精确定位与可见提示、原型键安全、冲突优先与重载加载帧、id 变更备注、清空与焦点收口（2026-12-24）

- **重复行定位与可见提示**：`panel.js` 定位重复派生 id 行时 `rank` 只统计 `r0 < selIdx` 且派生 id 相同且 `sameValue(combos[r0], row)` 的同内容行，前面存在同 id 不同内容的行不再让编辑写到错误的行；新鲜快照里没有同内容孪生行时 `matches` 为空，直接拒写（冲突提示）。新增 `slotVerdict`（复用 `pairFor` + `dupVerdict`）、`shadowAt`、`dupOrdinal`、`slotClash` 与 `rowServed`：被更早行遮住的重复行状态格显示「需修复」，`paintStatus` 说明调用 id 由第 N 个组合占位（那一行在线提供 / 已停用未提供）或保存会挤掉第 N 个组合；`stateWord(mode, s)` 接入撞号判定（停用优先）；`paintCombos` 给重复 chip 标「· 重复」，`aria-label` / `title` 点名更早的重复行（选中草稿与待新建 chip 撞号同样标记），标记与草稿撞号纳入签名。
- **id 变更与清空备注**：`noteAfter` 在派生 id 变更时走独立分支——新在线旧下线报「调用 id 已变更」并点名新旧 id、仅新在线报「刚注册」、仅旧下线（改模型并停用）报「已移除」并说明新组合不会注册、都不在线不报；`mergeNote(old, next, idChanged)` 在 id 变更时丢弃旧备注；其余情形改用 `rowServed(pairs/next, locatedRow/written)` 按前后是否被服务分支，保留清空重复行与停用让位后刚注册的文案。`commit('st', '清空')` 在 `!saved.lead` 之后、进入待确认前检查 `admittedOthers() === 0`，最后一个组合直接以状态行拒绝、不再进入确认态；`paintArm` 删除 `last` 死代码，按 `servedBefore` / `stillServed` 区分四种文案（仍由另一行提供 / 移除后由另一行提供（将重新注册）/ 调用 id 注销 / 调用 id 保持未注册），`servedBefore` 进入 `setBox` 签名。
- **坏行修复与文案**：`invalidCol` 增加 `bad-workflow`（仅在重选状态 `stTouched` 后放行），准入备注新增 `bad-workflow` 分支（含「按 swarm 规范保存」），`workflowNote` 改为界面语言，`paintHead` 补对应 title；`commit('lead')` 不再清 `storedBad.worker`，改协调者不能修复空工人，必须选具体工人再选回「〃 跟随」或点备注里的「确认跟随」按钮（`paintNote` 在 `act === 'confirm-follow'` 时渲染按钮并把 `act` 纳入签名，点击走 `commit(worker, '')`）；`copyId` 的 `draftBad` 增加 `dirtyCol` 条件，保住存量坏行「引擎不会接纳」的复制提示；备注文案统一为「状态（enabled）」「工人（worker）」「工作流（workflow）」「工作流选项（workflowOptions）」并写清两步操作。
- **原型键安全与保存收尾**：`BY`、`catOpt`、`byProv` 全部改为 `Object.create(null)`（含 `loadCatalog` 重置），`toString` / `constructor` 这类裸路由组名或目录 provider 名不再撞 `Object.prototype`；`apply` 写成功后的收尾整体纳入 `try/catch`，抛错时先清 `phase` 与残留冲突、状态行提示「已保存，但界面刷新失败，请重新加载。」并尽力 `paint()`，不停在「应用中…」；`!written` 分支把 `loadSel` 移到 `noteAfter` 之前。
- **冲突优先与重载加载帧**：`paintBanner` 把 `!lock && conflict` 分支移到 `NO_CAT` 之前，拒写提示优先于无模型清单提示；`paint()` 在锁定态把备注置空并隐藏备注行，调用 id 格固定显示占位 `swarm/…`、`idCls=[]`、不显示「已复制」，重载加载帧不泄露旧草稿。
- **焦点收口**：新增 `focusLost(n)`（`body`、禁用、隐藏、祖先隐藏或已脱离面板即视为失焦），`paint` 的 `data-fk` 恢复（目标不在时回退 `hd-swarm`）、`apply`、`undo`、`confirmClear`、`cancelClear` 统一使用；`addCombo` 在 `paint` 后聚焦待新建 chip（`paintCombos` 补 `data-fk="combo-pending"`）。
- **测试**：插件层新增 20 条用例——`panel-write.test.mjs` 12 条（同 id 不同内容行在前时编辑中间 / 最后重复行都写到所选行；两行重复行都在别处被改时 `matches` 为空拒写；只改中间重复行时并发改动保留且写到最后一行；`toString` / `constructor` 裸路由组名保存成功且收尾完成；目录 provider 名为 `toString` / `constructor` 可建 optgroup；`setTimeout` 抛错时清掉残留冲突且不停在「应用中…」；被丢弃重复行显示「需修复」与占位提示、改唯一模型后草稿在线并报「刚注册」；停用行仍遮住启用重复行并点名停用行；清空无人提供的停用行报「调用 id 保持未注册」；无关编辑不能归一存量 `workflow:42`、改协调者不修复空 `worker`、「确认跟随」可修复空工人；undo / 确认清空 / 取消清空后焦点回到列头），并更新既有用例（最后一个组合清空改为在列表步骤即拒绝且不进入确认态、空工人用例改为「确认跟随」修复、位移拒写与清空让位用例补「需修复」状态格断言）；`panel-modes.test.mjs` 5 条（改模型并停用报旧 id 已移除；停用态改模型清掉旧「已停用」must；改重复首行模型只报新 id「刚注册」；后续 id 变更替换旧「刚注册」must；冲突优先于无模型清单提示、重载加载帧隐藏旧草稿且恢复后回到无清单提示），既有改模型备注用例改为换派生 id 的 must 点名新旧 id、同 id 编辑仍是 should）、`panel-combos.test.mjs` 2 条（重复 chip 标「· 重复」且 title 点名更早行、标记随草稿更新；新建组合聚焦待新建 chip、草稿改标签重建 strip 后焦点回到新 chip）、`panel-parity.test.mjs` 1 条（`keptRows` / `servedIds` 与 `sanitizePairs` + `strictSwarmFilter` + `servedPairs` 的 16 组对拍矩阵：启用 / 停用重复、坏行、非字符串 `workflow`、非对象 / 自环 `workflowOptions`、非布尔 `enabled`、null / 字符串 / 数组行、空白重复）；`panel-theme.test.mjs` 既有复制用例补状态格「需修复」与占位提示断言；视觉新增 `s-last`（last-clear drive，`LAST-REFUSED`），`s-arm` / `s-cleared` 改两组合夹具，`confirm-clear` drive 改校验 `CLEAR-STAGED`。详见 `gateway/plugin/README.md`「测试（0.34.0）」。

### 0.33.0 面板前端优化：存量坏行可见与显式修复、重复 id 位移拒写、空目录与复制提示、焦点环降级（2026-12-24）

- **存量坏行不再被静默改写**：`slotFromPair` / `badOfPair` 保留非布尔 `enabled` 原值（`undefined` / `null` 归一为在线），把非字符串 `workflow` 与非普通对象（数组等）`workflowOptions` 记为坏值，状态格新增「需修复」；`pairFor` 只在 `enabled === false` 时写 `false`，`registered` 与状态格共用同一谓词。显式修复路径：空 `worker` 行显示坏格并禁用「跟随」选项，选具体工人、重选「跟随」或改协调者清掉坏值；触碰验证者或并发工人清 `workflowOptions` 坏值；状态选「在线」/「停用」清 `enabled` 坏值，并把 `workflow` 坏行标脏，备注提示「点应用会按 swarm 规范保存」；`apply` 成功后按写出的行重建草稿清掉 `storedBad`，写前再用 `admits(written)` 兜底拒写。准入备注新增 `bad-options` / `bad-worker` / `bad-enabled` / `dup-displace` 与通用兜底 must。
- **默认 `workflow` 省略不写**：`pairFor` 新增 `DEFAULT_WORKFLOW='swarm'`，只在 `mode !== 'swarm'` 时写 `workflow`；写出的行经 `validatePair` 与 `sanitizePairs` + `strictSwarmFilter` 仍恰好一条可服务组合，重开面板能读回该组合；`pairFor` 注释补 `workerMaxTokens` / `verifierMaxTokens`。
- **应用时清掉待确认清空**：`apply` 在守卫之后、克隆草稿前清 `draft.clearArm`，克隆后再置 `after.clearArm=false`；先点「清空」再改并发工人并应用只写一次，落盘两条（改后的行与原样第二条），确认按钮消失、arm 行隐藏、状态格在线。
- **空模型清单与重载刷新**：`loadCatalog` 成功分支重置 `catGroups` / `catOpt` / `listKind` / `marked`；清单为空时置 `NO_CAT=true`、`NO_CAT_REASON='empty'` 并停止重试阶梯；`usesTyper` 改按 `NO_CAT || CAT.length === 0` 退化为手填；banner 区分「清单为空」与「还没生成」并保留重试；`retryCatalog` 只在拿到非空清单时清 `NO_CAT`，失败记 `missing`。冲突重载后能拿到新目录并重建模型下拉选项。
- **重复 id 与位移判定**：新增 `keptRows` / `servedIds`（停用行也占 id、首条生效）与 `dupVerdict`（按行引用比较前后保留行）；`invalidCol` 与 `apply` 共用该规则，区分 `dup-id` 与 `dup-displace`，分别给备注 / title / banner（banner 均含「重新加载（会放弃草稿）」）；清空重复行时按 `servedIds(next)` 区分「先保存这一条由另一行接管」与「重复行仍由另一行提供」，停用分支保持原文案，并处理停用先保存行被清后后段启用行刚注册。
- **状态格提示与复制标题**：`paintStatus` 把原因前置，区分待确认清空 / 存量坏行（「这一行引擎不接纳」）/ 未保存新组合，早退分支签名含提示并渲染 `.pv`，`aria-label` 带原因；状态选项 `kindKey` 纳入 `off` 标志，保存后重建选项；清空被拒提示按 `savedRow` 区分。调用 id 标题覆盖加载中 / 读取失败 / 未选协调者 / 派生不出四种禁用原因，`copyTitle` 进入 `setBox` 签名；上线判定改用 `keptRows` / `servedIds` 与 `invalidCol` 优先级（`liveReason`），复制提示区分「引擎不会接纳 / 未保存 / 草稿还不能用 / 已停用」，停用行保留原文案；`copyId` 保留空 lead 守卫在前，再拦派生不出 id。
- **空调用 id**：`invalidCol` 区分 `empty-id` 与 `long-id`；无目录手填非 ASCII 短名（如「模型/中文」）时备注与 title 提示「派生不出调用 id」并建议换模型，不再误报超过 64 字符；`canCopy` 要求 `comboOf` 非空，面板与 `pairs.mjs` 两侧对非 ASCII 短名均派生空 id。
- **焦点环规则拆分**：`panel.html` 把 `:has(>.roam:focus-visible)` 与 `.focused` 拆成四条独立规则；`setBox` 保留 `.focused`，`paint` 在 armed 块之后按 `document.activeElement === roam` 补类，`change` 重绘后焦点环仍在，指针 arming 不带 `.focused`。
- **测试**：插件层新增 27 条用例——`panel-write.test.mjs` 14 条（非布尔 `enabled` / 非字符串 `workflow` / 畸形 `workflowOptions` / 空 `worker` / 自环显示「需修复」并阻塞无关编辑；`workflow` 为 null 或空串、`workflowOptions` 为 null 仍是合法默认；默认 `workflow` 省略写出的组合通过 `validatePair` 与 `strictSwarmFilter`；应用清掉清空确认态；重复 id 编辑、`[A4,A3,B2]` 与 `[坏行,A]` 位移拒写、清空重复行接管、停用重复行接管与新鲜快照位移拒写）、`panel-theme.test.mjs` 7 条（复制提示覆盖引擎不会接纳 / 未保存 / 草稿还不能用 / 另一行已停用 / 非 ASCII 派生不出 id，另一行提供同一 id 时重复行或坏行静默复制）、`panel-modes.test.mjs` 5 条（新建组合保存后清空可用并出确认按钮；存量坏行提示「这一行引擎不接纳」且清空禁用；空清单手填→应用→重试恢复下拉且无重试阶梯；冲突重载拿到新模型 option；非 ASCII 短名报「派生不出调用 id」而非超过 64 字符），并加强既有未保存清空与焦点用例（状态格提示、`change` 重绘后 `.focused` 仍在、指针 arming 不带 `.focused`），以及 `panel-theme` 既有焦点环用例改为断言 `:has(>.roam:focus-visible)` 与 `.focused` 为独立规则、任何 `:has(` 选择器列表不含 `.focused`；`panel-parity.test.mjs` 1 条（非 ASCII 短名两侧均派生空 id）；`panel.test.mjs` 补加载 / 错误态复制按钮 title 断言，`panel-combos` / `panel.test` / `panel-write` 既有期望随默认 `workflow` 省略更新，视觉 `P4` 允许状态词「需修复」。详见 `gateway/plugin/README.md`「测试（0.33.0）」。

### 0.32.0 后端优化：并行写路径互斥、lead 错误映射、工人失败可见化、事件溯源与暂停续跑（2026-12-24）

- **并行写路径互斥收口**：新增共享 helper `findAllowedPathsOverlap`（`gateway/path-gate.mjs`）替换重复双层循环；`spawnWorkers` 的返工分支在 `reworkRounds` 检查后对 implement 工人比对其它未终止 implement 工人与同批返工计划，重叠则整批原子拒绝、不消耗返工轮次；`activateQueuedWorkers` 在依赖检查后、`prepareWorker` 前对 `running/waiting_tool` 的 implement 工人做 `path_overlap` 闸，命中置 `blocked`（`reason='path_overlap'`、`loop=null`）、记 `swarm_worker_blocked` 回执并写 coordinator 看板提示（含冲突工人名与 `a ↔ b`）；`advanceVerifier` 的 fix 重排保持 `queued`，由下一波 `activateQueuedWorkers` 统一收口。
- **lead 终态错误映射**：`gateway/llm.mjs` 新增 `errorTypeForStatus(status)`（400/401/403/404/429/529 映射，499/503 维持 `api_error`）；`gateway/swarm.mjs` 统一 `Swarm coordinator 调用失败：` 前缀，单路由写「lead 模型 <route> 调用失败（HTTP <status>）：<摘要>」、多路由写「全部 lead 路由已试尽（…）」，失败正文从 JSON `error.message`/`error`/`message` 或压平空白截 ≤300 字符，剥掉重复的 route 前缀；lead 404 或正文命中 `model not found/served`、`not_found_error`、`未服务` 时改写为 400 + `invalid_request_error` + `x-should-retry:false`，避免外层 Magpie 把整个 swarm 账号 bench 掉；`gateway/plugin/index.mjs` 的 `jsonError`/`dialectError` 支持 `type` 并默认按状态码映射。
- **工人失败统一可见**：新增 `failWorker`（先写 worker 字段，再 best-effort 写日志、`swarm_worker_failed` 回执与 `kind:'worker_failed'` 的 coordinator 看板帖，永不抛出），覆盖 step limit、上游错误、步骤异常、path gate、report_invalid、tool_result_missing、worker_loop_missing；`swarm_wait` 与 `swarm_read_state` 共用 `workerSummary`，新增 `error`（截 ≤300 字符）与 `reasonText`（步数上限/上游返回错误/单波内部续步超限/步骤异常/未提交报告即结束/越界写操作/提交报告非法/缺少 tool_result/依赖失败/调度卡住，未知回退原码），机器码 `reason` 不变；`READ_STATE_TOOL_DEF` 描述同步。
- **事件溯源与冻结需求持久化**：新增 best-effort `appendTaskEvent`/`taskState`/`recordWorkOrderBestEffort`；spawn 写 `work-order/prepared`（新 `wo_` id、revision、本批 allowedPaths 并集、workers、全量 requirements）并 `recordWorkOrder`，含返工时追加一次 `work-order/reworked`；worker 报告写 `report/submitted`；验收写 `verification/completed`（report 顶层 `checks` 从全部 implement 工人最新 verification 重建并保留 `workers`），任一 verdict 为 fix 时追加 `work-order/reworked`；`swarm_finish` 无工单只写 `task/completed`，有工单缺报告先补收尾报告，再写 `review/completed(accept)` 与 `task/completed`；面板回执的 checks/review/reworkRounds 不再恒空（telemetry:false 亦然）。
- **步数上限暂停可续**：Coordinator 触顶暂停时置 `pausedByStepLimit` 并在提示追加「如需另起新任务请新开会话」；同会话下一条非空用户消息会保留 workers/verifier/requirements/board/转录并重置 `coordinatorSteps`，把新文本 copy-on-write 合并进末尾 user 消息，若任务 phase 为 `PAUSED` 则写 `task/resumed` 后继续原任务；finished/aborted/orphan/空文本/新 session 仍走重置；续跑依赖内存 session（空闲超 `sessionTtlMs` 默认 30 分钟被回收或网关重启后另起新任务）。
- **工具面与路径门补盲**：`write_to_file`、`run_terminal_cmd`（含 `mcp__<server>__` 包装）归入写/shell 工具，`my_write_to_file`/`write_to_file_v2` 等不误判；`gateway/path-gate.mjs` 新增 `isPathLikeKey`/`schemaPathKeys`/`uncoveredPathKeys`，按每个工具 `input_schema.properties` 派生额外路径键（`extractWritePaths` 支持第三参 `extraKeys`），`worker.toolPathKeys` 按工具隔离接入告警与越界循环；混合「已知路径键 + 未覆盖路径形键」也会记 `unguarded_write_warning`；README 修正路径门说明（连续越界熔断该 worker、implement 的 `allowedPaths` 必填非空、任务不因路径门暂停）。
- **按角色输出预算**：`gateway/plugin/pairs.mjs` 新增 `resolveModelOutputLimit`/`resolveRoleOutputBudgets`，`WORKFLOW_OPTION_SPECS.swarm` 增加 `workerMaxTokens`/`verifierMaxTokens`（钳 256–65536），`engineCacheKey` 支持可选 `budgets`；`gateway/plugin/index.mjs` 的 `ensureEngine`/`retireReplacedEngines` 共用目录快照预算；`gateway/swarm.mjs` 按角色取 `min(workflowOptions 旋钮, 目录窗口)`、`config.maxTokens` 作硬上限，`workerModel` 覆盖按覆盖模型窗口解析；README/README.en/plugin README 同步 workflowOptions 表与 `max_tokens` 单步语义（客户端 `max_tokens` 只限每个 lead 步骤，一个回合最多 `maxCoordinatorSteps` 步）。
- **usage 合计**：`session.activeEmit` 让 worker/verifier 的 `onCall` 把 token 用量累加进当前 HTTP 响应的 `usage`（含续跑新 emit），store 记录不变；响应 `usage` 现在是本次请求内 lead+worker+verifier 的合计，文档写明不是上下文占用。
- **测试**：root 343 / plugin 216 / visual / diff-check 全绿；脱敏 75 文件 12 条基线零新增。

### 0.31.0 后端优化：工具面别名、路径门与上下文预算、SSE 泵共用与输入上限（2026-12-24）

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
  `FUSION_GATEWAY_WORKER_TOOLS` → `SWARM_GATEWAY_WORKER_TOOLS`（这两个 worker 路由 env 已随 0.43.0 死面删除，见上方 0.43.0 条目）。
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
