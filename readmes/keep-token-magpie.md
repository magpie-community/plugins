# KEEP-看板（keep-token-magpie）

[![npm version](https://img.shields.io/npm/v/keep-token-magpie)](https://www.npmjs.com/package/keep-token-magpie)

**KEEP-看板** 是一个本地 magpie 插件：读取 magpie 中已登录账号的余额、额度、今日签到状态与用量，在插件内提供实时账号列表、数据看板和可打印的 Token 消耗小卡。

- 纯 ESM JavaScript，零运行时依赖，Node 22+ / magpie 自带 Bun 均可运行
- 只监听本机 `127.0.0.1`，不代理模型请求，不收集或上传任何账号信息

## 页面截图

**主页面**：账号余额列表 + 用量概览

![KEEP-看板 主页面](https://raw.githubusercontent.com/lucky6star9/keep-token/main/docs/main.png)

**数据小卡**：Token 消耗小票，由「打印小卡」弹出，展示当前选中周期（今天 / 7日 / 30日）的汇总

![KEEP-看板 数据小卡](https://raw.githubusercontent.com/lucky6star9/keep-token/main/docs/xiaoka.png)

## 功能特性

### 账号余额列表

- 汇总 magpie 全部已登录账号（含停用账号、API Key），显示账号总数、正常数、已停用数
- 列表列：**供应商 / 账号 / 套餐 / 余额 / 重置/耗尽/过期 / 额度 / 签到 / 刷新时间 / 操作**
- 重置/耗尽/过期：汇总该账号全部额度窗口（含 `aside` 附加窗口），每个窗口优先取 `resetsAt`（重置），没有时取 `runsOutAt`（预计耗尽/过期），再取其中最早且尚未发生的一个；例如 WorkBuddy 的 Extra credits 在 12-29 00:00 耗尽/过期、Total credits 在 12-31 23:59 重置时，显示 12-29 00:00；排序「重置时间」与显示值一致
- 签到：原「状态」列改为今日签到状态，读取 magpie 内置签到记录与能力配置（`plugin-checkin.json` + `logins.json` + `plugin-providers.json`），显示今日`已签到`、`待验证`、`失败`、`未签到`、`无活动`；不支持签到的供应商显示 `—`（悬停提示「该供应商不支持每日签到」）
- 签到积分：今日已签到的账号在徽标中附带本次所得积分（如 `已签到 +100`、`已签到 +400`），其余状态不显示积分；悬停可看积分、连续天数、签到时间与原因
- 账号自身状态（正常 / 已停用 / 无额度数据 / 读取失败）仍保留在账号悬停提示中，「账号状态」看板标签页不变
- 余额列只保留数字，无额度数据显示为 `—`
- 账号打码：隐藏手机号、邮箱、名称等敏感文本
- 只看启用、供应商筛选、关键词搜索（供应商 / 账号 / 套餐）
- 排序：默认排序、重置时间、积分，支持升序 / 降序切换
- 置顶按钮位于最右侧「操作」列，仅显示图标
- 刷新缓存（读取 magpie 缓存 `kept=1`，不请求厂商）与实时刷新（向厂商实时查询）
- 反馈：「实时刷新」右侧的「反馈」按钮用系统默认浏览器打开 GitHub 新建 Issue 页，标题预填「功能反馈」（含直角引号「」）、描述预填功能反馈模板、示例及标题填写规范，用于提交意见反馈；桌面 magpie 里由本地服务代开，浏览器 / magpie web 下直接新标签页打开
- 列表内容左对齐、表头居中对齐；蓝色主题、紧凑列表布局、页面隐藏滚动条
- 供应商图标优先使用 magpie `plugin-providers.json` 中的 icon，缺失时使用内置品牌图标，最后以供应商首字母保底

### 数据看板

位于账号列表下方，通过标签切换：

| 看板 | 内容 |
| --- | --- |
| 用量概览 | 请求总数、错误率、输入 / 输出 / 缓存 / 推理 Token、总费用、平均首字耗时、解码速度等；支持「今天 / 7日 / 30日」切换，默认选中「今天」 |
| 最近请求 | magpie 最近的请求记录：时间、供应商、账号、模型、状态、耗时、Token、费用 |
| 用量排行 | 供应商与账号用量排行 |
| 额度趋势 | 各账号额度窗口的历史变化趋势 |
| 账号状态 | 账号登录类型、启用状态与额度状态 |
| 模型分布 | 各模型调用次数与 Token 消耗分布 |

「今天 / 7日 / 30日」切换（默认选中「今天」）与「打印小卡」按钮只在「用量概览」中显示；周期切换影响用量概览和打印小卡，「用量排行」「模型分布」固定读取近 30 日数据。

### magpie 技能库与 MCP 服务器

独立于数据看板、固定显示在数据看板下方的单独容器（不占用主看板标签页）；容器样式与数据看板一致，顶部通过标签切换「技能库」与「MCP 服务器」（默认显示技能库），数据都来自配置目录的 `library.json`：

- **magpie 技能库**（`GET /api/skills`，读 `skills`）：表格列 技能名称、来源（只显示 `GitHub` / `本地`，悬停看完整仓库路径与提交号）、已启用 Agent（徽标，超出 4 个折叠为 `+N`，悬停看全部）、备注（只读展示，无备注显示 `—`）、操作（铅笔按钮）；摘要显示总数、GitHub / 本地数量、Agent 数
- **操作列铅笔按钮打开 Skill 详情弹窗**：头部显示 Skill 图标（GitHub 来源用仓库所属账号的头像 `github.com/<owner>.png`，本地 Skill 或头像加载失败时显示首字母图标）、名称与英文简介（读 `SKILL.md` frontmatter 的 `description`，有 `license` 时显示「许可证」行）；正文展示来源类型（旁边圆形图标按钮「打开」：GitHub / Git 来源在系统浏览器打开仓库地址，有 `ref` 时优先使用对应分支或标签而非写死 `HEAD`，本地来源在文件管理器打开其目录，由 `POST /api/skills/open` 执行）、仓库 / 路径或本地目录、本地目录（GitHub 来源显示 `~/.config/magpie/library/skills/<name>` 本机存放位置，本地来源显示原目录；旁边的圆形图标按钮「复制」可一键复制路径）、许可证（有则显示）、全部已启用 Agent，以及备注编辑框（≤ 200 个 Unicode 字符，显示字数计数）；「保存备注」调用 `POST /api/skills/note` 写回 `library.json` 中该 Skill 的 `note` 字段（写入前折叠为单行，清空会删除 `note` 字段），保存后弹窗关闭并刷新列表备注列；写回采用临时文件 + 重命名原子替换，并在替换前比对文件快照，若发现 magpie 后台刚更新过则基于最新内容重放本次 `note` 修改（最多 4 次），其余字段与换行风格保持不变；Esc、点遮罩或「取消」关闭弹窗
- **MCP 服务器**（`GET /api/mcp`，读 `mcp` + `applied`）：表格列 服务器（带 `本地` / `隐藏` / `插件` 标记，悬停看插件名）、传输（`http` / `stdio`）、已启用 Agent（并上 `applied` 中各 Agent 已启用的列表）、地址 / 命令（HTTP 显示脱敏后的 URL，stdio 显示命令文件名，悬停看完整值）、备注、操作（铅笔按钮）；摘要显示总数、HTTP / stdio 数量、隐藏数、Agent 数
- **MCP 操作列与 Skill 一致**：点击铅笔按钮打开 MCP 详情弹窗，展示图标（`library.json` 的 `icons` 中按 URL / 名称匹配，缺失或加载失败时显示首字母图标）、传输方式、标记（本地 / 隐藏 / 插件，有插件时单列显示插件名）、地址或命令（旁边圆形图标按钮「复制」与「打开」：HTTP 打开 URL，stdio 打开命令所在目录，由 `POST /api/mcp/open` 执行）、全部已启用 Agent，以及备注编辑框（≤ 200 字，显示字数计数）；「保存备注」调用 `POST /api/mcp/note` 写回 `library.json` 中该服务器的 `note` 字段（清空会删除），保存后关闭弹窗并刷新列表
- 两者都只读取元数据：不读 Skill 正文文件（仅读取 `SKILL.md` frontmatter 的 `description` / `license`），不返回 MCP 的 `headers`（可能含 API Key）、`args`，URL 去掉用户信息与查询串；技能与服务器均按名称排序；`library.json` 缺失时提示未找到
- 与 magpie 主应用对齐的口径：已启用 Agent 会排除 `settings.json` 的 `agentsHidden`，并按本机目录足迹 / `applied` 过滤已卸载残留勾选；MCP `hidden: true` 与 Skill `offHere` / `dangling` 不展示已启用 Agent；账号表排除 `providers.json` 中 `hidden` / `off` 的供应商（含孤儿额度）；签到按 `plugin-providers.json` 的 `checkin === true` 能力位区分「不支持签到」与「未签到」

### 打印小卡

点击「打印小卡」打开打印机风格弹窗，小票从出纸口滑出，展示当前选中周期的 Token 消耗汇总：

- 日期、周期、输入 + 输出 Token 合计
- 输入 / 输出 / 缓存读取 / 推理 Token
- 请求次数、错误次数、平均首字耗时、未计价请求、预估费用
- 全部供应商（带供应商图标）与全部模型：各自最多显示 6 项，超出时追加省略标记 `…`
- 条码、出票状态与打印时间
- 底部圆形图标按钮：**关闭**（位于右侧）

### 偏好与主题

- 页面跟随 magpie 的明暗主题，主色为蓝色
- 内置插件图标同时用于插件列表、页面标题与打印小卡

## 安装与启用

npm 包：[keep-token-magpie](https://www.npmjs.com/package/keep-token-magpie) · 当前版本以 npm 上的 latest 为准（见文首版本徽章）

从 npm 安装（推荐）：

```powershell
magpie plugin add keep-token-magpie
```

或从 GitHub 安装：

```powershell
magpie plugin add github:lucky6star9/keep-token
```

或在 `magpie` 的「扩展 → 插件 → 已安装」中确认 **KEEP-看板** 已启用，然后从侧边栏点击 **KEEP-看板** 打开页面。

要求：

- magpie 已启动，本机网关可访问（优先读取 `gateway.json` / `MAGPIE_ADDR` 等配置，未配置时兜底 `127.0.0.1:3425`）
- 页面服务默认使用 `127.0.0.1:3478`；端口被占用时可在插件选项中修改 `port`