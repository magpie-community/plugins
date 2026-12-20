# Weave（magpie-fusion）

**Weave（织流）** 是把 **Fusion / Swarm / Advisor 三种多模型工作流**装进 Magpie 的
供应商插件：每条预设对（pair）暴露一个模型 id（内置 `fusion/auto`），对里用
`workflow` 选择工作流。请求进入 Magpie 后插件在本进程内完成编排——规划、委派、
看板、独立验收、顾问审阅——借用客户端原生工具执行读写与 shell，最后自己产出
Anthropic Messages 响应（Anthropic 默认恒等方言，OpenAI 兼容走 `client-codec`）。

- 版本：`0.19.0`（对外名称 **Weave**；仓库/包名 `magpie-fusion`、provider id
  `fusion`、模型前缀 `fusion/*`、数据目录 `~/.magpie-fusion` 与 SQLite 结构保持
  兼容，旧用户零迁移。）
- 运行时：Node.js ≥ 22.5（使用内置 `node:sqlite`，零第三方依赖）
- 许可证：Apache-2.0

## Magpie 网关流式提交适配（0.19.0）

针对 Magpie 0.1.6873（#10269）按候选遵循上游 `X-Should-Retry: false` 与远程 Magpie 会话上限（#10166）的行为：

- **流式响应延迟提交**：`respond(stream: true)` 不再在 0 ms 后抢先提交 SSE 200，而是等首个真实输出字节（首个 `text_delta` / 错误响应体）或回合结束/中止。首个输出前到达的任意延迟拒绝，都会以真实 HTTP 状态码、`Retry-After` / `Retry-After-Ms` / `X-Should-Retry` 与 JSON 错误体返回给外层 Magpie，因此 #10269 的“本候选不原地重试、其他候选仍可接替”对流式请求同样生效。
- **提交后的流边界不变**：一旦已有 SSE 输出，后续失败仍只能以流内 `event: error` 结束（无法再改状态码/响应头）；正常提交的流仍以 `event: ping` 开头，随后 `message_start` → 内容事件 → `message_stop`。
- **等待期保活归外层网关**：首个输出前插件不再提前发 ping；Magpie 自己的 held-stream 保活（`keepHeldAfter`，未设置时默认 3 s）会在等待上游响应期间向客户端发送 SSE 注释。若宿主把 `keepHeldAfter` 设为负数（`heldNever`），客户端会等到首个真实输出或终态错误才收到字节。

## Magpie 网关重试契约适配（0.18.0）

针对 Magpie 0.1.6860–0.1.6870 网关的模型未服务拒答缓存（#2780）与统一重试提示：

- **响应头透传**：`httpJsonFetch` 把上游响应的原始 headers 一并返回（缓冲与 SSE 流两条路径），`callMessages` 从 `Retry-After`（秒或 HTTP-date）、`Retry-After-Ms`（优先）与 `X-Should-Retry` 解析重试提示，写入 `llm_upstream_status` 的 `retryAfterMs` / `shouldRetry` / `retryHeaders`（仅白名单三项）。
- **Lead 冷却与终态错误**：可切换失败的冷却时长取 `max(leadCooldownMs, Retry-After)`；`leadCooldownMs: 0` 仍完全关闭冷却。全部 Lead 路由失败时，终态错误保留最后一条路由的真实上游 HTTP 状态码和重试头（无状态时仍 502）。
- **Advisor / Swarm**：Main 与 Coordinator 的终态调用失败同样把真实上游状态码与重试头写回响应；Swarm 多路由失败透传最后一条路由的状态码与重试头。
- **Worker 重试**：有界传输重试遵循网关提示——`X-Should-Retry: false` 或正数 `Retry-After` 时不再重试；无提示的 5xx/超时/不可达仍重试一次。
- **OpenAI 兼容方言**：`adaptResponse` 改写 JSON 错误体时保留原有响应头（含 `Retry-After` / `X-Should-Retry`），仅更新 `content-type` / 移除 `content-length`。
- **边界**：SSE 流已启动后的错误只能以 `event: error` 结束，无法再改 HTTP 状态码/响应头；0.19.0 起首个输出前的任意延迟失败都返回带真实状态码与重试头的 JSON 错误。

## Magpie 0.1.6852–0.1.6855 适配（0.16.0）

- 本地化面板标题（`titles`）与登录方式标签（`labels`，zh / zh-TW / en）；清单新增内嵌 SVG `magpie.icon`，provider 配置带 `website` 官网链接（已有用户配置可覆盖）。
- 模型条目透传 `maxContext`（仅当目录快照中主 Lead 的 `maxContext` 为正且大于该 pair 的 `limit.context` 时输出，按上下文范围钳制，否则省略）。
- 懒加载面板尺寸监听：可选 `ResizeObserver` 观察 `documentElement`/`body` 并按帧合并回调；无 `ResizeObserver` 时不报错、保持原行为。
- **路由与网关地址**：出站内部调用与模型目录刷新都按宿主注入的 `MAGPIE_ADDR` 定位网关（默认 `http://127.0.0.1:3425`；`0.0.0.0`/`[::]` 归一回环，非法值回落默认）。Magpie 路由组 id（`group/<id>`）可直接用作 lead/worker/verifier 模型。
- **会话与负载**：请求头 `x-magpie-session` 透传到内部 Lead/Worker/verifier 调用，Magpie 的路由视图、会话亲和与 `stays=session` 路由组都能追踪实际执行模型；按 pair 模型 id 用 `input.magpie.load` 上报并发占用（`magpie.maxConcurrency = 2` 记 100%，空闲 0%），供「Busy models last」路由读取，宿主无该钩子或上报失败不影响请求。0.1.6854 / 0.1.6855 为宿主侧过时配置与路由视图修复，无新增插件契约字段。

## Magpie 路由组适配（0.17.0）

- **模型引用**：`leadModel` / `workerModel` / pair 的 `lead` / `worker` / `leadFallbacks` / Swarm `verifierModel` 接受全限定 `provider/model`、路由组引用 `group/<id>` / `auto/<model>`（支持 Magpie 的 `:<effort>` 与尾部 `[1m]` 后缀），以及 Magpie `GroupFor` 接受的裸组名/id（如 `Opus anywhere`、`opus-anywhere`）或裸模型 id（如 `glm-5.3`）。畸形斜杠形式（`dumate/`、`/x`）仍拒绝。
- **目录元数据**：`/v1/models` 解析新增 `max_context_window` 回退（顺序 `maxContext` → `max_context` → `max_context_window`）；路由组条目按去后缀的精确 id、裸 id/名、slug、`auto-<slug>` 与显示名/slug 匹配主 Lead 的上下文、输出、`maxContext` 与输入模态，歧义时不猜测、回落默认。
- **面板**：`/v1/models` 中的 `group/*`、`auto/*` 条目在模型下拉里集中到最前的「路由组」`optgroup`，其余仍按 provider 分组；手填与保存接受裸组名，校验/占位提示同步。
- **自环边界**：`fusion/...`、裸 `fusion`（含 `:<effort>`/`[1m]` 后缀）仍按自环拒绝。⚠ Magpie `/v1/models` 不暴露路由组成员，插件无法在运行时判断某个路由组是否包含 `fusion/*`；若把含 Weave 模型的路由组再配成 Lead/Worker/verifier，请求会回连本插件并递归，配置时请让路由组排除 `fusion` 自身。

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

前两个选项都是 **Magpie 模型引用**：全限定 `provider/model`、路由组引用
`group/<id>` / `auto/<model>`（可带 `:<effort>` / `[1m]` 后缀），或 Magpie 路由组
裸名/id（如 `opus-anywhere` / `Opus anywhere`），并按当前工作流复用为上表的两个模型槽：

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
  `verifierModel` 若非空必须是可路由模型引用（`provider/model`、路由组引用或裸组名），
  且不能指向 `fusion` 自身。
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

**自环拒绝**：`lead`/`worker`/`workflowOptions.verifierModel`、`leadFallbacks` 及按
worker 覆盖的 `workerModel` 中 `fusion/...` 或裸 `fusion`（含后缀）一律拒绝，构造时
与每次出站 HTTP 前都会断言；出站调用按宿主 `MAGPIE_ADDR` 走本机 Magpie 网关
（默认 `http://127.0.0.1:3425`），用 `node:http` 直连。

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

0.19.0 实测（2026-12-20）：引擎/工作流层 `350/350` 通过，插件层 `269/269` 通过，
`git diff --check` 干净。

## 状态

生产路径为 Magpie 插件（provider id 仍为 `fusion`，面板名称 `Weave`）。历史交付
细节见各文件头注释与 `gateway/UPSTREAM.md`（归属记录与显式偏差）。
