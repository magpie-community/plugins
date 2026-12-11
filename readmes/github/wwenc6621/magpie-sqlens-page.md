# Magpie Sqlens Page

把 `sqlens-vscode` 的数据库能力搬进 magpie：一个三栏工作台，同时向 magpie Library 自动注册 MCP 工具。原有 VS Code 扩展工程保持不变。

## 结论

- 布局为三栏结构：左侧自上而下依次为连接、Schema 与收藏 SQL 三块，块间分隔条可拖动调整高度，双击恢复默认比例；右侧上方 SQL 编辑器、下方 SQL 控制台。左侧沿用 magpie 窗口背景色，右侧编辑区与结果区使用卡片白底。
- 左侧提供「收藏 SQL」分区，读写 sqlens VS Code 扩展共用的 `saved-queries` 目录；支持打开、重命名与删除。
- 表节点提供右键菜单：关系型驱动支持查看结构与 DDL、复制建表语句、生成测试数据、导出与导入数据、重命名、复制、清空与删除；ClickHouse 支持复制建表语句、导出与导入数据。
- 支持在页面内新建表；MySQL、MariaDB 与 PostgreSQL 支持新建数据库，列类型与常见约束由表单生成。
- Redis 连接按键类型分组浏览，支持分组展开、按键名筛选、分页加载更多与单键条目查看。
- 复用 sqlens 的连接文件与驱动实现，已覆盖 MySQL/MariaDB、PostgreSQL、SQLite、Redis、MongoDB、MSSQL、ClickHouse、Elasticsearch，并支持 SSH 隧道。
- 插件加载时 `server()` 立即返回 `tool` 钩子，同时在后台启动共享 MCP 服务，并把 `http://127.0.0.1:37421/mcp` 与共享令牌写入 magpie Library 的 `magpie-sqlens-page` 条目；该条目由 magpie 为插件自动生成，插件只补充请求头与下发助手，不会产生重复工具。无需手写 `mcp.json`；页面服务与 Node daemon 在后台按需启动，不占用插件加载窗口。
- AI 默认只读；写操作、DDL、危险语句分别受设置与安全策略约束。

## 页面能力

- 连接管理：新增、编辑、复制连接 URI、导入与导出连接、分组折叠、连接与断开。
- 结构浏览：数据库与 schema 切换、表与视图展开、列名与表名插入编辑器、预览前 100 行。
- 表运维：关系型驱动支持查看结构、查看 DDL、复制建表语句、生成测试数据、导出与导入数据、重命名、复制、清空、删除；ClickHouse 支持复制建表语句与数据导入导出。
- 建库建表：MySQL、MariaDB 与 PostgreSQL 支持新建数据库；新建表时可定义列名、类型、长度、是否为空、默认值、主键与注释。
- SQL 控制台：执行、解释、取消、格式化、收藏与历史记录；结果支持表格与 JSON 视图、列筛选、多列排序、分页、单元格编辑与批量保存。
- 快捷键：`⌘↵` 或 `⌘R` 执行选区（无选区时执行当前语句），`⇧⌘↵` 执行全部；Windows 对应 `Ctrl+Enter`、`Ctrl+R`、`Shift+Ctrl+Enter`。`⌘R` / `Ctrl+R` 与 `F5` 不再触发页面刷新。
- 结果图表：数据网格可一键打开图表页签，支持柱状图、折线图与饼图，可切换维度与数值列，并导出 PNG。
- 仪表盘：图表与查询结果可加入仪表盘，卡片按查询实时取数，支持刷新与移除；仪表盘配置持久化，重启页面后保持不变。
- ER 图：MySQL/MariaDB、PostgreSQL、SQLite 与 SQL Server 连接可按当前数据库或 schema 生成实体关系图，展示主键、外键与表间连线；支持拖动表框、复制图片与导出 PNG，重复打开只刷新同一页签。
- Redis 浏览：按 String、Hash、List、Set、ZSet、Stream 等类型分组，支持筛选、分页加载更多与单键条目查看。
- 设置：安全模式、自动收藏 SQL、自动大写关键字、结果每页行数、Redis 扫描批量与值预览、ClickHouse 字符串预览、AI 可用连接与禁用表。

## 安装与运行

```bash
npm install
npm run build
magpie plugin add /Users/wwenc/Documents/code/extensions/magpie-sqlens-page
```

也可以从远端安装，或直接使用命令行安装：

```bash
magpie plugin add github:wwenc6621/magpie-sqlens-page
```

仓库已打 `magpie-plugin` topic，magpie 会在 Plugins → Discover → Unofficial 中列出，按 star 数排序。发布线为 `main` 分支，`release/x.y.z` 分支与 `vX.Y.Z` tag 用于回溯。

安装后从 magpie 侧栏打开「Sqlens」。插件固定监听 `127.0.0.1:3488`；端口被占用时在后台重试，不顺延到其他端口。带路页直接导航到该端口，宿主运行期间不向插件目录写入任何文件，避免 magpie 的路径监视把整个插件宿主判定为过期并重启。

插件加载阶段只创建宿主对象并返回工具钩子，不等待端口绑定，也不启动 Node daemon。首次打开页面或首次调用 MCP 工具时，才启动 daemon。这样单个插件不会阻塞 magpie 的共享插件宿主，也不会连带影响同宿主的 Agent Console。

## 单实例

多个 magpie 窗口或页面同时启用本插件时，整机只保留一个页面服务与一个 daemon：

- 共享令牌存放在 `~/.config/magpie/sqlens-page/page-token`，权限为 `0600`；并发启动时通过独占写入保证只生成一份。
- 后启动的实例发现 `3488` 已被占用时，读取 `/health` 校验服务标识与令牌指纹；两者匹配即接管现有服务，不再监听端口，也不启动自己的 daemon。
- 被接管的实例每 5 秒探测一次宿主服务；宿主退出后由它接管端口并启动 daemon，页面与 MCP 工具不中断。
- 端口被陌生程序占用时不接管，继续按 2 秒间隔重试，待端口释放后自行绑定。
- `/health` 只返回令牌的 SHA-256 前 16 位指纹，不暴露令牌本身。
- 页面令牌失效后，页面停止日志轮询并将状态灯置为错误，提示从 magpie 侧栏重新打开；不会继续以 `401` 静默重试。

MCP 服务与页面服务使用同一套接管规则，但监听独立端口 `37421`，并与 sqlens VS Code 扩展共用该端口：

- 端口空闲时由本插件监听；端口上已有 `server` 为 `sqlens-mcp`、令牌指纹一致的服务时，直接接管端点，不重复监听。
- 接管方每 5 秒探测一次；对方退出后立即接管端口，保证 `library.json` 中的端点始终可用。
- 端口被陌生程序占用时只按 2 秒间隔重试，不顺延端口，避免整机出现第二个 MCP 服务。
- 令牌指纹由 `~/.config/sqlens/mcp-token` 计算，`/health` 只返回指纹，不返回令牌。

## 本地调试

```bash
npm run dev
```

脚本会打印带 gate key 的页面地址，可直接在浏览器中打开。

## 数据位置

| 内容 | 路径 |
| --- | --- |
| 数据库连接 | `~/.config/sqlens/connections.json` |
| 收藏的 SQL | `~/.config/sqlens/saved-queries/<connectionId>/<name>.sql` |
| 插件设置 | `~/.config/magpie/sqlens-page/settings.json` |
| 仪表盘 | `~/.config/magpie/sqlens-page/dashboards.json` |
| MCP 共享令牌 | `~/.config/sqlens/mcp-token` |
| magpie MCP 清单 | `~/.config/magpie/library.json` |

连接文件、收藏 SQL 与 MCP 令牌均与 sqlens VS Code 扩展共用；页面只读取连接配置，凭据不会返回浏览器。仪表盘只保存查询语句与展示配置，不保存结果数据。Windows 下收藏目录为 `%APPDATA%\sqlens\saved-queries`，MCP 令牌位于 `%APPDATA%\sqlens\mcp-token`。

## MCP 工具

| 工具 | 用途 |
| --- | --- |
| `list_connections` | 列出连接，不返回凭据 |
| `list_databases` | 列出连接上的数据库 |
| `use_database` | 切换连接的当前数据库 |
| `list_schemas` | 列出逻辑 schema |
| `list_tables` | 列出 schema 下的表与视图 |
| `describe_table` | 返回列、主键与索引 |
| `explain_query` | 按驱动类型返回执行计划 |
| `search_schema` | 按关键词搜索表名与列名 |
| `table_stats` | 返回表的行数与索引信息 |
| `run_query` | 执行单条只读 SQL |
| `write_query` | 执行单条写语句，受设置控制 |

参数中的 `schema` 指 `list_schemas` 返回的逻辑 schema：SQLite 使用 `main`，MySQL 与 ClickHouse 使用数据库名。把数据库文件名传给 SQLite 的 `schema` 会被忽略并回退到默认 schema。

## 安全默认值

- `readOnly: true`：AI 工具默认只执行查询。
- `allowWrite: false`：写语句默认关闭。
- `allowDdl: false`：建表、改表等 DDL 默认关闭。
- `safeMode: true`：页面执行写语句或结构变更前要求二次确认。
- `UPDATE` / `DELETE` 必须带 `WHERE`。
- `DROP`、`TRUNCATE`、`INTO OUTFILE`、`LOAD_FILE` 等危险语句始终拒绝。
- 查询结果按 `maxRows` 截断，默认 1000 行；超时默认 60 秒。
- 编辑器工具栏的 `LIMIT` 默认 10 行，可切换为 100 / 500 / 1000 / 5000。
- `mcpAllowedConnections` 留空表示 AI 可访问全部连接；填写后按连接 id 或名称限制范围。
- `mcpBlockedTables` 按表名阻止 AI 读取，支持 `schema.table` 形式。

## 设置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `readOnly` | `true` | AI 工具只执行查询 |
| `allowWrite` | `false` | 允许 AI 执行写语句 |
| `allowDdl` | `false` | 允许 AI 执行 DDL |
| `safeMode` | `true` | 页面写操作与结构变更前二次确认 |
| `autoSaveQueries` | `false` | 运行前自动收藏 SQL，相同内容不重复保存 |
| `autoUppercaseKeywords` | `false` | 输入过程中自动大写 SQL 关键字 |
| `maxRows` | `1000` | 查询结果行数上限 |
| `defaultRowsPerPage` | `100` | 结果表格每页行数，最小 10 |
| `redisScanCount` | `100` | Redis 浏览键时每批 `SCAN` 数量 |
| `redisMaxValuePreview` | `512` | Redis 字符串值预览字节数 |
| `clickhouseStringMaxBytes` | `512` | ClickHouse 字符串列预览字节数 |
| `mcpAllowedConnections` | `[]` | AI 可用连接，按 id 或名称匹配；留空表示全部 |
| `mcpBlockedTables` | `[]` | AI 禁用表，支持 `schema.table` |

## 与 sqlens VS Code 扩展的 MCP 协作

- 工具命名与 sqlens 自带 MCP 保持一致，已有提示词可以直接迁移。
- 插件启动后自动更新 `~/.config/magpie/library.json` 中的 `magpie-sqlens-page` 条目：magpie 托管的条目只补充 Bearer 令牌与 `applied` 中各助手的 MCP 列表，保留 magpie 生成的网关地址；条目不存在时才写入 `http://127.0.0.1:37421/mcp` 直连端点。无需手工编辑配置。
- 资源库写入后，需执行 `magpie library sync`（或在 magpie 应用内触发同步）才会下发到 Claude、Codex 等助手；安装插件本身不包含实时轮询。
- 本插件与 sqlens VS Code 扩展共用 `37421` 端口与 `~/.config/sqlens/mcp-token`，通过 `/health` 指纹互认，整机只运行一个 MCP 服务；先启动者持有端口，退出后另一方在 5 秒内接管。
- 两种复制出来的配置内容不同，属于预期：magpie 版指向 `http://127.0.0.1:3425/mcp/magpie/tools/magpie-sqlens-page`，经 magpie 网关转发，令牌来自 magpie Library；VS Code 版指向 `http://127.0.0.1:37421/mcp` 直连共享 MCP 服务，令牌来自 `~/.config/sqlens/mcp-token`。两者暴露的工具集一致，在 magpie 内使用助手时用前者，外部客户端可直接用后者。
- magpie 页面运行在 `sandbox="allow-scripts"` 的 iframe 中，浏览器不允许直接写剪贴板；此时「复制 MCP 配置」会弹出预填并全选的文本框，按 `⌘C` / `Ctrl+C` 即可完成复制。
- 历史条目 `magpie-sqlens`、`sqlens-magpie` 以及旧版本写入的本机 `sqlens` 条目会在注册时自动清理，避免同名工具重复下发；指向外网的 `sqlens` 条目保持不动。

## 已知限制

- SQLite 使用 `sql.js`（WASM），适合查询与小规模写入；超大文件不适合常驻内存。
- 文件型连接（SQLite）不支持切换数据库。
- MySQL 与 ClickHouse 没有独立 schema 层，`list_schemas` 返回空数组，表列表直接使用数据库名。
- ER 图只绘制驱动返回的显式外键，未声明外键的关联不会自动推断；表数量较多时首次扫描耗时随表数增长。
- `createTable` 仍使用旧页面弹窗，未迁移到 React 页签。
- 整表导出支持 CSV、JSON 与 SQL；页面按整表读取后生成文件，超大表受浏览器内存限制。
- 数据导入支持 CSV 与 JSON，按每批 100 行提交；单批上限 500 行。
- 页面服务只监听 `127.0.0.1`；magpie 远程访问时需要端口转发或使用桌面窗口。

## 开发

```bash
npm test          # 工具、设置与安全策略测试
npx tsc --noEmit  # 类型检查
npm run build     # 构建 daemon 与前端
```

目录结构：

- `index.mjs`：magpie 插件入口。
- `lib/host.mjs`：页面宿主、令牌校验、API 代理与 daemon 生命周期。
- `lib/tools.mjs`：暴露给 magpie 的 11 个工具钩子。
- `daemon/src/`：数据库驱动、查询、设置与安全策略。
- `web/src/`：三栏页面源码。
- `page/`：magpie 沙箱入口与带路脚本。
