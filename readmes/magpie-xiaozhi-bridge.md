# magpie-xiaozhi-bridge

把 **Magpie 资源库里配置的 MCP 服务器**转发给**多个小智 AI 设备**使用。

> **源码**：[github.com/hbyangfan84/magpie-xiaozhi-bridge](https://github.com/hbyangfan84/magpie-xiaozhi-bridge)
> **文档**：[Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins) · [小智 MCP 文档](https://docs.xiaozhi.me/zh/mcp/quickstart.html)
> **许可**：MIT（详见 [LICENSE](LICENSE)）

Magpie 自带 MCP 路由，会把资源库里的 MCP 服务器聚合到一个 Streamable HTTP 端点（`/mcp/magpie/hub`）。小智侧用 WebSocket 接收 MCP JSON-RPC 消息。这个插件就是两者之间的桥：

```
小智 A ──WS──┐
小智 B ──WS──┼──> 桥接（每目标独立） ──HTTP POST──> Magpie MCP Hub ──> 资源库 MCP 服务器
小智 C ──WS──┘        ↑ 每个目标独立 MCP 服务白名单
```

桥接跑在 **Magpie 自己的插件宿主进程里**（同一个 Bun 进程），Hub 走本机回环 `127.0.0.1:3425` —— **不需要填 Hub 地址，也不需要网关密钥**。插件加载即自动连接，页面保存配置后约 2 秒自动生效。

**核心能力**
- 同时接入多个小智，每个独立端点、独立链路、独立开关
- 每个小智可单独设置开放哪些 MCP 服务（工具级白名单）
- **元工具模式**（可选）：`tools/list` 只暴露 3 个元工具，工具再多也不会超过小智帧大小上限
- **超长红色告警**：普通模式下一旦 `tools/list` 超限或触发 1009 断连，配置页面顶部显示红色提示，引导开启元工具模式
- 改配置只重建受影响的目标，其它小智不断线
- 表单只需填小智 WS 地址和 MCP 服务白名单

## 前置条件

1. **Magpie MCP 路由已开启**：资源库 → MCP → 打开「MCP 路由」；或 `magpie library mcp router on`。
   工具在 Agent 里显示为 `服务器__工具`（如 `filesystem__read_file`）。
2. **小智 MCP 接入点**：小智控制台 → 智能体 → 扩展能力 → MCP 接入点 → 复制 WebSocket 地址。
   该地址是访问凭据，不要写进仓库或公开日志。

> **不需要网关密钥**：桥接在 Magpie 进程内访问本机 Hub，回环地址免鉴权。只有脱离 Magpie 单独跑 `cli.ts` 从宿主机访问容器时，才需要密钥。

## 安装

**从 npm 安装（推荐）：**

```sh
magpie plugin add magpie-xiaozhi-bridge
```

或在 Magpie 里打开「插件 → 发现」搜索 `xiaozhi bridge`，点安装。

**本地文件夹安装（开发调试）：**

⚠️ Magpie 管理器**只能看到 magpie 进程自己文件系统里的路径**。如果 Magpie 跑在 Docker 里，宿主机路径它根本看不到 —— 这就是「插件管理里没出现」的最常见原因。

```sh
# Magpie 直接跑在宿主机时
magpie plugin add /path/to/magpie-xiaozhi-bridge

# Magpie 跑在 Docker 容器（配置卷 /config）时，先 cp 进容器
docker cp ./magpie-xiaozhi-bridge magpie:/config/magpie-xiaozhi-bridge
docker exec magpie magpie plugin add /config/magpie-xiaozhi-bridge
```

验证是否装上：

```sh
magpie plugin list | grep -i xiaozhi
# 应看到 magpie-xiaozhi-bridge  on
#   tools  magpie-xiaozhi-bridge_xiaozhi_bridge_*
#   page  XiaoZhi Bridge
```

安装后有一个可视化入口：侧边栏「插件」分组下的 **小智 MCP 桥接** 页面（完整表单 + 运行状态 + 前置检查）。

若 Magpie 窗口已开着，关掉插件页再打开（或重启 Magpie）刷新列表。

## 可视化配置（主要用法）

打开侧边栏的 **小智 MCP 桥接** 页面。

**每个小智一行卡片**，字段：

| 字段 | 说明 |
| --- | --- |
| 启用 | 关掉即断开该小智，不影响其它目标 |
| 名称 | 仅用于区分，如「客厅」「卧室」 |
| WebSocket 端点 | 必填，该小智控制台复制的 `wss://…` |
| 开放的 MCP 服务 | **下拉多选勾选**，选项自动来自资源库里的 MCP 服务；一个都不勾 = 全部开放 |
| 元工具模式 | 开启后 `tools/list` 只返回 `search_tools` / `describe_tool` / `call_tool`，小智按需搜索再调用；工具多时强烈建议开启 |
| 超长告警 | 普通模式下超长会记录到 `options.alerts`，页面顶部显示红色提示；开启元工具模式后提示自动消失，无需手动清除 |

高级设置（折叠区）只有转发超时、重连退避两项。Hub 地址和网关密钥不用填 —— 桥接在 Magpie 进程内自动走本机回环。

**服务下拉怎么来的？** 插件宿主启动时读取 Magpie 的 `mcp-hub-servers.json`（资源库 → MCP 的服务配置），把服务名、标题、工具数写进插件 options 的 `catalog` 字段，页面 `magpie.options.get()` 读到后渲染成勾选列表。目录内容没变就不写盘，避免触发 Magpie 重载宿主。在 Magpie 里新增/删除 MCP 服务后，宿主每 30 秒刷新一次目录，刷新页面即可看到新选项。

下拉底部保留「其它服务名」输入框：一是兼容以前手填的、目录之外的服务名（会自动回填到这里，不丢配置），二是可填尚未出现在目录里的服务。工具名格式是 `<服务名>__<工具>`（如 `filesystem__read_file`）或 `<服务名>_<工具>`，勾 `filesystem` 即开放该服务全部工具。也可用 `xiaozhi_bridge_doctor` 工具查看当前 hub 的工具名与服务名。

点「保存配置」后写入 `plugins.json` 的 `options.targets`，插件宿主每 2 秒检查一次指纹，变化即自动应用。旧的单 `endpoint` 格式会自动转成默认目标，兼容已有配置。

**页面为什么不能直接测试连接？** Magpie 插件页面运行在 `sandbox="allow-scripts"` 框架里，CSP 禁止 `fetch` / `WebSocket`。所以页面只负责配置，实际连接由插件宿主内的桥接完成：

- 插件加载即按当前配置启动所有启用的小智
- 页面保存新配置 → 宿主只重建端点/白名单改动过的目标，其它小智不受影响
- 页面本身不发起连接，也不显示实时连接状态

## 运行状态

**不用启动任何独立进程**。插件一加载就自动连，Magpie 重启后也会自动重连。日志里能看到：

```
[xiaozhi-bridge/info] 已启动小智 [xz-…] 客厅 · filesystem
[xiaozhi-bridge/info] 已连接小智端点 wss://api.xiaozhi.me/****c123
```

**可选：独立常驻进程**（想脱离 Magpie 单独跑时才用，此时宿主机访问容器需网关密钥）：

```sh
export MAGPIE_GATEWAY_KEY='sk-magpie-…'   # 仅 cli.ts 场景需要
bun run cli.ts
```

`cli.ts` 从 `plugins.json` 读配置（页面写的值优先），本地文件缺失时自动 `docker exec magpie cat /config/magpie/plugins.json` 读容器那一份。环境变量非默认场景可覆盖：

```sh
export MAGPIE_DOCKER_CONTAINER='magpie'
export MAGPIE_CONTAINER_CONFIG_PATH='/config/magpie/plugins.json'
export MAGPIE_CONFIG_DIR='/host/path/to/magpie/config'
```

## Agent 工具

插件也提供 4 个工具，可在任意 Magpie Agent 里调用：

| 工具 | 作用 |
| --- | --- |
| `xiaozhi_bridge_doctor` | 诊断 hub：initialize + tools/list，返回全部工具名与**服务名列表**（填白名单用） |
| `xiaozhi_bridge_status` | 查看所有小智目标的桥接状态（端点遮盖） |
| `xiaozhi_bridge_apply` | 立即重新读取配置并应用（一般不用，保存后 2 秒自动生效） |
| `xiaozhi_bridge_stop` | 停止当前进程内的所有桥接（停止后需重载插件或重启 Magpie 恢复） |

先跑 `xiaozhi_bridge_doctor`，确认 `ok: true`，再按返回的 `servers` 填每个小智的白名单。

## 配置参考

| 环境变量 | 页面字段 / options 键 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `MAGPIE_XIAOZHI_ENDPOINT` / `MCP_ENDPOINT` | `targets[].endpoint` | — | 小智 WS 端点（必填，旧格式 `endpoint` 兼容） |
| `MAGPIE_HUB_URL` | `hubUrl` | `http://127.0.0.1:3425/mcp/magpie/hub` | Hub 地址（**仅 cli.ts 用**；插件宿主内固定走本机回环） |
| `MAGPIE_GATEWAY_KEY` | `gatewayKey` | — | 网关密钥（**仅 cli.ts 从宿主机访问容器时需要**） |
| `MAGPIE_TIMEOUT_MS` | `timeoutMs` | `120000` | 单次转发超时 |
| `MAGPIE_BACKOFF_MS` | `backoffMs` | `1000` | 重连初始退避 |
| `MAGPIE_MAX_BACKOFF_MS` | `maxBackoffMs` | `600000` | 重连最大退避 |
| `MAGPIE_CONFIG_DIR` | — | `~/.config/magpie` | 强制走本地配置目录（默认本地缺失时自动读容器） |
| `MAGPIE_DOCKER_CONTAINER` | — | `magpie` | 容器名，`docker exec` 读配置用 |
| `MAGPIE_CONTAINER_CONFIG_PATH` | — | `/config/magpie/plugins.json` | 容器内 `plugins.json` 路径 |

## 协议实现要点

- 小智 WS 一帧一条 JSON-RPC；hub 的 SSE 响应按 `data:` 拆成多条分别发回。
- `initialize` 响应头的 `Mcp-Session-Id` 会保存到后续请求。
- `notifications/*`（无 id）→ hub 返回 202，不回发。
- hub 非 2xx 或超时 → 对有 id 的请求回 JSON-RPC error（code -32000），避免小智悬挂。
- 断线指数退避重连（1s → 600s），只有稳定连接超过 20 秒才重置退避，避免 1009 后每秒重连风暴。
- 小智 WS 回帧实测约 64KB 上限。普通模式下 `tools/list` 精简 description/schema，超过 48KB 时按服务轮询裁剪工具；**元工具模式**则从源头把列表固定成 3 个元工具，帧大小与工具总数无关，既不超限也不丢工具定义。
- 超长告警：Bridge 记录「原始帧超 48KB」与「1009 断连」两类证据，插件入口每 2 秒同步到 `options.alerts.items`（只追加不存在的目标，避免写盘触发宿主重载循环）；页面读取后按当前 `metaTools` 过滤渲染红色提示，开启元工具模式即自动消失。
- 元工具模式：`tools/list` 返回 `search_tools`（关键词检索，支持中文）、`describe_tool`（完整 schema）、`call_tool`（桥接层还原成真实 `tools/call` 转发 hub）。工具目录由桥接缓存，小智未先请求 `tools/list` 时会主动向 hub 拉一次兜底。
- 页面用 `magpie.options.get/set` 读写配置，遵守 1 秒节流。

## 真实验证记录

已用真实小智端点 + Magpie 网关密钥跑通：

- 小智 WS 连接建立，主动发 `initialize`（protocolVersion `2024-11-05`，client `xz-mcp-broker`）
- 桥接转发到 hub，拿到 `Mcp-Session-Id`
- 20 秒内 `forwarded: 2`（initialize 响应 + tools/list 结果均已回传），无错误、无重连
- 2026-12-01：修复 1009 后，7 个服务白名单（75 工具）精简并裁剪 7 个工具压到 48KB 内；控制台显示「接入点状态：在线」且工具列表已刷出
- 2026-12-01（v0.5.0）：元工具模式加入后，`tools/list` 固定 3 个元工具（约 1.5KB），工具目录缓存 75 个，`search_tools` 本地命中、`call_tool` 正确还原真实工具名转发

**如果小智侧工具列表为空**：不是桥接问题。检查 Magpie 资源库是否真的配置了 MCP 服务器：

```sh
docker exec magpie magpie library     # 看 MCP servers 一节
```

本机资源库已配置多个 MCP 服务；若 `tools/list` 为空，说明资源库里没有启用任何 MCP 服务。
添加服务器后再刷新小智控制台工具列表：

```sh
docker exec magpie magpie library mcp add <name> <url | command args…>
docker exec magpie magpie library mcp router on
```

## 测试

```sh
bun test
```

33 个测试全通过：SSE 拆帧、session id 透传、工具列表回传、错误回包、plugins.json 读取、指纹变化、坏文件容错、多目标配置、MCP 服务白名单过滤、服务目录写入与去重、tools/list 帧压缩与公平裁剪、元工具定义/关键词检索/请求还原/端到端、超长与 1009 告警记录、告警追加去重。

## 上架到 Magpie「插件 → 发现」

本插件是 `magpie.page` 类型的页面插件（不是供应商插件），上架有三条路：

1. **GitHub topic（最快）**：把项目推到公开 GitHub 仓库，在仓库 Settings → Topics 加 `magpie-plugin`。几分钟后会出现在「发现 → 非官方插件 · GitHub」，按 Star 排序，标注「没有人审阅过」。仓库根目录必须有 `package.json`，且 `page/`、`src/`、`index.ts` 等运行时文件都要提交进仓库（不能只提交构建产物）。图标取 `package.json` 的 `magpie.icon`。
2. **npm + 分享链接**：`npm publish` 后，可用 `magpie://plugin?name=magpie-xiaozhi-bridge` 直接打开 Magpie 里的详情页（从链接进入时详情页会显示源码链接）。插件搜索按 `<关键词> opencode` 查询 npm、只匹配包的 `name` / `keywords` / `description`，所以 `keywords` 里同时带了 `opencode` / `opencode-plugin` 和中文词 `小智` / `小智MCP` / `小智桥接` / `小智AI`，`description` 也写成中英双语，这样用 `xiaozhi` 或 `小智` 都能搜到。
3. **推荐列表 / 官方社区包**：给 `magpie-community/plugins` 的 `registry.json` 提 PR 加一项（见 `registry-entry.json`），页面插件写 `"kind": "page"`，自己仓库发布的包**不要**写 `community: true`。magpie 最多每 6 小时拉一次列表。若要成为自动更新的官方社区包，则放进 `packages/<name>`、包名改为 `@magpie-community/page-xiaozhi-bridge`，推送版本号到 main 即发布。

发布前检查包名是否已被占用：`npm view magpie-xiaozhi-bridge`，被占就换 scope 名（如 `@<you>/magpie-xiaozhi-bridge`）。

## 许可证

**MIT**。你可以自由使用、复制、修改、合并、发布、分发、再许可和/或出售本软件的副本，唯一要求是在所有副本或重要部分中保留版权声明和本许可声明。软件按「原样」提供，不作任何担保。详见 [LICENSE](LICENSE)。

> MIT 不要求衍生作品同样开源——可以把本插件用于闭源项目，只需保留版权和许可声明。

## 已知限制

- 页面只做配置，不能实时测试连接（沙盒限制）。连通性用 `xiaozhi_bridge_doctor` 或看 Magpie 日志里的 `[xiaozhi-bridge]` 行。
- 页面在 `sandbox="allow-scripts"` 沙盒里，**没有 `allow-forms`**：不能用 `<form>` + `type="submit"`（浏览器会拦截提交，按钮点了没反应）。保存按钮用普通 `<button>` + click 事件实现。
- 只转发 tools（Magpie MCP 路由本身只提供 tools，不含 resources/prompts）。
- 命令型 MCP 服务器（如 `npx …`）运行在本机，权限等同于当前用户；网关密钥只给信任的人。
- 工具超过 10 个时，Magpie 路由默认启用 `find_tools` / `call_tool` 按需加载；如需全部工具，在 Magpie MCP 路由设置里关闭按需加载。
