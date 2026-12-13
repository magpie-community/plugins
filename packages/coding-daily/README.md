# Coding Daily · Coding 日报

Coding Daily is a Chinese-language page for Magpie. It turns local coding activity into daily, calendar-week and calendar-month PNG posters. You can explore activity by time of day and see the team, achievements and progress inferred from sessions. The built-in sample uses fictional data.

The page requests only `usage:day` for estimated costs. Its **Bun host also reads local files** on a page refresh. It uses `magpie sessions read` to check consent before requesting the session index. It processes Codex and Claude Code session files, including assistant replies and tool events, plus local usage, masking and plugin call records. No model calls, account sign-in, network listener or telemetry. No prompt or session text, working directory, account or project name is written to the page. The only generated file is an aggregate snapshot in `page/edition.js` (0600). It is replaced on refresh. Remove it after disabling the plugin to clear the cache.

The host exports a no-op `onSignIn` lifecycle hook to be loaded by Magpie. It ignores sign-in data and registers no request/response hooks. The page needs write access to its own installed directory for the aggregate snapshot. On macOS the host looks for an executable in `MAGPIE_EXE`, absolute `PATH` directories, `~/.local/bin`, then the user and system Applications folders. The consent check and session index use the same executable.

## 使用

在 Magpie 的插件页打开「Coding 日报」。日、周、月按本地日历切换，周一为一周的开始，当前周期截至今天。点击图片放大或还原。默认整图适配窗口，保存和复制始终使用高清 PNG。公开图片含估算金额，隐藏会话原文、路径、项目名称和账号。

## 安装与更新

插件无需登录或配置密钥。从源码试用时，在本目录执行 `magpie plugin add "$PWD"`。本地文件夹就地加载，移动前请留意安装路径。已验证 macOS 上的 Magpie 0.1.6322。页面使用 Magpie 的图片桥接和 `usage:day`，后端由宿主 Bun 加载，无需外部依赖。在源码目录使用 `bun test ./test` 运行测试。

## 数据与规则

本机日志按字节流读取。单条记录超过 2,000,000 字节时，立即释放已缓存的片段，从下一行继续统计。

| 项目 | 来源与口径 |
| --- | --- |
| AI 员工 | 每种有活跃主会话的客户端计一位主力，每个活跃子代理线程计一人。周期内去重，非同时在线人数。 |
| 工作与项目 | 仅在 Magpie 允许读取会话时使用索引和本机日志。Codex 和 Claude Code 依据有时戳的事件，其他客户端只使用可获取的索引。工作目录去重，子代理尽量归入父会话，未知目录不计项目数。 |
| 项目推进率 | 本期至少有一条完成报告的项目数除以活跃项目数。按助手结论做本地关键词归类，不代表逐项人工验收。同项目重复摘要合并，存在误判和漏计可能。 |
| 网关和路由 | 本机 usage.jsonl 的模型请求，按最终路由去重，转交中间记录单列。常用路由按分组请求数排序。Token 为输入与输出之和，缓存另列。 |
| 经营账本 | Magpie 在本期已计价的美元估算总额除以同一来源的已计价请求数得到均价。此来源可能含其他设备、订阅折合标价，不能视为现金账单。 |
| 团队足迹 | 依据本机网关请求，颜色越深或越亮表示越忙。日图每格 10 分钟，周图按星期和小时，月图按日期和 4 小时。未到时间不增加请求。 |
| 插件、技能与 MCP | 仅统计可识别的调用、技能文件读取及供应商插件最后调用记录，尤其历史数据属于下限。 |
| 脱敏 | masking 目录中 checked 汇总和按天的替换记录分别统计，替换次数含重复项。两者有缺口时在页面提示。 |

规模等级只描述活动规模。员工、项目、非缓存 Token 分别最高 40、35、25 分。七个等级起点为 0、18、32、48、64、80、94 分。进度条展示所在等级区间内的进度。等级名称为娱乐称号。各项门槛可在「公司等级怎么算？」查阅。

有活跃员工、活跃项目和有效的网关 Token 统计时，按已记录的数据评级。跳过的记录和其他采集提示可在「统计口径与数据来源」查看，不会取消评级。

勋章按本期证据分别获得铜、银、金三个档次，只显示最高档。日图 12 类，周月图增加活跃天数。点击「勋章收藏」查看明细。

周报可跨月。切换周期时，月报按选中日期所在的自然月统计。例如 11 月 30 日所在周包含 12 月 1 日到 6 日，这六天的员工不计入 11 月。

## 隐私与实现

页面只向 Magpie 申请按日用量。Bun 宿主另行读取本机插件选项、会话索引、已授权的 Codex 和 Claude Code 会话文件（含助手回复与工具事件）、网关用量、脱敏明细和插件调用时间。只在本机归类。宿主的空登录回调仅用于加载模块，不使用登录数据。生成的汇总文件权限为 0600，可在停用后删除。

- 依据 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins) 的页面沙盒开发。参考 [每日用量卡](https://github.com/magpie-community/plugins/tree/main/packages/day-card) 的图片导出与整图适配，以及 [Agent 办公室](https://github.com/magpie-community/plugins/tree/main/packages/agent-office) 的宿主与页面通信。
- 仅在需要新数据时由页面通过插件选项发起刷新。宿主无请求和响应处理逻辑。页面持有的周期可直接切换，重新打开时最多复用 15 分钟内的本地汇总。点刷新可强制重算。文件 page/edition.js 仅保存最近一批汇总，已排除出 Git 和发布包。没有上传行为。
- 文件字段和 Magpie 自带的图像桥接会随版本变化。当前只实测了 macOS。
