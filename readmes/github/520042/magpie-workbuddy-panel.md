# magpie-workbuddy-panel

WorkBuddy 的 magpie 插件仓库，含**两套并列实现**：

| | 根目录 `index.mjs` | `bridge/index.mjs` |
|---|---|---|
| 思路 | 用 JS 把 WorkBuddy 上游协议整套重写进插件 | 让 Go 网关 `workbuddy2api` 照常跑，插件只做薄壳转发 |
| 状态 | 可用，59 项测试 | **近期重点**，托管启动已落地，40 + 31 项测试 |
| 文档 | 本文 | [`bridge/README.md`](bridge/README.md) |

> **接手这个仓库请先读 [`docs/交接说明.md`](docs/交接说明.md)** —— 一份自包含的交接文档：
> 现在有什么、为什么这么做、踩过哪些坑、哪些还没验证、下一步干什么。

---

## 重写版（根目录）

把 `linguo2625469/workbuddy2api-panel`（Go 独立网关 + 面板）重构为 magpie 插件，
提供 **provider（登录 / 请求改写管线 / 模型 / 积分 / 签到 / 联网搜索）+ 任务引擎 + 7 视图面板**。

- 插件包名：`magpie-workbuddy-panel`，入口 `index.mjs`（导出 `WorkBuddyPanelPlugin` / `WorkBuddyAIPanelPlugin`，分别服务 `workbuddy` 与 `workbuddy-ai`）
- 运行时：magpie 插件宿主（Bun）+ Node ≥ 20（测试/守护进程）；零 npm 依赖
- 许可：MIT

## 安装

```sh
# 从 GitHub 安装（推荐）
magpie plugin add github:520042/magpie-workbuddy-panel

# 或本地目录安装（开发用）
magpie plugin add ./workbuddy-panel
```

**更新**：本地改完 commit + push 到 GitHub 后，在 magpie **Plugins** 页点该插件的 **Update**（或 `magpie plugin update`）即可拉取新提交；
也可 `magpie plugin autoupdate github:520042/magpie-workbuddy-panel on` 让 magpie 自己定时更新。

装好后到 magpie 的 **Plugins** 页：

1. 本插件与 `@magpie-community/opencode-workbuddy-auth` 都声明 `workbuddy` / `workbuddy-ai` 两个 provider，magpie 同一 provider 只由一个插件服务；
   在插件行上点 **Use for workbuddy**（以及 `workbuddy-ai`）切到本插件即可。
2. 账号存在 magpie 的 `plugin-auth.json`（按 provider id 键，多账号 `#后缀`），换插件不丢账号；本插件的 auth 记录字段与社区插件兼容。
3. 登录：Providers 页 → WorkBuddy / WorkBuddy AI → 选「浏览器登录」（设备授权自动轮询，无需粘贴）或「API Key」。
4. 面板：侧边栏 Plugins → **WorkBuddy 面板**（7 视图：账号池 / 用量 / 积分构成 / 任务中心 / 模型 / 配置 / 日志）。

## 功能

### Provider（`auth` / `config` / `provider.models` / `loader.fetch` / `usage` / `checkin` / `search`）

| 能力 | 说明 |
|---|---|
| 登录 | 设备授权 OAuth（`/v2/plugin/auth/state` → 轮询 `token` → `login/account`，5 分钟超时）；API Key；token 刷新（单飞、提前 10 分钟、`refreshLead` 5 分钟） |
| 请求管线 | 强制 `stream:true`、`max_completion_tokens→max_tokens`、GPT 系 `max_tokens` 下限 16、`stream_options.include_usage`、`tool_choice/role/image_url` 归一、tool 配对三步（合并相邻 tool_calls → repack → 清孤儿）、DeepSeek 思维链注入 + effort 档位降级 + `reasoning_content` 回填、指纹脱敏（模板句改写 / `x-anthropic-billing-header` 剥离 / 裸 `11128→11-128`）、系统提示词三模式（custom/append/passthrough）+ 拦截降级重试、`prompt_cache_key` 注入 |
| 响应 | SSE 白名单规范化、`stripToolCallNames`（每个 index 只留首片 name）、DSML 原生工具调用标记还原（流式 + 非流式，两级判定）、非流式本地聚合、空流报错 |
| 模型 | 动态清单（`/v3/config` + 企业端点并集，剔除非对话模型）、efforts / 默认档 / 上下文 / 输出上限 / 倍率、隐藏名单 |
| 积分 | `auth.usage` 返回 Credits 窗口（剩余/总量/最早到期 runsOutAt/runsOut）+ `notModels`（免费模型不计入 credits 窗口）；企业账号走 `get-enterprise-user-usage` |
| 免费 token 窗口 | 从 magpie 的 `usage.jsonl` 账本 + `routing/` 追踪计算 `deepseek-v4.1-flash` 的 24h token 窗口卡片（AI 站上限 1e8，仅展示 `aside`；CN 站上限 2e8，默认仅展示厂商拒绝，打开 `cn_flash_estimate` 开关后按账本计数参与路由） |
| 同账号合并 | `auth.same`（uid + enterpriseId）让 magpie 把改名/重登的同账号识别成一个 |
| 签到 | `auth.checkin`（magpie 每日调度，北京时间；已签 `10001/14001` → `done`） |
| 搜索 | `search` 钩子 → 上游 `/agenttool/v1/search`（复用账号池） |
| 错误语义 | `Classify` 全表（402 / 429 / 6004 模型级 / 12153 / 404 / 5xx / 11128 通道 / 11140 账号 / 11102·11158 模型 / 11115 / 11135 / 11101 / 内容拦截 / WAF 403 / 6021）→ 映射为对网关的 HTTP 状态；`code=6004` 时登记 `(账号, 模型)` 冷却表并回 429 让 magpie 换号 |

### 任务引擎（`lib/tasks/*` + `lib/schedule.mjs` + `lib/daemon.mjs`）

- 成长任务动作（幂等，已领/已达标跳过）：`chat_5`、`first_buddy`、`Model_chat_GLM5.2`、`RichMeow_Chat`、`Buddy_App` / `Buddy_App_QQ`、`automation_1`、`Library_read`、`template_5`、`playbook_prompt`、`create_canvas`、`Hp_Appearance`、`black_cat`（夜间窗口）。
- 运维动作：签到、余额刷新、猫猫旅行（领养/派出/领奖）、活跃上报、连登兑换 + 抽奖、限时补偿（先查 `compensation-status` 再领）、任务扫描/补领、探活。
- 定时器（daemon 内，按北京时间小时表）：`activity / travel / growth / keepalive / blackcat / compensation / sweep`，**默认全部关闭**（`auto* = false`），避免与已装 `wbkit` / `magpie-workbuddy-plus` / `magpie-workbuddy-tasks` 重复调度。
- MCP 工具（`<插件短名>_<tool>`）：`status`、`run`（checkin/balance/travel/activity/streak/growth/compensation/sweep/probe/tick）、`tasks`。

### 面板（`magpie.page`，`page/`）

沙箱静态页（无网络、无内联脚本）：读 `page/data.js` 快照（daemon 每 20s、每次动作后及宿主启动时重写），
按钮经 `magpie.options.set({request: {id, action, params}})` 提交动作 → 宿主转交 daemon 的 `POST /api/request` 执行 →
daemon 写回执与快照（幂等：同一 `id` 只执行一次）。
7 视图：账号池、用量（明确标注 magpie 平台全局）、积分构成（含到期分桶）、任务中心（表格化最近任务/回执/补领）、模型（宿主上报的清单 + 6004 冷却）、配置（写包选项）、日志。
页面每 3 秒重读快照，但**编辑输入框/下拉时不会重绘**，配置页有未保存改动时也暂停自动重绘。

**单写者（P4）**：宿主进程只转交动作、日志、模型清单和冷却表给 daemon（`POST /api/request` / `/api/log` / `/api/models` / `/api/model_rest`），
不再自己写 `state.json` 或 `page/data.js`；`daemonPort: 0` 或无 daemon 时回退到宿主本地写（测试/只读场景）。

## 插件选项（Plugins → Installed → Options，或面板「配置」页）

| 选项 | 默认 | 说明 |
|---|---|---|
| `promptMode` | `custom` | `custom` 替换 system/developer；`append` 追加；`passthrough` 透传（撞内容拦截自动降级重试一次） |
| `promptText` | `""` | 自定义系统提示词，留空用内置默认 |
| `hiddenModels` | `""` | 隐藏模型，逗号分隔（`/v1/models` 过滤 + 请求 404） |
| `daemonPort` | `47863` | 后台 daemon 端口；`0` 表示禁用 daemon（只跑 provider 钩子） |
| `autoActivity` / `activityHours` | `false` / `10` | 自动活跃上报（北京时间小时表） |
| `autoTravel` / `travelHours` | `false` / `9,21` | 自动猫猫旅行 |
| `autoGrowth` / `growthHours` | `false` / `1` | 自动成长任务（17 项动作） |
| `autoKeepalive` / `keepaliveHours` | `false` / `22` | 自动刷新 token |
| `autoBlackcat` / `blackcatHours` | `false` / `23` | 自动夜猫子 |
| `autoCompensation` / `compensationHours` | `false` / `9,21` | 自动补偿检查/领取 |
| `autoSweep` / `sweepHours` | `false` / `9` | 自动扫描/补领 |

`auth.options` 开关（Providers 编辑器 → Plugin options）：

| 开关 | 默认 | 说明 |
|---|---|---|
| `sanitize` | 开 | 出站请求体指纹脱敏 |
| `model_rest_6004` | 开 | 6004 模型级冷却表（只冷却该账号+模型，返回 429 触发换号） |

## 数据与状态

| 项 | 位置 |
|---|---|
| 账号凭据 | magpie 的 `plugin-auth.json`（本插件经 `client.auth.set` 写入；任务/面板只读） |
| 插件状态 | `<magpie 设置目录>/workbuddy-panel/state.json`（模型冷却表、积分历史 + buckets、lastRuns、taskSweep、日志环、回执；**只有 daemon 写**） |
| daemon 选项 | `<magpie 设置目录>/workbuddy-panel/options.json` |
| 模型清单缓存 | `<magpie 设置目录>/workbuddy-panel/models.json`（宿主 `provider.models` 上报， daemon 落盘并进快照） |
| 面板快照 | `page/data.js`（运行时生成，不入库） |

桥接版的数据另存一处：`<magpie 设置目录>/workbuddy-bridge/`
（`config.json` / `state.json` / `service.lock` / `gateway.log`）。
**账号沿用原项目的 `%APPDATA%\workbuddy2api`** —— 插件刻意不写 `auth_dir`，不复制、不搬迁用户已登录的账号。

## 开发

```sh
node --test test/*.test.mjs     # 59 项单测/集成测试（纯函数 + 插件钩子 + daemon + P4 单写者 + sameAccount/freewindow + 401）
node --check index.mjs          # 语法检查
```

桥接版另有 71 项：

```sh
node tools/test-hooks.mjs        # 40 项钩子断言（自带假网关，不需要真网关）
node bridge/tools/test-managed.mjs  # 31 项托管启动端到端（会真的 spawn 假网关进程）
```

模块地图：

```
index.mjs                    插件函数（两个 provider）+ 钩子装配
lib/upstream/errors.mjs      Classify 错误分类表
lib/upstream/headers.mjs     请求头族（UA 三段式 / 归因 / 设备头 / 会话头族 / 企业头）
lib/upstream/client.mjs      上游 HTTP：刷新 / chat / 模型 / 积分 / 积分包 / 签到 / 登录端点
lib/upstream/payload.mjs     出站改写管线 + 提示词模式 + prompt_cache_key
lib/upstream/sanitize.mjs    指纹脱敏
lib/upstream/dsml.mjs        DSML 工具调用标记还原（流式状态机 + 非流式修复）
lib/upstream/thinking.mjs    思维链注入 / reasoning_content 回填 / effort 降级
lib/upstream/toolpair.mjs    tool 配对修复
lib/upstream/sse.mjs         SSE 规范化 / 聚合 / 流式 DSML 修复
lib/upstream/search.mjs      /agenttool/v1/search
lib/accounts.mjs             只读 plugin-auth.json
lib/state.mjs                状态文件 / 日志环 / 回执
lib/tasks/api.mjs            任务/成长/积分域 API
lib/tasks/desktop.mjs        桌面指纹事件链
lib/tasks/engine.mjs         任务动作表与执行
lib/schedule.mjs             定时器小时表
lib/runtime.mjs              进程内共享运行时
lib/daemon.mjs / daemon-client.mjs  后台守护与客户端
lib/tools.mjs                MCP 工具
lib/page/actions.mjs         动作入口（面板/工具共用）
lib/page/snapshot.mjs        面板快照
page/                        magpie.page 沙箱页
test/                        node --test
```

## 边界与已知取舍

- 原项目的账号池调度（加权随机、熔断、在途租约、成本分层、credit_floor、防惊群）由 magpie 网关原生能力替代（多账号、failover、rest、Affinity、路由策略、并发设置）；本插件只保留 6004 模型级冷却表。
- 本地用量/请求日志/Redis 镜像不再移植：用量读 magpie 账本，日志看插件日志环。
- 原面板的 `model_probes`（模型输出上限探测）、开学季（活动已结束）、专家类任务（`expert_5` / `Expert_team_use_3` / `Expert_lighthouse` / `skill_1`）未完整移植，动作表返回「不支持自动完成」；可后续补齐。
- 与已装 `wbkit` / `magpie-workbuddy-plus` / `magpie-workbuddy-tasks` 功能有重叠：本插件 `auto*` 默认关闭；若要由本插件接管定时任务，请停用其它插件或关闭它们的自动开关，避免重复签到/旅行/任务。
- 后台 daemon 为 detached 进程；若 magpie 重启宿主时把它一并结束，下次插件加载会自动重新拉起（状态已持久化）。
- 上游为逆向接口，随时可能变化；原仓库已停止维护（2026-10-21）。

## 更新流程（自用）

1. 本地改代码 → `git add -A && git commit -m "..."`
2. 推到 GitHub（`git push`）
3. magpie **Plugins** 页点该插件的 **Update**，或 `magpie plugin update`（已开 autoupdate 时会自动拉取）

---

## 另一条路子：桥接版（`bridge/`）

本仓库里还有第二个插件实现 —— `bridge/index.mjs`。它和上面这个"重写协议"的 `index.mjs` 是**两套并列方案**，互不干扰，装哪个由你决定。

| | 本仓库 `index.mjs`（重写协议） | `bridge/index.mjs`（桥接） |
|---|---|---|
| 思路 | 用 JS 重写整套 WorkBuddy 协议，账号池/改写管线全在插件内 | 原项目 `workbuddy2api-panel` 继续当后台跑，插件只做薄壳转发 |
| 代码量 | ~8000 行 | ~1500 行（`index.mjs` 742 + `managed.mjs` 749） |
| 模型接入 | 插件自己实现 | 直通网关 `/v1`（不覆盖 `fetch`） |
| 总积分 | 从上游三接口算 | 直接读网关 `GET /status` 的 `credits` 块，插件侧零计算 |
| 原项目入口 | 无 | `auth.action("console")` → 打开网关 `/panel/` |
| 启动方式 | — | **点「启用模型」自动拉起网关**（找二进制 / 选端口 / 等就绪 / 退出时收掉） |
| 上游升级 | 需要跟协议变化 | 只跟 HTTP 接口形状（4 条契约） |

桥接版怎么装、怎么配、有哪些坑，见 [`bridge/README.md`](bridge/README.md)；
设计取舍见 [`docs/桥接方案.md`](docs/桥接方案.md)；**接手交接见 [`docs/交接说明.md`](docs/交接说明.md)**。

### 上游变更自动跟踪

`upstream.lock.json` 里记着插件依赖的 4 个上游事实（文件 + git blob SHA）。两个 workflow：

- **`upstream-sync.yml`** —— 每天 UTC 03:17 检测上游 HEAD 与 blob；变了就自动 bump 基线、开 PR（分支 `upstream/sync-<日期>`）并在 PR 正文里列出"哪条契约变了、该改哪个插件文件"，同时开一个 Issue 提醒。
- **`verify.yml`** —— 每次 push / PR 在 Ubuntu + Windows 双平台跑：语法检查 + 40 项桥接钩子断言 + 31 项托管启动断言 + 积分窗口形状回归（专盯"缺 `amount` / 用 `amount` 代替 `balance` 导致显示 0%"这个坑）。

本地手动跑：

```sh
node tools/check-upstream.mjs          # 看有没有漂移
node tools/check-upstream.mjs --bump   # 复核完把新 SHA 写回基线
node tools/probe-status.mjs http://127.0.0.1:7863 <API_KEY>   # 连真实网关验接口形状
```

