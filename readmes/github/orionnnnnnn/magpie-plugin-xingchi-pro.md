<div align="center">

<img src="./icon.svg" alt="星驰 Pro" width="64" height="64" />

# 星驰 Pro (`magpie-plugin-xingchi-pro`)

**面向 [Magpie](https://github.com/yetone/magpie) 的星驰 API（`api.xingchiapi.com`）原样透传增强插件**

对齐 Codex Desktop / Claude Code 原生直连请求形态 · 透传兼容 100 轮无损归档 · 多账号与面板自动化

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-Plugin-111111.svg)](https://usemagpie.ai/p/github/orionnnnnnn/magpie-plugin-xingchi-pro)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen.svg)](#)

[一键在 Magpie 中打开](https://usemagpie.ai/p/github/orionnnnnnn/magpie-plugin-xingchi-pro) · [快速开始](#快速开始) · [核心特性](#核心特性) · [配置选项](#配置选项) · [常见问题](#常见问题)

</div>

---

## 为什么做这个插件？

使用星驰等对客户端特征较敏感的中转网关时，通常会遇到两难：

| 方案 | 优点 | 痛点 |
| :--- | :--- | :--- |
| **普通自定义供应商** | 配置简单 | 网关会重写请求体、清洗 `x-codex-*` / `originator` 等头，容易丢失粘性状态或触发客户端校验 |
| **CC Switch 直连** | 请求 100% 原生 | 缺少 Magpie 统一多账号、用量账本、100 轮自动归档、每日签到与抽奖 |
| **星驰 Pro（本插件）** | **原生 1:1 透传 + Magpie 全家桶** | 在 Magpie 网关层启用 `passthrough: true`，兼得直连请求形态与自动化能力 |

---

## 快速开始

### 1. 安装插件

**方式 A：在 Magpie 中一键打开**
直接在浏览器访问：https://usemagpie.ai/p/github/orionnnnnnn/magpie-plugin-xingchi-pro

**方式 B：命令行安装（推荐）**
```sh
magpie plugin add github:orionnnnnnn/magpie-plugin-xingchi-pro
```

**方式 C：从本地目录安装**
```sh
git clone https://github.com/orionnnnnnn/magpie-plugin-xingchi-pro.git
magpie plugin add ./magpie-plugin-xingchi-pro
```

---

### 2. 登录账号

```sh
magpie plugin login xingchi-pro
```

支持三种登录方式，按需选择：

| 登录方式 | 适用场景 | 调用模型 | 多分组自动路由 | 每日签到 & 自动抽奖 |
| :--- | :--- | :---: | :---: | :---: |
| **Xingchi 浏览器登录** | 本机桌面环境（弹出独立 Chrome/Edge 扫码或账密登录） | ✅ | ✅ | ✅ |
| **Xingchi 网页令牌** | 服务器 / Docker，或本机开启全局代理时（最稳最快） | ✅ | ✅ | ✅ |
| **Xingchi API Key** | 仅使用单把 `sk-…` 密钥 | ✅ | ❌ | ❌ |

<details>
<summary><b>📋 如何获取「Xingchi 网页令牌」（点击展开）</b></summary>

1. 在已登录 <https://xingchiapi.com> 的浏览器中按 `F12` 打开控制台（Console）。
2. 执行以下命令，自动复制令牌 JSON 到剪贴板：
   ```js
   copy(JSON.stringify({
     access_token: localStorage.getItem("auth_token"),
     refresh_token: localStorage.getItem("refresh_token"),
   }))
   ```
3. 在 Magpie 中选择 **「Xingchi 网页令牌」**，直接粘贴即可（`API key` 一栏留空会自动选取面板中已绑定分组的 Key）。

</details>

---

### 3. 验证并启用

```sh
magpie provider test xingchi-pro
```

确认通过后，在 Magpie 的 **Agents** 页面为 Codex / Claude Code 选择 `星驰 Pro` 下的模型（例如 `xingchi-pro/gpt-6.3-astra`）即可开始使用。

---

## 核心特性

### 1. 原生 1:1 透传（`passthrough: true`）
- **请求体零重排**：保留 Codex Desktop 的 `additional_tools`、`developer` 指令、`client_metadata`、`reasoning` 与顶层字段顺序；保留 Claude Code 的原始 Messages 字节与 `?beta=true`。
- **路径与请求头对齐直连**：
  - OpenAI Responses 默认发往 `POST https://api.xingchiapi.com/responses`（不带 `/v1`）；
  - 原样保留 `Codex Desktop/...`、`codex_cli_rs/...`、`claude-cli/...` 的真实 `User-Agent` 及全套 `originator`、`x-codex-*`、`x-openai-*`、`session-id`、`thread-id`、`anthropic-beta`、`x-app`、`x-stainless-*` 头；
  - 自动剥离 Magpie 注入的 `x-openai-actor-authorization: magpie`（保留客户端原生值），并还原 `x-codex-turn-metadata` 中携带的 `xingchi-pro/` 模型前缀。
- **节点粘性保持**：按 `origin + key + session-id` 缓存星驰返回的 `X-Codex-Turn-State`，同会话后续轮次自动补回。
- **跨 Agent 模拟 Codex 客户端**：非 Codex 客户端（Claude Code / OpenCode 等）调用 `gpt-*` / `codex-*` 时，只保留原生 Codex 的请求头与 Responses 字段，清掉其他客户端（Anthropic / Claude Code / OpenCode 等）的头和字段；再补齐 Codex CLI 的 `User-Agent`、`originator`、`session-id` / `thread-id` / `x-client-request-id` / `x-codex-window-id` / `x-codex-turn-metadata` 请求头，以及请求体中的 `client_metadata`、`prompt_cache_key`，并沿用 `X-Codex-Turn-State` 粘性缓存。

### 2. 透传兼容的 100 轮防撞墙保护
星驰部分渠道存在单会话 100 轮模型回复上限。不同于外部中间件会破坏 `passthrough`，本插件将归档逻辑内聚在插件 `fetch` 内部：
- **1～99 轮零改写**：未触及上限时直接透传原始字节，不影响前缀缓存。
- **触及上限无损归档**：原生保留开头的 `developer` 指令与 `additional_tools`，仅对较早的已完成对话按 `repackQuantum`（默认 `15` 轮）边界对齐归档，近期消息与未完成工具调用原样保留。
- **动态学习并自动重试**：若某渠道实际限制低于 100 轮并在 HTTP 响应或 SSE 开头返回 `session_turn_limit_exceeded`，插件会自动记录真实上限、立即归档并无感重试一次。

### 3. 完整账号与面板生态
- **多账号与多分组路由**：自动识别账号下各可用分组、倍率标签（如 `1x`）与余额状态，按模型自动切换对应分组的 API Key。
- **用量与余额走势**：对接网关 `/v1/usage` 与面板专属余额，完整呈现在 Magpie 账号卡片中。
- **每日签到与周转盘**：支持 Magpie 定时每日签到，并在消费增长或签到后自动清理本周抽奖次数与盲盒。
- **浏览器登录抗干扰**：在页面加载慢、遇到代理/证书提示页或过渡页时持续安全等待，不再因临时 `SecurityError` 误中断登录。

---

## Agent 兼容性说明

| Agent | 选用模型 | 行为说明 |
| :--- | :--- | :--- |
| **Codex Desktop / Codex CLI** | `xingchi-pro/gpt-*` | **推荐** · 同协议 1:1 原样透传 + 粘性状态 + 100 轮保护 |
| **Claude Code** | `xingchi-pro/claude-*` | **推荐** · 同协议 1:1 原样透传（保留 `?beta=true` 与原生头） |
| **其他 Agent（OpenCode 等）** | `xingchi-pro/claude-*` | 跨协议自动补齐 Claude Code 身份声明 |
| **Claude Code / 其他 Agent** | `xingchi-pro/gpt-*` | 只保留原生 Codex 请求头与字段，并补齐 Codex CLI 身份（含 `client_metadata` 与会话标识）；协议转换由 Magpie 完成 |

---

## 配置选项

在 Magpie 的 **设置 → 插件 → 星驰 Pro** 中可按需调整（全部开箱即用，通常无需修改）：

| 选项 | 类型 | 默认值 | 说明 |
| :--- | :---: | :---: | :--- |
| `responsesRootPath` | `boolean` | `true` | Responses 发往 `/responses`（对齐直连）；设为 `false` 则发往 `/v1/responses` |
| `preserveTurnState` | `boolean` | `true` | 缓存并回传上游返回的 `X-Codex-Turn-State` 粘性状态头 |
| `historyPacking` | `boolean` | `true` | 触及轮次上限时无损归档早期历史（未超限时零改写字节） |
| `presetTurnLimits` | `boolean` | `true` | 预设 100 轮冷启动上限，同时自动学习上游返回的真实限制 |
| `repackQuantum` | `number` | `15` | 归档边界对齐粒度（轮数），最大化命中上游前缀缓存 |
| `transportRetry` | `boolean` | `true` | 仅在收到响应头前的连接复位时原样重发一次 |
| `autoProvisionKeys` | `boolean` | `false` | 面板无已绑定分组的 Key 时，是否允许插件自动新建/改绑 Key |

---

## 常见问题

<details>
<summary><b>为什么我的请求没有走 passthrough 透传？</b></summary>

根据 Magpie 的网关设计，以下任一情况都会使网关自动退出 `passthrough` 回退到普通转发模式：
1. 开启了 **隐私脱敏**；
2. 启用了会修改本供应商请求体的外部 **网关中间件**（例如 `xingchi-turn-guard`）或请求钩子；
3. 客户端与目标模型协议不一致（发生了跨协议转换）。

请确保未对 `xingchi-pro` 开启脱敏或外部 body 改写中间件。

</details>

<details>
<summary><b>浏览器登录卡住或无法加载登录页怎么办？</b></summary>

通常是独立浏览器窗口受本机全局代理或 HTTPS 抓包证书拦截导致：
- 可以在弹出的浏览器里确认 `https://xingchiapi.com/login` 正常加载后再登录；
- 或直接改用 **「Xingchi 网页令牌」** 登录（从已登录的主力浏览器复制 `auth_token` / `refresh_token`，功能与浏览器登录完全一致）。

</details>

<details>
<summary><b>登录凭证与缓存文件保存在哪里？</b></summary>

- **账号凭据**（API Key、网页会话令牌、分组路由元数据）由 Magpie 自身凭据存储管理；
- **运行缓存**（`xingchi-pro-groups.json`、`xingchi-pro-turn-limits.json`、`xingchi-pro-lottery-gate.json`）保存在 Magpie 配置目录，不会写入插件目录。

</details>

---

## 本地开发与测试

本插件使用纯 ESM（`.mjs`），零第三方运行时依赖，直接运行 Node 内置测试套件即可：

```sh
npm test
```

## 致谢与协议

- 感谢 [yetone/magpie](https://github.com/yetone/magpie) 提供的本地多协议网关与 `passthrough` 插件机制；
- 面板登录、签到与历史归档设计参考并致谢 [postdare/magpie-plugin-xingchi](https://github.com/postdare/magpie-plugin-xingchi)。
- 本项目基于 [MIT License](./LICENSE) 开源。
