# Magpie History Freeze (TAAF)

[![Version](https://img.shields.io/badge/version-2.0.3-3b82f6?style=flat-square)](https://github.com/weq060601-coder/magpie-history-freeze/releases/tag/v2.0.3)
[![Tests](https://img.shields.io/badge/tests-63%20passed-10b981?style=flat-square)](#本地测试与验证范围)
[![Runtime](https://img.shields.io/badge/Node.js-%E2%89%A520%20%7C%20Zero%20Deps-6366f1?style=flat-square)](#模式-b可选本机出站代理)
[![Protocol](https://img.shields.io/badge/protocol-OpenAI%20Responses-0ea5e9?style=flat-square)](#架构与工作原理)

> **让长对话编程任务突破百轮结构限制，尽量贴近原生直连体验的喜鹊（Magpie）插件。**

写复杂代码任务正进入状态，100 轮一到就弹出 `session_turn_limit_exceeded` 被迫 `/compact` 失忆或重开会话？

**Magpie History Freeze（TAAF）** 面向 Omini、星驰等采用 Responses 接口、且按**单次请求携带的历史轮数**设限的站点。它通过 **确定性两层分窗折叠**，把早期已完成、依赖闭合的工具往返封入字节稳定的不可变归档块，同时守住你最在意的四件事：

- **保住近期原生手感**：常规折叠在配置上限为 100 时默认以 **25 个近期原生模型轮次**为保留目标，未完成的调用继续使用原生结构。
- **保住旧原文与原位截图**：较早的可见工具记录整理为文本。独立截图原位保留，工具输出内的图片继续以图片发送。
- **零额外 LLM 调用**：使用程序规则整理历史，无需额外调用模型生成摘要。
- **完整协议闭环 + 硬预算护栏**：全类型 `*_call`/`*_output`、`reasoning` 绑定、`item_reference` 与未决调用原子保护；内置 63 项边界回归测试与全新的喜鹊原生自适应可视化设置页。

> [!NOTE]
> **适用边界说明**
> - **适用场景**：上游站点按**单次请求中的历史结构轮数**触发限制。客户端本地的完整原始聊天记录一字不改，插件仅对出站请求做无状态结构整理。
> - **不重置的限制**：若站点采用**每小时累计用户发言次数**等服务端时间配额，或单次请求已触及模型物理上下文 Token 上限，仍以站点实际规则为准。
> - **验证范围**：v2.0.3 已通过 **63 / 63** 项本地自动回归测试及 Magpie `0.1.5824` 本地模拟集成测试；Omini、星驰等站点的真实计轮公式、模型任务表现与缓存命中率需以各自线上实测为准。

---

## 核心特性

| 能力 | TAAF v2.0.3 实现细节 |
| :--- | :--- |
| **两层分窗、跨屏障不锁死** | 外窗跨中段 `developer`、独立图片与未知类型累计封口；内窗按 `24 KB` 文本与整条消息 wire 字节双上限精确打包。本地 105 轮高频中段指令（每 10 轮）与高频截图（每 3 轮）压测均稳定降至 **25 轮原生模型动作**。 |
| **旧块不可变追加** | 历史仅尾部追加时，已封口的旧冻结块逐字节稳定不变，有利于上游复用前缀缓存；自动剥离已冻结旧轮的 `reasoning.encrypted_content` 密文。 |
| **差分数组依赖闭包** | 精确覆盖 `function_call`、`custom_tool_call`、`local_shell_call`、`mcp_call` 等全类型 `*_call`/`*_output`、并行乱序结果、`reasoning` 前向绑定、标准 `item_reference` 与重复 ID 保护；绝不拆未决组、绝不伪造结果。 |
| **受限重点索引 + 归属保护** | 在最后冻结块与近期原生尾之间生成总长硬封顶 `≤ 12 KB` 的 `TAAF_INDEX`（首条目标 + 最新用户纠正 + 调用观测线索），按 UTF-8 字节精准裁剪，仅检查最后一个冻结块后紧接的索引，并按结构与内容匹配。若用户恰好在该位置插入内容完全相同且没有独立 ID 的纯文本，仍可能被识别为旧索引。 |
| **双模式部署** | **中间件模式**在喜鹊里勾选即用；**可选本机代理模式**基于 Node Undici 连接池零阻塞流式透传，额外提供 `gzip / deflate / br` 解压、最终强制硬预算门与发字节前明确 400 轮数错单次严格降指标重试。 |
| **全新可视化设置页** | 自动融合 Magpie 深浅色主题，支持供应商实时搜索、胶囊开关、**实时 SVG 窗口推导预览条**，可视化调整上限、主计数口径与可选硬预算。 |

---

## 架构与工作原理

```mermaid
flowchart TB
    Client["编程助手客户端 · 发送完整会话 input"] --> Magpie["Magpie 网关 · 路由 / 账号 / 协议转换"]
    Magpie -- "模式 A · 勾选即用" --> MW["middleware.mjs · onProvider 改写请求体"]
    Magpie -- "模式 B · 可选严格代理" --> Proxy["proxy.mjs · 路径校验 /responses + 解压 gzip/deflate/br"]

    MW --> S1
    Proxy --> S1

    subgraph Core["history-freeze-v2.mjs · 无状态纯函数核心 (Regime 0 / 1)"]
        direction TB
        S1["1. 跳过判定 · previous_response_id / conversation / generate=false / compact / disabled"]
        S2["2. 依赖图与屏障分析 · 差分数组掩码 / 全类型 call 与 output / reasoning / item_reference / developer / 独立图片"]
        S3["3. 前置计量 · model_turns / model_items / total_items / estimated_tokens / body_bytes"]
        S4{"4. Regime 路由"}

        R0["Regime 0 · 原样透传"]
        R1["Regime 1 · 两层分窗折叠: 外窗跨屏障封口 + 内窗 24KB 文本与 wire 双阈 + 剥离旧 reasoning 密文 + 原位原生图片"]
        IDX["生成受限索引 TAAF_INDEX · 总长上限 12KB: 首条目标与最新纠正 + 调用观测索引 · 仅替换生成槽位"]
        Gate{"5. 最终强制硬预算门 · 重测已配硬上限"}
        DropIdx["超标时先移除冗余 TAAF_INDEX 重验 · 0 原文损失"]

        S1 -- "跳过整理" --> Mode
        S1 -- "进入处理" --> S2 --> S3 --> S4
        S4 -- "低于触发线且无硬超标" --> R0
        S4 -- "达触发线或超硬预算" --> R1
        R1 --> IDX --> Gate
        Gate -- "超标且含索引" --> DropIdx
    end

    Mode{"接入方式"}
    R0 --> Mode
    Mode -- "中间件" --> Native["由 Magpie 直连上游"]
    Mode -- "可选本机代理" --> Egress
    Gate -- "通过硬预算门" --> Mode
    DropIdx -- "去索引后通过" --> Mode
    DropIdx -- "仍超标" --> Reject["proxy 本地拒发 HTTP 400 taaf_budget_exceeded · 中间件模式退回原请求"]
    Gate -- "无索引仍超标" --> Reject

    subgraph Outbound["proxy.mjs · 异步出站与安全重试"]
        direction TB
        Egress["6. Undici 连接池出站 · 透传请求头与 prompt_cache_key · 改写后清除旧 Content-Encoding"]
        Upstream["上游站点 · /v1/responses"]
        Stream["HTTP 200 零阻塞流式回传 · 首字节后绝不重放"]
        Retry["发字节前明确 400 session_turn_limit_exceeded · 更紧窗口且主指标严格下降才重试 1 次"]
        PassErr["503 / 断流 / max_messages / 其他错误 · 原样返回不重试"]

        Egress --> Upstream
        Upstream -- "200 SSE / JSON" --> Stream
        Upstream -- "400 轮数超限" --> Retry
        Retry --> Upstream
        Upstream -- "其他状态或错误" --> PassErr
    end

    Stream -. "仅记结构指标" .-> Log["脱敏日志 · id / 条数 / 改写 / 索引 / 状态 / 重试 · 不含 Key 与正文"]
    Retry -. "重试事件" .-> Log
    PassErr -. "错误状态" .-> Log
    Reject -. "拒发统计" .-> Log
    Stream --> Magpie
    PassErr --> Magpie
    Reject --> Magpie
```

---

## 为什么选 TAAF：主流百轮解决方案横向对比

用同一套工程标尺横向对比常见方案，你可以一眼看清各自边界与取舍：

| 方案路线 | 降低单请求轮数 | 100–250 轮原文与截图保真 | 零额外 LLM 调用 | 旧块前缀稳定性 | 复杂边界抗锁死（中段指令 / 截图 / 引用） | 最适合的场景 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **原生直连** | 无 | 最高（全原生） | 是 | 最高 | 最高 | 无轮数限制且上下文充裕 |
| **客户端 `/compact` 或新会话** | 可减少已发送历史 | 取决于压缩和回读方式 | 压缩视实现，新建会话本身无需摘要 | 取决于实现 | 取决于客户端 | 上下文逼近上限，或能通过交接记录续接任务 |
| **只换会话 ID** | **无效**（历史结构未减） | 高 | 是 | 易受影响 | — | 仅限纯按会话编号累计的通道 |
| **固定大窗口冻结（90/6 类）** | 有效 | 较高（翻窗后骤降至 6 轮原生） | 是 | 好 | 弱（易漏 `item_reference` / 图片粘连） | 简单线性纯文本对话 |
| **单包 JSON 重打包网关** | 有效 | 中（图片被抽离到文末；旧密文未去） | 是 | 扩包重打数组且尾图移位 | 弱（遇中段 `developer` 直接跳过） | 早期离线原型验证 |
| **本地全档 + 每轮动态检索组装** | 有效 | 依赖检索（漏检模型无从察觉） | 否 | 差（每轮前缀变动） | 复杂（分支/并发状态维护极重） | 跨天数百万 Token 级项目级记忆 |
| **检查点摘要续接（Checkpoint）** | 有效 | 中低（~65 轮起丢旧原文与旧截图） | 否（检查点摘要调用） | 好（检查点间稳定） | 强（通常需客户端可读本地档案） | **上下文体积成为瓶颈的长任务** |
| **TAAF（本项目 v2.0.3）** | **本地验证可减少原生轮数** | **保留旧可见记录和原生图片，近期保留原生结构** | **是（纯规则确定性）** | **高（旧块逐字节不变）** | **强（两层分窗 + 完整依赖闭包 + 63 项回归）** | **看重原文和截图的长对话编码任务** |

> [!TIP]
> **怎么选最务实？**
> - **长对话编码、重视细节和截图、希望在喜鹊里勾选即用** → 直接用 **TAAF**。
> - **上下文 Token 已逼近模型上限** → 优先使用客户端原生 `/compact` + `TASK_STATE.md` 或检查点摘要路线。
> - **站点按小时累计用户发言** → 发送次数仍按站点规则累计，客户端压缩也按同一规则计数。

---

## 快速开始

### 模式 A：喜鹊中间件模式（默认推荐）

1. 前往 [Releases](https://github.com/weq060601-coder/magpie-history-freeze/releases/tag/v2.0.3) 下载并解压 ZIP，保持 `package.json` 与 `middleware.mjs` 在同一目录。
2. 在 Magpie 中添加该本地插件目录并启用。
3. 打开侧边栏 **「历史冻结」** 页面，拨开目标 Responses 供应商开关并点击 **保存更改**。
   - 如需调整触发线与硬上限，可展开 **「折叠策略与预算」**，通过实时窗口预览条按需微调。
4. **一键回滚**：关闭对应供应商开关并保存，立即恢复 100% 原样直传。

### 模式 B：可选本机出站代理（严格预算门 + 400 单次重试）

仅当你需要在发往上游前执行**本机强制预算拦截**、`gzip / deflate / br` 压缩体解压，或在收到明确 HTTP 400 `session_turn_limit_exceeded` 时自动用更紧窗口**安全重试一次**时启用：

1. 安装 **Node.js 20+**（零 `npm install` 依赖），在插件目录指定目标站点的上游地址，再启动代理。

   ```powershell
   $env:TAAF_UPSTREAM_BASE_URL = 'https://your-provider.example/v1'
   .\start-proxy.ps1
   ```

   启动后核对日志里的上游主机，再连接 Magpie。脚本默认指向星驰，代理会向配置的上游转发认证请求头。可访问 `http://127.0.0.1:8789/__taaf/health` 检查代理状态。

2. 在 Magpie 目标供应商配置中，将 API Base URL 改为 `http://127.0.0.1:8789`（API Key 仍留在 Magpie 原配置中，代理不存储也不打印凭据）。
3. **防重复折叠**：在喜鹊「历史冻结」页面**关闭**该供应商开关，统一由本机代理处理。
4. **回滚**：停止代理并将 Magpie Base URL 改回原上游地址。

<details>
<summary><strong>展开查看代理环境变量配置</strong></summary>

默认值暂设 `measuredLimit=100`、`primaryMetric=model_turns`（65 轮触发、块长 40、保留尾部 25、硬峰值 90），仅为按规格比例推导的起始值；完成目标站点探针后可按实测填入：

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `TAAF_HOST` | `127.0.0.1` | 代理监听地址 |
| `TAAF_PORT` | `8789` | 代理监听端口 |
| `TAAF_UPSTREAM_BASE_URL` | `https://api.xingchiapi.com` | 真实上游 Base URL |
| `TAAF_MEASURED_LIMIT` | `100` | 实测轮数上限（整数 `≥ 6`） |
| `TAAF_PRIMARY_METRIC` | `model_turns` | 主计数口径：`model_turns` / `model_items` / `total_items` / `estimated_tokens` |
| `TAAF_BLOCK_TEXT_BYTES` | `24576` | 单冻结块文本软上限（UTF-8 字节，默认 24 KB） |
| `TAAF_HARD_TOTAL_ITEMS` | 未设置 | 可选：总条数硬上限（实测出 `max_messages` 后再填） |
| `TAAF_HARD_SINGLE_MSG_BYTES` | 未设置 | 可选：单条消息线缆字节硬上限 |
| `TAAF_HARD_BODY_BYTES` | 未设置 | 可选：整个请求体字节硬上限 |
| `TAAF_HARD_TOKEN_LIMIT` | 未设置 | 可选，本地按字节估算 Token 并检查预算 |
| `TAAF_OUTPUT_TOKEN_RESERVE` | `0` | 可选：配合 Token 硬上限预留的输出空间 |
| `TAAF_MAX_REQUEST_BYTES` | `134217728` | 代理接受/解压的最大请求体（默认 128 MiB） |

</details>

---

## 和原生直连的区别（透明告知）

- **低于触发线（默认 `< 65` 轮）**：无硬预算超标且无需更新旧索引时，原样转发。
- **达到触发线（默认 `≥ 65` 轮）**后，符合依赖和窗口条件的旧段会参与整理。
  - 早期历史从原生 `assistant` / `function_call` / `function_call_output` 转为 `role: "user"` 中的 `[TAAF_FREEZE_V2]` 结构化记录块（块头提示词属尽力缓解措施，并非强制安全边界，模型对旧段信息的注意力权重可能与原生直连有差异）；
  - 已冻结旧轮的 `reasoning.encrypted_content` 不透明密文会被剥离（近期原生尾完整保留）；
  - 旧记录的可见文本与原生图片继续发送，JSONL 包装也会占用上下文。模型的上下文窗口上限仍然适用。
  - 每跨一个冻结窗口翻窗当轮，新封口段及后续原生尾会产生一次局部缓存变动，此前已封好的旧块逐字节保持稳定。

---

## 本地测试与验证范围

在插件根目录直接运行（仅使用 Node.js 20+ 内置测试框架与本机模拟服务，不联网、不消耗真实配额）：

```bash
npm test
```

- **当前结果**：**63 / 63 全部通过（0 失败）**
  - `tests/core.test.mjs`：两层分窗、依赖闭环、图片 JSONL 按行解包、小上限可行性、前缀稳定性、大窗口性能
  - `tests/boundaries.test.mjs`：每 10 轮 `developer` / 每 3 轮用户截图的 105 轮压测（均压至 25 轮原生）、中文/Emoji UTF-8 索引配额、跨 9/10 块号精确 wire 字节校验
  - `tests/index-ownership.test.mjs`：用户手动粘贴 `TAAF_INDEX` 调试日志时的保留与槽位归属保护
  - `tests/proxy.test.mjs`：`gzip/deflate/br` 解压与体积上限、400 单次严格降指标重试、503/断流/`max_messages` 零重放、SSE `cached_tokens` 用量原样透传、脱敏日志零凭据泄露
  - `tests/middleware.test.mjs`：按供应商隔离、路由回退、`/responses/input_tokens` 与 `/responses/compact` 透传
- **Magpie 集成验证**：已在 Magpie `0.1.5824` 隔离配置 + 本机模拟供应商下通过开关隔离、流式转发、周期性 `developer`/截图与回退恢复测试。
