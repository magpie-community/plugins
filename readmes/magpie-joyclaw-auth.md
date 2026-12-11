<div align="center">

<img src="./assets/logo.svg" width="80" height="80" alt="Magpie JoyClaw Auth Logo" />

# magpie-joyclaw-auth

**Magpie 官方社区插件商店已收录 · JoyClaw（京东 JoyAI）原生对话模型供应商插件**

*纯 HTTP 每日自动签到领 10,000 积分 · Kimi-K2.5 / DeepSeek-V4 / JoyAI-1.3T · 三种登录方式 · 实时积分卡片 · 多号故障转移*

<p>
  <a href="https://github.com/magpie-community/plugins/pull/1945"><img src="https://img.shields.io/badge/Magpie%20Store-Official%20Listed-ff4d4f?style=flat-square" alt="Magpie Community Store" /></a>
  <a href="https://www.npmjs.com/package/magpie-joyclaw-auth"><img src="https://img.shields.io/npm/dt/magpie-joyclaw-auth?style=flat-square&logo=npm&label=npm%20Downloads&color=cb3837" alt="npm Downloads" /></a>
  <a href="https://www.npmjs.com/package/magpie-joyclaw-auth"><img src="https://img.shields.io/npm/v/magpie-joyclaw-auth?style=flat-square&logo=npm&label=npm%20Version&color=007ec6" alt="npm Version" /></a>
  <a href="https://github.com/441777523/magpie-joyclaw-auth/stargazers"><img src="https://img.shields.io/github/stars/441777523/magpie-joyclaw-auth?style=flat-square&logo=github&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/441777523/magpie-joyclaw-auth?style=flat-square&color=16a34a" alt="License" /></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/441777523/magpie-joyclaw-auth"><img src="https://img.shields.io/ossf-scorecard/github.com/441777523/magpie-joyclaw-auth?style=flat-square&label=OpenSSF%20Scorecard" alt="OpenSSF Scorecard" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 20" />
  <a href="#交流与反馈"><img src="https://img.shields.io/badge/QQ%E4%BA%A4%E6%B5%81%E7%BE%A4-1103202551-12B7F5?style=flat-square&logo=tencentqq&logoColor=white" alt="QQ 交流群 1103202551" /></a>
</p>

<p>
  <strong>中文</strong> · <a href="./README_EN.md">English</a> · <a href="#安装">快速安装</a> · <a href="#支持模型">支持模型</a> · <a href="#登录与使用">登录与签到</a> · <a href="#常见问题faq">常见问题</a> · <a href="./CHANGELOG.md">更新日志</a> · <a href="./SECURITY.md">安全策略</a>
</p>

</div>

---

> **[Magpie](https://github.com/yetone/magpie) 官方社区插件商店已正式收录**（[`magpie-community/plugins` #1945](https://github.com/magpie-community/plugins/pull/1945)），打开 Magpie 客户端即可在插件市场**一键搜索安装**，同时兼容 OpenCode 供应商插件生态。

---

## 核心特性

- **每天纯 HTTP 自动签到领 10,000 积分（免打开客户端、全平台可用）**
  - 实现 Magpie 原生 `auth.checkin` 签到钩子：先查询当日积分是否已到账，若未到账则直接调用 JoyClaw 官方纯 HTTP 唤起接口（`POST https://joyclaw-api.jd.com/api/saas/joyclawbase/v1/report-client-wakeup`，`triggerMoment: "daily_first_wakeup"`）领取当日 10,000 积分。
  - **无需安装或启动本地 JoyClaw 桌面客户端**，也不再需要配置任何环境变量，Windows / macOS / Linux 均可直接全自动签到；积分当天可用、次日 00:00 清零不累计。
  - 启动时会自动清理 `0.1.0` 遗留在系统临时目录下的 `magpie-joyclaw-instances` 文件夹。
- **三种登录方式（已完整适配 Magpie 宿主登录契约）**
  1. **从本机 JoyClaw 客户端导入（推荐，一键导入）**：跨平台自动扫描 Windows / macOS / Linux 的 JoyClaw 状态目录（兼容 `team-auth.json`、`team-user.json`、`joyteam.json` 及 `agents/*/agent/models.json`），不打开浏览器直接导入 `apiKey` 与 `ptKey`。
  2. **粘贴 `ptKey` 登录**：无需装客户端，支持裸 `ptKey` 或整段 `pt_key=...;` Cookie 自动提取并换取 `Bearer` API Key，支持实时查积分与每日签到。
  3. **粘贴 JoyClaw API Key**：纯 API Key 接入（自动剥离 `Bearer ` 前缀；可选填 `ptKey` 以显示实时积分与开启签到）。
- **实时积分卡片与多号自动切换**
  - 通过 `/api/saas/coupon/v1/getUserAmount?channelCode=JoyClaw` 展示实时 `availablePoints`；积分为 0 时自动标记满额沉底。
  - 上游 `403 / 1058`（积分不足）自动映射为 `429 rate_limited`，触发 Magpie 多账号自动切换与故障转移。
- **内置协议兼容与 SSE 清洗**
  - 自动强制 `stream: true`（调用方请求非流式时自动重组标准 OpenAI JSON），内置 SSE 截断 JSON 修复与空帧过滤，并支持取消信号透传。

---

## 支持模型

默认内置以下 4 个 JoyClaw 官方对话模型，并自动合并本机 JoyClaw `models.json` 中新增的模型配置：

| 模型 ID | 上下文窗口 | 视觉多模态 | 说明 |
| :--- | :--- | :--- | :--- |
| `Kimi-K2.5` | 256K | 支持 | 通用对话、代码与识图 |
| `DeepSeek-V4-Flash` | 1M | 支持 | 超长上下文高速推理与识图 |
| `DeepSeek-V4-pro` | 1M | 文本 | 超长上下文深度推理与复杂任务 |
| `JoyAI-1.3T` | 320K | 文本 | 京东自研大参数通用对话模型 |

---

## 安装

### 方式一：Magpie 客户端插件商店一键安装（推荐）

打开 **Magpie** → 左侧 **插件（Plugins）** → 在社区商店中搜索 **`JoyClaw`** → 点击 **安装** 即可。

### 方式二：命令行从 npm 安装

```bash
magpie plugin add magpie-joyclaw-auth
```

### 方式三：从 GitHub 或本地源码安装

```bash
# 从 GitHub 安装
magpie plugin add github:441777523/magpie-joyclaw-auth

# 从本地源码目录安装
magpie plugin add /path/to/magpie-joyclaw-auth
```

---

## 登录与使用

1. 安装后打开 Magpie → **插件** → 找到 **JoyClaw**，点击 **登录**。
2. 若本机已登录 JoyClaw 桌面客户端，直接选择 **「从本机 JoyClaw 客户端导入（推荐）」**；也可通过 `ptKey` 或 API Key 重复登录多个账号组成号池。
3. 每日积分清零后，Magpie 会按北京时间自动触发签到（或点击账号旁的 **「立即签到」** 领取当天 10,000 积分）。

---

## 常见问题（FAQ）

- **从 `v0.1.2` 原地升级到 `v0.1.3` 后，输入 `ptKey` 卡在「请在浏览器中完成登录」怎么办？**
  `v0.1.3` 将 `ptKey` 与 `API Key` 登录方式由旧版 `oauth` 切换为标准 `api` 密码表单，原地升级后 Magpie 前端可能仍缓存着旧登录类型定义。请**完全退出并重启一次 Magpie**（或在供应商页点刷新 `↻`）即可恢复正常；若之前提交的 `ptKey` 有效，重启后账号通常会直接出现在列表中。
- **点击登录、换取 `ptKey` 或签到超时/失败怎么办？**
  JoyClaw 接口位于国内（`joyclaw-api.jd.com`），若 Magpie 开启了全局海外代理容易触发风控或超时。建议在 JoyClaw 登录/供应商卡片下方将代理模式切换为 **直连（Direct）** 后重试。

---

## 更新日志

完整记录见 [CHANGELOG.md](./CHANGELOG.md)。

- **v0.1.4**：新增完整 1:1 对齐英文文档 `README_EN.md` 与中英互链，新增官方 QQ 交流群（`1103202551`）并同步更新 npm 简介页。
- **v0.1.3**：修复所有 3 种登录方式在 Magpie 中报错 `joyclaw's sign-in gave nothing to finish it with` 的宿主协议不兼容问题（本机导入改为标准 `oauth` 立即返回 `opened: true` + `callback()`，粘贴 `ptKey` / `API Key` 改为 `type: "api"` 密码表单）；补充扫描 `joyteam.json`（`env.PT_KEY` 与 `models.providers`）、支持粘贴 `pt_key=...;` Cookie 自动提取，移除无效 `refresh()` 存根并透传取消信号。
- **v0.1.2**：每日 10,000 积分签到升级为纯 HTTP 接口（免启动桌面客户端、全平台可用），启动时自动清理 `0.1.0` 遗留临时目录。
- **v0.1.1**：隔离目录收拢至用户私有目录（`0700`/`0600`）并自动清理。

---

## 开发与测试

```bash
npm test
```

## 交流与反馈

欢迎加入开源用户交流群，一起讨论 Magpie 插件安装、账号配置、每日签到与问题反馈：

- **QQ 交流群**：`1103202551`（安装答疑、版本更新通知、问题反馈）
- **问题提交 / 功能建议**：[GitHub Issues](https://github.com/441777523/magpie-joyclaw-auth/issues)

---

## License

[GNU AGPL-3.0](./LICENSE) — 个人与开源项目可免费使用；任何修改、二次分发或对外提供网络/商业服务须按 AGPL-3.0 开源全部源码。如需闭源商业授权，请联系作者。
