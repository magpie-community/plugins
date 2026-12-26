# Capy Plus for Magpie（社区增强版 Capy 反代插件）

把 [Capy AI](https://capy.ai)（capy.ai）的模型——尤其是广告赞助的免费 **DeepSeek V4.1 Flash 1214 (`1214-ads`)** 等模型——接入 [Magpie](https://usemagpie.ai) 本地网关，供 DSH、Claude Code、Codex、OpenCode 等支持 OpenAI 兼容接口的 Agent 使用，并支持连续调用客户端本地工具执行命令。

`magpie-capy-plus` 是一个 magpie / OpenCode provider 插件，provider id 为 `capy`。它提供三种登录方式、无头设备隧道、realtime WebSocket 与公共 SSE 兜底、多轮会话线程复用、图片/PDF 附件，以及面向长工具链稳定性与上下文用量精度的增强实现。

> **本项目不是 Capy 或 Magpie 官方插件。** 基于 [wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，`0.3.18`）二次开发，早期协议参考 [baiz329/magpie-capy-server](https://github.com/baiz329/magpie-capy-server)（MIT）等社区实现，详见 [NOTICE.md](./NOTICE.md) 与文末「参考源」。

> **⚠️ 封号与使用风险（请先读完再装）**
> - 本插件通过逆向与协议对齐模拟 Capy 桌面客户端，调用的是私有 `/app` 接口而非官方对话推理 API。官方条款与可接受使用政策限制逆向、绕过模型入口限制等行为；社区已有协议对齐实现作者账号被封的先例（包括上游参考项目作者）。
> - 请评估风险并自行承担责任；**不建议在绑定信用卡/充值余额或存放重要项目的 Capy 主账号上使用**，不要开启自动充值。
> - 广告免费模型（`*-ads`）受**服务端出口 IP 国家限制**，且数据保留为 **No ZDR**（非零数据保留，广告合作方可能保留对话数据用于匹配广告）。不要向其中发送密码、Token、私钥或未公开敏感代码。

```text
登录方式        本机 Capy 客户端导入（Windows DPAPI）/ 浏览器登录 / 粘贴 Cookie
协议对齐        Capy 桌面端 0.14.0（Chrome 156.0.8078.100 / Electron 45.3.3）+ latest.yml 自动探测
免费模型        双源动态发现（支持未来新出的 -ads 模型），显式白名单防误扣费
机器权限        默认 files（客户端经工具桥执行命令不受影响；远端设备不可直接跑本地 bash）
并发保护        maxConcurrency = 2（避开官方广告模型并发槽位排队）
```

---

## 功能与增强点（相对上游 0.3.18）

- **支持 1214-ads 与动态免费模型发现**：上游只强塞写死的两个旧 `-ads` ID；本版在公共目录之外，同时拉取私有 `/app/models?orgId=` 与 `/app/orgs/{org}/models/routing` 合并去重，按严格一方零消耗判据（`auth=capy`、非 `byok`、非锁定/可用、`pricing` 非空且各项为 0）识别免费模型。官方以后上架新的日期版 `-ads` 免费模型时通常无需改代码；目录拉取失败时保留已知免费兜底并沿用缓存。
- **多轮工具调用与连续执行命令修复**：修复上游文本 JSON 工具信封提前结束流时生成器停在 `yield`、导致会话锁 `busy` 不释放（后续工具回填报 503「会话正在处理中」）的问题；补充 `aborted/cancelled` 等终态识别、会话锁 `onceRelease` 幂等化、原生 `tool` 事件干净关闭，以及固定 `jamId`/`requestId`/`clientKey` 的幂等重试。工具定义按名称排序稳定缓存前缀，并提示模型可将多个独立工具放进同一 `tool_calls` 数组并行调用。
- **真实 token 与上下文窗口占用**：解析 realtime `step-finish`/`finish` 的 usage（输入取快照、输出跨步累加并去重），并在回合收尾时以短超时读取官方 `/events/context-usage` 的真实 `usedTokens` 填入 OpenAI `usage`，让客户端的长上下文压缩基于真实窗口占用，而不是增量字符串的粗略估算。
- **WebSocket 真正跟随同一代理出口**：绕开 Bun 运行时全局 `WebSocket` 忽略 `proxy` 参数的坑，使用支持 `{ proxy }` 的内置 `ws` 构造器接入 realtime 与设备隧道，避免「HTTP 走代理、长连接直连本机 IP」的指纹错位。
- **限流与反封细节**：识别 `429` 与建线程时的「HTTP 400 空响应体」限流，采用带随机抖动和 `Retry-After` 的有界内部退避；拦截被伪装成 HTTP 200 正文的广告地区拒绝说明并改抛 `403 region_unsupported`；保留 `AccountSuspended` 识别与退避。
- **孤儿线程（jam）后台卫生**：插件自建的会话 jam 在 TTL 过期、LRU 淘汰或解绑后，经「无其他会话引用、无挂起工具、非运行中」校验，用独立超时信号调用官方 `/jams/delete` 后台回收；不阻塞回复，不触碰用户在官方 App 手动创建的线程。
- **安全与兼容**：默认 `MAGPIE_CAPY_MACHINE_TOOLS=files` 禁止远端绕过工具桥直接在本机执行 bash（模型仍可通过客户端工具调用让 DSH 等宿主执行命令），保留 DPAPI 凭据保护、附件 SSRF 防护、路径约束与日志脱敏；支持 OpenAI Chat Completions 与 Responses API。

---

## 模型

- 广告免费模型（示例，实际上架以 Capy 实时目录和出口地区为准）：
  - `deepseek/deepseek-v4.1-flash-1214-ads`（DeepSeek V4.1 Flash 1214，1M 级上下文，推理档位 `none/low/high/max`）
  - `deepseek/deepseek-v4.1-flash-ads`（DeepSeek V4.1 Flash 1017）
  - `zai/glm-5.3-flash-ads`（GLM-5.3-Flash）
- 纯免费模型：`particle/particle-1`（非广告、无地区限制）。
- 登录后也会列出 Capy 账号目录中的其他模型，但**只有被明确标记 `free` 的零消耗模型才不花 Capy credits**；其余付费模型需要账号有 credits 或绑定了 BYOK 订阅/密钥，否则会被拒绝。只想用免费模型时建议用下面的命令只暴露免费模型。

---

## 安装

通过 GitHub 直接安装（无需 npm 包）：

```bash
magpie plugin add github:y1297053372/magpie-capy-plus

# 或固定到某个 Release tag，更稳定：
magpie plugin add github:y1297053372/magpie-capy-plus#v0.4.1
```

Magpie 桌面端：**Plugins → Add a plugin → GitHub**，填入 `y1297053372/magpie-capy-plus`。

> Git 源插件默认**不会静默自动更新**（Magpie 会提示有更新，由你确认更新，或手动执行 `magpie plugin update`）。不建议直接给反代插件开启无人值守自动更新，以免上游 breaking 变更破坏会话。

---

## 登录与快速上手

1. **登录 Capy**：在 Magpie「供应商」卡片找到 `Capy Desktop 助手`，选一种方式登录（本机客户端导入仅限 Windows；服务器用 Cookie 方式），或运行：
   ```bash
   magpie plugin login capy
   ```
2. **只暴露想用的免费模型**（以 1214-ads 为例）：
   ```bash
   magpie provider models capy deepseek/deepseek-v4.1-flash-1214-ads
   ```
3. **接入 DSH 并设为较高推理档位**（工具信封稳定性更好）：
   ```bash
   magpie dsh capy/deepseek/deepseek-v4.1-flash-1214-ads
   magpie dsh effort high
   ```
   新开 DSH 会话生效；已打开的会话用 `/model` 或模型选择按钮切换。推理选 `high` 是日常速度/工具格式稳定性的最佳平衡；`off`（`none`）关闭思考后工具 JSON 稳定性会下降；重难题可手动切 `max`（延迟较高）。

### 网络与代理建议（降低风控的关键）

- 在代理客户端给 `*.capy.ai`（覆盖 `api.capy.ai`、`clerk.capy.ai`、`realtime-production.cloud.capy.ai`、`device-tunnel-production.cloud.capy.ai`）配置一条固定到**同一个支持地区节点**的规则（美/加/英/澳等，以官方当前放行地区为准），不要用负载均衡或自动跨国跳节点组。
- 插件自身检测到代理环境（`MAGPIE_CAPY_PROXY` 或系统 `HTTP_PROXY`/`HTTPS_PROXY`）时，会让 HTTP 与 WebSocket 都走该代理。
- 保持 `maxConcurrency: 2`，不要并发轰炸免费模型；官方对广告模型有并发槽位，超并发会被排队（首字等很久）。

---

## 环境变量与常用选项

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAGPIE_CAPY_MACHINE_TOOLS` | `files` | `off` 禁用所有设备工具；`files` 允许受限文件类；`full` 才允许无头设备直接执行 bash（不推荐；客户端经工具桥执行命令不受此变量影响） |
| `MAGPIE_CAPY_REALTIME` | `1` | `0` 关闭 realtime WS 加速（多轮线程复用也依赖实时通道） |
| `MAGPIE_CAPY_THREAD_REUSE` / `MAGPIE_CAPY_THREAD_PERSIST` | 开 | 会话线程复用与跨重启持久化 |
| `MAGPIE_CAPY_PROXY` | 系统代理 | 指定代理 URL，`off` 强制直连（地区不符会导致广告模型拒绝） |
| `MAGPIE_CAPY_MACHINE_TOOLS` 设为 `off` 的副作用 | — | 部分会话可能因为线程未落到无头设备而提示设备错误，建议用 `files` 而非 `off` |

其他参数与完整变量见 `src/capy/application/chat.mjs` 及 [CHANGELOG.md](./CHANGELOG.md)。

---

## 常见问题

- **提示「会话正在处理中」/ 503**：本版已修复多轮文本工具信封回填时的锁不释放根因；若因外部并发同会话请求触发，稍等 1–2 秒重试即可。
- **工具调用返回了 403 `region_unsupported` / 地区拒绝**：你的出口 IP 国家不在 Capy 广告模型放行名单里，换到支持国家的固定节点再试。
- **日志提示 `请求里不支持的参数已忽略: max_tokens`**：Capy 线程协议由平台控制输出预算，插件按桌面契约忽略客户端采样参数，属正常提示。
- **报 `AccountSuspended`**：说明账号已被 Capy 暂停（Clerk 登录态可能仍有效，但 App 接口返回 403），插件会退避不再反复配对。请到 capy.ai 查看提示或申诉，不建议继续反复重试。

---

## 参与贡献、反馈 Issue 与持续维护

欢迎通过 GitHub Issues / Pull Requests 反馈 bug、协议变化或改进。

提 Issue 时请附：Magpie 版本、插件 commit/tag、模型 ID、错误码与脱敏后的报错文本、操作复现步骤、代理出口国家（国家名即可）。

> **安全红线：请勿在 Issue、PR 或日志截图中粘贴 `__client` Cookie、`__session`、Clerk JWT、`capy_` API Key、`capyd_` 设备令牌或 `plugin-auth.json` 内容。** 一旦泄露请立即在 Capy 后台撤销相关 Key 并退出登录。

本仓库的维护原则：

- 改动必须跑通全量测试 `node --test tests/*.test.mjs` 与 `node scripts/check.mjs .`（含敏感凭据扫描）；修 bug 需附复现测试。
- 默认维护策略由维护者通过定时巡检 Capy 官方 `latest.yml` 版本、上游更新与仓库 issue/真实报错统计来驱动；自动修复以 PR 形式提交，合并、发版与对外公开回复由维护者确认。
- 借鉴其他开源实现时遵守许可证：MIT 项目保留归属；AGPL / BSL / 无许可证项目只参考协议事实，不直接搬运代码。

---

## 参考源与许可

- 上游主体：[wengchengjian/magpie-capy-desktop](https://github.com/wengchengjian/magpie-capy-desktop)（MIT，0.3.18）——本仓库在其基础上二次开发，保留原 MIT LICENSE 与 NOTICE。
- 协议与工程参考：`baiz329/magpie-capy-server`（MIT）、`haohaomin/capy2api-go`（MIT）、`pingmike2/capy-magpie`（MIT）、`B1NXiN/Capy-Proxy`（MIT）、`ThanatosXingYu/Capy2Api`（MIT），以及社区公开协议笔记中的接口事实（完整列表与许可说明见 [NOTICE.md](./NOTICE.md)）。

本仓库新增代码以 **MIT** 许可发布；使用本插件即表示你理解逆向接口与 Capy 服务条款带来的账号风险。
