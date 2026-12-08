# magpie-monitor（Magpie 监控）

零依赖、纯只读的 **Magpie 侧边栏独立监控页面插件**，支持 **物理机、虚拟机、Docker 与 K8s 容器**。界面采用清晰的四层可观测性结构：

1. **核心运行水位（默认主视口）**：4 张聚焦 KPI 卡（容器/主机内存水位、CPU 与负载、网络吞吐与活跃连接、Magpie 网关实时）+ 双实时趋势曲线；
2. **Magpie 服务运行与按账号额度**：紧凑服务状态条（版本、`magpie` / `magpie-bun` 占用、启用账号数、今日请求/缓存命中/TTFT）+ 全宽**按账号维度额度卡片**（读取 `/v1/magpie/quotas?kept=1` 缓存，零额外上游请求）；
3. **专项子进程模块 · Antigravity (`agy`)**：
   - **并发容量估算器**：基于当前安全水位（默认 85%，可交互切换 80/85/90% 及手动模拟单会话内存）与实测单会话均值 / P90 内存，结合 PTY 与 PIDs 槽位上限，实时给出「还能再开几个并发」与「理论总承载上限」；
   - **活跃会话与子进程树剖析**：按 `tui-helper (PTY) → agy (+ mcp-helper / language_server)` 递归归组，展开查看每个子进程的实时 RSS / PSS / CPU% / FD / PTY 与脱敏命令行；
   - **历史长会话内存增长榜单**：合并统计运行中与近期已结束会话，支持按**内存增长量 (`+MiB`) / 峰值内存 / 持续时长**排序，直观定位缓慢内存泄漏；
4. **按需展开的右侧实时详情抽屉（渐进式披露）**：TCP 12 态与 FD/PTY/PIDs 句柄配额、磁盘挂载与 Cgroup 细项、Magpie 服务全量明细（已装插件、Top 模型用量、最近 20 条路由请求与 TTFT）、`agy` 存储与池参数、全量 Top 40 进程排行以及 AI Agent 接入指南全部默认收起于底部胶囊栏（出现异常自动亮预警红/黄点），点击即滑出实时同步抽屉，关闭时不产生多余 DOM 渲染。

## AI Agent / 外部平台接入（权限跟随 Magpie 主进程）

- **方式一（推荐 · 原生 MCP 工具）**：插件向 Magpie 注册了两个纯只读工具 `telemetry`（支持 `scope=summary|service|agy|infra|quotas|processes|full`）与 `diagnose`（输出健康评分 0-100、异常列表、并发余量与运维建议）。Magpie 自动将其暴露在 `/mcp/magpie/tools/magpie-monitor`（Streamable HTTP），**100% 复用 Magpie 主进程的 Gateway Key 鉴权、IP 白名单与插件开关**，无需开放额外端口；
- **方式二（只读 REST JSON API）**：`GET /api/agent/telemetry?scope=summary`、`GET /api/agent/diagnose`、`GET /api/stream?interval=2000`，支持 `Authorization: Bearer <Magpie Gateway Key>`（完整或只读 Key 均可，由插件实时向本机 Magpie `/v1/magpie/limit` 校验，严格拒绝受限/禁用 Key）。

## 安全与低开销保障

- **零核心改动、零业务链路侵入**：不注册任何 `onRequest` / `middleware` / `fetch` 钩子，对 AI 请求转发 0ms 额外延迟；
- **纯只读接口**：仅允许 `GET`，不提供杀进程/写配置等危险接口；绝不读取 `/proc/<pid>/environ`，命令行敏感参数自动脱敏；
- **极低自身开销 & 实时推送**：Linux 下直读 `/proc` 与 `/sys/fs/cgroup` 虚拟文件，不 fork `ps`/`top`/`df`；默认通过 **SSE (`text/event-stream`)** 单连接增量推送（支持 1s / 2s / 5s / 暂停，服务端多标签页共享同一采样器，异常自动降级轮询），切走或关闭页面自动断开实时流；
- **原生安全反代**：仅监听 `127.0.0.1`，在 `magpie web` 远程浏览器模式下由 Magpie `/_magpie/service/` 自动反代并复用登录鉴权。

## 安装

### 方式一：命令行（推荐）

```sh
magpie plugin add github:ghostg00/magpie-monitor
```

### 方式二：Magpie Web / 桌面页面

打开 **Plugins（插件）** → 输入 `github:ghostg00/magpie-monitor` 安装并启用 → 刷新页面后，在左侧边栏 **插件** 分组下点击 **「Magpie 监控」** 即可打开。

### 方式三：本机独立预览

```sh
node server.mjs
# 浏览器打开 http://127.0.0.1:3458/
```

## 插件配置项（Options）

可在 `Plugins → Installed → Magpie Monitor → Options` 修改：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `3458` | 插件本机只读服务监听端口（仅绑定 `127.0.0.1`） |
| `sampleIntervalSec` | `10` | 后台环形缓冲低频采样间隔（秒，3~120） |
| `historyPoints` | `180` | 内存中保留的历史曲线点数（内存恒定 < 1MB） |
| `safeMemoryPct` | `85` | 并发容量估算默认安全内存水位（50~95%） |
| `fallbackSessionMb` | `512` | 尚未观测到任何 `agy` 会话时的默认参考单会话估值（MiB，产生请求后自动校准） |
| `gateway` | `""` | 可选手动指定 Magpie 网关地址（留空自动探测本机 `MAGPIE_ADDR` / `gateway.json` / `127.0.0.1:3425`） |

## 测试

```sh
npm test
```
