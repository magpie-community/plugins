# Weave（magpie-weave）

**Weave（织流）** 是把 **Fusion / Swarm / Advisor 三种多模型工作流**装进 Magpie 的
供应商插件：只有 `weave/fusion`、`weave/swarm`、`weave/advisor` 三个固定调用 id，
每个模式一组 Lead+Worker 组合，模式即身份。请求进入 Magpie 后插件在本进程内完成编排——规划、委派、
看板、独立验收、顾问审阅——借用客户端原生工具执行读写与 shell，最后自己产出
Anthropic Messages 响应（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

**第一次用？先看下面的「新手入门」一节。**

- 版本：`0.25.0`（对外名称 **Weave**；仓库/包名 `magpie-weave`、provider id
  `weave`、模型前缀 `weave/*`；0.23.0 起配置只保存在 Magpie 的 Weave 插件选项里，
  旧 `~/.magpie-fusion/pairs.json` 与旧选项键不再读取——断代声明见下。）
- 运行时：Node.js ≥ 22.5（使用内置 `node:sqlite`，零第三方依赖）
- 许可证：Apache-2.0

## 新手入门（先读这个）

**Weave 是什么？** 它是 Magpie 的一个「供应商插件」。装上并配置好之后，你的客户端模型列表里会多出三个可以像普通模型一样选择的名字：

- `weave/fusion`
- `weave/swarm`
- `weave/advisor`

它们不是三个新模型，而是三种**多模型协作方式**（工作流）。选哪一个，就是用哪一种方式让模型回答你。每个模式背后用哪两个模型、怎么分工，是在 Magpie 的 Weave 面板里由你配置的。

### 三种模式有什么区别？

| | `weave/fusion` | `weave/swarm` | `weave/advisor` |
| --- | --- | --- | --- |
| 一句话 | 强模型动脑，便宜模型动手 | 拆成多块并行做，独立验收 | 模型自己干，无工具顾问把关 |
| 面板里的两个模型槽 | Lead（规划/验收，只读）+ Worker（动手执行） | Coordinator（协调者，只读）+ Worker 默认模型（多个命名工人） | Main（干活的主模型）+ Advisor（无工具的顾问） |
| 谁动手改文件/跑命令 | Worker | 各个命名 Worker（并行，各自独立上下文） | Main 自己 |
| 谁检查验收 | Lead 验收；可选独立 Verifier 跑验收命令 | Coordinator 裁决；每个工人完成后自动由独立 Verifier 验收 | Advisor 只看对话给建议，不动手 |
| 适合什么场景 | 一件编码任务：修 bug、加功能、重构、写测试——想让强模型把关、便宜模型出力 | 能拆成多块互不重叠的子任务（多文件/多模块），想并行推进并独立验收 | 自己动手干活，同时想要一个「第二意见」：方案、写作、长任务 |
| 什么情况别用 | 纯问答、改一两行的小事（直接用普通模型更快更省） | 短任务、强耦合的任务（拆片与协调的开销回不了本） | 不需要第二意见的简单任务 |
| 会多调用哪些模型 | Lead + Worker（+ Verifier） | Coordinator + 每个 Worker + Verifier | Main（+ Advisor 每次审阅） |

### 每个模式到底在做什么（白话版）

**Fusion —— 强 Lead 指挥，Worker 动手。** 一次对话里有两个模型接力：**Lead**（面板的 Lead 槽）只读、不直接改文件，负责理解需求、拆任务、把工单派给 Worker、最后验收；**Worker**（面板的 Worker 槽）真正调用你客户端的原生工具（读文件、写文件、跑命令），做完提交报告。如果工单里带了验收命令，插件还会自动叫一个独立的 **Verifier** 模型把这些命令跑一遍，把 `verified` / `failed` / `unverified` 的结果交给 Lead 裁决。**这是最常见的模式，拿不准就先试它。**

**Swarm —— 协调者拆活，多工人并行 + 独立验收。** **Coordinator**（面板的 Lead 槽）只读，负责把任务拆成多个命名工人、通过共享看板协调、最后验收裁决；每个 **Worker** 各有自己的上下文和可写路径（`allowedPaths`），最多 `maxWorkers` 个同时干；每个工人完成后都有一个独立 **Verifier** 去检查（通过 / 返工 / 转人工，必要时自动返工）。适合「几块活互不相干、可以同时做」的任务。

**Advisor —— 主模型干活，无工具顾问把关。** **Main**（面板的 Lead 槽）拥有客户端全部工具（读写、shell 都行），自己干活、自己交付；**Advisor**（面板的 Worker 槽）没有任何工具，只能读当前对话快照、返回文字建议——默认「没意见就不吭声」，超时或不可用也不会让这一轮失败（fail-open）。两种用法：`on_demand`（默认，Main 在需要时主动咨询）和 `proactive`（每 N 步自动审一次 + 最终交付前再审一次）。

### 该选哪个？（30 秒决策）

1. 只是问个问题 / 改一两行 → **别用 Weave**，直接选你平时用的普通模型。
2. 有一件编码任务，想让强模型把关但不亲自写 → `weave/fusion`。
3. 任务能拆成几块相对独立的活，想并行 + 独立验收 → `weave/swarm`。
4. 想用当前模型自己动手，同时有人随时提意见 → `weave/advisor`（要自动定期审就开 `proactive`）。
5. 拿不准 → 先用 `weave/fusion`。

### 怎么调用（5 步）

> 前提：本机开着 Magpie（网关默认 `http://127.0.0.1:3425`），你的客户端接的是 Magpie。

1. **安装（只需一次）**：`magpie plugin add github:lwj19959632901-alt/magpie-weave`
2. **登录一次**：`magpie plugin login weave`；或在 Magpie UI 里点 Weave → 使用「本机 Weave（无需密钥）」。
3. **重启 Magpie 一次**（仅首次安装需要）。
4. **配置模式**：打开 Magpie 里的 Weave 面板（供应商编辑页）。三列 Fusion / Swarm / Advisor 各管各的：在要用的那一列选好 Lead 与 Worker 模型（两者可以选同一个，显示 〃 表示跟随），然后点该列列头的「应用」。**只有已配置且已启用的模式才会注册到模型列表。**
   - 注意：在 `advisor` 列里，**Lead 槽是干活的主模型（Main），Worker 槽是无工具的顾问（Advisor）**。
5. **开始调用**：在客户端（接 Magpie）的模型选择器里选 `weave/fusion` / `weave/swarm` / `weave/advisor`，然后像平时一样发消息；或者直接调 Magpie 的接口，`model` 字段填这三个 id 之一：
   - Anthropic Messages：`POST http://127.0.0.1:3425/v1/messages`
   - OpenAI Chat 兼容：`POST http://127.0.0.1:3425/v1/chat/completions`
   - OpenAI Responses：`POST http://127.0.0.1:3425/v1/responses`

   验证是否注册成功：`curl http://127.0.0.1:3425/v1/models | grep weave`。

> 改配置不用重启：面板点「应用」后插件会自动重载并刷新模型列表；正在进行的请求按旧配置跑完，下一条请求用新配置。

### 常见问题（小白版）

**Q：这三个是三个新模型吗？**
A：不是。它们是三个「工作流」的固定调用 id。真正调用哪个 AI 模型，是你在 Weave 面板里给每个模式配的 Lead / Worker。

**Q：为什么模型列表里看不到 `weave/fusion`？**
A：只有「已配置且已启用」的模式才会被注册。去 Magpie 里打开 Weave 面板，给该列选好 Lead 与 Worker，点列头「应用」。

**Q：选了 `weave/fusion` 报 400（`weave_mode_not_configured`）？**
A：这个模式还没配置，或已被停用。回面板配置并启用后再试。Weave 只有三个合法调用 id，旧的自定义 id 不再认。

**Q：Lead 和 Worker 可以选同一个模型吗？**
A：可以。Worker 与 Lead 相同时是「跟随」，面板里显示 〃。

**Q：能同时开三个模式吗？**
A：能，三个模式互相独立。面板状态列选「停用」会保留配置但注销对应的调用 id；「清空」（两步确认）才删除该模式配置。

**Q：会比直接选模型更慢更贵吗？**
A：会——Weave 一次对话会调用多个模型（见上表「会多调用哪些模型」）。省钱配法：Lead / Coordinator / Advisor 这些「动脑」的槽配强模型，Worker 槽配更快更便宜的模型；短任务别开 Swarm。

**Q：Weave 会把我的数据发到别处吗？**
A：插件本身不联网、没有遥测；所有模型调用都走本机 Magpie 网关，发给你在面板里自己选的模型。本地状态（任务、事件、看板）存在本机 SQLite（`~/.magpie-fusion/`）。

**Q：支持哪些客户端和协议？**
A：只要客户端能连 Magpie 就能用。原生支持 Anthropic Messages（默认）、OpenAI Chat Completions 兼容、OpenAI Responses（`/v1/responses`）。读写文件、跑命令这些工具是借用你客户端的原生工具执行的，Weave 插件自己不执行命令。

**Q：支持图片吗？**
A：支持。公开的 http(s) 图片 URL 与 base64 `data:` 图片会转给 Lead；本机/私网/保留地址只会变成占位文字、不转发。模型是否收图还取决于 Magpie 里该模型声明的输入模态。

**Q：配置保存在哪？**
A：只保存在 Magpie 的 Weave 插件选项 `options.pairs` 里（0.23.0 起）。旧版的 `~/.magpie-fusion/pairs.json` 与旧选项键都不再读取——升级后请在面板里重选一次。

**Q：面板里那些词什么意思？** → 看下面的「术语小词典」。

### 术语小词典

| 词 | 意思 |
| --- | --- |
| Lead | 面板的「Lead」槽：规划/验收者（Fusion 的 Lead、Swarm 的 Coordinator、Advisor 的 Main 都填这里） |
| Worker | 面板的「Worker」槽：执行者（Fusion 的 Worker、Swarm 的默认工人、Advisor 的 Advisor 模型都填这里） |
| Coordinator | Swarm 模式里的 Lead：拆任务、看板协调、验收裁决 |
| Main | Advisor 模式里干活的主模型（Lead 槽） |
| Advisor | Advisor 模式里无工具的顾问（Worker 槽） |
| Verifier | 独立验收模型：只有 shell 工具，照冻结的验收命令逐条跑（Fusion / Swarm 可选 `verifierModel`，缺省跟随 Worker） |
| 工单 | Lead 给 Worker 的正式任务说明（目标、允许写的路径、验收命令等） |
| allowedPaths | 允许 Worker 写入/修改的路径；越界的写操作会被运行时整步拒绝，连续违规会熔断 |
| 冻结 checks | 委派时就固定下来的验收命令，Worker 改不了，验收器照此执行 |
| 验收结果 | Verifier 与 Lead 给出的 `verified` / `failed` / `unverified` |
| 路由组 | Magpie 的模型分组引用（`group/<id>`、`auto/<model>` 或组名），可以直接填进 Lead/Worker 槽；但别选包含 weave 自身的组 |

## 三种工作流（技术细节）

| workflow | `lead` 槽 | `worker` 槽 | 额外模型 | 额外选项（`workflowOptions`） |
| --- | --- | --- | --- | --- |
| `fusion`（默认） | **Lead**：强模型，只读规划/委派/验收，不写代码 | **Worker**：持久上下文，执行改动并提交报告 | `verifierModel` 可选（默认沿用 Worker 路由，shell-only 工具面；验收器建议配强模型） | `maxVerifierSteps`（默认 12，钳 1–64）、`verifierModel` |
| `swarm` | **Coordinator**：只读规划、拆片、看板沟通、验收裁决 | **Worker 默认模型**：命名工人，各自独立上下文与 `allowedPaths` | `verifierModel` 可选（默认沿用 Worker 路由） | `maxWorkers` 3、`verifierMode` `auto\|off`、`maxWorkerSteps` 60、`maxReverify` 2、`maxReworkRounds` 3、`maxCoordinatorSteps` 64 |
| `advisor` | **Main**：持有客户端全部工具（含写与 shell），负责实际工作与交付 | **Advisor**：**无工具**，只读对话快照并返回文字建议 | — | `mode` `on_demand\|proactive`、`reviewEverySteps` 10 等（见下） |

- **Fusion**：保留 5 工具 Lead 面（Lead 写工具在代码层排除）。0.15 增强：
  - **真实验收（自动 verifier 车道）**：`implement` 工单的冻结 `checks` 非空且
    Worker 提交 `completed` 报告时，自动启动 fresh-context verifier（独立循环，
    仅客户端 shell 工具面，写工具从构造上排除）逐条执行冻结命令，通过
    `fusion_submit_verification` 提交结构化结果，写 `verification/completed` 事件。
    Lead 的 accept 读取 `verified` / `failed` / `unverified`：`failed` 必须带实质
    override 理由且记录仍为 `failed`；无 shell 工具记 `unverified + no_shell_tool`。
    插件自身不执行任何命令。
  - **委派环熔断**：规范化委派 digest 在同任务内第 3 次告警、第 5 次拒绝且零副作用
    （不建工单、不调 LLM），仅新的用户轮次重置计数。
  - 其余既有语义不变：Worker 工具面可被 `workerTools` 收窄、rework 走同一
    Worker、`allowedPaths` 只增不减、requirements 必须逐字引用用户原话并逐条裁决。
  - **路径闸（0.23.3）**：`implement` 工单的 `allowedPaths` 非空时由运行时强制：
    越界写操作整步拒绝（错误结果喂回 Worker 重试），连续 3 次熔断委派并记
    `task/paused(path_gate_violation)`；留空不设闸。`explore`/`text` 工单的
    Worker 工具面从构造上去掉写工具。参数级检查（非 OS 沙箱），与 Swarm 的
    implement 路径门同语义。shell 命令与 diff 型补丁（apply_patch/patch 等）
    无法从参数静态提取路径：不拦，但留 `out_of_scope_shell_warning` /
    `unguarded_write_warning` 警告回执与日志，客户端原生权限仍是最终约束。
  - **委派探索轨迹（0.24.0）**：Worker 简报在用户原文与冻结工单之外，自动附带 Lead 委派前只读探索的轨迹（叙述 + 客户端只读工具调用与结果，12000 字节预算保留最近部分）；rework 重建 Worker 时同样重发；无探索则不加段。
- **Swarm**：把 Antigravity `/swarm` 的协调者/命名工人/共享看板/独立验收语义搬进
  provider 插件，用客户端工具面替代其 worktree/子进程能力：
  - Coordinator 工具面 = 只读客户端工具 + `swarm_spawn` / `swarm_wait` /
    `swarm_post` / `swarm_read` / `swarm_verify` / `swarm_finish` +
    `fusion_read_state`；Worker 工具面 = 客户端工具（`explore`/`text` 去掉写工具）
    + `fusion_submit_result` + `swarm_post` / `swarm_read` / `fusion_read_state`；
    verifier 仅 shell 工具 + 批量提交工具。
  - `swarm_spawn` 校验命名（小写字母/数字/连字符，禁 `verifier|coordinator|all|monitor`）、
    `implement` 的 `allowedPaths` 与其它未终止 implement worker 不重叠、`dependsOn`
    DAG 无环、worker 可选 `workerModel` 过自环哨兵；checks 在 spawn 时冻结。
  - 波次调度按 `maxWorkers` 并行推进（`Promise.allSettled`，单 worker 失败隔离），
    工具调用经由多 owner bridge 注入客户端；implement 写操作的路径门按
    `allowedPaths` 机械拒绝越界步骤；shell 与无法静态提取路径的 diff 型写工具
    同样只记警告回执（`out_of_scope_shell_warning` / `unguarded_write_warning`）
    与日志，不拦截，客户端原生权限仍是约束。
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
- **Advisor**：吸收 MiniMax Code 顾问模式（按需 `advisor()` 工具 + 主动
  `proactive` 每 N 步审阅）：
  - **Main** 拥有客户端全部原生工具（含写与 shell，不做写工具过滤），只排除
    gateway 内部工具名。`on_demand`（默认）额外得到一个无参数内部工具
    `fusion_consult_advisor`，在动手前/卡住/换方向/认为完成时调用；插件拦截该
    调用，把当前对话快照发给无工具 Advisor，再把建议作为内部 tool_result 喂回
    Main（不暴露给客户端）。
  - **`proactive`**：Main 工具面不出现咨询工具；运行时每 `reviewEverySteps` 步
    （同一轮并行工具调用算 1 步）自动做中途审阅，并在最终纯文本答复交付前做一次
    最终审阅；发现实质问题时以 `<advisor-review>` 注入主对话继续推进，最多
    `maxDeliveryReviews` 轮。该模式关闭 token 级流式（缓冲调用，防止未审阅的最终
    答复提前泄露给客户端）。
  - Advisor 请求不带任何 tools、不流式，只收到
    `<transcript>...</transcript>` 快照 + `</transcript>` 之后的阶段说明；默认
    沉默 `NO_CONCERNS`；超时/不可用 fail-open（记录 `advisor_unavailable`，绝不让
    用户回合失败）；快照/建议有大小上限与省略标记；usage 单独记入 `advisor` 桶（本地统计默认关闭，见 0.20.1；显式开启 `telemetry:true` 时才落库）。

## 安装（Magpie 插件）

仓库根目录的 `package.json` 就是 Magpie 插件包（`main` 指向
`gateway/plugin/index.mjs`，`magpie` 清单名称为 `Weave`、声明 Weave 面板与选项）：

```bash
# 1. 装进 Magpie（GitHub 仓库；Bun 把它装进 ~/.config/magpie/plugins）
magpie plugin add github:lwj19959632901-alt/magpie-weave

# 2. 登录一次（keyless 方法也要一条账号条目，Magpie 才会运行 loader）
magpie plugin login weave
# 或在 Magpie UI 里点 Weave -> 使用「本机 Weave（无需密钥）」登录

# 3. 重启 Magpie 完成首次安装；之后改模式配置不需要重启
```

也可以在 Magpie 的 **插件 → 发现 → Unofficial, on GitHub** 里找到它直接安装
（仓库带 `magpie-plugin` topic）。安装后在 Weave 面板
配置并启用至少一个模式后，`curl http://127.0.0.1:3425/v1/models | grep weave` 应出现对应的
`"id":"weave/fusion"` 等固定调用 id（只有三个模式 id；只有已配置且已启用的模式才注册）。
详细配置、面板与限制见
[gateway/plugin/README.md](gateway/plugin/README.md)。

> **代码布局依赖（必读）**：`gateway/plugin` 目录**不自包含**。`index.mjs` /
> `engine.mjs` / `routes.mjs` 用相对路径复用 `gateway/*.mjs`（含 `coordinator.mjs`、
> `advisor.mjs`、`swarm.mjs`、`path-gate.mjs` 等）与 `src/paths.mjs|state.mjs`。
> 根 `package.json` 的 `files` 已把这些引擎文件列进包，所以从 GitHub / npm 安装后
> 相对 import 仍然有效；`magpie plugin add <本地路径>` 则原地运行。

## 配置（options）

配置只存在 Magpie 的 Weave 插件选项 `options.pairs`（组合表数组）里：面板经原生
`options.set` 保存，宿主自动重载插件并刷新模型列表——不需要重启，也不需要「重新
获取模型」。0.22 的 `~/.magpie-fusion/pairs.json`、`servicePort`、`leadModel`/
`workerModel` 旧选项键一律不再读取（无迁移、无备份；断代声明见 0.23.0 一节）。模型
引用接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（可带
`:<effort>` / `[1m]` 后缀），或 Magpie 路由组裸名/id（如 `opus-anywhere` /
`Opus anywhere`），并按模式复用为两个模型槽。

面板写出的规范形状（`id` 恒等于模式，固定顺序；示例为合成数据）：

```json
{
  "pairs": [
    { "id": "fusion", "lead": "dumate/kimi-k31", "worker": "workbuddy/hy4flash" },
    { "id": "swarm", "lead": "dumate/kimi-k31", "worker": "workbuddy/hy4flash",
      "workflow": "swarm",
      "workflowOptions": { "maxWorkers": 3, "verifierModel": "dumate/kimi-k31" } },
    { "id": "advisor", "lead": "workbuddy/hy4flash", "worker": "dumate/kimi-k31",
      "workflow": "advisor",
      "workflowOptions": { "mode": "proactive", "reviewEverySteps": 10 },
      "enabled": false }
  ]
}
```

| 字段 | 含义 |
| --- | --- |
| `id` | 恒等于模式名（`fusion`/`swarm`/`advisor`），用户不可编辑 |
| `lead` | Lead / Coordinator / Main 模型（必填非空） |
| `worker` | Worker / 默认命名工人 / Advisor 模型（必填非空；与 `lead` 相同即「跟随」，面板读回显示 〃） |
| `enabled` | 仅停用时写 `false`；缺省 = 启用 |
| `workflow` | 模式；缺省/空 = `fusion`，只有非 fusion 行写出 |
| `workflowOptions` | 按工作流取已知字段并钳制，未知字段忽略并记日志；见「三种工作流」表 |

- 引擎与面板共享同一条承认规则：只有 `id === workflow` 的行才服务与显示，其余
  （手改的 `auto`、id/workflow 不符、未知 id）被丢弃并记一行日志。
- 0.22 的组合级策略字段（timeouts/steps/cooldown/budget/tools/`clientLabel`/
  `contextLimit`/`outputLimit`/`leadFallbacks`）已改回内置常量，手改进来一律忽略。
- `workflowOptions` 里 fusion/swarm 的 `verifierModel` 若非空必须是可路由模型引用且
  不能指向 `weave` 自身。
- 工作流与归一化后的选项进入引擎缓存签名：改动下一条请求即按新配置重建引擎，在途
  请求继续用旧引擎直到响应结束。
- 模型显示名按工作流前缀计算：`Fusion · ...` / `Swarm · ...` / `Advisor · ...`；
  只有已配置且已启用的模式才注册模型。

**用法（Weave 面板，供应商编辑页）**：三列台账——点格子选模型（全页一个游动原生
`<select>`；模型目录未生成时格子变文本框，可直接手填 `provider/model` 或路由组名）、
列头「应用」逐列保存（保存会自动重载插件与模型列表，在途请求会跑完；「还原」放弃
草稿）、点调用 id 复制、状态列选「停用」保留配置但注销调用 id、「清空」两步确认
移除该模式（清空最后一个已配置模式会被拒绝并说明原因）。空配置表 = 未配置，面板
永不写出。

**配对建议**（角色槽就是成本路由旋钮：工人与顾问槽配更快更便宜的模型最省钱）：
Fusion = 强 Lead + 便宜得多的 Worker；Swarm = 擅长拆解与仲裁的 Coordinator +
能独立执行切片的工人（验证者建议配与工人不同的模型以保持对抗——缺省同 Worker
路由，同一个模型验收自己的产出容易放过自己的错，可指定更强模型）；Advisor =
快 Main 干活交付 + 强 Advisor 无工具审阅（两者价格/能力互换也可，取决于想让
谁动手、谁把关）。短任务与紧耦合编码不必硬开 Swarm：拆片、看板与仲裁的额外
开销在这种任务上回不了本，Fusion 或 Advisor 就够。

**自环拒绝**：`lead`/`worker`/`workflowOptions.verifierModel` 中 `weave/...` 或裸
`weave`（以及旧 `fusion/...` / 裸 `fusion`，含后缀）一律拒绝，构造时与每次出站
HTTP 前都会断言；出站调用按宿主 `MAGPIE_ADDR` 走本机 Magpie 网关（默认
`http://127.0.0.1:3425`），用 `node:http` 直连。

## 仓库布局

```
magpie-weave/
├── package.json            # Magpie 插件包清单（magpie 字段，名称 Weave）
├── src/
│   ├── paths.mjs          # 共享路径/类型化错误（~/.magpie-fusion）
│   └── state.mjs          # node:sqlite 状态层（schema/迁移/任务/事件）
├── gateway/
│   ├── coordinator.mjs    # Fusion 编排核心（Lead/Worker、验证车道、委派环熔断）
│   ├── advisor.mjs        # Advisor 工作流（Main + 无工具顾问，on_demand/proactive）
│   ├── swarm.mjs          # Swarm 工作流（Coordinator/命名工人/board/批次 verifier）
│   ├── shared.mjs         # 三协调器逐字同构的共享机器（cloneTool/session/遥测/回合队列）
│   ├── worker.mjs         # Worker 工具循环（支持自定义提交工具与内部工具处理器）
│   ├── path-gate.mjs      # allowedPaths 归一化/重叠检查/写路径提取
│   ├── session-bridge.mjs # 客户端 tool_use/tool_result 续请求协议（多 owner）
│   ├── llm.mjs            # anthropic-messages 上游调用（含 Lead SSE 解析）
│   ├── store.mjs          # 网关 SQLite 存储（事件溯源、board、usage 分角色）
│   ├── client-codec.mjs   # Anthropic/OpenAI 双方言编解码
│   ├── prompts.mjs        # 提示词装载（9 份提示词 + sha256 摘要）
│   ├── UPSTREAM.md        # 参考来源与归属记录
│   ├── prompts/*.md       # 提示词正本
│   └── plugin/            # Magpie 插件面（index/engine/routes/models/pairs/panel…）
├── scripts/               # 辅助脚本
└── test/                  # 引擎与工作流测试（gateway/plugin 还有自己的 test/）
```

## 测试

```bash
node --test test/*.test.mjs                         # 引擎/工作流层
cd gateway/plugin && node --test test/*.test.mjs    # 插件层
```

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

生产路径为 Magpie 插件（0.21.0 起 provider id 为 `weave`，面板名称 `Weave`；旧 `fusion` 仅作兼容自环拒绝）。历史交付
细节见各文件头注释与 `gateway/UPSTREAM.md`（归属记录与显式偏差）。
