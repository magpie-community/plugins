# magpie-pirten-monitor

**Pirten 开发者计划监控面板（Magpie 插件）** —— 专为使用 Codex CLI / Codex 桌面版接入 Pirten（`gpt-6.3-astra`）的开发者打造的**纯旁路只读监控台与自动避坑雷达**。

> **核心承诺：只监控，不轮换，零篡改**
> 本插件 `onRequest` / `onResponse` 严格保持 100% 旁路只读（永远返回 `undefined`），绝不修改任何发往上游的 Prompt、模型名或请求头，绝不拦截请求或轮换账号，不影响服务端缓存命中与判卷结果。

---

## 核心功能

1. **双槽位原生面板 + Windows 原生桌面通知**
   - **侧边栏主监控台（`magpie.page`）**：顶部今日合格卷数与合规率总览、中部会话安全航道尺（`0 → 15 合格线 → 78 交接区 → 100 爆仓线`）、底部已交接历史归档。
   - **`pirten` 供应商嵌入式摘要卡片（`magpie.panels`）**：在 Magpie 供应商详情页直接查看实时合格战绩与当前活跃窗口进度。
   - **桌面系统弹窗告警**：当后台运行的会话达到 `78` 轮 / `78` 次调用 / `180K` tokens，或触发违规风险时，自动弹出原生桌面通知（同级别冷却防刷屏）。

2. **「下限从严、上限从紧」双口径精准计数**
   - **合格判定（下限从严）**：自动剥离 Codex 注入的 `<environment_context>` / `AGENTS.md` 系统包装块，仅当**真人用户对话 ≥ 2 轮**且**保守有效模型回合 ≥ 15 轮**（单回合并行调用多个工具只算 1 回合）时才亮绿灯，杜绝提前收工产生废卷。
   - **100 次上限与交接预警（上限从紧）**：在 `onRequest` 入口即刻登记调用，确保 **正常请求 + 503 报错重试 + 客户端中断（Stop）+ 窗口内部并发子代理** 全部计入单会话 100 次总额度；总调用次数、助手+工具明细轮次、输入上下文 Token（`180K` 预警 / `250K` 硬上限）三线谁先到线谁先报警。

3. **多窗口独立计次 & 内部子代理智能归并**
   - 用户手动新建的不同 Codex 聊天窗口各自拥有独立的 100 次额度。
   - 某个窗口内部派出的 Codex 子代理请求自动合并计入该主窗口的 100 次额度，面板清晰展示 `主窗口 X + 子代理 Y`，并支持在卡片上一键手动「拆分为独立窗口 / 归并为子代理」。

4. **四项硬规则自动避坑巡检 + 防废卷闲置提醒**
   - **违规压缩检测**：历史上下文条目或体积突然大幅缩水、出现 `/compact` 特征时立即标红警告。
   - **中途换模型 & `codex-auto-review` 暗坑检测**：捕获会话中途切换非目标模型，或未配置 `approvals_reviewer = "user"` 导致的 `codex-auto-review` 请求。
   - **多窗口重复题目提醒**：新窗口首句与近期窗口高度雷同时标黄提醒（自动豁免 `阅读 HANDOFF.md 继续执行` 标准交接首句）。
   - **明文密钥混入提醒**：本地内存正则检测 `sk-*`、`ghp_*`、`AKIA*`、`PRIVATE KEY` 等凭证格式，命中时仅记录脱敏类型提醒，**绝不在本地保存任何密钥或代码原文**。
   - **未满 15 轮闲置抢救提醒**：尚未达标且静默超过 15 分钟（可调）的半截窗口自动高亮提醒补满，防止遗忘拉低通过率。

5. **一键复制 78~80 轮标准交接指令**
   - 内置 **「催写 5 小节 `HANDOFF.md` 收尾指令」**、**「`阅读 HANDOFF.md 继续执行` 新窗口首句」** 与 **「官方 `AGENTS.md` 避坑规范全文」** 三个快捷复制按钮。

---

## 安装方式

要求 [Magpie](https://usemagpie.ai) 版本 `>= 0.1.1273`（推荐 `0.1.3086+`）。

### 方式一：从本地克隆目录安装

```bash
git clone https://github.com/Noah3021/magpie-pirten-monitor.git
magpie plugin add ./magpie-pirten-monitor
```

### 方式二：从 GitHub 直接安装

将仓库推送到 GitHub（仓库已标记 `magpie-plugin` Topic 以便出现在 Magpie 社区插件列表中）后：

```bash
magpie plugin add github:Noah3021/magpie-pirten-monitor
```

安装后打开 Magpie 主界面，即可在左侧栏 **Plugins → Pirten 监控台** 以及 **`pirten` 供应商设置页** 查看监控面板。

---

## 配置项（可在面板内可视化微调）

所有阈值均可在监控台右上角 **「阈值与提醒设置」** 中直接修改，也可通过 CLI 查看或配置：

```bash
magpie plugin options magpie-pirten-monitor
```

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `providerId` | `"pirten"` | 监控的目标 Magpie 供应商 ID |
| `targetModel` | `"gpt-6.3-astra"` | 目标合规模型名称 |
| `warnCalls` / `dangerCalls` | `78` / `88` | 单会话累计 API 总调用交接预警线 / 紧急红线（上限 100） |
| `warnTurns` / `dangerTurns` | `78` / `85` | 助手+工具明细轮次交接预警线 / 紧急红线 |
| `warnTokens` / `dangerTokens` | `180000` / `200000` | 输入上下文 Token 预警线 / 紧急红线（上限 250K） |
| `minUserTurns` / `minQualifyRounds` | `2` / `15` | 稳妥合格所需最少真人用户轮数 / 保守有效回合数 |
| `idleRescueMinutes` | `15` | 未满合格线窗口静默多久后触发「防废卷抢救提醒」（分钟） |
| `desktopNotifications` | `true` | 是否启用系统原生桌面弹窗提醒 |
| `autoMergeSubagents` | `true` | 是否自动将内部子代理调用并入所属主窗口的 100 次额度 |

---

## 隐私与安全说明

- 本地持久化文件（`data/state.json`）与前端同源快照（`ui/live-state.js`）均已在 `.gitignore` 中排除。
- 本地仅保存统计计数、时间戳、**自动抹除本地路径/邮箱/密钥后的首句前 30 字短标题** 以及不可逆二元分词短哈希桶，**绝不落盘任何完整对话提示词、项目源代码或凭证原文**。
- 前端页面运行于 Magpie `connect-src 'none'` 严格沙箱环境，无任何外部网络请求。

---

## 开发与测试

本项目零第三方运行时依赖，使用 Node.js 内置测试运行器即可执行完整单元测试、端到端持久化恢复测试与沙箱 CSP 合规审计：

```bash
npm test
```

## License

[MIT](./LICENSE)
