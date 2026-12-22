# Grok Build（Cursor）· Magpie Bridge（增强版）

**无需 Grok Build（Cursor）订阅也能用**：本插件把 **Magpie** 中配置的模型与路由组接入 Grok Build 的模型菜单，默认隐藏 Grok Build Auto 入口，保留 Grok Build 原有登录与 Tab 补全；也可开启「显示 Grok Build 官方模型」，让官方模型与 Magpie 模型同时可选。

- **当前版本**：`0.3.13`（本地增强版；引擎 `0.2.55`）
- **适配范围**：Grok Build（Cursor）3.28.x ～ 3.35.4（已适配 3.34.23 / 3.35.4）；控制台会读取本机实际版本，超出范围时标记「未验证」并建议先运行自检
- **平台支持**：macOS（Apple Silicon 与 Intel x64，LaunchAgent 守护；Intel 引擎从对应 Release 资产按平台下载）、Windows x64（登录自启动用启动文件夹 VBS，被安全软件拦截时自动回退到 `HKCU` Run 注册表项；控制台的「启动 / 重启」经按需计划任务拉起后台，Magpie 更换插件宿主不会影响桥接；0.2.51 起 Agents Window 通过接管开始菜单启动入口注入代理，控制台支持 Windows 运行态诊断；引擎从 win32-x64 Release 资产按平台下载，无需管理员权限即可常驻；首次信任证书需一次管理员确认）与 Linux x64/arm64（systemd 用户单元守护，引擎从 linux-<arch> Release 资产按平台下载；证书写入 Grok Build `argv.json` 与用户 NSS 库，无需 root；无 systemd 用户实例时回退为分离进程）
- **与上游的关系**：基于 [nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) `v0.2.2` 与本机 fork 增补；底层引擎直接使用 [kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（其本身基于 [leookun/cursor-byok v1.0.1](https://github.com/leookun/cursor-byok/tree/v1.0.1) 归档版的独立分支），构建时固定克隆其对应引擎标签（当前 `engine-0.2.55`），不再对上游打补丁；Linux 适配参考 [Ice0828/magpie-agent-cursor-bridge-linux](https://github.com/Ice0828/magpie-agent-cursor-bridge-linux)
- **本仓库定位**：公开增强版，GitHub topic 已标记 `magpie-plugin`；可从 Magpie 插件页安装 `github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.13`，也支持本机源码安装
- **变更记录**：[CHANGELOG.md](CHANGELOG.md)

---

## 目录

1. [介绍](#一介绍)
2. [原理](#二原理)
3. [插件使用](#三插件使用)
4. [如何开发](#四如何开发)
5. [与原版的升级点](#五与原版的升级点)
6. [致谢与免责声明](#六致谢与免责声明)
7. [变更记录](CHANGELOG.md)

---

## 一、介绍

### 1.1 它解决什么问题

Grok Build 的 Agent / Composer 默认只认自家订阅与官方后端。通过 Magpie 已经可以接入多家模型提供商，但 Grok Build 客户端并不会直接读 Magpie 的模型目录。

本桥接在两者之间加了一层**本地协议转译**：

- Grok Build 以为自己在和官方后端对话；
- 实际请求被本机代理截获，转成 Magpie 网关的 OpenAI 兼容请求；
- 模型的返回再被翻译回 Grok Build 的流式协议，渲染成正常的回复、工具调用与思考过程。

最终效果：在 Grok Build 里直接选择 `Opus`、`Sonnet`、`Fable` 或任意 Magpie 模型，计费与路由全部走 Magpie。同样的模型也可以在 Cursor CLI（`cursor-agent`）与 Grok CLI（`grok`）中使用，见 [3.10](#310-接管-cursor-cli-与-grok-cli)。

### 1.2 它不是什么

- 不修改 Grok Build 安装包，不注入代码，不绕过登录；
- 不复制任何模型提供商的密钥，只使用 Magpie 的 Agent 网关密钥；
- 不替代 Grok Build 的 Tab 补全（补全仍走 Grok Build 原路径）；
- 不保证跨版本永久兼容——Grok Build 的私有协议变化时需要配套更新（见 [第五节](#五与原版的升级点)）。

### 1.3 当前能力

| 能力 | 状态 |
|---|---|
| Agent / Composer 对话（含流式文本、思考过程） | ✅ |
| 工具调用循环（读写文件、执行命令、MCP） | ✅ |
| Magpie 模型目录同步（每 15 秒） | ✅ |
| 模型选择器隐藏 Grok Build Auto（仅桥接目录模式） | ✅ |
| Grok Build 官方模型与 Magpie 模型共存（控制台开关，默认关闭） | ✅ 0.2.40 |
| 控制台「请求协议」诊断（新旧日志来源；显示实际协议与原因） | ✅ 0.2.77 |
| 请求协议选择：自动 / HTTP/1.1 / HTTP/1.0 / HTTP/2（兼容新旧客户端） | ✅ 0.2.77（引擎 0.2.31） |
| 协议切换双向动态自适应：控制台与 Grok Build 内切换均无需重启 | ✅ 0.2.78 |
| 控制台请求协议日志读取防老化（尾部反向扫描，不再回退头部旧记录） | ✅ 0.2.81 |
| 模型显示名短名化（`Opus` 而非三段长名） | ✅ 0.2.4 |
| 控制台模型顺序同步 Grok Build 菜单（选中模型改为显式默认，不再强制置顶） | ✅ 0.2.79（引擎 0.2.32） |
| 控制台模型表按 `modelOrder` 渲染并标注未连接模型 | ✅ 0.2.79 |
| 运行模式：默认 / 轻量（SQLite 不落盘） | ✅ 0.2.6 |
| Multitask 后台子代理完成后父代理接管 | ✅ 0.2.7 |
| 子代理模式：异步后台 / 同步阻塞 | ✅ 0.2.8 |
| Task / Multitask 子代理继承推理强度、Fast 与上下文档位（同模型继承父代理，跨模型按 Task Models 设置） | ✅ 0.2.82（引擎 0.2.34） |
| 数据库管理：分类统计 / 分级清理 / VACUUM | ✅ 0.2.10 |
| 数据库清理前备份 / `quick_check` | ✅ 0.2.24 |
| 自动保留策略（调用日志 / 历史会话，在线分批） | ✅ 0.2.26 |
| 日志尾部 / 错误归类 / 脱敏诊断包（`data/diagnostics`） | ✅ 0.2.26 |
| Grok Build 版本探测与兼容提示 | ✅ 0.2.27 |
| Windows 非默认安装目录（如 D 盘）Grok Build 版本检测（注册表 / 开始菜单 / 启动入口清单） | ✅ 0.2.83 |
| 首次安装 / 插件升级自动初始化并启动后台（无需手动点「启动」） | ✅ 0.2.84 |
| 无供应商模型待机启动（引擎允许空模型目录并挂代理，后续配置模型自动热同步） | ✅ 0.2.84（引擎 0.2.35） |
| 引擎发布体积优化与 gzip 压缩分发（无感知升级，CA / 配置不变） | ✅ 0.2.85（引擎 0.2.36） |
| Grok Build 3.34.23 / 3.35.4 HTTP/1.1 模式 Agent WebSocket 兼容（「正在重新连接…」修复） | ✅ 0.2.86（引擎 0.2.37） |
| 内嵌控制台「端口设置」改为页内说明（修复 Magpie Windows 点击后空白/返回失败）；`magpie web` 代理访问与访问日志 | ✅ 0.2.87 |
| Auto-Review Run Mode（官方分类器直通 / 控制台选择 Magpie 模型本地分类；失败按 fail-closed 转手动审批） | ✅ 0.2.88（引擎 0.2.38） |
| 独立 Agents Window 的 Remote-SSH 经本机 Magpie 推理（反向隧道 + 远端环境同步） | ✅ 0.2.89 |
| 修复 checkpoint system 消息编码为数组导致切回官方模型继续会话报 `System message content must be a string, got array`（旧会话先用 Magpie 发一轮刷新） | ✅ 0.2.90（引擎 0.2.40） |
| 修复停止桥接后残留 `agent-env` 导致官方模型仍走旧代理端口、反复重连（issue #37） | ✅ 0.2.91 |
| 旧窗口/旧会话在引擎重启后续接旧请求不再无限等待（RunSSE/RunPoll 20 秒超时返回 `not_found` 结束帧）；诊断包新增重连时间线与请求/会话/工具调用关联摘要（issue #38） | ✅ 0.2.92（引擎 0.2.41） |
| 官方模型共存时启动桥接不再丢失官方模型禁用偏好或把选中项回到 Auto（官方目录失败时用缓存兜底，不返回纯本地目录；issue #40）；控制台提示自定义显示名避免与官方同名 | ✅ 0.2.93（引擎 0.2.42） |
| Magpie 切换浅色/深色或跟随系统外观时，已打开的内嵌控制台即时同步主题与配色，保留展开面板与未保存编辑（无需刷新/重启；issue #42） | ✅ 0.2.94 |
| 升级/初始化不再被 180 秒超时截断：引擎下载支持断点续传、自动重试、进度展示与手动导入；控制台分别显示插件包、已安装后台与引擎版本并标注「升级未完成」；切换中断自动恢复旧后台（issue #43） | ✅ 0.2.95 |
| Auto-Review 分类器容错：官方 / Magpie 超时可配置（默认 15 秒，可设 30 秒）；瞬时失败重试一次；显式启用的备用 Magpie 审核（仅无结论失败时复核，明确结论不覆盖）；失败转手动审批时写明分类来源、原因类型与耗时（issue #44） | ✅ 0.2.96（引擎 0.2.43） |
| Auto-Review 恢复重放复用审批决定（会话恢复时同一 pending 调用不再重复分类/二次超时）；审批下发与恢复重放日志；控制台新增「普通手动审批兼容（实验）」开关（分类失败时按普通手动审批下发，不带分类原因，用于排查客户端审批按钮不显示；issue #44 补充反馈） | ✅ 0.2.97（引擎 0.2.44） |
| 后台完成通知与前台续聊并发加固：HTTP/2 同 request_id 新流按 transport 级单调 seqno 处理、无模型首帧有界等待；跨 transport 的排队消息转发到活跃 Run，同会话 InjectContext 重定向与去重、状态回发来源流；后台完成日志澄清（issue #45） | ✅ 0.2.98（引擎 0.2.45） |
| RunRequest 动作显式分类：InjectContext / StartPlan / SubscriptionNotification 成为新 turn，不再把追问误当 Resume 重放旧 pending 工具轮；Cancel 走 runtime 取消并支持旧 request/run id 别名跨 transport 定位；迟到工具结果忽略；新增不含正文的接收、排队、模型上下文与工具派发诊断日志（issue #46/#47） | ✅ 0.2.99（引擎 0.2.46） |
| 轻量模式极致轻量化（诊断/遥测明细/Cursor trace 关闭、单连接内存库）与多工具调用工具轮 settled 竞态修复（`settled tool round has no completion barrier`） | ✅ 0.3.0 / 0.3.1（引擎 0.2.47 / 0.2.48） |
| 取消结清 pending 工具轮（含客户端 `interrupted_pending_tool_call_resolutions`）、Resume 只读可重放/有副作用不重放（优先 store 结清结果与 checkpoint head）、重放看门狗（120 秒超时结清 + abort + 迟到结果丢弃）、用户消息/注入/后台完成在 prepare/finalizing 不丢（请求模板回退、ForwardAction Start、pending auto-start、拒绝不占去重名额、execution run id 别名）、轻量内存库命名共享库 + 锚点连接防重建丢 schema、诊断字段与 `CURSOR_BRIDGE_LOG_FILTER`（issue #45/#46/#47） | ✅ 0.3.2（引擎 0.2.49） |
| Remote-SSH 远端 profile 同时导出小写代理变量（`https_proxy` / `http_proxy` / `no_proxy`），避免远端主机局域网代理覆盖本机桥接（PR #51） | ✅ 0.3.3 |
| 本机 cursor-agent 注入面（agent-env / Agents Window 环境钩子 / 一次性命令）同步导出小写 `https_proxy` 与 `no_proxy`，避免主机 shell 小写代理覆盖本机桥接 | ✅ 0.3.4 |
| 取消/被取代后旧代后台任务完成通知不再启动新模型循环（只消费不执行、空回合正常关流）；新增流级/归属诊断日志（issue #45） | ✅ 0.3.6（引擎 0.2.51） |
| 模型哈希与显示名解耦：控制台改显示名不再改变 Cursor 选模标识，旧会话不丢原选模型；旧版本哈希保留为兼容别名（`model_aliases` / `id_aliases`）（issue #11） | ✅ 0.3.7（引擎 0.2.52） |
| Windows 证书安装兜底：控制台「安装证书」按钮单独重试本机 Root 信任（已提权时直连 `certutil`、否则一次 UAC），修复含空格证书路径被 `Start-Process` 拆分与失败原因被吞（issue #53） | ✅ 0.3.8（引擎 0.2.52） |
| 官方模型目录上游 4 秒超时并回退缓存/本地目录；出站客户端 10 秒连接超时；HTTP/2 官方模型 Run 经 native-tls + 系统代理流式转发，hudsucker 优先使用系统根证书（issue #52） | ✅ 0.3.9（引擎 0.2.53） |
| Windows 断开/停止/插件移除自动清理 `agent-env.cmd` 并恢复被接管的开始菜单快捷方式；多候选 `connection.json` 取最新有效文件；自检新增 Windows 系统根证书校验，诊断包识别残留代理/环境/启动入口/未还原 journal（issue #52） | ✅ 0.3.9 |
| Windows 证书安装 PATH 兼容：PowerShell / certutil / reg 按绝对路径解析，本机 Root 信任改读注册表（不依赖 PowerShell），修复插件宿主 PATH 缺 `WindowsPowerShell\v1.0` 时「安装证书」报 `Executable not found`（issue #53） | ✅ 0.3.10（引擎 0.2.53） |
| 模型显示名默认保留「模型名 · 供应商」：多个供应商共用同名模型时可区分（如 `DeepSeek V4 Pro · 供应商A` 与 `DeepSeek V4 Pro · 供应商B`），仅去掉末尾模型 ID 段；控制台自定义显示名（别名）原样显示、不自动追加供应商（issue #54） | ✅ 0.3.12（引擎 0.2.55） |
| 根会话与子代理的大 MCP 目录统一按 8,000 tokens 阈值精简渲染（缺 `GetMcpTools` 的 Ask/Plan/Debug/Multitask 模式自动补工具定义），规则内容去重，避免 `request-context` 不可压缩导致 `context overflow after compaction`；默认 Context 档位跟随模型声明的上下文窗口（1M → 默认 1M，不再固定 200K）（issue #55） | ✅ 0.3.12（引擎 0.2.55） |
| 控制台启动/重启/自动初始化优先使用已安装的较新安装源，旧 Magpie 插件宿主副本不会再降级后台；旧引擎打不开被新引擎迁移过的 `bridge.db`（`Migration(VersionMissing)`）时明确提示恢复路径并指数退避重试；控制台区分旧插件副本与已安装后台版本 | ✅ 0.3.13（引擎 0.2.55） |
| 提交信息直连不再误走公共 Tab 服务（修复经桥接生成提交信息 HTTP 525，issue #50）；历史会话图片与工具结果图片解码兼容 Cursor 客户端 `Uint8Array` 等形态，Fork 后纯文本追问不再报 `Cursor message is missing image`，prepare 阶段脱敏诊断、缺失 Blob 重试一次、历史附件不可恢复返回 `failed_precondition`（issue #48） | ✅ 0.3.5（引擎 0.2.50） |
| 分层自检（代理 / 证书 / 网关 / 模型） | ✅ 0.2.27 |
| 模型隐藏 / 搜索 / 单模型测试 | ✅ 0.2.27 |
| 最近调用接口与错误视图 | ✅ 0.2.28 |
| 代理切换后自愈（残留安装锁 / launchd 半加载 / 启动结果可见） | ✅ 0.2.49 |
| Windows 系统代理切换后桥接不再退出（按需计划任务启动） | ✅ 0.2.50 |
| Windows Agents Window 代理注入（启动入口接管 + 专用兜底） | ✅ 0.2.51 |
| Windows Agents Window 运行态诊断与 local-loop 修复 | ✅ 0.2.51 |
| 控制台 GitHub 仓库入口 | ✅ 0.2.29 |
| 一键停止并还原 Grok Build 代理 | ✅ 0.2.31 |
| Cursor CLI（`cursor-agent`）共用同一套桥接与模型 | ✅ 0.2.33 |
| Grok CLI（`grok`）模型端点注入（与 Cursor CLI 独立接管） | ✅ 0.2.52 |
| Orca 聊天接管（官方入口 + 配置兜底） | ✅ 0.2.34 |
| Orca 接管持久化与后台自动维持 | ✅ 0.2.35 |
| 参数区分组多行与 `?` 悬浮说明 | ✅ 0.2.35 |
| 参数卡片默认收起、标题显示运行模式 | ✅ 0.2.36 |
| 自动清理移出 supervisor 主进程，对话不再被保留任务卡断 | ✅ 0.2.37 |
| Grok Build 本地存储浏览 / 按类体积诊断 / 会话删除 / 压缩 | ✅ 0.2.38 |
| Grok Build 关闭后仍可浏览与删除本地存储 | ✅ 0.2.39 |
| Windows 自启动被拦截时回退注册表，setup 不再中止 | ✅ 0.2.37 |
| Grok Build 3.29+ 二进制协议编码 | ✅ 0.2.3 |
| Grok Build 3.27 本地循环开关回退 | ✅ 上游 0.2.2 |
| Agents Window（Molten）走桥接代理 | ✅ 0.2.46 |
| Statsig gate 键与客户端哈希一致（`h*31+c` 十进制） | ✅ 0.2.46 |
| Agent Review（bugbot；官方模型或指定 Magpie 模型） | ✅ 0.2.77（引擎 0.2.31；本地 review、预算档位、自定义提示词与三协议入口） |
| Remote-SSH 窗口的 Agent 经本机 Magpie 推理 | ✅ 0.2.73（命名档案写入本机路由；Private Inference 除外） |
| Tab 补全 / 行内补全 | 沿用 Grok Build 原路径 |

---

## 二、原理

### 2.1 总体架构

```text
┌─────────────────────────────────────────────────────────────┐
│ Magpie                                                      │
│  Agents 页面 ──写入──▶ ~/.config/magpie-cursor-bridge/       │
│                          connection.json                    │
│  Gateway 127.0.0.1:3425/v1（OpenAI 兼容）                    │
└──────────────────────────┬──────────────────────────────────┘
                           │ 模型目录 / 对话请求
┌──────────────────────────▼──────────────────────────────────┐
│ 后台监视器（bridge.js supervise，随登录启动）                  │
│  ├─ 每 15 秒同步 Magpie 模型目录 → effective.json            │
│  ├─ 启停原生桥接（cursor-magpie-bridge）                     │
│  └─ 备份 / 还原 Grok Build 代理设置（settings-journal.json）  │
└──────────────────────────┬──────────────────────────────────┘
                           │ spawn
┌──────────────────────────▼──────────────────────────────────┐
│ 原生桥接（Rust，hudsucker）                                  │
│  ├─ 本地 TLS 代理 127.0.0.1:58160（MITM，独立 CA）           │
│  ├─ Cursor Connect/protobuf 协议解析与转译                   │
│  ├─ Agent 循环与工具调用编排                                  │
│  └─ 独立数据库 data/bridge.db（会话、调用、检查点）            │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS（经代理）
┌──────────────────────────▼──────────────────────────────────┐
│ Grok Build（Electron）                                       │
│  settings.json: http.proxy = http://127.0.0.1:58160          │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 请求链路

1. **接管**：后台监视器把 `http.proxy` 写入 Grok Build 的 `settings.json`，并在 `settings-journal.json` 记录原始值。
2. **MITM**：Grok Build 的 HTTPS 请求经 `127.0.0.1:58160` 到达桥接；桥接用本机生成的 CA（`Cursor BYOK Local CA`）终止 TLS。
3. **路由判定**：按请求路径区分处理方式：
   - 模型目录、Statsig 配置、Composer 专属 RPC → **本地生成**；
   - `BidiAppend` / `RunSSE` → **本地 Agent 引擎**；
   - 其他非 AI 请求（用量、插件市场等）→ **原样转发 Grok Build 官方**。
4. **转译**：本地 Agent 引擎把 Grok Build 的 `AgentRunRequest` 编译成 OpenAI Chat Completions 请求，发往 Magpie 网关。
5. **回流**：Magpie 的流式响应被翻译成 `AgentServerMessage`（文本增量、思考增量、工具调用），沿 `RunSSE` 流回 Grok Build。
6. **恢复**：断开或退出时，监视器按 journal 还原代理设置；用户在期间对 `settings.json` 的其他修改会被保留。

### 2.3 Agent 循环：为什么是两个请求

Grok Build 的经典 Agent 循环不是一条长连接，而是**一上一下两条流**：

```text
Grok Build ──POST /aiserver.v1.BidiService/BidiAppend──▶ 桥接
         （上行：AgentClientMessage，含用户消息、上下文、工具结果）
                        │
                        ▼
              Agent 引擎（会话、检查点、工具编排）
                        │
                        ▼
Grok Build ◀──POST /agent.v1.AgentService/RunSSE────── 桥接
         （下行：AgentServerMessage 流，含文本/思考/工具调用）
```

- `BidiAppend` 是**无状态追加**，带 `append_seqno` 保证顺序；
- `RunSSE` 是**服务端流式响应**，客户端持续读取直到 `turn_ended`；
- 工具调用的执行方仍然是 Grok Build：桥接发出 `ExecServerMessage`，Grok Build 执行后通过下一条 `BidiAppend` 回传结果。

### 2.4 两个关键的协议细节

**（1）消息编码：`data` 还是 `data_binary`**

`BidiAppendRequest` 同时定义了两个载荷字段：

```proto
message BidiAppendRequest {
  string data = 1;          // hex 编码的 AgentClientMessage（3.28 及以前）
  BidiRequestId request_id = 2;
  int64 append_seqno = 3;
  bytes data_binary = 4;    // 原始 protobuf 字节（3.29+ 默认）
}
```

Grok Build 3.29+ 由客户端开关 `bidi_append_binary_encoding_disabled`（默认 **false**）控制，默认改用 `data_binary`。上游 0.2.2 只接受 `data`，因此会直接返回 `InvalidArgument`。**0.2.3 起两种编码同时接受**。

**（2）模型标识：hash 而不是 ID**

Grok Build 请求里的 `requested_model.model_id` 是桥接生成的 `model_hash`（如 `4dabda0dfea1a42a`），不是 `group/opus`。桥接用 `model_configs.model_hash` 查表决定本地路由还是转发官方。

### 2.5 模型目录与显示名

- 监视器每 15 秒请求 Magpie `GET /v1/models`，变化时原子写入 `effective.json`；
- 原生桥接读取 `effective.json`，在 `AvailableModels` 响应里返回 Magpie 目录；
- 默认只发布桥接自己的目录，并写入 `display_configuration` 隐藏 Grok Build 内置的 Auto 入口；
- **合并模式**（控制台「显示 Grok Build 官方模型」，默认关闭）：同一响应会先透传 Grok Build 官方目录，再追加 Magpie 目录，因此官方模型与 Magpie 模型同时可选；Magpie 模型按 `named_model_section_index` 与 `model_picker_badges` 显示为「Cursor Models」分节中的 `MAGPIE` 角标，官方模型无角标。此时 `display_configuration` 不再注入，Grok Build 的 Auto 视图随官方响应恢复。官方模型请求按 `model_hash` 查表未命中，原样转发 Grok Build 官方并按 Grok Build 订阅计费；Magpie 模型仍走本地引擎。
- **0.2.54 起**默认 `display_name` 保留 Magpie 模型名的「模型名 · 供应商」完整标签，多个供应商共用同名模型时可凭供应商区分；仅去掉末尾与模型 ID 相同的段（兼容旧目录的三段名），tooltip 仍保留完整 ID；控制台自定义显示名（别名）原样显示，不自动追加供应商：

| Magpie 名称 | 显示名 |
|---|---|
| `Opus · routing group` | `Opus · routing group` |
| `Opus · routing group · group/opus` | `Opus · routing group` |
| `Qwen4-Max-Preview · Qoder CN` | `Qwen4-Max-Preview · Qoder CN` |
| 控制台别名 `我的 Opus` | `我的 Opus` |

- **0.2.55 起**模型选择器的默认 Context 档位跟随该模型声明的上下文窗口（`effective.json` 的 `context_window_tokens`）：声明 1M 的模型默认变体为 `1m`（压缩预算约 90 万 tokens），500K 默认 `500k`，非标准窗口使用对应数值档位（如 `128000`），未声明窗口仍默认 `200k`；手动选择其他 Context 档位仍生效。升级后若旧会话的模型选择器仍显示 200K，手动切到 1M 或新开会话即可。

### 2.6 数据与安全

```text
~/.local/share/magpie-cursor-bridge/
  agent.js、package.json          # 注册到 Magpie 的稳定插件入口
  releases/版本-随机后缀/          # 完整版本目录（含下载的引擎与 bin/runtime）
  engine-cache/平台/              # 原生引擎下载缓存（激活后只保留当前版本）
~/.config/magpie-cursor-bridge/
  connection.json                 # Magpie 写入的私有连接配置（含网关 key）
  effective.json                  # 当前生效的模型目录快照
  installation.json               # 当前安装版本与 release 路径
  settings-journal.json           # Grok Build 代理恢复记录（连接时存在）
  status.json                     # 后台运行状态
  engine.log                      # 原生桥接诊断（0600，4 MiB 轮转；轻量模式仅写 error 级）
  data/ca/                        # 本机证书与私钥
  data/bridge.db                  # 会话、调用、检查点（会持续增长）
```

- 监听地址只在本机回环，不对外暴露；
- CA 与私钥仅存在本机，首次安装时请求 macOS 信任；
- 桥接只对 Grok Build 域名做协议转换，其余流量原样转发；
- `bridge.db` 会记录完整会话与调用，属于敏感数据，注意备份与清理；
- **轻量模式**（控制台可切换）把 SQLite 整体放入引擎进程内存（单连接固定池）：不创建、不写入 `bridge.db`，请求转发、工具轮次、上下文压缩与会话状态在进程内完整可用；同时关闭状态时间线，不记录请求/响应正文、首字计时与 Cursor trace（`llm_calls` 仅保留每次模型调用 `start` / `usage` / `finish` 的最小记录）；正常转发零日志，仅 error 级日志写入 `engine.log`；引擎重启后会话历史清空，旧 `bridge.db` 保留但不再增长。

---

## 三、插件使用

> 图文版完整教程（含 Magpie 基础概念、供应商维护与真实控制台截图）见 [docs/plugin-usage.md](docs/plugin-usage.md)。
>
> 使用前请先在 Magpie 中添加供应商、测试 API Key，并在 Agents 中为 Grok Build（Cursor）· Magpie Bridge 分配模型或路由组；供应商 Key 由 Magpie 保存，本插件只使用 Magpie 的本地网关与 Agent Key。

### 3.1 前置条件

- macOS（Apple Silicon 或 Intel x64）、Windows 10/11 x64，或 Linux x64/arm64（随包产物以 glibc 2.34 为基线，即 Debian 12 / Ubuntu 22.04 及以上；OpenSSL 以 vendored 方式静态链接，无 `libssl` 运行时依赖；更老的发行版可在本机运行 `scripts/build-native-linux.sh` 原生构建；需 systemd 用户实例，无 systemd 时回退为分离进程）；
- macOS：Magpie 与 Grok Build 均安装在 `/Applications`；Windows：使用默认安装位置（Magpie 在 `%LOCALAPPDATA%\Programs\magpie`，Grok Build 在 `%LOCALAPPDATA%\Programs\cursor`）；Linux：Magpie 在 `PATH` 或 `~/.local/bin`、`/usr/local/bin`、`/usr/bin`，Grok Build 安装位置不限；
- Magpie 中已配置至少一个可用模型；
- 无需安装 Cursor BYOK 或 Rust；各平台运行时都直接复用 Magpie 自带的 Bun。
- Linux 可选安装 `nss-tools`（Debian/Ubuntu 为 `libnss3-tools`）以获得用户 NSS 证书库导入；未安装时仍会写入 Grok Build `argv.json`，不影响使用。

### 3.2 安装

从 Magpie 插件页安装（推荐）——在 **Magpie → Plugins** 添加固定版本地址：

```text
github:kingchen95272025/magpie-agent-cursor-bridge-enhanced#v0.3.13
```

从 Magpie 插件页安装或升级后，插件宿主会在首次安装或版本变化时**自动执行初始化并启动后台服务**，无需先手动点「启动」；未配置供应商模型时原生引擎也会以「等待模型」就绪运行，之后在 Magpie 添加供应商并连接模型即可自动热同步。若自动初始化失败，控制台会显示失败原因，可点「启动」重试。也可以在终端手动运行一次包内初始化：

```sh
bash "$HOME/.config/magpie/plugins/node_modules/magpie-agent-cursor-bridge/setup.command"
```

本机源码安装：

```sh
cd <项目目录>
bash setup.command
```

初始化会：

1. 校验源码载荷与版本一致性，并按当前平台下载原生引擎（GitHub Release 资产）：用 `integrity.json` 的 `platforms[key]` 做 SHA-256 校验、用 `engineVersion` 校验 `--version`；源码 `bin/` 或 `engine-cache/` 中已有可信引擎时优先复用。离线/镜像安装可把资产放到 `CURSOR_BRIDGE_ENGINE_ASSET_DIR` 指定目录；
2. 复用已有证书，或在首次安装时生成本机 CA 并完成平台信任：macOS 请求系统授权、Windows 加入本机 Root、Linux 写入 Grok Build `argv.json` 并尽力导入用户 NSS 库；
3. 把完整版本目录 stage 到 `releases/0.2.46-xxxxxx`；载荷、引擎与运行时都未变化时直接复用已有目录，各平台只保留当前激活的 release；
4. 把 `~/.local/share/magpie-cursor-bridge` 注册为本地 Magpie 插件；
5. 停止旧后台、切换服务定义（LaunchAgent / 启动文件夹或 Run 注册表项 / systemd 用户单元）、启动新后台。

> 首次初始化会下载 gzip 压缩后的当前平台引擎（约 11.6–14.6 MB，解压后约 33.7–44.0 MB，视平台）；下载失败时安装器会打印资产 URL 与离线目录提示。引擎按 `engineVersion` 命名缓存，插件升级但引擎未重建时不会重复下载。

完成后在 **Magpie → Agents** 选择 **Grok Build（Cursor）· Magpie Bridge** 和一个模型，再重启 Grok Build。也可以直接在插件控制台的「连接模型」卡片中从 Magpie 模型目录选择并点「连接模型」：控制台会调用 Magpie 的 agent 接口写入连接，模型随后自动同步到 Grok Build 菜单（引擎已在运行，无需重启）。**尚未配置供应商或未选择模型时，桥接仍会启动原生引擎并挂好代理，状态显示「等待模型」，这不是故障**；之后配置并连接模型，数秒内自动变为「已连接」。

Windows x64 不必使用终端：从 Magpie 插件页安装或升级后会自动调用 `install.js setup` 初始化并启动；需要手动重试或修复时，在 Magpie 的 **Grok Build（Cursor）· Magpie Bridge** 行菜单打开「桥接控制台」，点「启动」即可，等价于在包目录执行 `node install.js setup`。Windows 的差异：

1. 随包引擎只把 **LocalMachine Root** 里的证书视为已受信任，因此证书会加入本机「受信任的根证书颁发机构」，首次启动弹出一次 UAC 管理员确认；之后不再询问。若取消授权，控制台会提示证书未受信任。0.3.8 起可在控制台点「安装证书」单独重试该步骤（Magpie 已以管理员运行时直接调用 `certutil`，否则仍弹出一次 UAC），失败时输出 PowerShell/certutil 的具体原因与手动导入命令。0.3.10 起 PowerShell、`certutil`、`reg` 均按 `%SystemRoot%\System32` 下的绝对路径查找（PowerShell 在 `System32\WindowsPowerShell\v1.0`，不依赖插件宿主 PATH），本机 Root 信任回读改为读取注册表 `HKLM\SOFTWARE\Microsoft\SystemCertificates\Root\Certificates\<SHA1>`。
2. 登录自启优先写入 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\local.magpie.cursor-bridge.vbs`（通过 WScript 隐藏窗口启动），普通用户即可安装与卸载。若该文件被安全软件拦截/删除，安装器会改用 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 注册表项，命令指向安装目录下同样隐藏窗口的 `supervisor-launch.vbs`；两种方式都不可用时只提示警告并继续启动后台，setup 不会失败。重跑 setup 或点「启动」会重新尝试启动文件夹方式并清理兜底项。
3. 控制台「启动 / 重启」通过按需计划任务 `local.magpie.cursor-bridge.supervise.<用户名>` 拉起后台，任务动作用隐藏窗口的 WScript 运行 supervisor。Magpie 在系统代理变化时会更换插件宿主进程并结束旧宿主的进程树；直接由控制台派生的 supervisor 会随之退出（issue #18），计划任务由 Task Scheduler 服务托管，不受影响。计划任务仅用于启动，不是登录自启；被安全软件或组策略拦截时回退为直接启动，setup 输出会说明原因。卸载会同时删除计划任务与启动脚本。
4. 安装目录为 `%LOCALAPPDATA%\magpie-cursor-bridge`，`releases\` 下只保留当前版本，旧版本在每次「启动」后自动清理。
5. 若 Magpie 插件列表里同时登记了本仓库路径和 `%LOCALAPPDATA%\magpie-cursor-bridge` 两份，请移除其中一份；重复登记会让两个控制服务争用同一端口。安装器检测到重复时会给出提示，但不会擅自删除登记。
6. Magpie 的 Agent 沙箱在 Windows 下拿不到进程环境，`connection.json` 实际由 Magpie 展开 `~` 写入 `%USERPROFILE%\.config\magpie-cursor-bridge\`；后台会同时读取该位置与 `%APPDATA%\magpie-cursor-bridge\`，无需手动复制。后台状态、数据库与 release 仍在 `%APPDATA%` / `%LOCALAPPDATA%`。
7. Agents Window 的环境注入不走 shell rc（Windows 不解析登录 shell 环境），而是接管当前用户「开始」菜单中的 Grok Build 快捷方式：`wscript.exe` 运行隐藏启动器，启动器每次启动时读取桥接维护的 `agent-env.cmd` 并注入代理/证书变量后再启动 Cursor.exe。首次安装后请从「开始」菜单启动 Grok Build；任务栏固定项与桌面快捷方式不会被改写（详见 3.11）。

Linux x64/arm64 安装或升级后同样会自动初始化并启动；需要手动重试时可在控制台点「启动」或在包目录执行 `bash setup.command`。Linux 的差异：

1. 后台由 **systemd 用户单元** `~/.config/systemd/user/local.magpie.cursor-bridge.service` 守护（`Restart=on-failure`，登录自启），日志追加到 `supervisor.log` / `supervisor-error.log`，也可用 `journalctl --user -u local.magpie.cursor-bridge` 查看。
2. 当 `systemctl --user` 不可用（容器、未启用 systemd 的 WSL、精简发行版）时，安装器**回退为分离进程**立即启动 supervisor，并保留单元文件；下次登录若 systemd 用户实例可用，会自动接管。控制台「后台服务」此时显示「ready」或「stopped」，实际运行状态以「后台监视器」的 PID 为准。
3. 证书信任全程**不需要 root**：安装器把 CA 路径写入 Grok Build 的 `~/.config/Cursor/argv.json`（`certificate-authority`），并在检测到 `certutil` 时导入用户 NSS 库 `~/.pki/nssdb`；两者任一成立，随包引擎即认为 CA 已受信任。若还需系统级信任，按安装日志最后一行提示执行一次 `sudo cp ... && sudo update-ca-certificates`（Debian/Ubuntu）或 `sudo update-ca-trust extract`（Fedora/RHEL/Arch）。
4. 安装目录为 `~/.local/share/magpie-cursor-bridge`，每次 setup 只保留当前 release；旧版本在激活成功后自动清理。
5. Grok Build 需要**重启一次**才能读取新的 `argv.json` 与模型目录；若模型菜单仍为空，先确认 `~/.config/Cursor/User/settings.json` 的 `http.proxy` 已由桥接写入。

> 若同时装有上游 GitHub 插件，请先移除，避免两个同名 agent 争用连接：
>
> ```sh
> magpie plugin rm github:nodlles/magpie-agent-cursor-bridge
> ```

### 3.3 连接与断开

```sh
magpie cursor-bridge group/opus     # 连接并选择模型
magpie cursor-bridge default        # 断开，Grok Build 恢复原代理
```

断开后 Grok Build 回到原来的模型来源；重新连接即可再次接管。连接状态可在 Magpie → Agents 或 `status.json` 查看。

### 3.4 切换模型

- 在 **Grok Build 模型菜单** 或 **Magpie Agents 页面**切换；
- Magpie 中当前选中的模型会排在列表首位；
- 新增模型后桥接会在 15 秒内同步，Grok Build 菜单可能需要重新打开才能看到；
- 已有聊天若仍显示 Auto，手动改选一次即可；
- 在控制台「显示 Grok Build 官方模型」开启后，菜单会同时列出 Grok Build 官方模型与带 `MAGPIE` 角标的 Magpie 模型：官方模型按 Grok Build 订阅计费，Magpie 模型按 Magpie 计费；关闭后恢复为只显示 Magpie 模型。切换开关会就地重启引擎（通常 3–4 秒，代理端口不变），当前对话可能中断一次；切换后若菜单未变化，重新打开模型选择器，仍不更新时重启一次 Grok Build。

### 3.5 控制台（Agent 行菜单）

Magpie 的代理卡片内部是内置 UI，插件无法把控件插进那张卡片。本插件通过 Magpie 的 **Agent 行菜单**提供入口（Magpie 0.1.3830 实测）：

- 在 **Grok Build（Cursor）· Magpie Bridge** 行的把手（或右键）选择「桥接控制台」；侧栏「插件」组也会出现同名页面。
- Agent 行与侧栏页使用 Grok Build（Cursor）官方图标（`ui/cursor.svg`，沿用原图标）。
- 打开后跳转到本机控制台 `127.0.0.1:3580`（首次进入的引导页可修改端口）。
- `magpie.actions` 的菜单项对全部 Agent 行生效；从其他 Agent 行打开时会提示该入口只服务于 Grok Build（Cursor）· Magpie Bridge。

控制台提供：

- **启动**：macOS / Linux 运行 `bash setup.command`（校验包、stage 新版本、切换 LaunchAgent 或 systemd 用户单元）；Windows 运行 `install.js setup`（写入启动文件夹或 Run 注册表项、结束旧后台、经按需计划任务启动新后台）。首次安装或插件升级后会自动执行一次，无需手动点击；手动点「启动」用于重试或修复
- **停止**：停止 supervisor 与原生引擎、还原 Grok Build 代理设置；不卸载服务、不删除数据，再次点「启动」即可恢复
- **状态**：macOS / Linux 为 `bash setup.command status`，Windows 为 `install.js status`，同时刷新运行概览
- **重启**：终止 supervisor 与原生引擎后重新执行「启动」；macOS 额外 `launchctl bootout`，Linux 额外 `systemctl --user stop`
- **强制重置**：桥接无法启动时的兜底按钮，弹窗确认后执行：停止后台服务（macOS `launchctl bootout`、Linux `systemctl --user stop`、Windows 结束计划任务与进程）→ 扫描并结束所有来自本桥接 release 目录的残留 supervisor / 原生引擎进程（pid 文件丢失也能清理）→ 把 `status.json`、`effective.json`、`agent-env`、`settings-journal.json`、`supervisor.lock` 备份到 `~/.config/magpie-cursor-bridge/backups/reset-<时间戳>/` → 尽力还原 Grok Build 的代理设置（`settings.json` 本身语法损坏时不阻塞启动，只给出提示）→ 删除上述运行态文件 → 重新执行「启动」。模型连接（`connection.json`）、可编辑参数（`bridge-settings.json`）、数据库与日志都会保留
- **运行模式**：默认模式 / 轻量模式。轻量模式让原生引擎使用进程内存中的单连接 SQLite，不写 `data/bridge.db`；同时不写 `timeline.json` 与 Windows 控制台镜像日志，关闭调用明细与 Cursor trace（仅保留每次模型调用最小用量记录），正常转发零日志、仅错误级日志写入 `engine.log`，只保留核心转发与压缩估算锚点。切换后 supervisor 在 2 秒内自动重启引擎，当前对话可能中断一次。轻量模式会沿用上次的代理端口（端口占用时回退随机），避免 Grok Build 因端口变化而需要重启。
- **可编辑参数**：折叠卡片，默认收起，点击标题或右侧箭头展开；收起时标题右侧显示当前运行模式（如「默认模式 · 展开编辑」）。展开后按「运行与引擎 / 接管与集成 / 模型与日志 / 数据保留」四组多行排列，每项旁的 `?` 悬浮显示说明、点击可固定（再点或点击空白处关闭）。参数包括模型目录同步间隔（默认 15 秒）、网关断线容错（默认 60 秒）、引擎日志上限（默认 4 MiB）、调用日志保留（默认 7 天，0=不自动清理）、历史会话保留（默认 0=不自动清理）、接管 Orca 聊天（默认开启）、显示 Grok Build 官方模型（默认关闭），写入 `~/.config/magpie-cursor-bridge/bridge-settings.json`。运行模式与同步间隔、容错在下一轮循环生效（模式变更会重启引擎）；日志上限在下次后台启动时生效；保留策略由 supervisor 启动独立子进程后台分批执行，数据库操作不占用主循环、不中断对话、不执行 VACUUM，结果写入 `retention.json` 并显示在控制台「自动清理」一栏。`orcaTakeover` 是持久意图：保存后立即应用，Orca 运行中则在它退出后由 supervisor 自动完成，重跑 setup 也遵循该值。
- **模型显示名、顺序、隐藏与请求格式**：控制台独立的「模型显示名」折叠卡片（默认收起，展开才读取模型目录）中，每个模型一行：拖动行首 `⋮⋮` 调整顺序、勾选「菜单」决定是否在 Grok Build 中显示、填写显示名、选择请求格式（未设置 / OpenAI chat-completions / Responses / Anthropic）、行内「保存」只更新该行名称；「测试」向 Magpie 网关发送一条极短请求并显示延迟；顶部搜索框可按模型 ID 或名称过滤；底部「保存全部」一次保存名称、顺序、隐藏项与请求格式。表格行顺序按 `modelOrder` 渲染（与 Grok Build 菜单一致，未列入的按目录顺序跟随）；不在 Magpie 已选/连接目录（`pickedModels`）中的模型显示「未连接」徽标，不会出现在 Grok Build 菜单，需先在 Magpie 的 Agents 页面为 Grok Build 勾选；Grok Build 自带 Settings → Models 的开关是 Cursor 本地状态，独立于本卡片的「菜单」勾选（关闭的模型会被 Cursor 排到列表末尾并隐藏）；当前连接选中的模型作为默认模型（引擎 0.2.32 起通过显式默认模型提供，不再强制排在菜单第一位）。配置写入 `bridge-settings.json` 的 `modelNames`、`modelOrder`、`modelHidden` 与 `modelEndpoints`，只影响传给引擎的目录，模型 ID、路由、计费与连接语义不变；请求格式未设置时保持桥接默认（OpenAI Responses 协议），只有显式选择后才改变该模型的协议；选择 Anthropic 时桥接只做协议映射，不额外附加 thinking 或 effort，思考档位仍由 Cursor 请求决定；模型 ID 由请求 URL 参与计算，切换请求格式后会重新生成该模型的 ID，保存后需到 Grok Build（Cursor）的模型菜单刷新列表，并在新会话中重新选择模型，否则会出现 Unknown model ID；当前选中的模型即使被隐藏也始终保留，避免路由失效。保存后 supervisor 更新 `effective.json`，引擎热更新模型目录，约 2–4 秒生效。
- **快捷入口**：配置目录、数据目录、诊断目录、`engine.log`、`supervisor.log`、`supervisor-error.log`、安装目录、插件目录。
- **日志与诊断**：折叠卡片可读取三类日志的尾部（100–1000 行），按证书、端口、网关、协议、连接停滞、路由等待超时、启动超时、代理改动归类并给出操作建议；Windows 后台没有控制台，supervisor 的启动、重启、网关告警与错误会镜像写入 `supervisor.log` / `supervisor-error.log`（4 MiB 轮转），同样可在此读取；「导出诊断包」把状态、设置、版本、平台、保留结果、脱敏日志、**重连/状态时间线**（`timeline`）、**Remote-SSH 状态**（`remoteSsh`）与**请求/会话/工具调用关联摘要**（`associations`，从引擎日志提取 `request_id` / `conversation_id` / `model_id` / `action` / `outcome` / `tool_call_id`）写入 `data/diagnostics/diagnostics-<时间>.json`，并返回文件路径。
- **Grok Build 存储**：折叠卡片浏览 Grok Build 自己的 `globalStorage/state.vscdb`（不是桥接的 `bridge.db`），用于查清几十 GB 的库到底花在哪里。概览显示文件 / WAL / 页数 / 空闲页与会话总数；会话列表按 `composerHeaders` 的索引读取，可按项目（`workspaceStorage/*/workspace.json` 映射到真实路径）、主会话 / 子代理 / 归档筛选，可按最近 7 天 / 1 个月 / 3 个月 / 半年 / 一年、早于 7 天 / 1 个月 / 3 个月 / 半年或自定义起止日期筛选，也可按已命名 / 未命名与 agent / chat / multitask 模式筛选；筛选区带标签、统一外观并可一键重置，默认每页 10 条（可选 10 / 20 / 50 / 100），分页显示「第 X / Y 页」；每行显示 8 位会话 ID（悬停看完整值）与会话体积（列表先渲染，体积随后一次请求合并计算并缓存 5 分钟，不阻塞浏览）；点击「打开」在弹窗中以 Grok Build Chat 式布局查看会话（用户消息气泡、助手正文、工具单行摘要）：按 `bubbleId:<composerId>:` 前缀读取消息，流式快照（`/s:<n>`）只计数不列出，Agent 工具调用（`call_*`）默认以单行「动词 + 目标」显示（读取 文件名、搜索文件 glob、执行命令 命令行、子代理 描述），点击展开参数与结果，取消「显示工具调用」可只看对话；不设分页，滚动到底自动追加，首屏不足一屏时自动补足；点击「查看原文」在弹窗中查看格式化 JSON（单条服务端截断 512 KB）。体积诊断按 Grok Build 官方的 8 个前缀类别统计，**打开面板不会扫盘**：小类点击即精确统计，`Agent 内容块 / 会话数据 / 消息正文 / 文件检查点` 默认用 1/16 十六进制分桶采样估算（约 15–30 秒），也可选择精确统计（内容块类可能数分钟），结果缓存 2 分钟。会话列表支持勾选（含全选当前页）后批量删除，也可按当前筛选「删除筛选结果」（单次上限 100 个会话）；删除前弹窗会统计行数、体积、数据库大小与磁盘可用，并要求勾选「已完全退出 Grok Build」加输入「删除」确认，服务端还会再检测一次 Grok Build 进程，运行中直接拒绝。删除范围只限会话自身的数据键（含消息、检查点、请求上下文、代码差异与 `composerHeaders` 行），不触碰 `agentKv:blob`；空间需要「清理与压缩」中的 VACUUM 才会释放，执行前校验临时空间并在完成后显示释放量。卡片底部的「官方清理入口」列出 Grok Build 命令面板中的 `Developer: Delete Old Chats`、`Developer: GC Agent KV Blobs`、`Developer: Reclaim Free Space` 并说明其保护范围，本面板不代为执行官方命令。浏览与统计优先用 `-readonly` 连接：Grok Build 运行中可直接查看；Grok Build 退出后其 `-wal` / `-shm` 会被清理，此时自动回退为带 `PRAGMA query_only` 的只读语义连接（语句层拒绝任何写入），因此关闭 Grok Build 后仍能浏览、选择并删除会话。删除与压缩是显式写操作，执行前强制检测 Grok Build 进程，运行中直接拒绝。
- **最近调用**：`GET /api/calls?limit=25&errors=1` 读取 `llm_calls` 最近 25/50/100 条，返回时间、模型、状态、耗时、token（入/出/总）与脱敏错误摘要；只读查询走 `created_at_ms` 索引，不扫描请求正文。控制台不展示该数据，需要时直接调接口。
- **版本更新**：控制台「检查更新」每次点击都强制查询 GitHub latest Release（10 秒内重复点击复用结果），结果统一用弹窗展示——已是最新、发现新版本或检查失败，均不再走顶部信息条。弹窗以「当前版本 → 最新版本」对比显示，并带发布日期；发现新版本时点「立即升级并重启」，源码安装（origin 匹配本仓库）会执行 `git fetch` + `--ff-only` 合并 tag + `setup.command` 自动重启后台，失败原因显示在弹窗内，`--ff-only` 遇到本地改动冲突会拒绝合并而不是覆盖。其他安装方式提供 Release 页面入口。GitHub API 限流或不可达时自动回退到 Release 网页重定向取版本号，不消耗 API 配额；版本比对只看当前运行实例与 GitHub Release，不读取插件市场索引。
- **分层自检**：同卡片中的「运行自检」依次检查插件版本、Magpie 连接、引擎 PID、代理端口、MITM 证书链路、网关目录，以及可选的极短模型请求（默认勾选，可能计费）。结果以检查表显示并给出失败层；它覆盖到模型层，Grok Build 的 Bidi/RunSSE 原生往返仍由构建侧的 `magpie_smoke` 示例覆盖。
- **Grok Build 版本**：控制台读取本机 Grok Build 安装版本，与已实测范围 3.28.x–3.35.4 比较；超出范围显示「未验证」并提示先运行自检。

控制服务只监听 `127.0.0.1:3580`（可在引导页修改，约 2 秒切换），每次启动生成随机口令，并校验 `Host` 与 `Origin`。它由 Magpie 插件宿主拉起，**后台桥接停止时仍能点「启动」**。`magpie web`（浏览器远程）下无法访问本机环回地址，控制台不可用。顶部「刷新页面」右侧的 GitHub 链接通过本机默认浏览器打开本项目仓库；地址取自 `package.json` 的 `homepage` / `repository`，未配置时自动隐藏。

> 从旧版本升级后，需要在 Magpie 插件页**关闭再开启**本插件（或重启 Magpie），宿主才会加载新的 `control/host.js`、页面与菜单清单。

### 3.6 状态与日志

```sh
bash setup.command status    # 输出 status.json 原文
```

典型的 `status.json`：

```json
{
  "version": "0.3.9",
  "state": "connected",
  "mode": "lite",
  "engineMode": "lite",
  "model": "group/opus",
  "models": 4,
  "proxy": "http://127.0.0.1:58160",
  "backend": "http://127.0.0.1:53902",
  "pid": 32668
}
```

`state` 取值：`connected` / `disconnected` / `paused` / `error` / `stopped`。`mode` 是控制台保存的运行模式，`engineMode` 是当前引擎实际使用的模式；两者短暂不一致表示切换尚未完成。

排障时优先查看：

- `~/.config/magpie-cursor-bridge/engine.log`（原生桥接诊断；0.2.7 起默认记录 `info` 级事件，可用 `RUST_LOG=cursor_server=debug` 提高详细度；轻量模式仅保留 error 级日志）
- `~/.config/magpie-cursor-bridge/supervisor-error.log`
- `~/Library/Application Support/Cursor/logs/<时间戳>/`（Grok Build 侧）

### 3.7 更新

```sh
cd <项目目录>
bash scripts/build-native.sh      # 重新编译原生桥接（约 3 分钟）
bash setup.command                # stage 新版本并切换后台
```

只改 Agent / JS 文件不足以替换正在运行的后台，必须重跑 `setup.command`。若 Magpie 提示 agent 已断开，执行 `magpie cursor-bridge group/opus` 重连。

### 3.8 卸载

```sh
bash setup.command uninstall
```

会停止后台、还原 Grok Build 代理、从 Magpie 移除本地插件。**证书、`data/` 与恢复记录会保留**，便于日后重装。

### 3.9 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| Composer 提示 “Connection stalled” | 协议不兼容（如 3.29+ 的 `data_binary`） | 确认运行版本 ≥ 0.2.3 |
| Remote-SSH 窗口能选 Magpie 模型，发送后一直等待或报 `ECONNREFUSED 127.0.0.1:<代理端口>` | 远端 Agent Host 访问了服务器自己的回环地址 | 检查 [Remote-SSH 本机路由](#312-remote-ssh-本机路由)，在远程 IDE 窗口运行 `Developer: Reload Window` |
| 独立 Agents Window 连接 Remote-SSH 后选 Magpie 模型报 `Unknown model ID` / `AI Model Not Found` | 远端智能体主机在服务器上直连 Cursor API，不读取 IDE 的 `remoteInferenceRoute` | 展开控制台「Remote-SSH（独立 Agents Window）」卡片启用对应主机并完全退出重开 Agents Window；详见 [3.13 节](#313-独立-agents-window-的-remote-ssh-本机路由)；密码/2FA 主机可按该节手动配置 |
| 模型菜单为空 | 目录未同步 / Magpie 网关不可达 | 查 `status.json`、`engine.log`，确认 Magpie 在运行 |
| 选 Magpie 模型后必然失败：`llm_calls` 是 49–63 ms 的 502（空响应体），Magpie `usage.jsonl` 零记录 | 引擎发往本机 Magpie（`127.0.0.1:3425`）的请求被系统代理（Clash/mihomo 等）劫走；Rust 客户端没有浏览器的隐式 loopback 例外 | 升级到 0.2.66+ 并**重启桥接**（引擎子进程只在启动时读取环境变量），引擎会带上 `NO_PROXY=127.0.0.1,localhost,::1`。仍复现时用 `RUST_LOG=debug` 启动引擎，检查是否出现 `proxy(...) intercepts 'http://127.0.0.1:3425/'` |
| Grok Build 订阅的 Claude 等官方模型不在菜单里 | 「显示 Grok Build 官方模型」默认关闭，桥接只发布 Magpie 目录 | 控制台 → 可编辑参数 → 接管与集成 → 显示 Grok Build 官方模型 → 开启；引擎重启后**完全退出并重启 Grok Build**（仅重载窗口不够） |
| 为什么 Grok Build 的请求是 HTTP/1.1？能改回 HTTP/2 吗 | 控制台「可编辑参数 → 运行与引擎 → 请求协议选择」默认「自动」：不改写 Cursor 两键、也不强制服务端配置，跟随 Grok Build 默认（3.34+ 实测为 HTTP/2）；需要兜底时可显式选择「HTTP/1.1（SSE）」。「HTTP/1.0（轮询）」走 `RunPoll`，旧版客户端不支持轮询时自动回退 HTTP/1.1 SSE。引擎 0.2.31 已支持 h2 双向流 `AgentService/Run`（含 gzip Connect 帧）、`RunPoll` 与上游 h2 透传 | 切换动态生效，无需手动重启：控制台写入设置键后扩展宿主热切换传输，桥接自动重载 `grok-agents` daemon（约 2–4 秒）；在 Grok Build 设置中切换 HTTP Compatibility Mode 也会被自动采纳并同步到控制台与后台，引擎始终跟随客户端、不因协议切换重启。控制台「请求协议」读取 3.34+ 结构化日志、`grok-agents` daemon 日志与旧版 Agent Host 网络日志，显示实际协议、原因与数据来源（两者不一致时以 daemon 启动参数为准） |
| 新版 Grok Build（3.34.23 / 3.35.4）一直停在「正在重新连接…」，Magpie 只看到被取消的 499 请求 | 客户端在 HTTP/1.1 兼容模式下把 `AgentService/Run` 改走 Agent WebSocket（`wss://api2.cursor.sh/agent/v1/run`），旧引擎未拦截，升级被转发到 Cursor 官方 | 升级到 0.2.86（引擎 0.2.37）；临时可把「请求协议选择」改为「HTTP/2」并重启引擎，完全退出并重开 Grok Build |
| 开启「显示 Grok Build 官方模型」后仍只有 Magpie 模型 | Grok Build 未登录、官方目录请求失败或离线，已回退本地目录 | 确认 Grok Build 已登录且能正常使用官方模型；查看 `engine.log` 中的 `Cursor catalog upstream unavailable` / `merge failed` |
| 官方模型与 Magpie 模型如何区分计费 | 官方模型无角标，按 Grok Build 订阅计费；Magpie 模型带 `MAGPIE` 角标，按 Magpie 计费 | 以菜单中是否带 `MAGPIE` 角标为准；不确定时先切到 Magpie 模型 |
| 关闭官方模型后 Auto 消失 | 桥接目录模式会隐藏 Grok Build 内置 Auto | 属预期；需要 Auto 时开启「显示 Grok Build 官方模型」 |
| 控制台点「保存」没有任何反应（尤其是在 Magpie 内嵌页中） | Magpie 用 `sandbox="allow-scripts"`（不含 `allow-forms`）承载插件页面，浏览器会跳过表单提交、`submit` 事件不触发；0.2.40 及更早的保存按钮依赖表单提交 | 升级到 0.2.41+ 并刷新控制台页面（旧页面仍是旧按钮）；按钮已改为普通点击事件，回车也可保存 |
| 在 Magpie 内嵌控制台点「端口设置」后页面空白/连接失败；在独立浏览器里点它只返回上一页 | Magpie 插件页是 sandbox iframe，跳到 `127.0.0.1` 后在 Windows 变成跨源 OOPIF，`history.back()` 返回 `wails.localhost` 的插件页会走网络并报 `ERR_CONNECTION_REFUSED`；独立浏览器没有上一条插件页历史 | 升级到 0.2.87+：「端口设置」改为页内弹窗说明，在 Magpie 的插件选项/插件页的端口设置卡片中修改 `controlPort`；临时可直接用浏览器打开 `http://127.0.0.1:3580/` |
| Run Mode 选择 Auto-Review 后所有动作都要求手动审批（未订阅 / 官方分类器不可用） | 默认使用 Cursor 官方分类器，未订阅 / 401 / 超时会按 fail-closed 转手动审批，不会自动放行 | 先看手动审批卡片上的原因（分类来源 / 超时 / 鉴权失败等）与耗时；在控制台「Auto-Review」卡片可调高分类超时（如 30 秒）、开启备用 Magpie 审核，或把分类器来源改为「Magpie 模型」并选择模型后保存，引擎自动重启生效 |
| Auto-Review 官方分类器偶尔超时后转手动审批，分不清是超时、鉴权失败还是被拒绝 | 0.2.95 及以前官方分类器固定 10 秒超时（发送与读响应各算一次）、失败不重试，任何失败都显示同一句通用英文文案 | 升级到 0.2.96（引擎 0.2.43）：控制台「Auto-Review」卡片可设官方 / Magpie 分类超时（默认 15 秒，5–120 秒）、瞬时失败重试一次（默认开启），并可显式启用备用 Magpie 模型复核（仅在官方超时 / 网络 / 5xx / 空响应等未给出结论时触发，明确放行或拒绝不覆盖）；失败的手动审批原因会写明分类来源、失败类型与耗时（issue #44） |
| Auto-Review 超时转手动审批后聊天面板停在「Taking longer than expected…」看不到批准/拒绝按钮；会话恢复后同一命令又被重新审核并再次超时 | 0.2.96 及以前：手动审批请求已送达客户端并登记为阻塞待决策（无障碍提示「Agent needs your approval to run…」），但按钮显示受客户端渲染与会话恢复状态影响；会话恢复（Resume）时引擎会重新执行整轮 pending 工具调用，再次调用分类器并可能再次超时、对同一 tool_call_id 重发审批请求 | 升级到 0.2.97（引擎 0.2.44）：恢复重放同一 pending 调用时复用原审批决定（不再重复分类 / 二次超时），并新增「恢复重放」「审批请求已下发」日志；控制台「Auto-Review」卡片的「普通手动审批兼容（实验）」开启后，分类失败转手动审批时不再附带分类原因（不写 smart_mode_approval），可用于与客户端对证按钮是否显示；若仍不显示，请附客户端日志到 issue #44 |
| 后台任务完成前后发送新指令或「继续」，前台长时间停在「Taking longer than expected…」、缺工具卡，后台工具仍在执行 | 0.2.97 及以前引擎：无 parent headers 的客户端派发后台完成会作为独立 root Run 执行（`rejecting bidi append with incomplete parent headers` 是预期回退，不是根因）；HTTP/2 同 request_id 第二流 seqno 从 0 重置被静默丢弃、无模型首帧流在 peek 循环挂起，跨 transport 的排队续聊/InjectContextAction 只查本地 generation 或 expected_run_id 不匹配时直接拒绝，导致前台消息未成为 Run 且不落库 | 升级到 0.2.98（引擎 0.2.45）：HTTP/2 使用 transport 级单调 seqno 无模型首帧 500ms 有界回退本地；非 owning transport 的续聊转发到活跃 Run，同会话 InjectContext 重定向并按 id 去重，queued/delivered/rejected/appended 状态同时回发来源流；后台完成日志改为 info；若仍复现，请附 18:01–18:13 脱敏引擎日志（含 request_id 的 action/forward/retarget 行）到 issue #45 |
| 旧 Run 取消后新请求带旧 run_id 恢复 pending 工具轮、前台追问无回复，或点击 Stop 后后台仍继续生成模型请求与工具轮 | 0.2.98 及以前引擎：`compile::action` 只识别 4 种动作，RunRequest 携带 `InjectContextAction` / `StartPlanAction` 等追问动作会落入默认分支被当作 Resume，重放 `conversation_state.pending_tool_calls` 并丢弃追问；`CancelAction` 在不带会话绑定的流上被静默丢弃，且 RunRequest 携带取消也被误当 Resume；迟到工具结果缺少运行态校验；日志只显示 `action=other` 且不记录模型上下文是否包含追问 | 升级到 0.2.99（引擎 0.2.46）：InjectContext / StartPlan / SubscriptionNotification 按新 turn 编译并由模型上下文纳入日志确认；仅 Resume/无动作/GoalContinuation 重放 pending 工具轮，未支持动作显式报错；取消支持旧 request/run id 别名跨 transport 转发并补全取消原因与丢弃原因日志；停止后迟到工具结果忽略；诊断包 `associations` 汇总每请求的 actions / injectionIds / 取消路由与模型上下文次数；日志关键字见 issue #46/#47 回复 |
| 0.3.1 仍出现：Stop 后追问无回复 / 长时间停在 `Planning next moves` 且旧任务仍在执行；Stop 后旧 Shell 工具被重放；lite 模式出现 `no such table: runs / conversation_checkpoints` | 0.3.1（引擎 0.2.48）及以前：取消未结清 pending 工具轮、Resume 无条件重放已派发的副作用调用且无超时；用户消息/注入投递以 Running 阶段为前提、被拒绝的 `injection_id` 占去重名额、closing 入队的 pending 无人消费；lite 单连接内存库被 SQLx 重建后变成空库 | 升级到 0.3.2（引擎 0.2.49）：取消即结清为 interrupted；Resume 仅在纯只读时重放，副作用调用用 store/客户端结果结清并有 120 秒看门狗；投递与 pending 自动消费；lite 使用命名共享内存库 + 锚点连接；lite 模式取证可设 `CURSOR_BRIDGE_LOG_FILTER=cursor_server=info` 后重启桥接；日志关键字见 issue #45/#46/#47 回复 |
| Magpie 内打开桥接控制台空白，但浏览器打开 `http://127.0.0.1:3580/` 正常 | 控制服务正常，问题在 Magpie 插件页 iframe 的加载/渲染；可能是首次打开等待插件宿主、WebView2 profile/环境变量异常，或点过「端口设置」后返回失败 | 先等 10 秒看是否出现「页面停止工作」；完全退出重开 Magpie；确认没有异常的 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`；升级 0.2.87+ 后在 `app.log` 搜索 `[cursor-bridge-control] console page requested` 确认内嵌页是否请求到控制服务；临时直接用浏览器控制台 |
| Windows：保存时提示「文件正被其他程序占用」 | 后台每 2 秒轮询设置文件，杀毒扫描或句柄滞留会让替换瞬间失败 | 0.2.41+ 已自动重试；仍失败时稍后重试，或把安装目录加入杀毒软件排除项 |
| 切换「显示 Grok Build 官方模型」后短暂断流 | 切换会就地重启引擎（约 3–4 秒），进行中的对话可能中断一次 | 属预期；等状态卡片「模型目录」不再显示「切换中」后继续对话 |
| 提示未登录 / `ERROR_NOT_LOGGED_IN` | 非 AI 请求被转发到 Grok Build 官方，属预期 | 忽略；不影响 Agent 对话 |
| 修改代理后桥接暂停 | 检测到外部程序改动 `http.proxy` 或 `http.noProxy` | 在 Magpie 中断开后重新连接；连接期间不要手动修改这两个键，尤其不要清空 `http.noProxy` 的桥接过滤结果 |
| 更新后仍是旧行为 | 后台未切换 | 重跑 `setup.command`，必要时重启 Grok Build |
| 切回官方模型 / 混用模型继续对话时报 `System message content must be a string, got array` | 旧版引擎（0.2.39 及以前）把 checkpoint 的 system 消息写成数组 | 升级到 0.2.90（引擎 0.2.40）；旧的受影响会话先用任一 Magpie 模型发送一轮（如「继续」）刷新 checkpoint，再切回官方模型；新建会话无需额外操作 |
| 点「停止」后官方模型仍反复重连，或登录环境仍带旧桥接代理 | 0.2.90 及以前强杀 supervisor 时 `agent-env` 未清理，`agents-window` 钩子继续注入旧 `HTTPS_PROXY` | 升级到 0.2.91；临时可删除 `~/.config/magpie-cursor-bridge/agent-env` 后完全退出并重新打开 Grok Build |
| 重启桥接/引擎或断线后，旧窗口的旧会话一直停在「Planning next moves」且只能点 Stop | 引擎的路由表只在进程内存里；旧会话续接的 `RunSSE/RunPoll` 带的是旧 `request_id`，0.2.40 及以前的引擎会无限等待路由，不返回任何响应（新窗口/新分支因发出新的 `BidiAppend` 仍正常） | 升级到 0.2.92（引擎 0.2.41）：20 秒内等不到 `BidiAppend` 时返回 Connect `not_found` 结束帧，客户端结束该轮并允许重新发送；控制台「日志与诊断」会显示「路由等待超时」提示，诊断包含 `timeline` / `associations` 可核对是哪次重启 |
| 开启「显示 Grok Build 官方模型」后，启动桥接时选中的官方模型回到 Auto、手动关闭的官方模型又重新出现 | 官方目录上游暂时失败时，0.2.41 及以前的引擎会回退「仅本地目录」的 200 响应；Cursor/Grok Build 会删除目录中缺失模型的禁用偏好（`modelOverrideDisabled`），并把不在目录中的选中模型回退为 Auto。此外 Magpie 显示名与官方同名时，菜单与 Settings → Models 会出现两个同名项，容易关闭一个却仍看到另一个 | 升级到 0.2.93（引擎 0.2.42）：缓存最近一次成功的官方目录，上游失败/5xx/429 时合并缓存而非返回纯本地目录（401/403 不读缓存）；控制台「模型显示名」已提示自定义显示名避免与官方同名。已丢失的禁用偏好需在目录恢复后重新关闭一次 |
| Magpie 切到浅色后已打开的桥接控制台仍显示深色（或反向切换不跟随） | 0.2.93 及以前控制台只在首次跳转时从 URL 读取 `theme`/`tokens`，不监听宿主后续的主题变化，刷新也沿用旧参数 | 升级到 0.2.94：控制台实时接收 Magpie 宿主推送的主题与配色并主动查询当前主题，双向切换即时生效，无需刷新或重启桥接；仍可点「刷新页面」重新加载 |
| 升级后后台仍停在旧版本、控制台提示初始化失败，或引擎下载到一半停下并残留临时文件 | 0.2.94 及以前的控制台把 setup 子进程限制在固定 180 秒（慢速下载会被截断并留下 `.download-*` 临时文件），下载器也没有断点续传；切换窗口被中断时旧服务不会自动恢复 | 升级到 0.2.95：初始化/启动/重启改为分离式后台任务（不受 180 秒与 Magpie 宿主重载影响），下载支持断点续传、最多 3 次重试与进度展示，失败时显示具体原因；控制台分别显示插件包/已安装后台/引擎版本与「升级未完成」恢复步骤，可点「手动导入引擎」选择 Release 的 `.gz` 资产或解压后的可执行文件；切换中断会在下次初始化时自动恢复旧后台（issue #43） |
| Agent 行菜单没有「桥接控制台」 | 插件宿主仍加载旧清单 | 在 Magpie 插件页关闭再开启本插件，或重启 Magpie |
| 从其他 Agent 行打开控制台被提示 | `magpie.actions` 对全部 Agent 行生效 | 从 Grok Build（Cursor）· Magpie Bridge 行打开，或直接用侧栏插件页 |
| 控制台打不开 / 端口被占用 | 控制服务未启动或端口冲突 | 在引导页修改控制端口后重试；确认插件处于开启状态 |
| 控制台没有样式、按钮无响应 | 沙箱页的 CSP 拦截了外链资源 | 升级到包含 CSP 修复的版本；旧页面强制刷新或重新打开 |
| 控制台提示「控制口令无效」或「控制服务不可达」 | 页面在控制服务重启（插件重载、端口切换、升级）前打开，内联令牌已过期 | 点「刷新页面」或重新打开控制台；新版页面会自动重载一次 |
| Linux 控制台显示「当前平台不支持后台服务」 | 运行在非 Linux/macOS/Windows 平台，或包内缺少对应架构引擎 | 确认 `uname -m` 为 x86_64/aarch64，且 `bin/linux-<arch>/cursor-magpie-bridge` 存在并通过 `integrity.json` 校验 |
| Linux 启动失败：`requires an already trusted CA` | 引擎未在 `argv.json`、用户 NSS 库或系统 anchor 中看到该 CA | 重跑 `bash setup.command`；确认 `~/.config/Cursor/argv.json` 的 `certificate-authority` 指向 `~/.config/magpie-cursor-bridge/data/ca/ca.crt`，然后重启 Grok Build |
| Linux 启动回退为分离进程 | 当前会话没有可用的 systemd 用户实例（容器/WSL/精简系统） | 属预期回退；若希望登录自启，启用 systemd user manager 或执行 `loginctl enable-linger "$USER"` 后重跑 setup |
| Linux 控制台「后台服务」显示 ready 但未运行 | 单元已写入但尚未由 systemd 启动 | 点「启动」，或执行 `systemctl --user enable --now local.magpie.cursor-bridge` |
| Windows 启动失败：`Access is denied` 或证书未受信任 | 证书未加入本机 Root，或取消了 UAC 授权 | 0.3.8+ 先在控制台点「安装证书」单独重试（已管理员运行时会直接写入，不再走 PowerShell）；或重新点「启动」并在管理员确认窗口选择「是」；确认 `certmgr.msc` 的「受信任的根证书颁发机构」中存在 `Cursor BYOK Local CA` |
| Windows 证书安装失败：退出码 1 / 未出现 UAC 窗口 | 旧版提权脚本把含空格路径拆成多个参数，且丢弃 PowerShell / certutil 的错误输出 | 升级到 0.3.8+ 后在控制台点「安装证书」；仍失败时按输出中的具体原因处理，在管理员终端运行 `certutil -addstore -f Root "<证书路径>"`，或双击 `ca.crt` 选择「本地计算机 → 受信任的根证书颁发机构」手动导入 |
| Windows 安装证书报 `Executable not found in $PATH: "powershell"` | 插件宿主（`magpie-bun.exe`）的 PATH 未包含 `WindowsPowerShell\v1.0`（PowerShell 不在 `System32` 根下），旧版按 PATH 查找并退回裸名 `powershell` | 升级到 0.3.10+：PowerShell/certutil/reg 改按绝对路径解析，本机 Root 回读改读注册表无需 PowerShell；仍失败时按控制台给出的证书路径在管理员终端运行 `certutil -addstore -f Root "<证书路径>"` 或双击 `ca.crt` 手动导入 |
| Windows 开启「显示官方模型」共存后发消息约 90 秒 Magpie 才收到请求，或官方/Magpie 模型都不可用、反复重连 | 官方目录请求（`AvailableModels`/`GetUsableModels`）此前没有超时，上游不可达时要等系统 TCP 重试耗尽（Windows 约 90 秒）才回退缓存；HTTP/2 官方模型请求经 hudsucker 直连，不读系统代理/系统根证书 | 升级到 0.3.9（引擎 0.2.53）：目录上游 4 秒超时并回退缓存/本地目录，出站客户端 10 秒连接超时，HTTP/2 官方 Run 经 native-tls + 系统代理流式转发，hudsucker 优先使用系统根证书；同时确认系统代理/Clash 能访问 `api2.cursor.sh` |
| 在 Magpie 移除插件或断开还原后，Cursor 内置模型仍不可用、仍显示 Magpie 模型列表，甚至要重装 Cursor | 旧版只在卸载时清理部分注入，Windows 停止为硬终止可能残留 `agent-env.cmd` 或被接管的开始菜单快捷方式；Cursor 会把模型目录缓存到 `state.vscdb`（`availableDefaultModels2`/`aiSettings`） | 升级 0.3.9：断开/停止/插件移除后自动还原设置、移除 `agent-env.cmd` 并恢复开始菜单快捷方式，诊断包提示残留项。仍异常时：完全退出 Cursor（含后台进程），在控制台点「停止」或「强制重置」，确认 Cursor `settings.json` 无残留 `http.proxy` 后重开；旧模型列表会在 Cursor 成功拉取官方目录后覆盖（必要时备份后清理 `state.vscdb` 对应缓存） |
| Windows 启动失败：引擎退出码 1 / `requires an already trusted CA` | 旧版安装器只写入了当前用户证书存储，随包引擎只认本机存储 | 升级到本版本后重新点「启动」；首次会弹出一次 UAC；也可点「安装证书」兜底 |
| Windows 切换 Clash / 系统代理后后台桥接停止 | 旧版 supervisor 由 Magpie 插件宿主派生，代理变化时 Magpie 更换插件宿主并结束旧进程树 | 0.2.50+ 已改为按需计划任务启动；升级后重新点一次「启动」让新启动链路生效 |
| Windows Agents Window 报 `Model Not Available / Unknown model ID: <hash>`（同一安装的 IDE 窗口正常） | Windows 不解析登录 shell 环境，daemon 拿不到代理/证书；或从任务栏固定项、桌面快捷方式启动，绕过了启动入口 | 升级到 0.2.51+，从「开始」菜单启动一次 Grok Build；控制台「Agents Window」应显示启动入口已安装。仍失败时点「安装/修复 Windows 启动入口」，结束所有 Grok Build / Cursor 进程后重开 |
| Windows 控制台「Agents Window」显示「连接未验证」 | Windows 无法读取其他进程的环境变量，只能按 Grok Build 进程（或独立 daemon）到桥接端口的 TCP 连接推断；刚启动或尚未发起模型请求时没有代理连接 | 先发一条消息再刷新；同时确认 daemon 未带 `--local-loop`，且 Statsig 状态不是「local-loop 缓存待重启」 |
| Windows 提示「未找到 Grok Build 安装位置」 | Grok Build 安装在非默认目录，且开始菜单中没有可枚举的官方快捷方式 | 用官方安装器重建开始菜单快捷方式（或正常启动一次 Grok Build），再点「安装/修复 Windows 启动入口」 |
| Windows 安装启动入口失败 | PowerShell / VBS 被安全软件或组策略拦截，无法改写开始菜单快捷方式 | 把 `%APPDATA%\magpie-cursor-bridge` 与 Grok Build 安装目录加入安全软件白名单后重试；卸载时会保留未恢复的入口并提示原因 |
| Windows 日志出现 `EADDRINUSE` 或 agent id 重复 | Magpie 插件列表登记了两份本插件 | 在 Magpie 插件页保留一份，移除 `%LOCALAPPDATA%\magpie-cursor-bridge` 或仓库路径的其余登记 |
| Windows 控制台「后台服务」显示未加载 | 登录自启文件被删除，或从未完成「启动」 | 检查 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\local.magpie.cursor-bridge.vbs`；若曾因安全软件拦截而回退，另查 `reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v local.magpie.cursor-bridge`。重新点「启动」会重新注册 |
| Windows setup 提示「启动文件夹自启动不可用」 | 安全软件拦截 Startup 目录中的 `.vbs` | 属预期回退：安装器改用 `HKCU` Run 注册表项，后台照常启动；若同时提示「未能注册登录自启动」，把安装目录加入安全软件白名单后重跑 setup 或点「启动」 |
| Intel Mac 提示缺少引擎 | 对应平台的 Release 资产下载失败，或 `integrity.json` 未配置该平台 | 检查网络/代理后重跑 `setup.command`；或把 `cursor-magpie-bridge-<engineVersion>-darwin-x64` 放到 `CURSOR_BRIDGE_ENGINE_ASSET_DIR` 指定目录；也可运行 `scripts/build-native-macos-x64.sh` 本地构建 |
| Cursor CLI 仍走官方后端 | 未通过包装器启动，或桥接断开 | 用 `cursor-agent-bridge` 启动；确认控制台「Cursor CLI 接管」中环境文件为「已写入」 |
| Grok CLI 菜单没有 Magpie 模型 | 未接管、桥接未连接，或 `config.toml` 中已有手动定义的 `magpie-*` 模型 | 在控制台「Grok CLI 接管」中点「接管 Grok CLI」；确认状态为「已接管」且配置文件路径正确 |
| Grok CLI 菜单只有 Magpie 模型，找不到 grok-4.7 | Grok 2.0.9 的目录行为：存在自定义模型时不再请求官方目录 | 属预期；官方模型可用 `grok -m grok-4.7` 或 `/model grok-4.7`；点「恢复官方配置」可完全回到官方菜单 |
| Cursor CLI 提示证书错误 | 系统未信任桥接 CA，且未注入 `NODE_EXTRA_CA_CERTS` | 重跑 `bash setup.command`；使用包装器启动（会自动注入证书路径） |
| 后台被强制终止后 Cursor CLI 连不上 | `agent-env` 残留并指向已停止的代理 | 重新启动后台，或删除 `~/.config/magpie-cursor-bridge/agent-env` |

### 3.10 接管 Cursor CLI 与 Grok CLI（cursor-agent / grok）

#### 3.10.1 Cursor CLI（cursor-agent）

Cursor CLI（`cursor-agent`）与 IDE 使用同一套 `agent.v1` / `BidiAppend` 协议，因此可以共用同一个桥接引擎与同一份模型目录。区别只在接管方式：CLI 不读取 Grok Build 的 `settings.json`，只能通过 `HTTPS_PROXY` 环境变量进入本机代理。

setup 会自动安装 `cursor-agent-bridge`（优先 `~/.local/bin`，该目录不在 PATH 时退回安装目录的 `bin/`）：

```sh
cursor-agent-bridge --list-models
cursor-agent-bridge -p --model <模型ID> "只回复：收到"
```

包装器只做三件事：载入桥接写出的 `~/.config/magpie-cursor-bridge/agent-env`、导出 `HTTPS_PROXY` 与 `NODE_EXTRA_CA_CERTS`、启动官方 `cursor-agent`。**不会修改官方二进制**；桥接断开时 `agent-env` 会被删除，包装器自动退回直连。

控制台「Cursor CLI 接管」卡片提供安装/移除包装器、复制一次性启动命令，并显示 CLI 版本是否落在已实测范围。已实测版本：`2026.11.19`。CLI 运行时会改写 `~/.cursor/cli-config.json` 的默认模型，属正常行为，可用 `/model` 切回。

如果使用 Orca 的「启动聊天」：Orca 会直接 spawn `cursor-agent --list-models` / `cursor-agent acp`，不经过 shell，且忽略它自己的 `agentDefaultEnv` / `agentCmdOverrides`。setup 会把 `~/.local/bin/cursor-agent` 替换为桥接包装器（官方入口保留为 `cursor-agent-official`），使 Orca 聊天、终端与脚本统一接管；控制台「官方入口」可一键恢复。官方 CLI 自更新会重建入口，重跑 setup 或点控制台的「接管官方入口」即可修复。Orca 会持久缓存旧模型目录，接管后若仍显示官方模型，重启一次 Orca 即可。

Orca 自己的 `agentCmdOverrides.cursor` 作为兼容兜底，由控制台「可编辑参数 → 接管 Orca 聊天」持久管理：开启时后台会在 Orca 退出后自动写回（Orca 退出时会重写该文件），关闭时自动移除；Orca 运行中切换会在其退出后完成，setup 也读取同一设置。包装器按磁盘上实际安装的文件识别，不依赖启动进程的 PATH，因此后台服务与控制台的判断一致；包装器未安装时跳过写入。关闭只停用这层兜底，「官方入口」接管不受影响，因此控制台状态会区分「已关闭」与「已关闭 · 官方入口仍接管」。Orca 已配置自定义 cursor 命令时不会被覆盖。

**直接输入 `cursor-agent` 就接管默认开启**（可在控制台「可编辑参数」中关闭）：setup 会在 `~/.zshrc`（或 `~/.bashrc`）写入一个带 `# >>> cursor-bridge >>>` 标记的函数块，通过同名 shell 函数注入环境变量，并用 `command cursor-agent` 调用官方二进制。重新打开终端后生效；仅作用于交互式 shell，脚本与 IDE 集成不受影响。关闭开关只移除该标记块。控制台的「接管 Cursor CLI」为三态：关闭 / 仅 Magpie 模型 / 官方 + Magpie 共存；选第三项会同时开启官方模型目录合并（引擎重启一次），`cursor-agent --list-models` 即可同时看到官方与 Magpie 模型。Windows 不支持函数式接管，请使用 `cursor-agent-bridge`。

#### 3.10.2 Grok CLI（grok）

`grok` 与 `cursor-agent` 来自同一个二进制，但模型目录行为不同：实测 Grok 2.0.9 会过滤桥接注入的 BYOK 模型，经代理与直连的 `grok models` 输出完全一致（只有 `grok-4.7`）。因此 Grok CLI 不用代理包装器，而是把 Magpie 网关写成 Grok 的自定义模型端点：

```toml
# ~/.grok/config.toml（由桥接维护的标记块，块外配置不受影响）
[model."magpie-group-opus"]
model = "group/opus"
base_url = "http://127.0.0.1:3425/v1"
name = "Opus · routing group"
api_key = "<Magpie 网关密钥>"
api_backend = "chat_completions"
context_window = 1000000
```

接管后 `grok models` 会列出全部 Magpie 模型，`grok -m magpie-group-opus` 直接对话；桥接启动时 supervisor 按 `connection.json` 自动写入并随模型目录更新，桥接断开时移除该块、恢复官方菜单。控制台「Grok CLI 接管」卡片提供一键接管/恢复、复制启动命令，设置区「接管 Grok CLI」可即时开关；开关状态保存在 `bridge-settings.json` 的 `grokTakeover`，关闭后不会被后台重连悄悄打开。「模型显示名」中的名称、排序与隐藏列表同样作用于 grok 菜单。

**官方模型共存边界**：Grok 2.0.9 在存在自定义模型时不再请求官方模型目录，菜单无法同时显示 `grok-4.7` 与 Magpie 模型（`[models] default` 指向哪一侧，目录就只显示哪一侧）。接管期间官方 `grok-4.7` 仍可用 `grok -m grok-4.7` 或 `/model grok-4.7` 选择。Cursor CLI 侧不受此限制：设置区「显示 Grok Build 官方模型」开启后，`cursor-agent` 与 IDE 共用「官方 + Magpie」合并目录。Orca 的 Grok 聊天读取同一份 `config.toml`，随配置自动生效，无需单独接管。

块内模型使用稳定 slug（`group/opus` → `magpie-group-opus`）；若 `config.toml` 块外已存在同名 `magpie-*` 表，桥接会拒绝写入并在控制台提示，避免产生重复表。

### 3.11 Agents Window（Molten）代理环境

Grok Build 的 Agents Window（Molten）由 `grok-agents` 守护进程执行模型回合；3.32.x 实机确认 Beta 模式会单独启动该 daemon，Default 模式则由应用自身的 Node 服务托管。它不读取 IDE 的 `settings.json`，也不认 `MOLTEN_GLASS_PROXY_ROUTES`，因此 `http.proxy` 对它无效；POSIX 平台桥接必须在 Grok Build 解析登录 shell 环境时，把 `HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS` 注入到主进程；Windows 不解析登录 shell 环境，0.2.51 起改用进程级启动入口（见下文）。

0.2.46 起 setup 会在同一个 shell rc 文件中写入第二个**独立**标记块：

```sh
# >>> cursor-bridge agents-window >>>
if [ "${VSCODE_RESOLVING_ENVIRONMENT:-}" = "1" ] && [ -f "$AGENT_ENV" ]; then
  . "$AGENT_ENV"
  export NODE_USE_ENV_PROXY=1
  export NO_PROXY="${NO_PROXY:+$NO_PROXY,}127.0.0.1,localhost,::1"
fi
# <<< cursor-bridge agents-window <<<
```

- 只在 Grok Build 启动时解析环境的那一刻生效，普通终端与其他应用不受影响；
- 修改后需要**完全退出并重开 Grok Build**（仅关闭窗口不够）；
- POSIX 平台仅支持 zsh / bash；fish 不支持（可在启动 Grok Build 前手动设置环境变量）；Windows 使用下方的启动入口方案；
- 与「接管 Cursor CLI」开关解耦：关闭 CLI 接管不会移除这个块，卸载会同时移除。

0.2.46 同时修正了 Statsig gate 键的哈希：Cursor 客户端（workbench 与 Molten）实际使用 `hash*31+charCode` 的**十进制**字符串，旧版桥接使用 `5381*33^c` 的 base36，导致 Molten 读不到桥接写入的 `agent_host_local_loop=false`，Agents Window 会切到桥接未实现的 `RunInference`。升级后无需再手工写 `feature-flag-overrides.json`。升级后的第一次重启可能先拉起一次 local-loop daemon（旧缓存为 `true`），引擎会在首次 Statsig 同步后自动重启 daemon；等待数秒即可，后续启动直接使用 `false`。

0.2.47 起升级路径与运行态都有兜底：

- **无需手动重跑 setup**：`magpie plugin update` 只替换插件文件，不会执行 `setup.command`；0.2.84 起插件宿主检测到首次安装或版本变化会自动执行初始化并重启后台；supervisor 每次启动也会幂等补齐 Agents Window 钩子（内容相同则不重写 rc 文件）。控制台「重新注入 Agents Window 环境」可手动触发，与「接管 Cursor CLI」开关互不影响。
- **运行态诊断**：「Agents Window」一行直接读取 `grok-agents` 进程（新版本没有独立 daemon 时回退到 Grok Build 自身进程），显示是否运行、是否带 `--local-loop`、环境里有没有 `HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS`，以及 Statsig 缓存中的 `agent_host_local_loop`。状态为「daemon 未走代理」「local-loop 未关闭」时，按提示修复后完全退出并重开 Grok Build；只有直连、没有桥接连接时显示提示（仅 Cursor API 域名经 MITM，其他 443 直连属正常）。
- **旧缓存兜底**：若 3.32.x Beta 的 Statsig 缓存仍为 `true`，点「修复 local-loop」写入 `feature-flag-overrides.json`（原文件备份为 `.cursor-bridge.bak`，卸载时自动恢复或移除桥接创建的文件）。这是显式操作，桥接不会静默修改 Grok Build 数据目录。
- 修复后必须**完全退出（Cmd+Q）并重开 Grok Build**；仅关闭窗口或重载窗口不会让 daemon 重建环境。

**Windows：进程级启动入口（0.2.51，issue #19）**

Windows 的 Grok Build 不会解析登录 shell 环境（日志中的 `resolveShellEnv(): skipped (Windows)`），POSIX rc 钩子永远不会执行；`grok-agents` daemon 只继承父进程环境，Windows 上 `--environment-file` 又明确不受支持，因此必须在进程启动前注入：

- setup 与 supervisor 会把当前用户「开始」菜单中的 Grok Build 快捷方式（`%APPDATA%\Microsoft\Windows\Start Menu\Programs`，递归查找）改为 `wscript.exe` + `%APPDATA%\magpie-cursor-bridge\grok-build-launch.vbs`；原快捷方式备份为 `.cursor-bridge.bak`，原命令行参数保留并转发；应用升级覆盖快捷方式后，supervisor 下次启动会自动修复。
- 启动器每次启动时读取 `agent-env.cmd`（UTF-8），只注入 `HTTPS_PROXY` / `HTTP_PROXY` / `NODE_EXTRA_CA_CERTS` / `NODE_USE_ENV_PROXY` / `NO_PROXY`；存在代理时强制 `NODE_USE_ENV_PROXY=1`，并把 `127.0.0.1,localhost,::1` 补进 `NO_PROXY`。
- 没有可接管的每用户快捷方式时，创建「Grok Build (Magpie Bridge)」兜底入口；控制台提供「安装/修复 Windows 启动入口」与「恢复 Windows 官方入口」。卸载按清单恢复备份并删除启动器。
- 不改系统代理、不改全局用户环境、不需要管理员权限、不改官方二进制。任务栏固定项、桌面快捷方式与 ProgramData 下的所有用户入口不会被改写；从这些位置启动 Grok Build 不会注入（检测到所有用户入口时控制台会提示）。安全软件拦截 VBS/PowerShell 时入口不可用，setup 会报告原因。
- Windows 的「Agents Window」运行态诊断读取 daemon pid 文件与命令行、按 PID 统计 TCP 连接（代理端口 vs 443），并读取 Windows 版 Statsig 缓存（`~/.cursor/statsig-cache.json`、`~/.grok/build-desktop/cloud-blobs`、`~/.molten-glass/cloud-blobs`）。Beta 模式读取独立的 `grok-agents` daemon；Default 模式由应用内 Node 服务托管 agent host，没有独立进程时按 Grok Build 自身进程的连接统计，观测到桥接连接同样显示「已生效」；「修复 local-loop」同样可用，修复后仍需完全退出并重开 Grok Build。

### 3.12 Remote-SSH 本机路由

用本机 Grok Build 的 IDE 打开 GPU 服务器目录时，模型菜单可以在本机加载，右侧 Agent 的请求却可能从服务器发出。服务器的 `127.0.0.1` 访问不到本机代理。

桥接连接后会把本机用户设置中缺省或为 `auto` 的 `cursorAgentHost.remoteInferenceRoute` 临时设为 `always`。远端 Agent Host 通过编辑器现有连接把 AgentService 请求交给本机，随后由本机代理转给 Magpie。文件操作和终端命令仍在远程工作区执行。无需在服务器上安装 Magpie、复制密钥或证书，也无需设置 SSH 反向端口转发。

1. 在本机启动桥接，确认本地 IDE 可以正常对话。
2. 在已经打开的远程 IDE 窗口执行 `Developer: Reload Window`。Agent Host 启动时才读取路由设置。
3. 在右侧 Agent 新建对话，选 Magpie 模型发送短消息。检查本机控制台的最近调用或 `engine.log` 中的 `routing Cursor Run` 和 `Run ended`。

本地窗口忽略该选项。默认档案和已关联 Remote-SSH 工作区的命名档案会分别读取用户设置。桥接只在已有的命名档案设置文件中管理这一个键，使用共享设置的档案沿用默认档案。改动会影响同一档案下支持此选项的远程 IDE 窗口。

桥接保留显式的 `never` 和 `always`；连接期间改成其他值或删除此项也会保留，断开时恢复桥接改过的值，已打开的窗口需再次重载。若某个档案的 `settings.json` 不可写，本次连接会跳过该档案并在日志中提示，重新连接后重试，其余接管不受影响。若某台主机仍失败，请检查远程设置和工作区设置是否覆盖了本机选项。

此功能依赖编辑器内置的 [AgentService 本机路由](https://forum.cursor.com/t/cant-use-cursor-agent-with-ssh/171811)，不适用于远程 CLI。Private Inference 环境会忽略 `always`。独立 [Agents Window](https://forum.cursor.com/t/stuck-on-reconnecting-your-message-will-send-once-connected-while-connected-to-ssh-or-container/180082) 与 IDE 右侧 Agent 的网络路径可能不同。

独立 Agents Window 的 Remote-SSH 使用另一条网络路径，需要按下一节配置反向隧道接管。

---

### 3.13 独立 Agents Window 的 Remote-SSH 本机路由

独立 Agents Window 连接 Remote-SSH 时，远端智能体主机（agent host daemon）运行在服务器上，并从服务器网络直接访问 Cursor API；它不读取 IDE 的 `settings.json`，也不支持 `cursorAgentHost.remoteInferenceRoute`（该路由目前只在 IDE 右侧 Agent 中生效）。本地模型菜单仍能选到 Magpie 模型，但远端会返回 `AI Model Not Found / Unknown model ID`。Cursor 官方表示正在为独立窗口补齐该能力。

桥接提供可选的反向隧道接管（默认关闭，按主机显式启用）：

- 控制台展开 **Remote-SSH（独立 Agents Window）** 卡片；主机会从本机 `~/.ssh/config`（含 `Include`）和独立 Agents Window 用过的 SSH 主机中列出；
- 对启用的主机，后台运行独立的 `ssh -N -R 127.0.0.1:<远端端口>:127.0.0.1:<本机代理端口>` 隧道（默认远端端口 18672，可在卡片中修改；仅监听远端回环地址）；
- 通过本机 `ssh` 把桥接 CA 写入远端 `~/.magpie-cursor-bridge/ca.crt`，并在远端当前生效的 bash 登录 profile（`~/.bash_profile` / `~/.bash_login` / `~/.profile`，均不存在时创建 `~/.bash_profile`）维护带标记的代理环境块；
- 代理环境块先用 `/dev/tcp` 检查远端隧道端口，只有隧道在线时才导出 `HTTPS_PROXY` / `HTTP_PROXY` / `NODE_USE_ENV_PROXY` / `NODE_EXTRA_CA_CERTS` / `NO_PROXY`，因此桥接关闭或未连接时远端仍直接访问官方模型，不会指向死代理；
- 停用主机或卸载桥接时，后台会通过 `ssh` 移除远端标记块与 CA（失败会在控制台或卸载输出中提示）。

使用步骤：

1. 确认本机可用无交互 SSH 登录远端（密钥或 ssh-agent）；远端有 bash，`sshd` 允许 TCP 转发（`AllowTcpForwarding yes`，默认开启），且远端端口 18672 未被占用（可在卡片修改）。
2. 本机桥接处于连接状态。打开控制台「Remote-SSH（独立 Agents Window）」卡片，点目标主机「启用」；数秒内隧道启动并显示「远端环境已同步」。
3. **完全退出并重开 Agents Window**（或断开重连该 SSH 主机），让远端 daemon 重新读取登录 profile。
4. 在独立 Agents Window 的 SSH 会话里选带 `MAGPIE` 角标的模型发送消息；本机 `engine.log` 应出现 `routing Cursor Run to BYOK provider` 与 `Run ended outcome=Completed`。

限制与说明：

- 首次配置、修改远端端口、或远端 profile/CA 被修改后，都需要重新连接 Agents Window / 重开 Agents Window；断开桥接不会自动结束已打开的远端 SSE 会话，若桥接停止后远端会话报错，重连主机即可恢复官方直连。
- 仅启用显式选中的主机；修改远端配置需要本机以密钥/agent 无交互登录远端。使用密码或交互 2FA 的主机请按下方手动方案在远端执行一次。
- 远端进程以 bash 登录 shell 启动；`sh -l` 回退（无 bash）时不会导出代理变量。远端已有的 `NODE_EXTRA_CA_CERTS` 会被桥接设置覆盖，需要同时信任其他 CA 时请自行合并。
- 本机代理端口变化时隧道会自动重建，远端端口不变，无需重新同步 profile；远端端口变化会重新同步 profile 并重建隧道。
- 上游 Cursor 可能在未来版本为独立 Agents Window 实现原生本机路由；若已支持，可在卡片停用/移除本机配置，或改用官方方案。

**手动 / 密码认证主机方案**（与自动方案等价，仅配置一次）：

1. 本机桥接运行中，记下状态里的本机代理端口（默认 `18671`）。在远程服务器上保持一条反向隧道（或在 `~/.ssh/config` 对应 Host 加入 `RemoteForward 127.0.0.1:18672 127.0.0.1:18671` 后重连；后者多个 SSH 连接并存时可能端口占用，失败时保留一条即可）：

   ```sh
   ssh -N -T -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
     -R 127.0.0.1:18672:127.0.0.1:18671 <你的主机别名>
   ```

2. 把本机 CA 复制到远端（路径：macOS/Linux `~/.config/magpie-cursor-bridge/data/ca/ca.crt`，Windows `%APPDATA%\magpie-cursor-bridge\data\ca\ca.crt`），保存为远端 `~/.magpie-cursor-bridge/ca.crt`（目录 700、文件 600）。
3. 在远端当前生效的 bash 登录 profile 末尾追加（保持 `exec 9<>`，不要使用 fd 3；Molten 的连接脚本依赖 fd 3 传递 stdin）：

   ```sh
   # >>> magpie-cursor-bridge remote >>>
   if [ -n "${BASH_VERSION:-}" ] && (exec 9<>/dev/tcp/127.0.0.1/18672) 2>/dev/null; then
     export HTTPS_PROXY="http://127.0.0.1:18672"
     export HTTP_PROXY="http://127.0.0.1:18672"
     export NODE_USE_ENV_PROXY=1
     export NODE_EXTRA_CA_CERTS="$HOME/.magpie-cursor-bridge/ca.crt"
     export NO_PROXY="127.0.0.1,localhost,::1${NO_PROXY:+,$NO_PROXY}"
   fi
   # <<< magpie-cursor-bridge remote <<<
   ```

4. 完全退出并重开 Agents Window 后使用 Magpie 模型。停用时删除上述标记块、`~/.magpie-cursor-bridge/ca.crt` 并结束隧道进程。

---

## 四、如何开发

### 4.1 目录结构

```text
.
├── agent.js                 # Magpie Agent 插件入口（id: cursor-bridge）
├── version.js               # 运行时版本单一来源（agent / supervisor / UA）
├── bridge.js                # 后台监视器：目录同步、启停桥接、代理接管
├── install.js               # 安装器：校验、证书、stage、注册、激活；macOS/Linux 经 setup.command 调用，Windows 的「启动」直接调用它
├── setup.command            # macOS/Linux 初始化入口（转调 install.js：setup/status/uninstall/--version）
├── control/                 # Agent 行菜单控制台：插件宿主服务 + 本机 HTTP 控制台
│   ├── host.js              # 由 Magpie 插件宿主加载，守护控制服务与端口切换
│   ├── server.js            # 127.0.0.1 控制 API：启动/状态/重启/参数/日志/诊断/自检
│   ├── diagnostics.js       # 日志尾部、脱敏与错误归类
│   ├── selftest.js          # 分层自检：代理端口、MITM 证书、网关目录、模型请求
│   ├── ui.html / ui.css / ui.js
├── ui/                      # Magpie 插件页与 Agent 行菜单入口（沙箱页）
│   ├── console.html
│   ├── console-page.js
│   └── cursor.svg           # Grok Build（Cursor）官方图标（Agent 行 / 侧栏页）
├── lib/
│   ├── config.js            # connection.json 校验与 Magpie 模型目录拉取
│   ├── compatibility.js     # Grok Build（Cursor）/ Cursor CLI 已实测范围与版本比较
│   ├── cursor-agent.js      # Cursor CLI 探测、agent-env 与 cursor-agent-bridge 包装器
│   ├── remote-ssh.js        # 独立 Agents Window Remote-SSH 反向隧道与远端环境同步
│   ├── timeline.js          # 有界重连/状态时间线（诊断包 timeline）
│   ├── grok-cli.js          # Grok CLI 自定义模型端点注入与撤销
│   ├── windows-launch.js    # Windows 启动入口：开始菜单快捷方式接管、VBS 启动器与环境注入
│   ├── bridge-settings.js   # 可编辑参数（运行模式、保留策略、模型显示名/顺序/隐藏）
│   ├── supervisor.js        # 引擎启停/重启/断线容错状态机（依赖注入，可测试）
│   ├── install.js           # 版本配对、证书、release stage、LaunchAgent / systemd 单元
│   ├── engine-assets.js     # 按平台解析/下载/校验原生引擎（Release 资产或本地目录）
│   └── settings.js          # Grok Build settings.json 的原子写与代理恢复
├── bin/                     # 本地构建产物（gitignored；发布时上传为 Release 资产）
├── scripts/build-native.sh  # macOS arm64：克隆 cursor-byok-enhanced → cargo build → 写摘要
├── scripts/build-native-macos-x64.sh # Apple Silicon 上交叉编译 Intel x64
├── scripts/build-native-windows.sh        # macOS 上交叉编译 Windows x64
├── scripts/build-native-linux.sh          # Linux 原生构建（Linux 主机或容器内）
├── scripts/build-native-linux-docker.sh   # macOS/Linux 上用 Docker 构建 x64 + arm64
├── scripts/upload-engine-assets.sh        # 把五平台引擎上传到对应 GitHub Release
├── .github/workflows/test.yml # 三平台 CI：语法检查、测试、固定引擎标签校验
├── test/                    # Node 测试
├── integrity.json           # 插件/引擎版本、SHA-256 与 Release 资产计划
└── CHANGELOG.md
```

### 4.2 构建流程

`scripts/build-native.sh` 做的事：

```text
1. git clone --branch engine-0.2.55 --depth 1 kingchen95272025/cursor-byok-enhanced
2. 校验 HEAD == e30b3fae3a131f80c6c8a4eec11a03dc849d8ce7
3. cargo build --release --locked -p cursor-server --bin cursor-magpie-bridge
4. 复制到 bin/，校验 --version 与 integrity.json 的 engineVersion 一致
5. 重写 integrity.json（version + engine + platforms.darwin-arm64 + engineAssets.darwin-arm64）
```

`engineAssets` 记录该平台资产所在的 Release 与文件名（`cursor-magpie-bridge-<engineVersion>-<平台>.gz`，上传前 gzip 压缩，安装器下载后解压并按 `integrity.json` 的二进制 SHA-256 校验）。安装器按此下载；某平台本次未重建时保留原来的 Release 指向，不会重复上传。

Windows x64 产物在 macOS 上交叉编译：

```sh
brew install mingw-w64
rustup target add x86_64-pc-windows-gnu
CARGO_BUILD_JOBS=2 bash scripts/build-native-windows.sh
```

脚本产出 `bin/win32-x64/cursor-magpie-bridge.exe`，并写入 `integrity.json` 的 `platforms.win32-x64` 摘要。

macOS Intel x64 产物在 Apple Silicon 上交叉编译（arm64 仍由 `build-native.sh` 产出到历史路径 `bin/cursor-magpie-bridge`）：

```sh
CARGO_BUILD_JOBS=2 bash scripts/build-native-macos-x64.sh
```

脚本会安装 `x86_64-apple-darwin` target，产出 `bin/darwin-x64/cursor-magpie-bridge`，并写入 `integrity.json` 的 `platforms.darwin-x64` 摘要。Rosetta 可用时直接执行 `--version` 自检，否则回退到 `strings` 校验版本常量。

Linux x64 / arm64 产物用 Docker 从 macOS 或 Linux 构建。两个架构都在已缓存的 `linux/amd64` 容器内完成：x64 原生编译，arm64 使用 Debian 的 `aarch64-linux-gnu` 工具链交叉编译（因此只需要 Debian 源与 `static.rust-lang.org` 可达，不依赖 Docker Hub 的 arm64 镜像）：

```sh
bash scripts/build-native-linux-docker.sh                 # 默认构建 x64 + arm64
CURSOR_BRIDGE_LINUX_ARCHES=arm64 bash scripts/build-native-linux-docker.sh
```

也可以直接在 Linux 主机上构建（在目标发行版上构建即可获得与该系统一致的 glibc 基线）：

```sh
bash scripts/build-native-linux.sh
```

两者都直接克隆 `cursor-byok-enhanced` 的固定标签并构建；Linux target 使用 vendored OpenSSL（`Cargo.lock` 已在引擎仓库锁定），产出 `bin/linux-<arch>/cursor-magpie-bridge` 并写入 `integrity.json` 的 `platforms.linux-<arch>` 摘要。Docker 方式默认使用 `rust:1-bookworm`（glibc 2.34），可用 `CURSOR_BRIDGE_LINUX_IMAGE` 覆盖镜像；交叉编译的 arm64 产物用 `strings` 校验版本常量，x64 原生产物直接执行 `--version`。Docker 方式使用命名卷缓存 Cargo registry 与 target；切换镜像或需要干净重建时删除 `cursor-bridge-cargo-registry-{x64,arm64}` 与 `cursor-bridge-target-{x64,arm64}` 四个卷。在 Apple Silicon 上构建 `linux/amd64` 建议在 Docker Desktop / OrbStack 中启用 Rosetta，否则会走 QEMU 模拟，耗时显著增加。

依赖：Git、Rust/Cargo、Python 3（Windows 交叉编译另需 mingw-w64；macOS x64 交叉编译需 Xcode Command Line Tools；Linux Docker 构建需 Docker）。默认 `CARGO_BUILD_JOBS=2`，可覆盖：

```sh
CARGO_BUILD_JOBS=4 bash scripts/build-native.sh
```

### 4.3 发布引擎资产

二进制不再提交到仓库。创建 Release 后，把本次重建的平台引擎上传为该 Release 的资产：

```sh
GITHUB_TOKEN_kingchen95272025=... bash scripts/upload-engine-assets.sh vX.Y.Z
```

脚本只上传 `integrity.json.engineAssets.files[key].release == vX.Y.Z` 的平台，逐个校验 SHA-256，并在同名资产存在时先删除。上传完成后，用户运行 `setup.command` 才能自动下载到新引擎；引擎未重建的版本可以不执行。

推荐先建**草稿** Release（draft），再上传，最后发布：

```sh
RELEASE_ID=<草稿 Release id> bash scripts/upload-engine-assets.sh vX.Y.Z
```

这样 `vX.Y.Z` tag 只在资产就绪后才创建，用户不会拿到缺资产的版本。

### 4.4 修改引擎的正确姿势

**不要直接改编译产物，也不要在本仓库给上游打补丁**。原生引擎的源码、构建与发布都在 `cursor-byok-enhanced`：

```sh
# 1. 在引擎仓库修改并验证
cd cursor-byok-enhanced
cargo fmt --all && cargo clippy -p cursor-server --all-targets -- -D warnings
cargo test -p cursor-server

# 2. 提交、提升引擎版本并打标签
git tag -a engine-0.2.55 -m "cursor-byok-enhanced engine 0.2.55"
git push origin main engine-0.2.55

# 3. 回到本仓库更新四个构建脚本与 CI 的固定标签/commit
#    scripts/build-native*.sh、.github/workflows/test.yml
# 4. 重建五平台引擎，更新 integrity.json 的 engineVersion 与摘要
# 5. 创建 Release 后上传本次重建的平台资产：scripts/upload-engine-assets.sh vX.Y.Z
```

插件版本号变更时，三处必须同步：

1. `version.js` 的 `version`（运行时实际读取的版本）
2. `package.json` 的 `version`
3. `integrity.json` 的 `version`

原生引擎版本由引擎仓库的标签与 `server/src/bin/cursor-magpie-bridge.rs` 的三处字符串（`--version`、Usage、User-Agent）决定；本仓库通过 `integrity.json` 的 `engineVersion` 与各平台摘要匹配随包二进制。`verifyPackageFiles` 与 `verifyEngine` 会同时校验 `version.js`、`package.json`、`integrity.json` 与原生引擎版本，任一不一致都会拒绝安装；测试中的版本断言直接从 `version.js` 读取，无需手改。

### 4.5 测试

```sh
node --test test/*.test.js
```

覆盖：独立 CA 生成、版本配对与摘要、证书信任流程、release 复用与剪枝、release stage 不覆盖运行中版本、激活失败回退、代理设置恢复、配置校验、连接候选兜底、supervisor 状态机（首次连接、网关断线恢复、模式切换、目录热更新、外部改动暂停、引擎崩溃不触碰代理、目录持续故障保留引擎、连接文件半写入、在线保留策略）、自动清理子进程（参数、结果解析、失败与超时）、数据库清理备份与 `quick_check`、在线保留策略、日志尾部/脱敏/错误归类、Grok Build 版本兼容矩阵、分层自检、模型隐藏与单模型测试、最近调用字段与错误脱敏、版本比较；Windows 额外覆盖启动文件夹、Run 注册表兜底、全部自启动方式被拦截仍继续安装、双形式卸载、按需计划任务优先启动与不可用时回退、隐藏启动器与任务注册/卸载清理、Agents Window 启动入口文本/编码/参数透传、快捷方式接管与恢复、兜底入口与修复状态、真实 cscript 环境注入、Program Files 安装目录发现、Windows 非默认安装目录 Grok Build 版本发现与缓存、应用内 agent host 的桥接连接判定；Linux 额外覆盖 systemd 单元、argv.json 注释保留、NSS 导入与信任标记、无 systemd 回退。

GitHub Actions 在 macOS、Ubuntu、Windows 三平台运行同一套语法检查与测试；Linux 额外安装 `sqlite3` 并校验固定引擎标签指向预期 commit。

Linux 平台分支可以在 Debian 12 容器内完整验证（构建产物已在 `bin/linux-x64` 与 `bin/linux-arm64`）：

```sh
docker run --rm --platform linux/amd64 -v "$PWD:/work" -w /work rust:1-bookworm bash -c '
  sed -i "s|http://deb.debian.org|https://deb.debian.org|g" /etc/apt/sources.list.d/debian.sources
  apt-get update -qq && apt-get install -y -qq --no-install-recommends nodejs sqlite3 libnss3-tools ca-certificates
  node --test test/*.test.js'
```

已有正常连接时，可手动验证生命周期（不会生成模型请求）：

```sh
node test/manual-lifecycle.mjs
```

### 4.5 调试

| 目标 | 方法 |
|---|---|
| 看后台状态 | `bash setup.command status`（Windows：`node install.js status`），或 Magpie → Grok Build（Cursor）· Magpie Bridge 行菜单「桥接控制台」 |
| 看桥接诊断 | macOS/Linux：`~/.config/magpie-cursor-bridge/engine.log`；Windows：`%APPDATA%\magpie-cursor-bridge\engine.log`；控制台「日志与诊断」可直接读取尾部、查看错误归类，并把脱敏诊断包写入 `data/diagnostics/` |
| 运行分层自检 | 控制台「日志与诊断」→「运行自检」；覆盖插件版本、Magpie 连接、引擎、代理端口、MITM 证书、网关目录与可选模型请求 |
| 看最近调用 | `GET /api/calls?limit=25&errors=1`；来自 `llm_calls` 的模型、耗时、token 与脱敏错误摘要 |
| 检查更新 | 控制台顶部「检查更新」（强制刷新，结果显示在弹窗）；源码安装可直接「立即升级并重启」，失败原因显示在弹窗内 |
| 看 Linux 服务日志 | `journalctl --user -u local.magpie.cursor-bridge -f`，或 `~/.local/share/magpie-cursor-bridge/releases/<version>/supervisor.log` |
| 看最近模型调用 | `sqlite3 data/bridge.db "SELECT ... FROM llm_calls ORDER BY created_at_ms DESC LIMIT 10"` |
| 看 Agent 运行 | `data/bridge.db` 的 `runs`、`cursor_run_traces` |
| 协议解码失败 | 桥接会把原始报文写到 `$TMPDIR/bidi-dump-<seqno>.bin` |
| 验证 `data_binary` | 通过代理发送带 `data_binary` 字段的 `BidiAppend`，应返回业务错误而非 `not part of the captured protocol` |

**注意**：默认模式下 `bridge.db` 会持续增长（本机已超过 2 GB），排查时请用 `LIMIT` 限制查询范围；切换到轻量模式后不再写入，但旧文件会保留。调用日志默认保留 7 天、历史会话默认不自动清理，supervisor 会启动独立子进程在线分批删除过期数据（不阻塞引擎与对话），但不会执行 VACUUM；需要立即回收磁盘空间请使用控制台的手动清理。手动清理在独立后台进程中执行（控制台只负责展示进度），因此刷新页面或重启 Magpie 不会中断任务；弹窗显示备份 / 删除 / 压缩 / 重启阶段与已耗时，重新打开控制台会继续显示进度或结果。控制台清理前可对非 `vacuum` 范围勾选备份：`sessions` / `all` 默认勾选，`traces` 默认不勾选；备份使用 `VACUUM INTO` 快照写入 `data/backups` 并保留最近 3 份。清理后执行 `PRAGMA quick_check` 并显示结果。

---

## 五、与原版的升级点

相对上游 0.2.2，增强版只改了三处：一个载荷字段、一段显示名处理、一处诊断转储。改动面很小，但每处都对应 Grok Build 私有协议上的一个具体断点。下面按「现象 → 因果 → 机制」展开。

### 5.1 差异总览

| 项目 | 上游 0.2.2 | 增强版 0.2.46 | 机制 |
|---|---|---|---|
| Grok Build 3.29+ / 3.30.20 | ❌ 30 秒后 “Connection stalled” | ✅ 正常对话 | 上行编码从 hex 文本改为原始 protobuf 字节 |
| `BidiAppend` 载荷 | 只接受 `data`（tag 1，hex） | `data_binary`（tag 4）优先，`data` 兜底 | 同一消息的两种编码，共用一个解码器 |
| 模型选择器显示名 | `Opus · routing group · group/opus` | `Opus` | 展示名与路由标识解耦 |
| 解码失败转储 | `.hex` 文本 | `.bin` 原始字节 | 3.29+ 的载荷本就不经过 hex |
| Grok Build 3.27 / 3.28.x | ✅ | ✅ | 公共路径未改动 |
| 运行模式 | 仅文件库 | 默认 + 轻量（单连接内存库 + 错误级日志） | 轻量模式不写 `bridge.db`、`timeline.json`，关闭调用明细与 Cursor trace，正常转发零日志、仅 error 级写入 `engine.log`，只保留核心转发与压缩锚点 |
| Multitask 后台子代理 | 完成后不接管，子代理停在 Stopped | 完成即唤醒父代理，状态回写 Success | 完成通知进入运行时，不再当作 unsupported action 丢弃 |
| 子代理完成通知 header（3.33） | 双 header 强校验，completion 被 400 | 从请求体补全 tool call id，后续 append 复用已绑定 parent | 子代理不再显示 Stopped with error，客户端停止约 90 秒重试 |
| 后台子代理完成后的回合结束（0.2.57） | 父 turn 延迟结束、续接窗口挂 15 分钟等推送唤醒 | 父 turn 正常结束，完成通知由客户端自行派发并在新 transport 上执行 | 两套唤醒机制互斥；改为客户端派发并做 5 分钟幂等去重 |
| 分发方式 / 版本 | GitHub 插件页 / 0.2.2 | 本机 fork / 0.2.46 | 避免与上游 release 目录、摘要互相覆盖 |

### 5.2 0.2.7：Multitask 后台子代理完成后的接管

Grok Build 的 Multitask 把子代理放到后台：父对话先结束自己的 turn，子代理完成后客户端再发一条完成通知，唤醒父代理继续。桥接在这条链路上有三处断点，叠在一起表现为「子代理停在 Stopped，父代理不再说话」：

| 断点 | 原因 | 修复 |
|---|---|---|
| 完成派发 | 客户端只在 Statsig gate `long_running_jobs` 开启时派发后台完成通知；Grok Build 未登录时上游 bootstrap 401，桥接的本地 bootstrap 没有这个 gate | 本地 bootstrap 与上游 patch 两条路径都显式启用 |
| 完成通知 | 活跃流上的 `BackgroundTaskCompletionAction` 落到 unsupported 分支被忽略 | 运行中注入通知并打断当前 round；已结束则用完成通知重放父请求 |
| 状态回写 | checkpoint 永远写 `Backgrounded`，`Success / Error / Aborted` 从未写入 | 收到完成通知时按 `BackgroundTaskStatus` 更新状态与完成时间 |

**异步语义保留**：`is_background` 同时接受模型显式 `run_in_background` 意图与客户端 `SubagentSuccess.background_reason` 回报，任一为真即按后台处理。下行 `agent.v1.TaskArgs` 本身没有后台字段（3.30.20 实测），客户端是否异步执行由它自己的模式决定；两条信号取并集，异步模式不被降级。

**同步阻塞不受影响**：模型显式 `run_in_background=false` 且客户端同步完成时，两条信号都为空 → `is_background=false` → 工具结果直接回到模型循环，不经过后台状态机。

**3.33 的完成通知 header 兼容（0.2.45）**：Grok Build 3.33 的 `background_task_completion` 只带 `x-parent-request-id` / `x-root-parent-request-id`，父工具调用 id 放在请求体 `BackgroundTaskCompletion.tool_call_id`；同一 `request_id` 的后续 append（心跳、exec 结果）则完全不带 parent header。上游要求两个 header 同时存在，这两种请求都会被 400 拒绝，客户端因此把任务标为「Stopped with error」并每约 90 秒重试。0.2.45 从请求体补全 tool call id、已绑定 parent 的 transport 对后续 append 复用原 parent，并对无法确定父 transport 的完成通知返回 200 确认；三个平台引擎升至 `0.2.19`，Linux 引擎暂保持 `0.2.16` 并在 `integrity.json` 的 `platformEngineVersions` 中单独 pin。

**0.2.57：完成通知改由客户端派发（issue #20）**：Grok Build 在后台任务结束后会自行发一条 `background_task_completion` Run，四个 `x-parent-*` 头全无、tool call id 只在请求体里；0.2.45 的宽容分支把它判为「无法绑定父 transport」并返回 200 空响应，客户端等不到 run 流，便按同一 tool call id 重复上报（实测 5 次 / 5 分钟）。同时 0.2.8 起的服务端主动唤醒要求父 transport 保持打开（延迟 `turn_ended`、续接窗口 15 分钟），而 Grok Build 不接受服务端推送的 run（推送后约 0.6 秒被 cancel），两套机制互斥，主会话因此停在运行态。0.2.57 恢复回合正常结束（父 transport 2 秒空闲释放），把无父头的 completion 当作客户端派发的普通 Run 在当前 transport 上执行，并按 `conversation_id` + `tool_call_id` 做 5 分钟幂等去重；服务端唤醒保留为父 transport 仍存活时的兜底。

### 5.3 0.2.3：为什么 3.29+ 是“卡住”而不是报错

```text
Grok Build 3.29+（gate bidi_append_binary_encoding_disabled 默认 false）
        │  BidiAppend 改用 data_binary（tag 4）装 AgentClientMessage
        ▼
旧桥接：data_binary 非空 → 返回 Protocol 错误 → InvalidArgument
        │  客户端判定不可重试，只丢弃这条上行消息
        ▼
下行 RunSSE 流仍处于打开状态，但没有 AgentServerMessage 可读
        │  30 秒无入站 → stall detector 触发
        ▼
界面提示 “Connection stalled”
```

因果的要点是**错误在上行通道，症状在下行通道**：`BidiAppend`（无状态追加）与 `RunSSE`（服务端流）是两条独立请求（见 2.3），上行失败不会关闭下行流。“stalled” 指的是下行长时间没有数据，而不是上行那一次错误；只看 Grok Build 侧日志容易误判成网络或账户问题。

**修复原理：解编码与解协议分开**

```rust
let payload = if !request.data_binary.is_empty() {
    request.data_binary.clone()      // 3.29+：原始 protobuf 字节
} else if !request.data.is_empty() {
    hex::decode(&request.data)?      // 3.28 及以前：hex 文本
} else {
    return Err(Error::Protocol("BidiAppend contains no AgentClientMessage".into()));
};
```

- `data` 和 `data_binary` 承载的是**同一个** `AgentClientMessage`，区别只在外层编码（hex 字符串 vs 原始字节）。两代客户端的字段号（`1/2/5/3/4/6/7/8`）已交叉验证一致，所以正确做法是把载荷先归一到字节，再交给同一个解码器，而不是并排维护两套协议实现。
- 分支依据是**字段是否为空**，不是版本号或 User-Agent。Grok Build 若把 gate 灰度关回去，`data_binary` 为空，自动落回 hex 分支；反之亦然。桥接因此对客户端的灰度回退免疫，也不需要每次升级 Grok Build 后补版本判断。
- 解码失败转储改为 `.bin`：3.29+ 的载荷不再经过 hex，落原始字节可原样喂给 `protoc --decode` 复现，同时避免“转储内容 ≠ 实际载荷”。

### 5.4 0.2.4：短名只动渲染层（0.2.54 起保留供应商标签）

模型条目里有三个各司其职的字段，上游把前两个混用了：

| 字段 | 作用 | 增强版取值 |
|---|---|---|
| `display_name` | Grok Build 模型选择器的主标签 | `Opus · routing group`（0.2.54 起；0.2.4–0.2.53 为 `Opus`） |
| `tooltip_data` | 悬浮提示 | `Magpie / group/opus` |
| `model_id` | 请求中的 `model_hash`，决定路由与计费 | 不变 |

上游用 `"${name} · ${id}"` 生成 `display_name`，而 Magpie 的模型名本身已含 ` · routing group`，拼接后成为三段；选择器宽度有限，三段名被截断成难以辨认的前缀。0.2.4 起 `short_name()` 取第一个 ` · ` 之前的部分避免三段长名；0.2.54 起（issue #54）为区分多个供应商共用的同名模型，默认显示名保留完整的「模型名 · 供应商」标签，仅剥离末尾与模型 id 相同的段（如 `Opus · routing group · group/opus` → `Opus · routing group`）；名称为空时回退 `id`，保证标签非空。控制台自定义显示名以 `alias: true` 随目录下发，引擎原样显示（不追加供应商、不剥离任何段）。

`model_id` 参与哈希与路由查表（见 2.4），所以短名改造**只能**停在渲染层。两处原生改动（0.2.3 的解码、0.2.4 的短名）都必须重建二进制并重算 `integrity.json` 摘要，否则安装器的版本配对校验会拒绝加载（见 4.3）。

### 5.5 沿用上游、但值得说明原理的部分

- **3.27 本地循环开关与 Statsig 哈希**：Grok Build 用 Statsig gate `agent_host_local_loop` 决定客户端走新的本地循环（`RunInferenceRunRequest`）还是经典 agent 循环。桥接在 `BootstrapStatsig` 的响应里把该 gate 置为 `false`。客户端的键不是 Statsig 官方文档里的 base36 djb2，而是 `hash*31+charCode` 的**十进制**字符串（workbench 的 `Hashing.js` 与 Molten 的 `soo` 一致）；旧版桥接用 `5381*33^c` + base36，覆盖键对不上。workbench 先查字面名、再查哈希键，所以 IDE 一直正常；Molten 只查哈希键，gate 保持上游的 `true`，Agents Window 于是切到桥接未实现的 `RunInference`。0.2.46 修正算法与进制，并在日志中记录 `hash_used`。
- **隐藏 Auto**：在 `AvailableModels` 的 field 15 下发 `hide_routed_model_view = true`，并附带一个**空的** `NoButton` 子消息。空消息必须显式编码存在——protobuf 的 presence 本身就是语义，它负责覆盖客户端此前缓存的 Auto 控件；字段缺省等于不表态，客户端会沿用旧配置。
- **其余沿用**：15 秒目录同步（内容未变不重写）、端口持久化、网关 60 秒宽限、代理 journal 恢复、独立 CA。

### 5.6 未改变的部分（差异边界）

- 不修改 Grok Build 安装包或二进制；
- 不改变 Grok Build 的登录与账号体系；
- 不接管 Tab 补全；
- 不改变 Magpie 网关的模型路由与计费；
- 不向上游推送任何内容，本 fork 仅在本机使用。

---

## 六、致谢与免责声明

### 致谢

- 原生核心：[leookun/cursor-byok](https://github.com/leookun/cursor-byok) v1.0.1（MIT）
- 底层引擎（独立项目）：[kingchen95272025/cursor-byok-enhanced](https://github.com/kingchen95272025/cursor-byok-enhanced)（本插件固定标签并直接构建）
- 插件框架：[nodlles/magpie-agent-cursor-bridge](https://github.com/nodlles/magpie-agent-cursor-bridge) v0.2.2
- 第三方说明见 `THIRD_PARTY_NOTICES.md`

### 免责声明

本项目用于本机在 Magpie 与 Grok Build 之间做协议适配。Grok Build 的私有协议可能随版本变化，升级 Grok Build 前建议先确认桥接版本兼容性。使用本桥接产生的模型调用费用由 Magpie 侧的配置决定。
