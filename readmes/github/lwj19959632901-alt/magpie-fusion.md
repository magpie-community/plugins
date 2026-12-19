# Weave（magpie-fusion）

**Weave（织流）** 是把 **Fusion / Swarm / Advisor 三种多模型工作流**装进 Magpie 的
供应商插件：每条预设对（pair）暴露一个模型 id（内置 `fusion/auto`），对里用
`workflow` 选择工作流。请求进入 Magpie 后插件在本进程内完成编排——规划、委派、
看板、独立验收、顾问审阅——借用客户端原生工具执行读写与 shell，最后自己产出
Anthropic Messages 响应（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

- 版本：`0.15.0`（对外名称 **Weave**；仓库/包名 `magpie-fusion`、provider id
  `fusion`、模型前缀 `fusion/*`、数据目录 `~/.magpie-fusion` 与 SQLite 结构保持
  兼容，旧用户零迁移。）
- 运行时：Node.js ≥ 22.5（使用内置 `node:sqlite`，零第三方依赖）
- 许可证：Apache-2.0

## 三种工作流

| workflow | `lead` 槽 | `worker` 槽 | 额外模型 | 额外选项（`workflowOptions`） |
| --- | --- | --- | --- | --- |
| `fusion`（默认） | **Lead**：强模型，只读规划/委派/验收，不写代码 | **Worker**：持久上下文，执行改动并提交报告 | 验收器复用 Worker 路由（shell-only 工具面） | `maxVerifierSteps`（默认 12，钳 1–64） |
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
    `allowedPaths` 机械拒绝越界步骤。
  - 工人完成后自动启动独立批次 verifier（`verifierMode: auto`）：每个 worker 的
    冻结 checks 返回 `pass` / `fix` / `needs_human`；`fix` 自动返工最多
    `maxReverify` 次，用尽或 `needs_human` 转人工。所有工单、报告、verdict、
    看板消息与 usage 入 SQLite。
  - `swarm_finish` 门禁：无活跃 worker/verifier；任何 `failed` 需实质
    `verificationOverride`（记录仍为 failed）；可选传入 `requirements` 时逐条给出
    `{index, met, evidence}`，且 `met=true` 必须有具体证据。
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
    用户回合失败）；快照/建议有大小上限与省略标记；usage 单独记入 `advisor` 桶。

## 安装（Magpie 插件）

仓库根目录的 `package.json` 就是 Magpie 插件包（`main` 指向
`gateway/plugin/index.mjs`，`magpie` 清单名称为 `Weave`、声明 Weave 面板与选项）：

```bash
# 1. 装进 Magpie（GitHub 仓库；Bun 把它装进 ~/.config/magpie/plugins）
magpie plugin add github:lwj19959632901-alt/magpie-fusion

# 2. 登录一次（keyless 方法也要一条账号条目，Magpie 才会运行 loader）
magpie plugin login fusion
# 或在 Magpie UI 里点 Weave -> 使用「本机 Fusion（无需密钥）」登录

# 3. 重启 Magpie 完成首次安装；之后改组合不需要重启
```

也可以在 Magpie 的 **插件 → 发现 → Unofficial, on GitHub** 里找到它直接安装
（仓库带 `magpie-plugin` topic）。安装后
`curl http://127.0.0.1:3425/v1/models | grep fusion` 应出现 `"id":"fusion/auto"`。
详细配置、热保存、面板与限制见
[gateway/plugin/README.md](gateway/plugin/README.md)。

> **代码布局依赖（必读）**：`gateway/plugin` 目录**不自包含**。`index.mjs` /
> `engine.mjs` / `routes.mjs` 用相对路径复用 `gateway/*.mjs`（含 `coordinator.mjs`、
> `advisor.mjs`、`swarm.mjs`、`path-gate.mjs` 等）与 `src/paths.mjs|state.mjs`。
> 根 `package.json` 的 `files` 已把这些引擎文件列进包，所以从 GitHub / npm 安装后
> 相对 import 仍然有效；`magpie plugin add <本地路径>` 则原地运行。

## 配置（options）

前两个选项都是**全限定 Magpie 模型 id**（`provider/model`），并按当前工作流复用为
上表的两个模型槽：

| option | 含义 | 默认 |
| --- | --- | --- |
| `leadModel` | Lead / Coordinator / Main 模型，例如 `dumate/kimi-k31` | 空（必填，未配置时请求返回 400） |
| `workerModel` | Worker / 默认命名工人 / Advisor 模型，例如 `workbuddy/hy4flash` | 空（回落 `leadModel`） |
| `pairs` | 旧版面板保存的组合表（数组）；**非空 = 旧版运行时事实源**，被 `hot:true` 文件覆盖 | `[]`（= 文件侧生效） |
| `servicePort` | loopback 控制服务端口；只绑定 `127.0.0.1`，冲突时失败关闭 | `39427` |

每条预设对除 `id`/`name`/`lead`/`worker` 外可选：

```json
{
  "pairs": [
    {
      "id": "swarm",
      "lead": "dumate/kimi-k31",
      "worker": "workbuddy/hy4flash",
      "workflow": "swarm",
      "workflowOptions": {
        "maxWorkers": 3,
        "verifierMode": "auto",
        "verifierModel": "dumate/kimi-k31",
        "maxWorkerSteps": 60,
        "maxReverify": 2,
        "maxReworkRounds": 3,
        "maxCoordinatorSteps": 64
      }
    },
    {
      "id": "advisor",
      "lead": "workbuddy/hy4flash",
      "worker": "dumate/kimi-k31",
      "workflow": "advisor",
      "workflowOptions": { "mode": "proactive", "reviewEverySteps": 10 }
    }
  ]
}
```

- `workflow` 缺省/空 = `fusion`；非法值在严格校验（面板/CLI/热保存）里报错，手改
  旧文件在宽松路径回落 `fusion` 并打日志。只有非 `fusion` 行才写出 `workflow`
  字段，旧 `pairs.json`/`options.pairs` 保持字节兼容。
- `workflowOptions` 按工作流取已知字段并钳制，未知字段忽略并打日志；`swarm` 的
  `verifierModel` 若非空必须是 `provider/model` 且不能指向 `fusion` 自身。
- 工作流、归一化后的选项与解析后的 verifier 路由都进入引擎缓存签名：改动下一条
  请求即按新工作流重建 engine，在途请求继续用旧 engine 直到响应结束。
- 模型显示名带工作流前缀：`Fusion · ...` / `Swarm · ...` / `Advisor · ...`；
  内置 `fusion/auto` 的默认展示名仍为 `Fusion (Lead+Worker)` 以兼容旧客户端。

**切换方式**：

1. **Weave 面板**（供应商编辑页，推荐）：每行选 Fusion / Swarm / Advisor，角色标签
   与条件字段随之切换（Advisor 显示模式/每 N 步，Swarm 显示最大并发/验证者模型），
   保存走热保存，下一条请求生效。
2. **直接编辑 `~/.magpie-fusion/pairs.json`**（或 `options.pairs`），`auto` 行同样
   支持 `workflow`/`workflowOptions`。
3. **CLI**：

   ```bash
   node gateway/plugin/pairs-cli.mjs list
   node gateway/plugin/pairs-cli.mjs set swarm --lead dumate/kimi-k31 --worker workbuddy/hy4flash \
     --workflow swarm --workflow-options '{"maxWorkers":2}' --verifier-model dumate/kimi-k31
   node gateway/plugin/pairs-cli.mjs set advisor --lead workbuddy/hy4flash --worker dumate/kimi-k31 \
     --workflow advisor --workflow-options '{"mode":"proactive","reviewEverySteps":8}'
   ```

   `list` 输出含 `workflow` 列（缺省显示 `fusion`）。不带 `--workflow` 的 `set`
   仍写默认 `fusion` 行，旧命令行为不变。
4. 到 Magpie 供应商页面点一次**「重新获取模型」**让模型列表刷新；改已有 id 的
   `workflow` 不需要重启，下一条请求会重建引擎。

**配对建议**：Fusion = 强 Lead + 便宜得多的 Worker；Swarm = 擅长拆解与仲裁的
Coordinator + 能独立执行切片的工人（验证者可指定更强模型）；Advisor = 快 Main
干活交付 + 强 Advisor 无工具审阅（两者价格/能力互换也可，取决于想让谁动手、谁把关）。

**自环拒绝**：`lead`/`worker`/`workflowOptions.verifierModel` 及按 worker 覆盖的
`workerModel` 中 `fusion/...` 一律拒绝，构造时与每次出站 HTTP 前都会断言；出站调用
固定走 `http://127.0.0.1:3425`（本机 Magpie 网关），用 `node:http` 直连。

## 仓库布局

```
magpie-fusion/
├── package.json            # Magpie 插件包清单（magpie 字段，名称 Weave）
├── src/
│   ├── paths.mjs          # 共享路径/类型化错误（~/.magpie-fusion）
│   └── state.mjs          # node:sqlite 状态层（schema/迁移/任务/事件）
├── gateway/
│   ├── coordinator.mjs    # Fusion 编排核心（Lead/Worker、验证车道、委派环熔断）
│   ├── advisor.mjs        # Advisor 工作流（Main + 无工具顾问，on_demand/proactive）
│   ├── swarm.mjs          # Swarm 工作流（Coordinator/命名工人/board/批次 verifier）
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

0.15.0 实测（2026-12-20）：引擎/工作流层 `333/333` 通过，插件层 `251/251` 通过，
`git diff --check` 干净。

## 状态

生产路径为 Magpie 插件（provider id 仍为 `fusion`，面板名称 `Weave`）。历史交付
细节见各文件头注释与 `gateway/UPSTREAM.md`（归属记录与显式偏差）。
