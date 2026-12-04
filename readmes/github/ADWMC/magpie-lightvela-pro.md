<p align="center">
  <img src="./icon.png" width="120" height="120" alt="magpie-lightvela-pro logo">
</p>

<h1 align="center">magpie-lightvela-pro</h1>

<p align="center">
  一个插件，接入 LightVela 国内版与国际版<br>
  登录、读 key、用量显示、每日打卡，开箱即用
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.3.0-blue" alt="version">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="license">
  <img src="https://img.shields.io/badge/magpie-plugin-orange" alt="magpie plugin">
  <a href="https://github.com/ADWMC/magpie-lightvela-pro/stargazers"><img src="https://img.shields.io/github/stars/ADWMC/magpie-lightvela-pro" alt="stars"></a>
</p>

<p align="center">
  <a href="#功能特性">功能特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#登录方式">登录方式</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="./README.en.md">English</a>
</p>

---

> **仓库说明**：本仓库是 **Pro** 版（增强版，含一键浏览器登录、余额/邀请卡片、i18n 等）。旧仓库 [`alanbulan/magpie-lightvela-plus`](https://github.com/alanbulan/magpie-lightvela-plus) 作为前身保留并致谢，本仓库在其基础上继续维护。

**magpie-lightvela-pro** 是 [MagPie](https://github.com/yetone/magpie) / OpenCode 的第三方插件，把 **LightVela** 账号接入为一个标准模型供应商。LightVela 为每个账号提供一个 OpenAI 兼容的模型端点，其凭证（`CUSTOM_API_KEY`）存放在账号名下实例的 `~/.hermes/.env` 中。本插件在你登录后自动读取这把 key 并完成验证，省去手工翻找文件的全部步骤。

本插件将社区插件 [ikashana/magpie-lightvela](https://github.com/ikashana/magpie-lightvela)（国内版，MIT 许可）与国际版适配合并为一个插件：**国内版、国际版、多个账号，在同一个插件里切换使用。**

## 功能特性

- **双版本合一**：国内版（`lightvela.com`）与国际版（`lightvela.ai`）共用一套代码，登录时按账号选择入口。
- **一键浏览器登录**：在本机拉起独立 Chrome/Edge/Chromium，打开登录页，用户正常登录（Google / GitHub / 短信都行），插件用 CDP 自动读走会话 token——不用手抠 cookie。
- **容器 / 服务器友好**：国内版支持**服务端短信验证码登录**（无浏览器、无本地页面，容器里直接可用）；国际版因仅有 Google/GitHub 登录，容器里用粘贴会话 token。
- **三种登录方式**：粘贴会话 token（自动识别国内/国际，任意环境）· 浏览器一键登录（桌面）· 国内服务端短信验证码（容器可用）。
- **中英双语（i18n）**：登录方式、提示与错误、余额 / 打卡文案支持中英文（按 `LIGHTVELA_LANG` / `MAGPIE_LOCALE` / `LANG` 或插件 `options.lang` 选择，默认中文）。
- **自动读取并验证 key**：登录后自动从你的实例读取 `CUSTOM_API_KEY`，并当场请求一次模型列表验证可用，失败立即报错，不留隐患。
- **用量卡片**：套餐名称、积分余额 / 总量、到期日在供应商页面直接可见。
- **每日自动打卡**：MagPie 每日自动执行一次打卡，保持账号活跃；满足条件时自动领取活跃续期奖励。
- **多账号并行**：同一插件可同时登录多个账号（国内、国际、小号），互不干扰。
- **模型列表净化**：自动过滤平台内部端点（`ep-*`）与模拟模型，只呈现真实可用模型。

## 版本对照

| | 国内版 | 国际版 |
|---|---|---|
| 站点 | `lightvela.com` | `lightvela.ai` |
| 控制台 API | `https://api.lightvela.com` | `https://api.lightvela.ai` |
| 模型端点 | `https://token.lightvela.com/v1` | `https://token.lightvela.ai/v1` |
| 账号形态 | 手机号注册 | Google 登录 |
| 推荐登录方式 | 浏览器一键登录 / 手机短信验证码 | 浏览器一键登录 / 粘贴会话 token |

两个版本的认证方式一致：`Authorization: Bearer <CUSTOM_API_KEY>`；模型列表以账号 `/v1/models` 的实时返回为准。

## 快速开始

### 安装

**方式一：在 MagPie「发现」中安装**

打开 MagPie → 插件 → 发现 → 非官方插件 · GitHub，搜索 `magpie-lightvela-pro` 并安装（本仓库带有 `magpie-plugin` 主题标签）。

**方式二：按标识安装**

在 MagPie 插件页的「添加插件」中填入：

```
github:ADWMC/magpie-lightvela-pro
```

**方式三：本地目录安装**

将本仓库克隆到本地，在「添加插件」中填入仓库的本地路径即可。适合开发者调试。

### 使用

安装完成后，在 MagPie 的供应商列表中找到 **LightVela（国内+国际）**（provider id：`lightvela-pro`），点击登录，按下文选择对应版本的登录方式。登录成功后，该账号的模型即出现在模型列表中，用量卡片同步显示套餐与积分。

## 登录方式

### 三种登录方式

| 方式 | 说明 |
|---|---|
| **粘贴会话 token（推荐）** | 一张口，**自动识别国内/国际**；任意环境（含容器）可用。取 token 见下方一行命令 |
| 浏览器登录（桌面） | 先在弹窗选版本，再拉起独立 Chrome/Edge/Chromium，登录后自动读 key——无需复制 cookie |
| 手机验证码（国内版） | **服务端**发短信码、MagPie 里填验证码，无需浏览器，容器可用 |


### 容器 / 服务器部署

| 版本 | 推荐方式 | 为什么 |
|---|---|---|
| 国内版 | **手机验证码（服务端）** | 全程服务端调 `/auth/sms/send` + `/auth/sms/verify`，无浏览器也能量 |
| 国际版 | **粘贴会话 token** | 只有 Google/GitHub 登录，必须有浏览器才能拿到会话；容器里用粘贴 |

国际版取 token 的极简方式：在**你自己电脑**上登录 `lightvela.ai`（或 `.com`），按 F12 → Console，粘这行回车，token 进剪贴板：

```js
copy(localStorage.getItem('lightclaw-auth-token-v1'))
```

## 登录之后

- **模型**：以账号 `/v1/models` 的实时返回为准（如 `auto`、`deepseek-v4-pro-202606`）；平台内部的 `ep-*` 端点与模拟模型会被过滤。
- **用量卡片**：套餐名、积分余额 / 总量、到期日，数据来自平台套餐接口，短时缓存。
- **每日打卡**：MagPie 每天自动运行一次——当天尚未活跃时发出一条最短的模型调用点亮活跃（成本约 20 token），并查询活跃续期资格，够格时自动领取奖励（免费续期 1 个月）。
- **会话失效的影响**：会话 token 过期或失效只影响用量卡片与打卡，API key 本身不受影响、模型调用照常；重新登录一次即可恢复。

## 工作原理

```
会话凭证（短信验证码 / 会话 token）
        │  确认账号身份与所属版本
        ▼
从账号实例中读出 ~/.hermes/.env 里的 CUSTOM_API_KEY
        │  用该 key 请求 /v1/models 验证可用
        ▼
以标准供应商形式交给 MagPie（端点 + key），后续调用与普通供应商无异
```

插件只与 LightVela 官方域名（`lightvela.com` / `lightvela.ai` 及其 token 网关）通信；key 只保存在本机 MagPie 的配置目录中，不经过任何第三方服务器，不写入日志。

## 已知限制

- **实例读取通道**：自动读 key 依赖平台提供的实例读取通道；极少数平台通道异常时「读 key」会失败，稍后重试或换网络即可。
- **网页退出登录会连带失效**：在 LightVela 网页端退出登录，会使该账号的会话 token 在所有地方一并失效（包括已粘贴到本插件的副本），用量与打卡随之暂停，模型调用不受影响；保持网页登录状态或重新粘贴一次 token 即可。
- **平台共享限流**：`auto` 模型与实例自带的在线助手共用平台限流（约 60 RPM），高频调用偶尔返回 429，属平台配额，并非插件故障。

## 安全说明

- 本插件运行在你本机的 MagPie 中，登录页仅监听 `127.0.0.1`，不对外开放。
- 会话 token 与 API key 仅存储于本机 `~/.config/magpie/` 的插件配置中，与 MagPie 其他供应商同等待遇。
- 插件代码完全开源、无混淆、无第三方上报；所有网络请求的目标域名见「工作原理」。

## 常见问题

**Q：国内版和国际版可以同时登录吗？**
可以。每个账号是一条独立的登录记录，版本信息随账号保存，互不影响。

**Q：登录时提示 unauthorized 怎么办？**
先确认版本选对（`.com` 账号选国内版、`.ai` 账号选国际版）；再确认 token 复制完整且未过期（重新登录网页后复制最新值）。仍不行可稍后重试或换网络。

**Q：用量卡片显示会话过期，但模型还能用，是坏了吗？**
没有坏。key 与会话是两套凭证：会话只管用量与打卡，key 管模型调用。重新登录一次即可恢复卡片。

**Q：打卡的续期奖励为什么没有自动领取？**
领取需满足平台的活跃天数要求（如窗口期内活跃天数达标）；未达标时打卡只点亮当日活跃，达标后自动领取，无需手动操作。

**Q：这个插件是 LightVela 官方的吗？**
不是。本插件为第三方社区作品，与 LightVela 官方无关。

## 项目结构

```
magpie-lightvela-pro/
├── index.mjs        # 插件主体：双版本登录、读 key、用量与打卡
├── opencode.mjs     # OpenCode 入口（转发 index.mjs）
├── opencode2.mjs    # OpenCode 2 通用适配层
├── package.json     # 包信息与 MagPie 插件声明（名称 / 简介 / 图标）
├── icon.png         # 插件图标
├── LICENSE          # MIT 许可证
├── README.md        # 中文文档
└── README.en.md     # 英文文档（English）
```

## 卸载

在 MagPie 插件页移除本插件，或执行 `magpie plugin rm lightvela-pro`。卸载只移除插件自身，不影响 MagPie 的其他供应商与配置。

## 致谢

国内版的短信登录、读 key、用量与打卡逻辑源自社区作者 **ikashana** 的 [magpie-lightvela](https://github.com/ikashana/magpie-lightvela)（MIT 许可），本插件在其基础上合并国际版适配与双版本路由，并沿用其许可证。

## 许可证

[MIT](./LICENSE)。国内版原作 © ikashana。

---

> English documentation: [README.en.md](./README.en.md)
