# magpie-cockpit-antigravity

[Magpie](https://github.com/magpie-community) 顶部页面插件（**AGY 额度 / AGY Quota**）：以「本地零依赖只读服务 + 托管带路页」模式，在 Magpie 窗口内展示本机 **Cockpit Tools** 的全部 Antigravity 账号 5h / Weekly 剩余额度、动态重置倒计时、模型配额明细与近 7 天趋势折线。

A zero-dependency, read-only Magpie page plugin (**AGY Quota**) that displays multi-account Antigravity 5h / Weekly remaining quotas, reset countdowns, per-model breakdowns, and 7-day SVG trends directly from your local **Cockpit Tools** cache.

---

## 特性 / Features

- **零依赖双运行时**：仅使用标准库，同时兼容 Magpie 内置 `bun:sqlite` 与 Node 22+ `node:sqlite`，SQLite 不可用或被锁时自动降级。
- **多账号卡片墙**：展示 `Gemini · 5h`、`Gemini · Weekly`、`Claude · 5h`、`Claude · Weekly` 四格进度条（≥50% 绿 / 20–49% 橙 / <20% 红）与动态倒计时；不含 `3p-*` 额度桶的账号显示 `—`，不误报 100%。
- **活跃号识别与过期提醒**：自动读取 `agy-switches.jsonl` 给当前活跃账号打「当前」徽标；缓存超过 30 分钟自动显示「缓存较旧」提示。
- **展开抽屉**：点击单张卡片查看各模型配额明细（Gemini 4 / Claude 5.5 等）及纯内联 SVG 近 7 天余量折线图（无第三方图表库）。
- **浅/深色与隐私打码**：自动跟随 Magpie 宿主深浅色与中/英文，支持 30 秒自动轮询与一键邮箱打码。

---

## 安全边界 / Security Boundary

- **严格只读本机明文缓存**：仅读取下表所列路径，绝不触碰 `.cockpit_tools/accounts/antigravity_*.json`（AES-256-GCM 加密凭据）与 `secure-account-storage.key`。
- **零外网请求**：不向 Google 或任何第三方域名发请求。
- **仅回环监听 + 口令隔离**：服务仅绑定 `127.0.0.1`；每次启动生成随机 `PAGE_KEY` 注入页面 `window.__KEY__`，`/api/quotas` 与 `/api/history` 强制校验 `X-Key` 请求头。

---

## 数据源与容错 / Data Sources

| 本地路径 | 读取方式 | 用途 | 降级策略 |
| :--- | :--- | :--- | :--- |
| `~/.cockpit_tools/cache/quota_api_v1_desktop/authorized/*.json` | **必选**，纯 JSON 只读 | 提取 `email`、`updatedAt`、`quota_summary.groups`（4 窗口）与 `models` 明细 | 单文件损坏时在对应卡片标红提示，不影响其他账号；无 `3p-*` 桶显示 `—` |
| `~/.cockpit_tools/antigravity_accounts.sqlite` | 可选，只读 SQLite | 读取 `summaries` 表的账号顺序（`position`）、`account_id` 与昵称 | 缺失或被锁时按邮箱字母排序 |
| `~/.cockpit_tools/platform-quota-history-v1.sqlite` | 可选，只读 SQLite | 读取 `quota_observations` 表的**最新实时观测快照**（与 JSON 缓存按时间戳择新合并，解决 Cockpit 仅刷新配额摘要时不更新 `authorized/*.json` 的滞后问题）及近 7 天 `remaining` 时序 | 不可用时回退 JSON 缓存并静默隐藏趋势折线 |
| `~/.config/magpie/agy-switches.jsonl` | 可选，读末行 JSON | 读取末行 `to` 字段标记当前活跃 `agy` 账号 | 文件缺失时不显示「当前」徽标 |

---

## 安装 / Installation

### 方式一：通过 Magpie 从 GitHub 安装（推荐）

```bash
magpie plugin add github:PuddingTower/magpie-cockpit-antigravity
```

### 方式二：本地目录安装

```bash
git clone https://github.com/PuddingTower/magpie-cockpit-antigravity.git
magpie plugin add ./magpie-cockpit-antigravity
```

安装后在 Magpie 顶部导航栏点击 **AGY 额度**（或 **AGY Quota**）即可查看；如未立即出现，重启一次 Magpie。

---

## 插件配置项 / Plugin Options

可在 Magpie 插件设置中配置，或通过 `magpie plugin options` 调整：

| 选项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `port` | `3456` | 本地看板 HTTP 服务端口（避开 `page-usage-board` 的 `3455`） |
| `cockpitDir` | `""`（自动定位 `~/.cockpit_tools`） | 自定义 Cockpit Tools 数据目录路径 |
| `pollSeconds` | `30` | 前端自动轮询刷新间隔（秒，范围 `5–3600`） |

---

## 独立调试 / Standalone Usage

```bash
# 直接启动本地服务（默认监听 http://127.0.0.1:3456/）
node server.mjs

# 可选环境变量：PORT / COCKPIT_DIR / POLL_SECONDS / PAGE_KEY
PORT=3456 PAGE_KEY=dev-key node server.mjs
```

接口一览：

- `GET /`：返回注入 `window.__KEY__` 与首屏数据的单文件看板 HTML。
- `GET /api/health`：返回端口、缓存目录状态、已加载账号数与 SQLite 驱动状态（免鉴权）。
- `GET /api/quotas`：需带 `X-Key` 请求头，返回全部账号四窗口余量、重置时间与模型明细。
- `GET /api/history?accountId=<id>&days=7`：需带 `X-Key` 请求头，返回降采样后的近 N 天折线点集。

---

## License

[MIT](./LICENSE)
