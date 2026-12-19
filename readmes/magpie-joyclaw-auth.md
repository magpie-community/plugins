<div align="center">

<img src="./assets/logo.svg" width="80" height="80" alt="Magpie JoyClaw Auth Logo" />

# magpie-joyclaw-auth

**Magpie 官方社区插件商店已收录 · JoyClaw（京东 JoyAI）原生对话模型供应商插件**

*纯 HTTP 每日自动签到领 10,000 积分 · Kimi-K2.5 / DeepSeek-V4 / JoyAI-1.3T · 三种登录方式 · 实时积分卡片 · 多号故障转移*

<p>
  <a href="https://wool.softsky.site/?sort=new"><img src="https://img.shields.io/badge/SoftSky%20%E5%85%A8%E7%90%83%E7%BE%8A%E6%AF%9B%E7%BD%91-19200%2B%20%E5%85%8D%E8%B4%B9%20AI%2F%E4%BA%91%E8%B5%84%E6%BA%90-ff6b00?style=flat-square&logo=cloudflare&logoColor=white" alt="SoftSky 全球 AI & 云全免费资源雷达" /></a>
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

> [!TIP]
> ### 🔥 站长力荐 · 全球免费 AI & 云资源雷达：[**https://wool.softsky.site/?sort=new**](https://wool.softsky.site/?sort=new)
> 实时聚合全球 **19,200+** 条有效免费 AI 大模型 API、免绑卡额度、免费生图生视频、永久免费 VPS/GPU、纯净住宅 IP 与域名资源，每 10 分钟自动巡检去重！
>
> 🎁 **本仓库粉丝专属福利 · 免费赠送 10 张「1 小时 VIP 体验卡」（每张可解锁 10 条会员严选，先到先得）**
> 打开 [**wool.softsky.site**](https://wool.softsky.site/?sort=new) → 登录后点击「兑换码」输入以下任意一张即可激活（每账号限兑 1 次）：
>
> | # | 兑换码 | # | 兑换码 |
> | :-: | :--- | :-: | :--- |
> | 1 | `TRY1H-37C39B-EB9833` | 6 | `TRY1H-7600B8-03A0D6` |
> | 2 | `TRY1H-B7904F-69C4F7` | 7 | `TRY1H-15CAC6-9B7387` |
> | 3 | `TRY1H-D21B1C-3F04E9` | 8 | `TRY1H-2398CC-EF6C8E` |
> | 4 | `TRY1H-3B1344-653DF6` | 9 | `TRY1H-B1D3FA-1C833B` |
> | 5 | `TRY1H-3C48E9-53B66C` | 10 | `TRY1H-C7D595-363C7C` |

> **[Magpie](https://github.com/yetone/magpie) 官方社区插件商店已正式收录**（[`magpie-community/plugins` #1945](https://github.com/magpie-community/plugins/pull/1945)），打开 Magpie 客户端即可在插件市场**一键搜索安装**，同时兼容 OpenCode 供应商插件生态。

---

## 核心特性

- **每天纯 HTTP 自动签到领 10,000 积分（免打开客户端、全平台可用）**
  - 实现 Magpie 原生 `auth.checkin` 签到钩子：先查询当日积分是否已到账，若未到账则直接调用 JoyClaw 官方纯 HTTP 唤起接口（`POST https://joyclaw-api.jd.com/api/saas/joyclawbase/v1/report-client-wakeup`，`triggerMoment: "daily_first_wakeup"`）领取当日 10,000 积分。
  - **无需安装或启动本地 JoyClaw 桌面客户端**，也不再需要配置任何环境变量，Windows / macOS / Linux 均可直接全自动签到；积分当天可用、次日 00:00 清零不累计。
  - 启动时会自动清理 `0.1.0` 遗留在系统临时目录下的 `magpie-joyclaw-instances` 文件夹。
- **三种登录方式（已完整适配 Magpie 宿主登录契约）**
  1. **从本机 JoyClaw 客户端导入（推荐，一键导入）**：跨平台自动扫描 Windows / macOS / Linux 的 JoyClaw 状态目录（兼容 `team-auth.json`、`team-user.json`、`joyteam.json` 及 `agents/*/agent/models.json`），不打开浏览器直接导入 `apiKey` 与 `ptKey`。
  2. **粘贴 `ptKey` / 上传配置文件登录**：支持直接上传或粘贴 JoyClaw 客户端状态文件（`team-auth.json`、`team-user.json`、`joyteam.json`、`models.json`）或其中的 32 位十六进制 `ptKey`，自动换取 `Bearer` API Key，支持实时查积分与每日签到；同时支持 Magpie 原生「从文件导入账号」。
  3. **粘贴 JoyClaw API Key**：纯 API Key（`JoyClaw-...`）接入（自动剥离 `Bearer ` 前缀；若误填 32 位 `ptKey` 会自动换取真正的 API Key；可选填 `ptKey` 以显示实时积分与开启签到）。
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
2. 若本机已登录 JoyClaw 桌面客户端，直接选择 **「从本机 JoyClaw 客户端导入（推荐）」**；也可通过 `ptKey` / 上传配置文件 / API Key 重复登录多个账号组成号池。
3. 每日积分清零后，Magpie 会按北京时间自动触发签到（或点击账号旁的 **「立即签到」** 领取当天 10,000 积分）。

### 网页端免客户端获取 `ptKey` 教程（适用 Docker / 服务器 / 无桌面端环境）

> ⚠️ **注意**：不要在京东购物主站（`jd.com`）抓 `pt_key=app_open...` Cookie，JoyClaw 后端不认该 Cookie（会报 `账号未登录`）。请按下面步骤从 **JoyAgent 个人中心页**获取 32 位十六进制 `ptKey`。

#### 方法 A：浏览器控制台一行命令提取（最稳、推荐）

1. 用 Chrome / Edge 打开并登录 JoyAgent 积分页：
   `https://joyagent.jd.com/profile?tab=pointPackage&channelCode=JoyClaw`
2. 按 **`F12`**（macOS 按 **`Cmd + Option + I`**）打开开发者工具，切换到 **Console（控制台）** 标签页。
3. 粘贴以下整段代码并按回车（若浏览器提示 `allow pasting`，先输入 `allow pasting` 回车再粘贴）：

```javascript
fetch("https://agentrs.jd.com/api/saas/user/v1/userInfo", {
  credentials: "include",
  headers: { accept: "application/json" },
})
  .then((r) => r.json())
  .then((d) => {
    const ptKey = d?.data?.ptKey;
    if (!ptKey) return console.error("未登录或获取失败：", d);
    console.log("✅ 你的 JoyClaw ptKey（32位）：", ptKey);
    if (typeof copy === "function") {
      copy(ptKey);
      console.log("📋 已自动复制到剪贴板！");
    }
  });
```

4. 控制台输出 32 位十六进制 `ptKey`（并已自动复制到剪贴板）后，回到插件选择 **「粘贴 ptKey / 上传配置文件登录」**，直接粘贴即可自动换取 `JoyClaw-...` API Key、显示实时积分并支持每日签到。

#### 方法 B：Network（网络）面板抓包

1. 先按 **`F12`** 打开开发者工具 → 切换到 **Network（网络）** → 勾选 **Preserve log（保留日志）** → 点击 **Fetch/XHR** 过滤。
2. 浏览器访问并刷新 `https://joyagent.jd.com/profile?tab=pointPackage&channelCode=JoyClaw`。
3. 在筛选框输入 **`userInfo`**，点击命中的 `https://agentrs.jd.com/api/saas/user/v1/userInfo` 请求。
4. 切换到右侧 **Response（响应）** 或 **Preview（预览）**，展开 `data` 节点，复制 **`data.ptKey`**（32 位十六进制字符串）即可。

#### 方法 C：直接上传桌面端配置文件（适合本机装了 JoyClaw、但 Magpie 在 Docker 里）

- **macOS**：打开访达按 `Cmd + Shift + G` 前往 `~/Library/Application Support/JoyClaw/state/`
- **Windows**：文件资源管理器地址栏输入 `%APPDATA%\JoyClaw\state\`
- 在插件登录框直接点击 **上传文件**，选中 **`team-auth.json`** 或 **`joyteam.json`**（`v0.1.5+` 自动解析 JSON，无需手动复制字段）。

---

## 常见问题（FAQ）

- **JoyClaw 的 `ptKey` 和 `JoyClaw-...` API Key 在哪儿获取？能不能用京东网页端 Cookie？**
  - **不能使用**京东购物网页端抓到的 `app_open...` / `AAJ...` Cookie（接口会返回「账号未登录」）。
  - 请先用 JoyClaw 桌面客户端登录一次，凭证保存在客户端状态目录：
    - **macOS**：`~/Library/Application Support/JoyClaw/state/`
    - **Windows**：`%APPDATA%\JoyClaw\state\`
    - **Linux**：`~/.config/JoyClaw/state/`
  - 该目录下的 `team-auth.json`（`token` 字段，32 位十六进制）即为 `ptKey`；`joyteam.json` 或 `agents/*/agent/models.json` 中的 `providers["custom-ai-api-jdcloud-com"].apiKey`（`JoyClaw-...`）即为 API Key。
  - 在 `v0.1.5+` 中，**无需手动复制字段**，直接在登录框上传或粘贴上述任意 JSON 配置文件即可自动解析并换取 API Key。
- **从 `v0.1.2` 原地升级到 `v0.1.3` 后，输入 `ptKey` 卡在「请在浏览器中完成登录」怎么办？**
  `v0.1.3` 将 `ptKey` 与 `API Key` 登录方式由旧版 `oauth` 切换为标准 `api` 密码表单，原地升级后 Magpie 前端可能仍缓存着旧登录类型定义。请**完全退出并重启一次 Magpie**（或在供应商页点刷新 `↻`）即可恢复正常；若之前提交的 `ptKey` 有效，重启后账号通常会直接出现在列表中。
- **点击登录、换取 `ptKey` 或签到超时/失败怎么办？**
  JoyClaw 接口位于国内（`joyclaw-api.jd.com`），若 Magpie 开启了全局海外代理容易触发风控或超时。建议在 JoyClaw 登录/供应商卡片下方将代理模式切换为 **直连（Direct）** 后重试。

---

## 更新日志

完整记录见 [CHANGELOG.md](./CHANGELOG.md)。

- **v0.1.6**：修复 SSE 流式清洗未剥离上游 `content-encoding` / `transfer-encoding` 头可能导致的客户端 `error decoding response body` 报错；补齐对话接口 HTTP 200 业务 `code: 401` 过期映射；优化多文件 JSON 解析优先级（优先 `env.PT_KEY` 而非无关 `gateway.auth.token`）并拦截 API Key 登录可选 `ptKey` 栏误填京东网页端 Cookie。
- **v0.1.5**：支持直接上传/粘贴 macOS & Windows 端 JoyClaw 配置文件（`team-auth.json`、`team-user.json`、`joyteam.json`、`models.json`）并新增 Magpie 原生 `auth.import` 文件导入；修复业务 `HTTP 200 / code: 401` 过期识别；拦截京东购物网页端 `app_open...` Cookie 并给出清晰指引；API Key 方式误填 32 位 `ptKey` 时自动换取真实 API Key，避免静默入库不可用凭证。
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
