<div align="center">

<p>
  <img src="icon.png" width="72" height="72" alt="Meoo" />
</p>

# opencode-meoo-auth

<p>
  <a href="README.md"><b>简体中文</b></a> · <a href="README.en.md">English</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Status-On--Demand%20%7C%20%E6%8C%89%E9%9C%80%E7%BB%B4%E6%8A%A4-d29922?style=flat-square" alt="Status: On-Demand" />
  <img src="https://img.shields.io/badge/Version-v1.6.0-1f6feb?style=flat-square" alt="Version v1.6.0" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 20" />
  <img src="https://img.shields.io/badge/License-MIT-6e7681?style=flat-square" alt="License MIT" />
</p>

<p><b>OpenCode &amp; Magpie 的 Meoo 秒悟（<code>meoo.com</code>）供应商插件</b><br/>
支持浏览器 PKCE 授权、复用本机登录态、项目服务 AK、实时模型目录、积分余额卡与网页 Cookie 每日自动签到。</p>

</div>

> [!NOTE]
> **维护状态：按需维护（On-Demand）** — 本项目功能已趋稳定，按需修复缺陷或合并社区 PR，不保证高频迭代。核心主力项目请见 [Fish-under-sea 主页](https://github.com/Fish-under-sea)。

---

## ✨ 简介与插件呈现

npm 包名 `@fish-under-sea/opencode-meoo-auth`。在 Magpie 的插件界面里，名字分为两层：**外层短名 `Meoo`**（「已安装」列表、插件卡片标题、供应商卡片），**点进插件详情**显示 `npm · @fish-under-sea/opencode-meoo-auth`（npm 发布者 + 完整包名）。短名由 `package.json` 的 `magpie.name` 提供（最多 80 字节、单行），`summary` 按语言提供一句简介（最多 300 字节）。

本包由 [FISH-DOCK-Plugins PR #35](https://github.com/Fish-under-sea/FISH-DOCK-Plugins/pull/35) 的 Magpie 供应商插件落成独立包，代码源头是 [dsh-meoo-connect](https://github.com/2239058652/dsh-meoo-connect)。不自建 LLM 中间代理，仅准备「凭证 + 模型目录」，真正的转发交给宿主 `@ai-sdk/openai-compatible` SDK 直连 Meoo 网关：

```text
opencode-meoo-auth
  ├─ OAuth(PKCE) 登录 meoo            → access/refresh token 存宿主账号记录
  ├─ 网页 Cookie 绑定（可选）          → webCookie 独立存储，用于每日登录签到
  ├─ /open/v1/cli-compat/...          → 身份、项目列表、项目服务 AK（自动开通云服务）
  ├─ GET {gateway}/models             → 当前可用模型目录（10 分钟缓存）
  └─ loader                            → baseURL + apiKey(项目服务 AK) 交给宿主 SDK
                                          ↓
                        Magpie 模型选择器 / OpenCode provider 列表
```

---

## 🚀 快速安装

### Magpie

在 Magpie 数据目录的 `plugins.json` 中添加 npm spec（或指向解压后的本地目录）：

```json
{
  "plugins": [
    { "spec": "@fish-under-sea/opencode-meoo-auth@latest" }
  ]
}
```

保存并重启 Magpie：模型来源 / 插件列表中会出现 **Meoo**，选择任一登录方式连接即可。

### OpenCode

在 `opencode.json` 中配置插件并登录：

```json
{
  "plugin": ["@fish-under-sea/opencode-meoo-auth@latest"]
}
```

```bash
opencode auth login   # 选择 Meoo
```

---

## 🔑 登录方式

| 方式 | 适用场景 | 人工操作 |
| :--- | :--- | :--- |
| **浏览器授权（PKCE）** | 大多数用户（推荐） | 浏览器点击一次「授权」；身份、项目与云服务 AK 全自动获取 |
| **复用本机登录态** | 已使用 `dsh-meoo-connect` 或 `meoo-proxy` | 无——严格只读 `$DSH_HOME/meoo/state.json` 或 `~/.meoo-proxy/config.json` |
| **绑定网页 Cookie（每日登录）** | 需要开启每日自动签到 | 浏览器 `F12` → Network 复制 `meoo.com` 请求头中的整行 `Cookie:` 粘贴；仅补充 `webCookie`，保留原凭据 |
| **手填项目服务 AK** | 多项目精确指定或免 OAuth | 在 `meoo.com` 打开项目 → 云服务，复制 `meoo_project_service_v1.` 开头的 AK 粘贴 |

### 自动链路与安全边界
- **单飞续期与轮换声明**：access token 过期前 5 分钟自动续期；Meoo refresh token 为一次性轮换，已声明 `rotating: true`，服务端作废时标 `signIn: "expired"` 提醒重新登录。
- **1 MiB 请求体保护**：网关单请求体硬上限为 1 MiB，插件在发出前自动按字节瘦身（优先裁历史图片、截断最长工具输出、删最旧消息，始终保留最后一条与工具定义），若仍遇 413 再压一轮重试。
- **自动建项 / 开通云服务**：无项目时自动创建默认项目「AI 服务」；多项目无默认时列出可选项不替用户做主；拒绝 `meoo_ak_` 用户 Key。

---

## 📊 模型目录、思考强度与积分余额

### 模型与上下文规格

网关 `/models` 仅返回裸 ID，规格由内置表补齐（2026-11 核对）：

| 模型 | 模型 ID | 上下文 | 最大输出 | 图片 |
| :--- | :--- | :--- | :--- | :---: |
| Qwen4-Max | `qwen4-max` | 1M | 131072 | ✓ |
| Qwen3.8-Flash | `qwen3.8-flash` | 1M | 131072 | ✓ |
| Qwen3.8-Max | `qwen3.8-max` | 1M | 131072 | ✓ |
| Qwen3.7-Max | `qwen3.7-max` | 1M | 131072 | |
| Qwen3.7-Plus | `qwen3.7-plus` | 1M | 131072 | ✓ |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash-1017` | 1M | 384K | ✓ |
| DeepSeek V4 Pro | `deepseek-v4-pro-0813` | 1M | 384K | |
| DeepSeek V4 Flash | `deepseek-v4-flash-0731` | 1M | 384K | |
| GLM-5.2-Fast | `glm-5.2-fast-preview` | 1M | 128K | |
| GLM-5.2 | `glm-5.2` | 1M | 128K | |
| Qwen VL（视觉理解） | `qwen3-vl-plus` | 262144 | 32768 | ✓ |

- `qwen3-vl-plus` 不在 `/models` 返回中，拉目录时会以 1-token 探针验证可用性，可用即自动补入。
- Kimi K3 / GLM-5.3 / MiniMax 属于 Meoo Agent 产品接口，如需使用可并行安装 [`magpie-plugin-meoo-agent`](https://github.com/RexVane/magpie-plugin-meoo-agent)。插件也会探测候选模型，网关放开后自动出现；也可通过 `MEOO_EXTRA_MODELS=id1,id2` 追加自定义探测模型。
- 默认提供三档思考强度：`low` / `medium` / `high`（对应快速 / 适中 / 极致）。

### 积分余额与每日登录签到

- **余额卡**：浏览器授权登录后读取 `/open/v1/cli-compat/account/points`，按赠送来源拆条展示进度条、最早到期作废时间（`runsOutAt` / `runsOut`）与套餐版本（`plan`）。
- **每日登录（两层）**：
  - **只读展示**：读取 `/account/entitlement` 展示每日登录赠送额度（Free 500 / Lite 1000 / Pro 1500 / Max 2000 积分/日）与今日是否已到账。
  - **自动签到（`auth.checkin`）**：绑定 `meoo.com` 网页会话 Cookie（需含 `oneday_sid` 与 `login_oneday_ticket`）后，使用 `GET /api/mc/entitlement/init`（仅带 `Cookie` + `Referer` + 浏览器 UA，绝不回退 Bearer）完成按日幂等领取，并按服务端实际返回的 `dailyLoginGrantAmount` 报告到账积分。Cookie 与 OAuth 凭证完全独立，续期保留 `webCookie` 与 `userId`，纯 AK 账号将 Cookie 持久化在 `metadata.webCookie` 中。

#### 绑定网页 Cookie 步骤
1. 在浏览器打开 `meoo.com` 并登录。
2. 按 `F12` → 切到 **Network** 标签并刷新页面。
3. 点击任意发往 `meoo.com` 的请求 → 在 **Request Headers** 复制整行 `Cookie:`。
4. 回到 Magpie，选择 **「绑定网页 Cookie（每日登录）」** 粘贴即可。

---

## ⚙️ 环境变量（可选）与开发测试

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `MEOO_MAIN_SITE_URL` | `https://meoo.com` | OAuth 与控制面站点地址 |
| `MEOO_GATEWAY_BASE_URL` | `https://api.meoo.host/meoo-ai/compatible-mode/v1` | OpenAI 兼容网关地址 |
| `MEOO_PROXY_HOME` | `~/.meoo-proxy` | `meoo-proxy` 本地登录态目录 |

```bash
node --check index.mjs && node --check opencode.mjs && node --check opencode2.mjs
node tools/sync-icon.mjs --check
npm test
```

---

## 🤝 致谢与许可证

- **维护**：[Fish-under-sea](https://github.com/Fish-under-sea)
- **核心贡献与上游**：
  - [Chensy（elysia395）](https://github.com/elysia395) — Magpie 供应商插件本体实现（[FISH-DOCK-Plugins PR #35](https://github.com/Fish-under-sea/FISH-DOCK-Plugins/pull/35)）
  - [ArmedHelicopter](https://github.com/ArmedHelicopter) — 网页 Cookie 绑定与 `auth.checkin` 每日登录签到实现（[PR #7](https://github.com/Fish-under-sea/opencode-meoo-auth/pull/7)）
  - [makise2060/magpie-meoo-auth](https://github.com/makise2060/magpie-meoo-auth) — Cookie 校验与签到语义参考
  - [2239058652/dsh-meoo-connect](https://github.com/2239058652/dsh-meoo-connect) / [sangonomiya249/dsh-meoo](https://github.com/sangonomiya249/dsh-meoo) — OAuth PKCE 与控制面原始实现
  - [magpie-community/plugins](https://github.com/magpie-community/plugins) & [yetone/magpie](https://github.com/yetone/magpie) — `opencode2.mjs` 适配层与宿主插件契约

完整第三方版权声明见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。本项目采用 [MIT License](LICENSE) 开源，为第三方集成，与 Meoo 官方无隶属关系。
