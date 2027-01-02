# magpie-plugin-bili

![magpie-plugin](https://img.shields.io/badge/magpie-plugin-5b5bd6)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

给 magpie 用的本地社区插件：检测并一键修复各 agent 的模型网关配置，让经 magpie（默认 `127.0.0.1:3425`）的 agent 始终走 billion-context（默认 `127.0.0.1:8787` 的 `/bili/` 前缀）。插件在 magpie 窗口里提供一个页面：bili 健康、各 agent 是否已接入、网关链路与 bili 11 个只读接口探测、未支持/未接入明细、嵌入的 bili 状态页、一键修复与设置。

> English: see [README.en.md](README.en.md).

## 功能

### 各 agent 接入检测与一键修复

| agent | 检查 | 一键修复（先备份） |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` 的 `env.ANTHROPIC_BASE_URL` 是否带 `/bili/` | 裸网关 → `http://127.0.0.1:18787/bili/http://127.0.0.1:3425`（走 claude lane） |
| Codex | `~/.codex/config.toml` 里指向 magpie 的 `base_url` 是否带 `/bili/` | 逐行把裸 `http://127.0.0.1:3425` 包上 `/bili/` 前缀 |
| DSH desktop | `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `baseURL` | 只改 `baseURL` 行，不动 mcp url |
| WorkBuddy | `~/.workbuddy/models.json` 的 `url` 与 `settings.json` 的 `env.CODEBUDDY_BASE_URL` | 本地网关地址包上 `/bili/` 前缀（magpie 新增模型重写 `models.json` 后可一键加回） |
| Pi | 调 `bili plugin list` 看 pi 是否 installed | 不自动改，提示安装命令 |
| Orca | 继承 Claude Code / Codex 的配置（`kind: inherit`） | 随其底层 agent 接入 |
| Antigravity CLI (`agy`) | 仅检测是否存在（`kind: unsupported`） | 不支持，见「已知边界」 |

修复前把原文件备份为 `*.bak-bili-guard-<时间戳>`。

### 接口与链路状态

- 网关链路：magpie 网关直连 `/v1/models` 与经 bili 转发 `/bili/…/v1/models` 的探活（HTTP 状态、耗时）。
- bili 的 11 个只读端点：`/__bili/health`、`status`、`overview`、`stats`、`config`、`sessions`、`logs?lines=20`、`packs`、`pricing`、`upstream`、`update/state`，展示 HTTP 状态、耗时与字节数。
- 这些探测必须**串行**：bili 的 `overview` / `sessions` / `logs` / `pricing` 是同步重活，并发会互相阻塞导致超时。
- 服务端对 `/api/status` 与 `/api/repair` 的探测做**单飞合并**（并发请求共用同一轮结果），避免把 bili 压垮。

### 未支持 / 未接入明细

- Orca：继承 Claude Code / Codex 的配置，随其接入；独立运行态未单独验证。
- Antigravity CLI（`agy`）：不支持及原因（见「已知边界」）。
- Claude Desktop（未安装），以及未连 magpie 的 agent：OpenCode、MiMo Code、VS Code、Hermes Agent、Qwen Code、MiniMax Code、Droid、Qoder、CodeBuddy、OpenMausBot。

### 嵌入的 billion-context 状态页

用同源 `<iframe src="__bili/">` 嵌入 bili 自己的 `http://127.0.0.1:<biliPort>/__bili/` 页面。插件服务把 `/__bili/*`（以及 magpie web 代理前缀下的 `/_magpie/plugin/<token>/_magpie/service/__bili/*`）代理到 bili，支持会话、配置、日志、接入说明等全部标签页。

## 目录结构

```text
magpie-plugin-bili/
├── index.mjs              # 插件入口：仅导出 PageService；`node index.mjs [port]` 可本地调试
├── package.json           # 插件清单（magpie.page / magpie.options / 仓库信息 / 脚本）
├── src/
│   ├── config.mjs         # 默认设置、设置文件读写（含旧 bili-guard.json 回退）、路径与 URL 工具
│   ├── detect.mjs         # 各 agent 接入检测（只读）与未接入明细 OTHERS
│   ├── repair.mjs         # 一键修复（写前备份）
│   ├── probe.mjs          # bili 健康、网关链路、11 个接口串行探测、fullStatusShared 单飞
│   └── server.mjs         # HTTP 服务：页面静态文件、/api/*、/__bili/* 代理、CSP、PageService
├── page/                  # magpie 页面文件（magpie.page.file 指向 page/index.html）
│   ├── index.html         # 插件入口页：加载 _magpie/bridge.js 与 entry.js
│   ├── main.html          # 同内容备用入口（切换文件名可触发桌面窗口 iframe 重建）
│   ├── entry.js           # 找到本地服务地址后跳转（magpie.service 或 127.0.0.1:<port>）
│   ├── ui.html            # 插件主界面（嵌入 iframe、状态卡片、设置）
│   ├── ui.js              # 轮询 /api/status、渲染、一键修复、保存设置
│   ├── ui.css             # 浅色/深色样式
│   └── icon.svg           # 插件图标
├── tests/                 # node:test 单元测试（配置、检测/修复、HTTP 服务与代理）
├── README.md              # 中文说明（主）
├── README.en.md           # English README
├── CHANGELOG.md           # 版本变更记录
├── LICENSE                # MIT
└── .gitignore
```

## 安装 / 启用

在 magpie 中安装本地插件（路径指向本仓库目录）：

```sh
magpie plugin add /path/to/magpie-plugin-bili
# 或在仓库目录内
magpie plugin add .
```

magpie 会把它当本地社区插件（page + service，默认端口 3482），重启 host 后加载。在 magpie 的 Library（插件）里打开「bili 接入守卫」页面即可。

也可以直接从 GitHub 或 npm 安装：

```sh
magpie plugin add github:58fly/magpie-plugin-bili
# 或从 npm 安装
magpie plugin add npm:magpie-plugin-bili
```

当前版本：`0.1.0`（GitHub Release [v0.1.0](https://github.com/58fly/magpie-plugin-bili/releases/tag/v0.1.0)，npm [magpie-plugin-bili@0.1.0](https://www.npmjs.com/package/magpie-plugin-bili)）。

## 配置

设置文件：`~/.config/magpie/magpie-plugin-bili.json`（只保存用户可调项；服务端口由 magpie 分配，不落盘）。兼容旧文件名 `~/.config/magpie/bili-guard.json`：新文件不存在时回退读取，保存时写入新文件。

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `biliPort` | `8787` | bili 监听端口 |
| `magpiePort` | `3425` | magpie 网关端口 |
| `claudeLanePort` | `18787` | Claude Code 使用的 claude lane 端口 |
| `watch` | `false` | 每 30 秒检测一次 |
| `autoRepair` | `false` | `watch` 且检测到漂移时自动修复 |

`package.json` 的 `magpie.options` 里还有 `port`（默认 3482）、`biliUpstream`（默认 `http://127.0.0.1:3425`），由 magpie 传入。

## HTTP 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /`、`GET /index.html` | 插件主界面（`page/ui.html` + CSP） |
| `GET /ui.css`、`GET /ui.js`、`GET /icon.svg` | 页面静态资源 |
| `GET /api/status` | 完整状态：`bili`、`gateway`、`endpoints[11]`、`agents[7]`、`others[11]`、`summary`、`settings`、`time` |
| `POST /api/repair` | 一键修复，返回 `{changed, ...完整状态}` |
| `POST /api/options` | 更新并保存设置（`biliPort` / `magpiePort` / `claudeLanePort` / `watch` / `autoRepair`） |
| `GET /api/health` | `{"ok":true}` |
| `GET /__bili/*` | 同源代理到 `http://127.0.0.1:<biliPort>/__bili/*`（含 magpie web 代理前缀形式） |

`summary` 字段：`ok`（已接入）、`present`（已安装/有配置）、`drifted`（需修复）、`unsupported`（不支持）、`epOk` / `epTotal`（正常接口数 / 总数）。

## CSP 与运行机制

- 页面外层（`/`）的 CSP 显式带上 `http://127.0.0.1:<服务端口>`：magpie 桌面窗口里页面 iframe 是 opaque origin（`sandbox="allow-scripts"`），`'self'` 匹配不到任何源。
- `frame-ancestors` 写 `'self' wails: http://wails.localhost`，不能用 `*`：桌面窗口源是 `wails://localhost`，而 CSP 的 `*` 只匹配网络 scheme（http/https/ws/wss），否则 magpie 会拒绝嵌入并显示「此页面已停止工作」。
- 内层 `/__bili/` 被外层 sandbox iframe 再次嵌入，祖先链上含 opaque origin，`frame-ancestors 'self'` / `wails:` / `*` 都匹配不上，因此代理响应**不发送** `frame-ancestors`（服务仅监听 `127.0.0.1`，内层页为只读展示，其余 `script-src` / `style-src` / `connect-src` 白名单不变）。
- 服务启动时同时尝试监听 magpie 传入的 `options.port` 与默认 `3482`（各试一次，被占则跳过；都被占才持续重试），因此无论 host 把端口移到随机值还是 web 代理按 `package.json` 的 3482 连接都能通。
- 页面轮询 `/api/status` 间隔 30 秒，同一时刻只允许一个请求在途（手动「重新检测」与定时轮询共用一把锁），单次请求 90 秒超时；失败时保留上一次成功结果并显示原因，不会清空已加载的卡片。
- HTTP 服务的 `keepAliveTimeout` 设为 65 秒（Bun 默认 5 秒，会让桌面窗口里间隔轮询复用已关闭连接而报 `TypeError: Load failed`）。
- `package.json` 的 `magpie.page.file` 指向 `page/index.html`（`page/main.html` 为同内容备用入口）：magpie 桌面窗口的插件页 iframe 在页面打开后不会因文件改动自动重建，只有 `entry.url` 变化时才会重建；需要让已打开的窗口换到新文档时，可临时把入口文件名在两者间切换，再在 magpie 里切到「插件」页再切回本页触发刷新。
- 插件入口 `index.mjs` **只导出 `PageService`**：magpie 的插件 host 会把模块导出的每个函数都当作 OpenCode 插件函数调用，因此工具函数不从这里导出。

## 开发与测试

需要 Node.js >= 20（开发环境 v24）。测试用内置 `node:test`，不依赖真实 bili / magpie：

```sh
npm test        # node --test tests/*.test.mjs
npm run check   # 语法检查 index.mjs 与 src/*.mjs
node index.mjs 3492   # 本地调试：起在 3492，访问 http://127.0.0.1:3492/
```

## 已知边界

- 不处理 Antigravity CLI：magpie 启动时硬编码 `GOOGLE_GEMINI_BASE_URL=:3425`；agy 的 Go SDK 把 `http://127.0.0.1:8787/bili/http://...` 折成单斜杠 `http:/` 导致 404，bili 的 antigravity 启动器对该版本无效。
- Orca 继承 Claude Code / Codex 的配置，改完对应 agent 配置后需重启 Orca 的会话进程才生效。
- 配置改动后需重启对应 agent 才生效。
- 设置里修改端口后需重启本插件服务生效。

## 许可证

[MIT](LICENSE) © 58fly
