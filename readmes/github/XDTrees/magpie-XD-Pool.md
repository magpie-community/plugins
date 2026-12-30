# magpie-XD-Pool

> 本仓库为 [`XDTrees/magpie-XD-Pool`](https://github.com/XDTrees/magpie-XD-Pool)，npm 包名 `magpie-xdpool`；从 `dsh-xdpool/magpie-bridge/` 拆出独立维护。

Magpie 官方扩展生态中的 **XDPool Bridge**。它是 [XDPool](https://github.com/XDTrees/dsh-xdpool) 在 **Magpie 侧**的独立插件：在 Magpie 的插件宿主内运行一个只监听本机回环地址的控制面，让 DSH 侧的 `dsh-xdpool` 可以通过官方 Gateway API 读取目录、账号、额度与用量，并完成本机配对。

> 本仓库只包含 Magpie 侧 Bridge 插件。DSH 侧插件、DSH 的 UI、迁移与额度中心不在此仓库；二者通过本机 HTTP 配对协议协作，见 [与 DSH 侧的关系](#与-dsh-侧的关系)。

## 目录

- [项目用途与架构](#项目用途与架构)
- [与 DSH 侧的关系](#与-dsh-侧的关系)
- [环境与兼容性](#环境与兼容性)
- [安装](#安装)
- [配置](#配置)
- [与 DSH 配对](#与-dsh-配对)
- [HTTP API](#http-api)
- [管理页面](#管理页面)
- [本地开发、测试与打包](#本地开发测试与打包)
- [更新与卸载](#更新与卸载)
- [安全边界](#安全边界)
- [已知限制与验证状态](#已知限制与验证状态)
- [License](#license)

## 项目用途与架构

XDPool 的目标是把用户已有的模型订阅/额度接入 DSH。Magpie 负责聚合供应商、账号和 Gateway；DSH 侧插件负责展示与调用。二者需要一个**本机、低权限、只读优先**的桥，这就是本插件。

```text
┌─────────────────────────────┐
│ DSH / dsh-xdpool（独立仓库） │
│ 配对、额度中心、模型选择     │
└──────────────┬──────────────┘
               │ 127.0.0.1 HTTP + Bearer token
               ▼
┌─────────────────────────────┐
│ magpie-xdpool（本仓库）      │
│ 控制面 / 配对 / 页面服务      │
│ 官方 Gateway 只读适配         │
└──────────────┬──────────────┘
               │ Magpie 官方 Gateway API
               ▼
┌─────────────────────────────┐
│ Magpie 插件宿主 / Gateway    │
└─────────────────────────────┘
```

职责划分：

- **本插件负责**：本机控制面、一次性配对与 token 校验、Magpie Gateway 只读数据归一化、受支持的官方 CLI 快捷操作、Magpie 页面里的配对/状态页。
- **本插件不负责**：修改 Magpie 核心、读取 Magpie 私有 JSON 存储、创建/撤销 Gateway Key、安装/卸载其他插件、额度展示 UI、数据迁移执行。
- **DSH 侧负责**：保存 token、调用本桥、展示额度中心、决定 `magpieMode`、迁移预检与导出策略。
- **Magpie 原生负责**：账号登录、OAuth、供应商/路由组配置、Gateway Key 与插件生命周期。

插件入口是 `index.mjs`。它默认导出 `{ id, server(input, options) }`，在 Magpie 调用 `server()` 前不会启动 HTTP 服务、写文件或启动定时器。`package.json` 的 `magpie` 字段声明了页面、图标、默认端口和权限（当前为空）。

## 与 DSH 侧的关系

本仓库**不能单独完成跨端功能**。一次完整链路是：

1. DSH 侧 `dsh-xdpool` 调用 `POST /xdpool/pair/request`，拿到 `requestId` 与 6 位配对码。
2. 用户在 Magpie 的 **XDPool Bridge** 页面输入配对码并批准。
3. DSH 轮询 `GET /xdpool/pair/status`，在批准后的第一次轮询拿到一次性 token，并保存在 DSH 自己的数据目录。
4. DSH 之后用 `Authorization: Bearer <token>` 读取受保护接口。
5. DSH 的额度中心、模型选择、迁移入口等 UI 全部在 DSH 侧；本插件只提供数据与配对能力。

因此：

- 没有 DSH 侧插件时，本 Bridge 仍可独立安装、运行、测试；但不会自动出现 DSH 的额度中心。
- 没有本 Bridge 时，DSH 侧无法完成 Magpie 配对，也无法读取 Magpie 的账号/额度数据。
- 迁移、导出、Local 模式回滚属于 DSH 侧能力；本插件的“数据迁移与导出”页签只是**边界说明**，不执行迁移。

## 环境与兼容性

- Node.js：**>= 22**（`package.json` 的 `engines.node`）。
- Magpie：`package.json` 的 `engines.magpie` 声明 **>= 0.1.5685**；控制协议版本为 **1.0**。
- Magpie 官方 CLI：可选，仅全局签到（`magpie accounts checkin`）使用；快照与配对接口不依赖 CLI。
- 网络：只支持本机回环；启动时拒绝 `0.0.0.0` 等非回环地址。
- 平台：代码使用 Node 内置模块与跨平台路径 API；本独立仓库的自动化测试可在 Windows/Linux/macOS 上运行。**没有**在本仓库重新做三平台真实 Magpie 宿主验收。

`0.1.5685` 是插件清单声明的下限，不代表已对每个 Magpie 版本逐一做兼容矩阵。Magpie 接口不兼容时，DSH 侧应暂停联动并提示，而不是静默降级。

## 安装

### 方式 A：Magpie 插件管理器

在 Magpie 的插件管理界面选择“从本地目录/本地 tgz 安装”，指向本仓库目录或 `npm pack` 生成的 tgz。安装后打开 **XDPool Bridge** 页面。

### 方式 B：官方 CLI

以 Magpie 当前版本的官方 CLI 语法为准；开发时使用的形式是：

```powershell
magpie plugin add <本仓库目录或 magpie-xdpool-0.1.0.tgz>
```

打包：

```powershell
npm pack
```

> 安装/重载由 Magpie 自己管理。本仓库不要求、也不建议为了安装重启正在运行的 Magpie 或 DSH 实例；按 Magpie 插件管理器的提示操作即可。

安装后默认监听 `127.0.0.1:3477`。如果端口被占用，用插件选项 `port` 或环境变量 `XD_POOL_BRIDGE_PORT` 换端口，并在 DSH 侧同步 Bridge 地址。

## 配置

插件选项（Magpie `magpie.options`）：

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `3477` | 本机控制面端口 |
| `gateway` | 空 | Magpie Gateway 地址；为空时回退环境变量 |

环境变量（优先级低于显式插件选项，高于默认值）：

| 变量 | 用途 |
|---|---|
| `XD_POOL_BRIDGE_PORT` | 控制面端口 |
| `MAGPIE_GATEWAY` / `MAGPIE_ADDR` | Magpie Gateway 地址 |
| `MAGPIE_BIN` | 官方 `magpie` 可执行文件路径 |
| `MAGPIE_HOME` | Magpie 安装目录（用于推导 `magpie`/`magpie.exe`） |
| `MAGPIE_CONFIG_DIR` | Magpie 数据目录；也用于推导 CLI 路径 |

数据目录与配对文件：

- 插件数据目录（扁平、插件自有）：优先取插件选项 `dataDir`，其次环境变量 `XDPOOL_BRIDGE_DATA_DIR`，默认 `%LOCALAPPDATA%/magpie-xdpool-bridge`（无 `LOCALAPPDATA` 时为 `~/.local/share/magpie-xdpool-bridge`）；**不会**使用 `input.directory` 作为写入根，也不会在其下再嵌套一层 `magpie-xdpool/`。
- 配对文件：`<数据目录>/pairing.json`；最近成功快照：`<数据目录>/last-good.json`。配对文件只保存客户端元数据与 token 的 SHA-256 哈希，不保存明文 token。
- 旧目录一次性安全迁移：启动时若新目录尚无 `pairing.json`，会从旧嵌套目录 `<数据目录>/magpie-xdpool/` 或 `input.directory/magpie-xdpool/` **复制**（绝不移动/删除）`pairing.json` 与（若存在的）`last-good.json` 到新目录，并打脱敏日志。
- 文件权限尽量设为 `0600`（Windows 上由 Node 尽力设置）。

**不要**通过编辑 `providers.json`、`logins.json`、`account-groups.json` 等 Magpie 内部文件来配置本插件；本插件也不会读取它们。

## 与 DSH 配对

1. 在 DSH 侧发起 Magpie 配对，记下 6 位配对码。
2. 打开 Magpie 的 XDPool Bridge 页面，在“待批准配对”里输入配对码并批准。
3. DSH 轮询状态接口，拿到 token 后完成连接。
4. 在页面的“已配对客户端”里可以看到客户端名称、版本、协议和最近活动时间。
5. 需要解除时，DSH 调用 `DELETE /xdpool/pair/client`；服务端删除对应客户端记录。

配对码默认 **5 分钟**有效；token 只在批准后的第一次状态轮询返回一次；服务端只保存哈希。客户端被撤销后，原 token 立即失效。

## HTTP API

所有接口默认只在本机回环地址可用（canonical 前缀 `/xdpool/v1`，兼容前缀 `/xdpool/`）。未特别说明的接口不需要 Bearer；标注“Bearer”的接口必须携带 `Authorization: Bearer <token>`；页面管理写操作需要 `Content-Type: application/json`、`X-XDPool-Bridge: 1` 以及会话 Cookie + 一次性 CSRF token（`GET /xdpool/v1/page/state` 只读复用当前会话的 CSRF token，不会在 GET 时轮换）。

### 公共 / 配对 / 页面只读

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/` | 管理页面 HTML |
| `GET` | `/boot.js` / `/icon.svg` | 页面静态资源 |
| `GET` | `/xdpool/v1/health` | 服务与 Gateway 健康状态；带有效 token 时 `paired: true`（不在 health 中调上游） |
| `GET` | `/xdpool/v1/csrf` | 显式签发新会话与 CSRF token |
| `GET` | `/xdpool/v1/page/state` | 页面状态：待批准、已配对客户端与当前会话 CSRF token（只读复用，不轮换；不含 `pollSecret`） |
| `POST` | `/xdpool/v1/pair/request` | 创建配对请求，返回 `requestId`、`pollSecret`、6 位 code、过期时间 |
| `GET` / `POST` | `/xdpool/v1/pair/status` | 凭 `requestId` + `pollSecret` 查询状态；批准后在 ack 前返回一次明文 token |
| `POST` | `/xdpool/v1/pair/ack` | 确认已收到 token，关闭投递窗口 |

### 页面管理会话（Cookie + CSRF）

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/xdpool/v1/pair/approve`（`/page/approve`） | 批准配对请求 |
| `POST` | `/xdpool/v1/pair/deny`（`/page/deny`） | 拒绝配对请求 |
| `POST` | `/xdpool/v1/pair/revoke` | 撤销指定客户端 |
| `POST` | `/xdpool/v1/pair/reset` | 重置全部客户端（默认）；带 `scope: 'self'` 且有 Bearer 时仅重置自身 |
| `DELETE` | `/xdpool/v1/pair/client` | 撤销自身（带 Bearer）或指定客户端（CSRF） |

### 受保护（Bearer token）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/xdpool/v1/snapshot` | `BridgeQuotaSnapshot` v1 快照（被动缓存视图）；支持 `ETag` / `If-None-Match` → `304`，`304` 与 `401` 响应均保留 CORS 白名单头 |
| `POST` | `/xdpool/v1/snapshot/refresh` | **手动实时刷新**：向上游传递 `{ kept: false }` 刷新意图（HTTP 层省略 `kept` 参数而非发 `kept=1` 缓存视图），仍受 single-flight 与 60s 冷却保护 |
| `POST` | `/xdpool/v1/actions/checkin` | 全局签到（官方 CLI `magpie accounts checkin`，仅全局 WorkBuddy 范围，不支持按账号指定），受冷却保护 |
| `POST` | `/xdpool/v1/import/session` | 签发 90 秒有效的一次性 `importToken`（只存哈希） |
| `POST` | `/xdpool/v1/import/accounts` | **同时要求已配对 Bearer 与有效一次性 `importToken`**；`importToken` 消费一次即作废，90 秒过期 |
| `GET` | `/xdpool/v1/diagnostic` | 脱敏诊断快照导出（身份字段脱敏、`id` 任意长度脱敏、去 token/邮箱） |

已废弃路由 `/xdpool/v1/gateway-keys`、`/groups`、`/plugins`、`/action`、`/page/resources`、`/catalog` 等已下线，返回 `404`；本桥不提供 Gateway Key 管理、供应商开关或路由策略修改接口。

## 管理页面

页面资源由本插件自己提供，入口是 `page/index.html`：

- **连接与配对**：Bridge/Gateway 状态、待批准配对、已配对客户端。
- **网关与插件**：Magpie Gateway Keys（只读、默认打码）和插件列表（只读）。
- **数据迁移与导出**：仅说明边界；本版本不执行迁移/导出。DSH 侧的迁移预检与凭据策略在 DSH 仓库。

页面默认对敏感文本打码，可点“隐私：临时显示”在本次会话中临时展示；Gateway Key 始终只显示打码后的值。

## 本地开发、测试与打包

```powershell
# 无运行时依赖；npm install 只用于生成/校验锁文件
npm install

# 运行单元/集成测试（使用本地假 Magpie Gateway，不需要启动 Magpie）
npm test

# 语法检查所有 .mjs/.js
npm run check

# 检查 npm 包实际包含哪些文件
npm run pack:check
# 或
npm pack --dry-run
```

项目没有 TypeScript/编译步骤；源码即 ESM 运行时文件（`lib/contract/*.ts` 由 Node >= 22.19 原生类型擦除加载）。`npm pack` 生成 `magpie-xdpool-0.3.0.tgz`，包含 `index.mjs`、`lib/`、`page/`、`README.md`、`LICENSE`；`tests/` 与 `scripts/` 不进入发布包。

测试覆盖：

- 配对、认证、ACK 后 token 窗口关闭、撤销、协议版本不匹配。
- 快照 ETag / 304（含 CORS 头）、冷启动 `last-good.json` 回退与首次实时拉取不锁死、手动刷新 `kept` 意图与 60s 冷却。
- 数据目录扁平化与旧目录一次性复制迁移（不删旧文件）。
- 一次性 90 秒 `importToken` + 配对 Bearer 双重要求的导入窗口、预检去重与按账号回执。
- 页面静态资源、页面状态 CSRF 只读复用、回环与 Origin/Host 安全边界。
- `redact.ts` 身份字段与任意长度 `id` 脱敏、契约文件 provenance SHA-256 校验。

## 更新与卸载

- **更新**：用 Magpie 插件管理器重新安装新目录/tgz，或按当前 Magpie CLI 的插件更新命令操作；本插件没有自动更新逻辑。
- **卸载**：在 Magpie 插件管理器卸载，或使用官方 CLI 的插件移除命令（具体语法以当前 Magpie 版本 `magpie plugin --help` 为准）。
- **可选数据清理**：卸载后如需彻底移除配对状态，删除插件数据目录（默认 `%LOCALAPPDATA%/magpie-xdpool-bridge` 或配置的 `dataDir`）。删除后已配对客户端需要重新配对；不要删除 Magpie 的其他数据目录。
- 本插件不修改 Magpie 核心，也不在卸载时自动删除 Magpie 内部数据。

## 安全边界

- 只监听 `127.0.0.1`、`localhost` 或 `::1`；传入其他 host 会启动失败。
- 配对 token 只以 SHA-256 哈希落盘；明文 token 仅在 ACK 前的投递窗口内返回给持有 `requestId` + `pollSecret` 的请求。
- 配对码 5 分钟有效，支持拒绝和撤销。
- 只读优先：不提供 Gateway Key 管理、provider/group 开关或路由修改；相关旧路由已封禁（404）。
- CLI 只用于全局签到 `magpie accounts checkin`，使用 `execFile` 而不是 shell，固定参数、不使用 shell 插值。
- 管理页面的写接口（`/xdpool/v1/pair/*`）使用回环 HttpOnly `SameSite=Strict` 会话 Cookie + 一次性 CSRF token（POST 校验通过即轮换；`GET /page/state` 只读复用当前 token，不再在 GET 时轮换）。
- `/import/accounts` 除一次性 90 秒 `importToken` 外，还必须携带已配对的 `Authorization: Bearer` token；`401` 响应同样携带白名单 CORS 头。
- 本仓库测试使用假 Gateway 和合成数据，不包含真实 API Key、OAuth 凭据或用户账号信息。

## 已知限制与验证状态

### 已实现并已有自动化验证

- 插件入口、页面服务、配对/认证、ACK 投递窗口、撤销、协议版本检查。
- 快照缓存、冷启动 last-good 兜底、手动刷新 `kept` 意图透传、冷却与 single-flight。
- 扁平数据目录与旧嵌套目录一次性复制迁移。
- Bearer + 一次性 `importToken` 双重保护的导入会话与账号导入回执。
- 无 Monorepo 路径依赖；CLI 可执行文件解析不写死本机路径。

### 已实现，但本独立仓库尚未重新做真实宿主验证

- 在真实 Magpie 宿主中安装、加载、打开页面、由 Magpie 分配端口并保持常驻。
- 与真实 Magpie Gateway（不同版本）的兼容性；`>=0.1.5685` 是清单声明，不是完整版本矩阵。
- 与真实 DSH 侧 `dsh-xdpool` 的跨端配对、重连和错误恢复；DSH 侧不在本仓库。
- 在 Windows 以外的真实 Magpie 宿主上运行（自动化测试可跨平台，但宿主验收未做）。

### 尚未实现 / 依赖外部支持

- 数据迁移执行与 Local 模式回滚由 DSH 侧主导（本桥只提供受控导入入口，且默认 `liveImportEnabled: false`）。
- Gateway Key 创建/撤销、插件安装/卸载、供应商/路由配置：属于 Magpie 原生界面/CLI。
- 局域网/公网访问：不支持，也不计划通过关闭回环限制来实现。
- 路由 dry-run：未实现。
- 聊天代理：本桥不提供 `/xdpool/chat`；对话请求由 DSH 直接走 Magpie Gateway。

## License

MIT。见 [LICENSE](./LICENSE)。
