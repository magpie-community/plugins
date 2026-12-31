# agy-quota

开源的 **Antigravity (AGY) 家庭组 20x 拼车额度透明监控、风控护栏与按需校准工具**（MIT 协议）。

> **单一开源仓库，纯 Go 零 CGO 单二进制，三种客户端任选，全员统一只需 3 个参数**（服务域名、拼车码、自己邮箱）。默认纯只读扫描本地 JSONL 日志，**0 次调用 `agy` CLI、0 次额外请求 Google 服务器**。

---

## 核心特性（v0.7.2）

- **轻量纯 Go 零 CGO 与多车队隔离**：服务端采用纯 Go + `modernc.org/sqlite` 编译为单文件二进制，零外部依赖、支持多车队完全隔离管理；内置动态生成的 `favicon.svg` / `favicon.ico` / `apple-touch-icon.png` 与无 CDN 内嵌 Web 静态资源。
- **三端统一 3 参数接入、匿名同机去重与未登录副机隔离**：单仓库同时提供 **Go 单二进制**、**Orca 右侧栏插件** 与 **Magpie 页面插件**。三端共用 3 参数协议与匿名 `device_id`（不上传主机名或硬件明文），同一物理机混装多客户端自动合并为 1 台设备；同邮箱多台电脑自动归入同一成员卡片；仅同步配置但未登录 AGY 账号且无用量的副机不虚增设备数，也不污染主设备匹配状态。
- **三端「剩余 / 已用」联动切换与 Orca 自动刷新**：Web、Orca、Magpie 三端采用统一的同排分段筛选栏与持久化「剩余 / 已用」全局联动切换；Orca 面板在可见态下每 20 秒自动刷新全队看板。
- **五大一级导航 Tab**：站长通过 `AGY_QUOTA_OWNER_KEY` 登录后，顶部展开 **配额看板 / 成员管理 / 池子与规则 / 通知与告警 / 车队与安全** 五大一级导航 Tab，全面覆盖成员配额覆写矩阵、人工用量调账、自定义风控规则、模型定价匹配测试与拼车码加密查看。
- **风控护栏（`internal/guard`）与零依赖 Telegram Bot（`internal/notify`）**：内置多周期实测容量学习融合、官方 `5h`/`7d` 自然轮转与中途重置自动探测（含轮询空窗期保护与过期起算覆盖自动失效）、今日窗口纯消费统计（对照 7d 配额展示占比、不触发虚假超限告警）、6 类风控告警与原子冷却去重；纯标准库实现 Telegram Bot 双向指令交互、多车队单 Bot 自动去重长轮询与热重载，支持团队日报与隐私隔离的个人 DM 推送。
- **零正文泄露 & 严格权限隔离**：仅采集脱敏 `session_hash`（`SHA-256(conversation_id)` 前 16 位小写十六进制）、`step_index`、模型名与 Token 计数，绝不读取对话正文、代码路径或任何 OAuth 凭据；写操作与管理接口严格执行站长口令、Bearer 令牌与同源（scheme + host）CSRF 校验；Bot Token 全链路日志脱敏，拼车码支持 AES-256-GCM 静态加密存储。
- **内置社区共识默认模型单价**：预置 12 条常用模型单价（单位：USD / 1M tokens），精确匹配优先于最长前缀匹配，未知模型自动按兜底单价计费并触发提醒：

| 模型模式（`model_pattern`） | 所属池 | Input | Cache Read | Output | 说明 |
| :--- | :--- | ---: | ---: | ---: | :--- |
| `gemini-4-carbon` | Gemini 池 | `$12.00` | `$0.60` | `$60.00` | Gemini 旗舰高档，按 Antigravity 3× 权重计价 |
| `gemini-4-neon` | Gemini 池 | `$3.00` | `$0.15` | `$15.00` | Gemini 主力均衡档 |
| `gemini-4-hydrogen` / `gemini-4-helium` / `gemini-helium` | Gemini 池 | `$1.50` | `$0.075` | `$7.50` | Gemini 轻量档 |
| `gemini-4-helix` | Gemini 池 | `$0.30` | `$0.03` | `$1.50` | Gemini 极速低价档 |
| `gemini-3.5-flash-lite` | Gemini 池 | `$0.25` | `$0.025` | `$1.50` | Gemini 极速轻量档 |
| `gemini-pro-orchestrator` | Gemini 池 | `$12.00` | `$0.60` | `$60.00` | Orchestrator (Carbon) 规划端（3× 权重） |
| `gemini-pro-orchestrator-neon` | Gemini 池 | `$3.00` | `$0.15` | `$15.00` | Orchestrator (Neon) 规划端 |
| `gemini-flash-worker-agy` | Gemini 池 | `$1.50` | `$0.075` | `$7.50` | Orchestrator 执行端 Worker（M669） |
| `claude-opus-5-5` | Claude & GPT 池 | `$4.00` | `$0.20` | `$20.00` | Claude Opus 档 |
| `claude-sonnet-5-5` | Claude & GPT 池 | `$2.00` | `$0.10` | `$10.00` | Claude Sonnet 档 |
| *未匹配模型（兜底）* | 自动推断 | `$2.00` | `$0.10` | `$10.00` | 标记为未配置，提示站长补录 |

---

## 一、三种客户端安装与使用（统一 3 参数）

所有客户端统一只需填写 **3 个参数**：

| 参数 | 说明 | 示例 |
| :--- | :--- | :--- |
| **服务域名** (`server_url` / `serverUrl`) | 拼车服务端地址（填裸域名自动补全 `https://`） | `quota.example.com` |
| **拼车码** (`carpool_code` / `carpoolCode`) | 站长发放的车队拼车码（自动去空格转大写） | `AGY-XXXX-XXXX-XXXX` |
| **自己邮箱** (`email`) | 你在 Google 家庭组里的邮箱（自动转小写，用于身份合并与本地账号核验） | `alice@gmail.com` |

> 同一个邮箱在多台电脑安装客户端，服务端会自动合并到同一成员卡片下，互不踢号；若车队已配置套餐、风控规则、人工调账或 Telegram Bot，三端看板将同步展示 **套餐徽章**、**规则告警/预警徽章**、**含调账标识** 与 **Telegram 绑定状态**。

### 方式 1：独立 Go 单二进制（无头后台，零本地端口）

从 [GitHub Releases](https://github.com/robinkit/agy-quota/releases) 下载对应平台单文件可执行程序（Windows / macOS arm64 & amd64 / Linux amd64 & arm64），在同目录新建 `agy-quota.json`：

```json
{
  "server_url": "https://quota.example.com",
  "carpool_code": "AGY-XXXX-XXXX-XXXX",
  "email": "alice@gmail.com"
}
```

或使用命令一键生成并启动：

```bash
./agy-quota init --server https://quota.example.com --code AGY-XXXX-XXXX-XXXX --email alice@gmail.com
./agy-quota agent
```

常用运维命令：

```bash
./agy-quota status              # 只读查看绑定状态、本机识别邮箱与本地同步计数
./agy-quota sync-official       # 按需手动单次同步官方 agy usage --json 剩余比例并立刻退出
./agy-quota autostart install   # 安装跨平台开机自启（Windows / macOS / Linux）
./agy-quota autostart status    # 查看开机自启状态
./agy-quota --version           # 查看版本号
```

### 方式 2：Orca 插件（右侧栏实时看板 + 后台常驻采集）

已接入 **Orca 官方插件市场**（`orca-plugin`），搜索 **AGY Quota** 或命令行安装：

```bash
orca plugin install robinkit/agy-quota
```

- 在 Orca 右侧栏打开 **AGY Quota** 面板填入 3 个参数即可自动上车并持续静默上报，面板可见时每 20 秒自动刷新全队数据。
- 支持顶部筛选栏与「剩余 / 已用」联动切换，展示车队 **套餐徽章**、成员 **规则告警徽章**；配置区内置 **「个人 Telegram 监控推送」** 卡片，可直接生成一次性绑定码、通过白名单深链（`https://t.me/<bot>?start=bind_<token>`）一键跳转绑定，并在线切换个人告警/日报/池低水位开关或解绑。

### 方式 3：Magpie 插件（托盘常驻采集 + 内嵌双 Tab 看板）

已接入 **Magpie 官方插件市场**（`magpie-plugin`），搜索 **AGY Quota** 或命令行安装：

```bash
magpie plugin add github:robinkit/agy-quota
```

- 采用双 Tab 页面布局：已配置状态下默认直达 **「配额看板」**，**「连接配置」** 收纳于次级 Tab。
- **「配额看板」** 同步展示套餐徽章、成员规则命中/调账/TG 绑定徽章与「剩余 / 已用」切换；**「连接配置」** 内置 **「个人 Telegram 监控推送」** 卡片，经本地随机令牌保护的代理接口安全生成绑定码、打开白名单 Telegram 深链并管理个人推送偏好。

---

## 二、云端看板与五大一级导航 Tab

### 1. 成员浏览与顶栏「我的身份」

1. 浏览器打开看板网址，输入 **拼车码** 即可进入车队总览页，查看双池水位、堆叠消耗趋势图、模型明细与成员双比例卡片。
2. 在顶栏 **「我的身份」** 下拉框选择自己的邮箱：
   - 服务端写入 `HttpOnly + SameSite=Lax` Cookie 持久记住身份，刷新不丢失；
   - 本人卡片高亮「我」徽标，支持点击 **「改备注」** 自助修改显示昵称，或点击 **「填入官方 %」** 手动录入官方剩余百分比与重置时间；
   - 切回「仅查看全队（未选身份）」即可清除选中身份。

### 2. 站长管理：五大一级导航 Tab

通过首屏或顶栏「站长入口」输入 `AGY_QUOTA_OWNER_KEY` 登录后，顶部展示 **五个一级导航 Tab**：

| 一级 Tab | 核心能力 |
| :--- | :--- |
| **配额看板** | 全队双池（`5h` / `7d` / `30d` / `today`）官方剩余水位、实测/参考容量与置信度、套餐徽章（手动/推算）、未上报差额提示、堆叠趋势图、模型消耗明细与全部成员卡片（含规则状态、TG 绑定、调账标识）；其中 `today` 窗口展示今日纯消费金额及其占个人 `7d` 配额比例，不产生虚假日超限告警。 |
| **成员管理** | 成员启停、编辑备注与分池占比权重（`Gemini %` / `Claude & GPT %`）；查看成员 **多设备列表**（含 `client_type`、`agent_version`、最后心跳）并支持 **单设备吊销**；为成员发起 **正负美元人工用量调账**（带生效时间与备注审计）；一键生成成员 **个人 Telegram 绑定码**。 |
| **池子与规则** | 双池 `5h` / `7d` / `30d` 官方参考额度统一保存、周期起算覆盖、**清除已学习校准值** 与 **手动重置当前周期**；**成员 × 池 × 窗口（`5h`/`7d`/`30d`）配额百分比覆写矩阵**；**自定义风控限制规则** CRUD（新建车队默认预置 `Claude/GPT 自然日限` 与 `Claude/GPT 15分钟突增保护` 两条规则）；**模型定价管理**（支持 `exact` 精确 / `prefix` 前缀匹配、单条启停开关、**未匹配模型查询** 与 **前端实时匹配测试器**）。 |
| **通知与告警** | 采用四分区结构化配置（**Bot 连接与总开关**、**车队通道通知**、**夜间静音与临时免打扰**、**成员个人私信推送**）：支持热重载 Telegram Bot（留空继承全局 `AGY_QUOTA_TG_BOT_TOKEN`）、群组/管理员 Chat ID、预警/严重/日报路由策略、静音时段与一键定时静音、低水位与未上报差额阈值，以及车队成员个人推送一览表与偏好直管；支持 **发送测试消息**、**立即发送今日简报** 与查看近期 **告警历史记录**。 |
| **车队与安全** | 多车队切换、新建与删除（删除时自动退役后台护栏任务）；配置 **车队套餐名称**（支持 `Google 家庭组 Ultra 20x` / `Google AI Pro` 预设、自定义文本或留空自动推算）；锁车开关、拼车码轮换，以及基于 **AES-256-GCM 静态加密** 的 **二次验密查看/复制拼车码**。 |

---

## 三、零风险共享池按需校准与动态池容学习

### 1. 默认 0 次后台调用 `agy` CLI & 两种按需校准方式

三端客户端默认关闭自动调用 `agy usage --json`（`sync_official_quota` 默认为 `false`），开箱即用时对 Google 服务器 **0 次额外请求**。需要对照官方余量时可任选两种按需方式：

1. **方式 A（推荐，网页 / Telegram 手填，0 次 CLI 调用）**：
   - 在 Web 看板点击 **「填入官方 %」**，或在已授权 Telegram 对话中发送 `/official <g|c> <5h|7d> <0-100>`，录入 AGY 界面看到的官方剩余百分比（0~100）及可选重置时间。
   - 服务端将快照标记为 `source=manual` / `source=tg`，立即触发实时池容估算与护栏评估。
2. **方式 B（手动单次命令 `agy-quota sync-official`）**：
   - 在终端执行 `./agy-quota sync-official`，或在 Orca / Magpie 插件点击 **「上传官方余量」**：跨平台定位 `agy` 可执行文件，严格校验本机活跃邮箱与配置一致后仅上报 4 个白名单桶位（`gemini-weekly` / `gemini-5h` / `3p-weekly` / `3p-5h`），完成后**立刻退出**。
   - 如确需低频自动上报，可手动开启 `sync_official_quota: true`（全车只需 1 人开启，仅在间隔 `≥ 30` 分钟且产生新用量时采集一次，无新用量绝不空转）。

### 2. 动态池容学习、置信度与官方重置自动探测

- **默认官方参考额度**：
  - **Gemini 池**：`5h = $600` / `7d = $2,400` / `30d = $9,600`
  - **Claude & GPT 池**：`5h = $25` / `7d = $50` / `30d = $200`
- **多周期容量学习与平滑融合**：
  - 根据本周期全车已上报等效美元与官方已用比例自动反推实测池容（`全车已上报 ÷ 官方已用比例`）：
    - 已用 `1% ~ 5%`：提供 `early` 早期估算参考，同时自动屏蔽个人配额告警以避免低样本误报；
    - 已用 `5% ~ 15%`：开始持久化本周期校准值，并与历史周期学习值按样本权重平滑融合（`blended`），若检测到套餐跨级跳变（`≥ 2.5×`）自动放弃陈旧历史值；
    - 已用 `≥ 15%`：完全采用本周期实时实测容量（`live`）。
    - **抗污染与脏基线自愈护栏**：当周期被 `cycle_start_override` 截断起点时禁止用部分消耗反推池容；同时对 Gemini 与 Claude & GPT 双池施加对称合理下限护栏（`参考上限 × 25%`，`7d` 封顶 `$30`、`5h` 封顶 `$10`，兼容 Google AI Pro），防止因漏报或历史脏基线压崩 7d/30d 上限并自动丢弃陈旧异常校准值。
  - 同步展示 `cap_confidence`（`live` / `blended` / `early` / `historical` / `reference`）与 `unreported_gap_pct`（官方新增消耗占比与全车上报占比之差），辅助快速排查未接入或离线的成员设备。
  - 当车队 `plan_name` 留空且 Gemini 7d 实测有效容量稳定时，自动推算套餐名称：`≥ $250` 显示 `Google AI Ultra（推算）`，`≥ $40` 显示 `Google AI Pro（推算）`。
- **官方重置自动探测、周期同步与手动维护**：
  - 官方 `5h` / `7d` 自然跨周期轮转时优先对齐最新官方 `reset_time` 周期，历史 `cycle_start_override` 一旦落后于新周期起点即自动无痕失效；重置刚过尚未同步新快照的轮询空窗期及满额待启（无 `reset_time`）快照均自动锚定重置时刻，防止旧周期消耗倒灌与误告警。
  - 每次写入 `5h` / `7d` 官方快照时自动对比历史余额，探测到同周期中段官方提前回满后记录 `detected_reset_at` 与重置原因，将后续窗口统计自动对齐到新周期起点。
  - 站长可在 **「池子与规则」** 按池执行 **手动重置当前周期**（重置前自动快照已达 `≥ 5%` 样本的校准学习值）、清除周期重置标记或 **清除已学习校准值** 回退默认参考额度。
- **成员个人限额生效优先级**：
  - `成员 × 池 × 窗口覆写矩阵`（`override`） > `成员分池占比`（`share_gemini_pct` / `share_3p_pct`） > `成员权重自动分摊`（`share_weight`）。

---

## 四、风控护栏与 Telegram Bot 配置指南

### 1. 护栏引擎：6 类告警、原子冷却与定时日报

服务端每 60 秒执行一次全车队护栏巡检，并在客户端上报用量或录入官方快照时异步触发即时检查；所有告警均基于数据库原子占位实现冷却去重（发送失败自动释放占位重试），支持全局静音时段（紧急 `critical` 默认穿透）与一键定时静音：

| 告警类型 | 触发条件与默认冷却 |
| :--- | :--- |
| **成员窗口配额告警** (`member_window_quota`) | 成员在 `5h` / `7d` / `30d` 窗口达到预警或触限阈值（早期样本 `early` 自动跳过），默认冷却 60 分钟。 |
| **自定义限制规则告警** (`custom_limit_rule`) | 命中站长配置的自然日或滚动窗口规则（附 Top 消耗模型），按单条规则 `cooldown_minutes` 冷却。 |
| **共享池低水位告警** (`pool_low_watermark`) | `5h` / `7d` 官方剩余低于预设水位线（默认 `50,20,10`%，`≤ 15%` 升为 `critical`），冷却 6 小时。 |
| **未上报差额告警** (`unreported_gap`) | 官方新增已用与全队上报占比差额超过 `gap_alert_pct`（默认 `15%`），冷却 2 小时。 |
| **未配置模型提醒** (`unknown_model`) | 检测到命中兜底单价的未知模型，提示站长补录，冷却 12 小时。 |
| **掉量期离线提醒** (`member_offline_during_drain`) | 近 2 小时官方余额下降 `≥ 3%` 且某启用成员超过 2 小时无心跳，冷却 3 小时。 |

> 另支持 **官方中途重置通知**、**新成员上车通知** 以及按车队设定的 **每日定时汇总简报**（团队简报 + 隐私隔离的个人每日简报）。

### 2. `@BotFather` 接入、热重载与多车队复用

1. 在 Telegram 私聊 `@BotFather`，发送 `/newbot` 创建机器人并获取 `Bot Token`。
2. 配置 Bot Token（二选一或组合使用）：
   - **全局兜底**：在服务端环境变量设置 `AGY_QUOTA_TG_BOT_TOKEN`；
   - **按车队热配置**：在 Web 站长控制台 **「通知与告警」** Tab 填入该车队专属 Token（留空则自动继承全局 Token）、团队群 `group_chat_id` 与管理员 `admin_chat_id`，勾选启用并保存即可**热重载生效，无需重启容器**。
3. **多车队单 Bot 自动去重轮询**：多个车队共用同一个 `bot_token` 时，服务端按 Token 自动去重，仅维护 1 条长轮询连接，指令响应严格按群组绑定关系与发送者身份隔离，绝不跨群泄露数据。

### 3. 团队通道与个人 DM 隐私隔离 & 自助绑定

- **双通道分离**：团队通知（Lane A）按预警/严重/日报目标投递至管理员或团队群；个人通知（Lane B）仅私聊投递给已绑定成员本人（个人配额/规则/离线提醒、个人每日简报仅含本人数据，池低水位按个人开关推送），且若同一用户已通过管理员通道收到同条告警会自动去重不连发。
- **成员自助绑定流程**（任选其一，仅允许私聊 Bot 完成）：
  - **推荐（一键深链）**：在 **Orca / Magpie 插件「个人 Telegram 监控推送」卡片** 或 Web 站长「成员管理」生成一次性绑定码，点击深链按钮跳转 `https://t.me/<bot>?start=bind_<token>`，或在私聊发送 `/bind <绑定码>`；
  - **手动绑定**：若车队开启「允许成员用拼车码自助绑定」，可在私聊发送 `/bind <拼车码> <邮箱>`（15 分钟内连续失败 5 次自动限流防爆破）。

### 4. Telegram Bot 斜杠命令速查表

| 指令 | 作用 | 可用范围与权限 |
| :--- | :--- | :--- |
| `/help`、`/start` | 查看指令手册 | 群聊 / 私聊 |
| `/start bind_<绑定码>` | 深链一键绑定/换绑个人推送 | 仅私聊 |
| `/bind <绑定码>` | 使用一次性绑定码绑定/换绑个人推送 | 仅私聊 |
| `/bind <拼车码> <邮箱>` | 使用拼车码与邮箱首次自助绑定个人推送 | 仅私聊（需车队允许） |
| `/unbind [车队名]` | 解除个人推送绑定并停止个人告警与日报 | 仅私聊（已绑定成员） |
| `/notify [alerts\|digest\|pool on\|off \| mute 30m\|2h\|24h\|off] [车队名]` | 打开个人推送交互面板（Inline Keyboard 按钮）或直接切换开关/个人静音 | 仅私聊（已绑定成员） |
| `/status [车队名]` | 查看双池 `5h`/`7d`/`30d` 水位、重置倒计时、在线人数与风控预警 | 已授权群组 / 已绑定私聊 |
| `/me [车队名]` | 查看个人近 7 日消费、Top 模型、个人配额与规则进度 | 已绑定成员 |
| `/members [车队名]` | 查看车队成员列表、在线状态、设备数与账号匹配状态 | 已授权群组 / 已绑定私聊 |
| `/official <g\|c> <5h\|7d> <0-100> [车队名]` | 录入官方剩余百分比（支持 `g`/`gemini`、`c`/`3p`/`claude`/`claude_gpt`） | 已授权群组 / 已绑定私聊成员 |
| `/digest [车队名]` | 立即获取今日车队汇总简报 | 已授权群组 / 已绑定私聊 |
| `/mute <30m\|2h\|24h\|off> [车队名]` | 设置或解除车队告警静音 | 仅管理员 Chat 或管理员角色成员 |

> 当同一账号已授权访问多个车队时，在命令末尾追加 `[车队名]` 即可精准指定目标车队。

---

## 五、服务端部署（Docker Compose）、老库升级与环境变量

### 1. Docker Compose 部署

仓库根目录已提供加固版 [docker-compose.yml](./docker-compose.yml)（只读根文件系统、`cap_drop: ALL`、`no-new-privileges`、`128m` 内存限制）：

```yaml
services:
  agy-quota:
    build:
      context: .
      dockerfile: Dockerfile
    container_name: agy-quota-server
    restart: unless-stopped
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 128m
    ports:
      - "127.0.0.1:8096:8096"
    environment:
      - TZ=Asia/Shanghai
      - AGY_QUOTA_ADDR=0.0.0.0:8096
      - AGY_QUOTA_DB=/data/agy-quota.db
      - AGY_QUOTA_TRUST_PROXY=127.0.0.1,::1
      # 可选：预设站长口令；留空则首次启动自动生成高熵 agy_own_... 口令并在日志仅打印一次
      # - AGY_QUOTA_OWNER_KEY=agy_own_replace_with_your_high_entropy_secret
      # 可选：全局默认 Telegram Bot Token（也可在 Web「通知与告警」按车队热配置）
      # - AGY_QUOTA_TG_BOT_TOKEN=123456:ABC...
      # 可选：拼车码静态 AES-256-GCM 加密密钥；留空则自动生成并持久化在数据库 settings 表中
      # - AGY_QUOTA_CODE_SECRET=replace_with_random_secret
    volumes:
      - ./data:/data
```

启动并查看首次生成的默认车队拼车码（与自动生成的站长口令，若未预设）：

```bash
docker compose up -d --build
docker compose logs -f agy-quota
```

> 建议通过 Nginx / OpenResty / Caddy / Cloudflare Tunnel 等反向代理提供 HTTPS 访问。服务端默认返回 `Cache-Control: no-store, no-cache, must-revalidate`、`Content-Security-Policy`（`script-src 'self'`）、`X-Frame-Options: DENY` 与 `X-Content-Type-Options: nosniff`。

### 2. 老 SQLite 数据库平滑升级

从 `v0.6.x` 及更早版本升级到 `v0.7.2` **无需手动执行任何 SQL 迁移脚本**：
- 服务端启动时通过 `PRAGMA table_info` 幂等检查并自动补齐新增列（如 `carpools.plan_name/code_enc`、`members.note/tg_*/share_*_pct`、`pool_settings.cap_30d_usd/cap_*_calibrated/reset_30d_*`、`model_pricing.match_type/enabled`、`official_quota_snapshots.detected_reset_*` 等）；
- 通过 `CREATE TABLE IF NOT EXISTS` 自动创建 6 张新表（`member_quota_overrides`、`limit_rules`、`usage_adjustments`、`telegram_configs`、`member_tg_bind_tokens`、`alert_events`）；
- 全程**零破坏性迁移**，既有历史用量事件、成员凭据、自定义单价与官方配额快照完全保留（建议升级前常规备份 `./data/agy-quota.db`）。

### 3. 环境变量汇总表

| 环境变量 | 适用端 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `AGY_QUOTA_ADDR` | 服务端 | `127.0.0.1:8096` | HTTP 监听地址（Docker 示例设为 `0.0.0.0:8096`） |
| `AGY_QUOTA_DB` | 服务端 | `./agy-quota.db` | SQLite 数据库文件路径（Docker 示例设为 `/data/agy-quota.db`） |
| `AGY_QUOTA_OWNER_KEY` | 服务端 | *(留空自动生成)* | 站长口令；留空时首次启动自动生成高熵 `agy_own_...` 口令并在日志仅打印一次 |
| `AGY_QUOTA_TRUST_PROXY` | 服务端 | `127.0.0.1,::1` | 可信反向代理 IP/CIDR 白名单（逗号分隔），用于安全解析真实客户端 IP 与 `X-Forwarded-Proto` |
| `AGY_QUOTA_TG_BOT_TOKEN` | 服务端 | *(空)* | 全局兜底 Telegram Bot Token；车队自身未填 Token 时自动继承 |
| `AGY_QUOTA_CODE_SECRET` | 服务端 | *(留空自动生成)* | 拼车码 AES-256-GCM 静态加密主密钥；留空时自动生成并持久化在数据库 `settings` 表中 |
| `TZ` | Docker | `Asia/Shanghai` | 容器时区，影响自然日窗口、静音时段与每日简报发送小时 |
| `AGY_QUOTA_CONFIG` | Go 客户端 | *(按优先级查找)* | 显式指定客户端配置文件路径（优先级：`--config` > `AGY_QUOTA_CONFIG` > 程序同目录 `agy-quota.json` > 当前目录 > `~/.agy-quota/config.json`） |
| `AGY_QUOTA_MAGPIE_DATA_DIR` | Magpie 插件 | *(插件默认目录)* | 覆盖 Magpie 插件本地数据目录 |
| `AGY_QUOTA_SERVER_URL` | Magpie 插件 | *(空)* | 覆盖 Magpie 插件连接的服务端地址 |
| `AGY_QUOTA_CARPOOL_CODE` | Magpie 插件 | *(空)* | 覆盖 Magpie 插件使用的拼车码 |
| `AGY_QUOTA_EMAIL` | Magpie 插件 | *(空)* | 覆盖 Magpie 插件绑定的成员邮箱 |
| `AGY_QUOTA_SYNC_INTERVAL_SEC` | Magpie 插件 | *(内置默认)* | 覆盖 Magpie 插件定时上报间隔（秒） |
| `AGY_QUOTA_PAUSED` | Magpie 插件 | `false` | 设为 `1` 或 `true` 时暂停 Magpie 插件后台上报 |

---

## 六、仓库结构、CI 与本地开发

### 目录结构

```text
agy-quota/
├── .github/workflows/ci.yml   # GitHub Actions CI（Go 校验与五平台交叉编译、插件测试、Docker 构建验证）
├── cmd/agy-quota/             # Go 单二进制入口（serve / agent / init / sync-official / status / autostart）
├── internal/
│   ├── agent/                 # 无头采集器、匿名 device_id 与上报调度
│   ├── autostart/             # Windows / macOS / Linux 跨平台开机自启
│   ├── config/                # 客户端配置查找、加载与持久化
│   ├── guard/                 # 风控护栏引擎、动态池容校准融合与 6 类告警评估
│   ├── notify/                # 纯标准库 Telegram Bot 客户端、多车队去重轮询与消息格式化
│   ├── pricing/               # 模型单价目录（exact/prefix 匹配、启停开关与兜底单价）
│   ├── scanner/               # 本地 JSONL 日志只读扫描、活跃账号识别与按需官方余量采集
│   ├── server/                # HTTP 路由、鉴权与 CSRF 安全、看板/管理/调账/成员 TG/动态 favicon 接口
│   ├── storage/               # SQLite 服务端与本地状态存储、幂等老库升级与 AES-256-GCM 加密
│   └── version/               # 构建版本号注入
├── web/                       # 内嵌 Web 静态资源（五大一级 Tab 看板、零外部 CDN）
├── orca-plugin.json           # Orca 插件清单（指向 plugins/orca/）
├── plugins/orca/              # Orca 右侧栏插件源码与测试（TypeScript）
├── package.json               # Magpie 插件清单（指向 plugins/magpie/）
├── plugins/magpie/            # Magpie 页面插件源码、静态页与测试（Node ESM）
├── scripts/                   # 五平台无 CGO 发布构建脚本（build-release.ps1 / build-release.sh）
├── Dockerfile                 # 多阶段静态构建镜像
└── docker-compose.yml         # 生产安全加固编排示例
```

### CI 流水线（`.github/workflows/ci.yml`）

每次推送与 PR 自动执行三组校验任务：
1. **`go-verify`**：`go vet ./...`、`go test -race -count=1 ./...` 与 `bash scripts/build-release.sh`（五平台交叉编译验证）；
2. **`plugins-verify`**：校验 `orca-plugin.json` / `package.json` / `plugins/orca/tsconfig.json` 合法性，运行 Magpie 插件与 Orca 插件单元测试；
3. **`docker-verify`**：使用 Buildx 验证 `Dockerfile` 镜像可完整构建（不推送）。

### 本地测试与构建命令

```bash
# 1. Go 服务端、风控护栏、Telegram Bot 与采集器
go vet ./...
go test -count=1 ./...

# 2. Magpie 插件单元测试
node --test plugins/magpie/test/*.test.mjs

# 3. Orca 插件测试与清单校验
orca plugin test .
orca plugin validate .
orca plugin check .
orca plugin release-entry . --json
```

五平台无 CGO 交叉编译：

```powershell
# Windows PowerShell
.\scripts\build-release.ps1 -Version 0.7.2
```

```bash
# Linux / macOS
bash scripts/build-release.sh
```

---

## License

[MIT](./LICENSE)
