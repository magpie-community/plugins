# magpie-antigravity-usage

> 本插件参照开源项目 **[cassianpan/antigravity-usage-monitor](https://github.com/cassianpan/antigravity-usage-monitor)**（MIT License）的核心指标设计与算法实现，面向 [Magpie](https://usemagpie.ai) 以零依赖 JavaScript 侧边栏页面插件形态重写与适配。
>
> Built based on **[cassianpan/antigravity-usage-monitor](https://github.com/cassianpan/antigravity-usage-monitor)** (MIT License), re-implemented as a zero-dependency [Magpie](https://usemagpie.ai) sidebar page plugin with dark/light themes and Chinese/English UI.

## 与原项目的关系

- **原项目地址**：[https://github.com/cassianpan/antigravity-usage-monitor](https://github.com/cassianpan/antigravity-usage-monitor)（原版为原生 macOS Swift 菜单栏应用，作者 Cassian，MIT License）
- **参照与移植内容**：官方 5 小时 / 每周配额与安全线预警规则（含 5h 前 10% 预热期防误报、周窗口按天递进、到期本地归零）、Theil-Sen 中位斜率 + Empirical Bayes 跨周期满额预测模型、模型定价目录与长上下文阶梯定价、缓存省费计算、MAD 离群值过滤输出速度估算、`statusLine` 桥接与运行中 Agent 汇总思路。
- **Magpie 插件适配**：以零第三方依赖 Node/Bun 本地服务 + 侧边栏网页看板形态嵌入 Magpie，同时合并去重扫描 Desktop（`~/.gemini/antigravity/brain`）与 CLI（`~/.gemini/antigravity-cli/brain`）两套本地日志目录。

## 核心能力

- **官方配额与安全线预警**：通过本机官方 `agy-real -p /usage --output-format json`（及可选 `statusLine` 桥接快照）获取 5 小时与每周额度（`gemini-5h`、`gemini-weekly`、`3p-5h`、`3p-weekly`），绘制白色安全线刻度（5h 前 10% 预热期防误报、周窗口按 1/7 天递进），超速高亮、到期本地自动归零。
- **每周满额等效消耗预测**：Theil-Sen 中位斜率 + 跨周期 Empirical Bayes 收缩校准模型。
- **双目录本地消耗统计**：增量游标扫描 `~/.gemini/antigravity/brain`（Desktop）与 `~/.gemini/antigravity-cli/brain`（CLI）下的 `transcript.jsonl`，合并去重并维护本地账本缓存，支持今日 / 5 小时 / 本周 / 本月 / 累计 API 等效费用（USD / CNY 切换）、缓存命中率与缓存省费。
- **按模型拆分 & 14 天趋势柱图**：内置 Gemini 4/3/2、Claude 5.5/4/3、GPT/o-series 完整定价目录（含长上下文阶梯定价），支持费用 / Token 维度切换与单日悬浮详情。
- **实时估算输出速度**：近 5 分钟 / 1 小时 `tok/s` 估算（含按模型 MAD 离群值过滤）与内联 Sparkline 走势图。
- **运行中 Agent 监控**：只读查询 Desktop 与 CLI 的 `conversation_summaries.db`，展示运行中的主任务与子 Agent 数量汇总。

## Features (English)

- **Official 5h & weekly quotas with safe pace lines**: Reads official quota windows via local `agy-real` / `agy` CLI (plus optional `statusLine` bridge), with warmup settling, pace-overrun alerts, and local auto-zero on reset.
- **Weekly full-quota cost projection**: Theil-Sen median slope blended with cross-cycle Empirical Bayes shrinkage.
- **Merged Desktop + CLI local transcript spend**: Incremental cursor indexing of both `~/.gemini/antigravity/brain` and `~/.gemini/antigravity-cli/brain` with deduplication, USD/CNY conversion, cache hit rate, and cache savings.
- **Model breakdown, 14-day trend & output speed**: Built-in pricing catalog (including long-context tiers), cost/token toggle, and 5m/1h `tok/s` sparkline with MAD outlier filtering.
- **Running agent monitor**: Read-only queries against local Desktop & CLI `conversation_summaries.db` rolling up active tasks and subagents.

## 安装到 Magpie

### 方式一：命令行一键安装

```bash
magpie plugin add github:437204933/magpie-antigravity-usage
```

### 方式二：在 Magpie 插件发现页安装

在 Magpie 中打开 **Plugins › Discover › Unofficial, on GitHub**，搜索 `magpie-antigravity-usage` 点击安装，随后即可在左侧边栏 **Plugins › Antigravity 用量** 打开看板。

## 配置项（Options）

在 Magpie 插件行的 **Options** 中可调整以下默认值：

```json
{
  "port": 3496,
  "autoSyncQuota": true,
  "quotaRefreshSeconds": 180,
  "currency": "USD",
  "usdToCnyRate": 7.25,
  "billingDay": 0
}
```

## 隐私与安全说明

- 本机服务仅监听 `127.0.0.1`（默认端口 `3496`），校验 `Host` 与 `Origin`，所有 `/api/*`（除 `/api/healthz`）均需要服务端注入页面的随机口令 `X-Plugin-Key`。
- 仅在本地读取 Antigravity Desktop / CLI 的 transcript、只读查询 `conversation_summaries.db`，并按需调用本机 `agy-real` / `agy` CLI 刷新官方配额；不上传任何对话内容或统计数据到第三方服务器。
- 状态保存于本机 `~/.cache/magpie-antigravity-usage/`。

## 独立开发调试与测试

```bash
npm test
node index.mjs
# 访问 http://127.0.0.1:3496/
```

## 致谢与许可

- 本项目参照 [https://github.com/cassianpan/antigravity-usage-monitor](https://github.com/cassianpan/antigravity-usage-monitor)（MIT License，Copyright © 2026 Cassian）开发，非常感谢原作者的开源贡献。
- 本项目基于 [MIT License](./LICENSE) 开源；上游版权声明见 [NOTICE](./NOTICE)。
