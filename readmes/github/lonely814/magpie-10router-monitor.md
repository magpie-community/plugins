# 10Router 值守台（Magpie 页面插件）

在 Magpie 里只读监控一台 [10Router](https://github.com/techysy/10router)（9Router 分支）实例。

## 它能看什么

| 区域 | 数据来源（10Router 接口） |
|---|---|
| 调用拓扑 | `GET /api/providers` + `GET /api/provider-nodes` + `GET /api/settings`（节点列表，按 10Router 自己的隐藏/社区/provider 可见性规则筛选）；`GET /api/usage/stream`（SSE，实时在途请求数、最近调用渠道、异常渠道）；图标经本机服务代理 `GET /providers/<file>`；点击节点看该渠道今日明细 |
| 渠道熔断 | `GET /api/settings` → `channelBlocks`（过滤掉已过期条目） |
| 账号健康 | `GET /api/providers` → 按 provider 分组，`modelLock_*` / `modelLock___all` / `testStatus` 分类为 正常 / 冷却 / 不可用 / 需重登 |
| 今日 KPI | `GET /api/usage/stats?period=today` |
| 用量（今天 / 近 7 天 / 近 30 天） | `GET /api/usage/stats?period=…`、`GET /api/usage/chart?period=…`、`GET /api/usage/dashboard` |
| 渠道配额 | `GET /api/usage/quotas`（按需触发，30 秒内复用上一次结果） |
| 实例信息 | `GET /api/health`、`GET /api/version`、`GET /api/auth/status` |

## 布局密度

顶栏的排版按钮一键在 **舒适** 与 **紧凑** 两套布局之间切换，也可以用「面板显示」弹窗里的「布局密度」分段控件切换：

- **舒适**（默认）：原有单列流程。
- **紧凑**：按控制台重新排布，而不只是压缩间距——左侧固定概览栏（2×2 KPI、模型家族列表、实例信息），右侧主栏依次为左右分栏的调用拓扑（左：环形拓扑图，高度与左侧概览栏对齐，节点保持自然宽度不变形；右：最近的请求，含模型、输入/输出 Token 与相对时间，行数随高度自动适配）、账号健康卡片网格（始终展开）、左右分栏的用量（左：统计+趋势图+实例累计，右：模型/供应商/最近请求表格）和自动多列的配额网格。字号保持基准 12px 以上。

实现上用 `.compact-shell` / `.compact-rail` / `.compact-main` / `.usage-cols` 包裹层：紧凑模式启用网格，舒适模式用 `display:contents` 把包裹层摊平回原来的单列顺序（并用 `order` 固定顺序），所以两套布局共用同一份 DOM。

选择保存在本机服务的 `config.json` 的 `layout` 字段（`"comfortable"` / `"compact"`），刷新与重启后保持；同时镜像到 `localStorage`（键 `10r.layout`）避免首屏闪烁。也可以用 URL `?layout=compact` 临时强制（不落盘）。

## 只读边界

- 本地服务只向上游发 `GET`，外加唯一一个 `POST /api/auth/login`：用面板密码换 `auth_token` 会话 Cookie。
- 不调用任何写接口（`/api/providers` 的 POST/PUT、`/api/keys`、`/api/combos`、`/api/settings` 的 PATCH 等一律不发）。
- 调用拓扑只展示 10Router 自己 Usage 页拓扑会展示的那批渠道：启用中的 LLM 连接（按 provider 去重）+ 可见的无鉴权免费渠道；`topologyVisibility` / `showCommunityProviders` / `hidden` 规则与 10Router 源码 `UsageStats.js` 一致。`lib/providers.json` 是从 10Router 的 `open-sse/providers/registry` 生成的静态元数据快照（显示名、品牌色、是否免费/无鉴权/隐藏、图标别名）。
- `/api/stream` 是 10Router `/api/usage/stream` 的透明翻译：只把每帧裁剪成 `{ live: { active, lastProvider, errorProvider } }` 再转发，不透传用量正文；`EventSource` 不能带自定义头，所以这一个端点和 `/api/icon/` 额外接受 `?k=<per-start key>`。
- 账号字段按白名单重建后再返回给页面：`name`、`provider`、`isActive`、`testStatus`、`lastError`、`modelLock_*` 等，**不含** `apiKey`、`accessToken`、`refreshToken`、`providerSpecificData`。
- 页面本身跑在 Magpie 的 `sandbox="allow-scripts"` 帧里，没有 `fetch`；它只访问本插件在 `127.0.0.1:37431` 起的本机服务，服务要求每次启动随机生成的 `x-10r-monitor-key` 请求头，且校验 `Host` 与 `Origin`。

## 安装

```sh
magpie plugin add ./magpie-10router-monitor
```

安装后在侧边栏 Plugins 组里打开「10Router 值守台」。

首次打开如果没配地址，点右上角设置按钮填：

- **10Router 地址**：根地址，例如 `http://<10Router 主机>:20148`（不带 `/dashboard`）
- **面板密码**：10Router 的登录面板密码（**只读监控也必须填**：`/api/settings`、`/api/providers`、`/api/usage/*` 都在 `dashboardGuard` 后面，虚拟 `sk-` key 对这些接口无效）

保存后地址与密码存放在 Magpie 配置目录的 `10router-monitor/config.json`（权限 `0600`），不会进入 `plugins.json` 的明文选项。

也可以在 `plugins.json` 的插件 options 里给默认值：

```json
{ "port": 37431, "endpoint": "http://<10Router 主机>:20148", "password": "" }
```

页面里保存的配置优先于插件 options。

## 鉴权说明（来自 10Router 源码）

- 受保护接口接受 `auth_token` 会话 Cookie 或本机 CLI token；远程实例拿不到本机 CLI token，所以本插件用面板密码 `POST /api/auth/login` 换 Cookie。
- 登录失败有渐进锁定（5 次失败后 30 秒起）。插件在收到 401/429 后 60 秒内不再尝试登录，并在页面上提示「面板密码校验失败」。
- 会话 Cookie 24 小时滑动续期；过期后插件会在下一次 401 时自动重新登录一次。

## 选项

| 选项 | 默认 | 说明 |
|---|---|---|
| `port` | `37431` | 本机服务端口（页面通过它连服务） |
| `endpoint` | `http://<10Router 主机>:20148` | 10Router 根地址（页面里保存配置后以页面配置为准） |
| `password` | `""` | 面板密码（同上） |

## 开发与测试

```sh
node --test test/            # 用内置 mock 10Router 跑 8 个用例
```

测试覆盖：未登录报告的降级、登录后快照/用量/配额归一化、错误密码只尝试一次、页面保存配置、per-start key 与 Origin/Host 校验、活跃模型家族归并、面板显示设置持久化、布局密度校验与持久化。

## 文件

```
index.mjs              Magpie Bun 宿主入口（default { id, server }）
lib/upstream.mjs       10Router 客户端（登录、Cookie、401 重登、错误分类）
lib/model.mjs          纯归一化函数（熔断、账号健康、用量、配额）
lib/server.mjs         127.0.0.1 HTTP 服务：静态 UI + /api/*
page/index.html        沙盒启动页（模板，服务启动时注入 key）
page/boot.js           读 Magpie 主题/端口后跳转到 127.0.0.1:<port>
ui/index.html|app.js|style.css   实际界面（同源访问本机服务）
test/                  node:test 用例 + mock 上游
```
