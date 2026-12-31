# Magpie 聊天面板

在 Magpie 管理后台（Plugins 组）增加「聊天」页面，界面沿用 Magpie 主题并参考 Codex 交互：供应商/模型选择、流式对话、会话保存、Magpie 真实读写工具，以及小爱 AIVS 原声播放。本项目为独立 Magpie 插件。

## 功能

- 顶部选择 **供应商** 与 **模型**（实时读取 Magpie `/v1/models`，推理模型显示「思考」强度）；支持 SSE 流式、思考过程、Markdown/代码渲染与停止生成。
- **会话（聊天窗口）**：发送后自动保存到服务器磁盘；左侧列表可切换、重命名、删除；支持一键新建会话，保留多个窗口。
- **Magpie 工具**：开启后模型先读取 Magpie 真实数据再回答，并可在对话里编辑 Magpie 内容；工具调用以可展开的紧凑卡片展示。`toolCall:false` 的模型会禁用该开关。
- **小爱 AIVS 原声**：选择 `aivs-xiaoai/*` 模型时直连本机 AIVS 登录服务的 `/api/chat`，只发送最后一条用户消息（≤200 字），不注入系统提示、历史工具结果或工具定义；同一次请求返回文本与 MP3 原声。消息下方提供播放/暂停、拖动进度与时间，顶部「自动播放」开关控制是否自动播放。
- 界面跟随 Magpie 深浅色主题与字体令牌。

## 安装（Docker 部署的 Magpie）

插件目录放在容器可见的 `/config` 卷，例如 `/config/magpie/local-plugins/magpie-chat-panel`：

```bash
docker exec magpie magpie plugin add --yes /config/magpie/local-plugins/magpie-chat-panel
docker exec magpie magpie plugin list
```

也可以直接从 GitHub 仓库安装：

```bash
docker exec magpie magpie plugin add github:ydalzcynebr520/magpie-chat-panel
docker exec magpie magpie plugin list
```

本仓库已按 Magpie 官方插件上架说明准备：仓库根目录包含 `package.json` 与 `LICENSE`，并带有 `magpie-plugin` GitHub topic；几分钟内可在 Magpie 的「插件 → 发现 → 非官方插件 · GitHub」中看到，也可通过 `https://usemagpie.ai/p/github/ydalzcynebr520/magpie-chat-panel` 打开详情。

安装后刷新后台，侧边栏 Plugins 组出现「聊天」标签页。插件在未配置小爱 AIVS 服务的普通 Magpie 环境中仍可正常使用聊天、会话和 Magpie 工具；仅选择 `aivs-xiaoai/*` 模型时才需要本机 AIVS 登录服务。

## 目录结构

| 文件 | 说明 |
| --- | --- |
| `package.json` | 插件清单：`magpie.page`（标题/图标/服务端口 3487）、`main: ./index.mjs` |
| `index.mjs` | 宿主入口：`server(input, options)` 启动本地服务（端口 `options.port`，缺省 3487） |
| `lib/server.mjs` | HTTP 服务：托管 `ui/` 静态页面与 `/api/*`（模型/供应商、设置、会话 CRUD、SSE 对话转发、音频） |
| `lib/gateway.mjs` | Magpie 网关客户端：`/v1/models`、流式 `/v1/chat/completions`（`MAGPIE_ADDR`，缺省 `http://127.0.0.1:3425`） |
| `lib/magpie.mjs` | Magpie 管理 API 客户端（`127.0.0.1:3430`，`MAGPIE_WEB_KEY` cookie 鉴权）、6 个模型工具、状态快照与写入安全限制 |
| `lib/aivs.mjs` | 小爱 AIVS 本机客户端：定位本机 AIVS 登录服务端口（可用 `MAGPIE_CHAT_PANEL_AIVS_URL` 覆盖），校验 200 字上限与 MP3 响应 |
| `page/index.html`、`page/boot.js` | Magpie 页面框架入口：通过 `magpie.service` 转发到聊天界面并传递主题/令牌 |
| `ui/` | 原生 HTML/CSS/JS 聊天界面，无外部依赖、无本地存储 |
| `assets/icon.svg` | 侧边栏图标 |

## 数据目录

`<configDir>/chat-panel/`（Docker 内 `XDG_CONFIG_HOME=/config`，即 `/config/magpie/chat-panel/`）：

- `conversations/<id>.json`：每个会话一个文件（标题、供应商、模型、消息列表）
- `settings.json`：上次供应商/模型、各供应商上次模型、系统提示词 `system`、`magpieTools`、`voiceAutoplay`（默认 `false`）
- `audio/<32位hex>.mp3`：AIVS 回复的原声（权限 `0600`），消息只保存 `{file, mime}` 引用，删除会话时一并清理
- 历史工具调用保存在会话文件的 `messages[].tools`

## Magpie 工具

顶部开关默认开启（设置中可用 `magpieTools: false` 关闭）。开启时系统提示附带 Magpie 状态快照，每次请求发送 6 个 OpenAI 兼容工具，流式执行最多 8 轮、每轮最多 12 个调用，SSE 增加 `tool_start` / `tool_result` / `notice` 事件；模型不支持工具调用（上游 400 且提到 tool/function）时自动退回普通聊天并提示。

| 工具 | 能力 |
| --- | --- |
| `magpie_overview` | 总体状态：网关、供应商与模型、路由组、网关密钥、今日用量、插件 |
| `magpie_read` | GET 任意 `/api/*`：`/api/settings`、`/api/usage`、`/api/usage/requests`、`/api/sessions`、`/api/artifacts`、`/api/plugins`、`/api/providers`、`/api/groups`、`/api/caller-keys` 等 |
| `magpie_write` | POST 任意 `/api/*`：插件开关/安装/升级、整体设置（`/api/settings`，自动合并当前偏好并将 `searchProvider` 展示名解析为 `searcher` 模型 id）、设置单项、原始供应商/路由组/密钥接口 |
| `magpie_provider` | 供应商 list / get / save（已有供应商仅改 patch 给出的字段，保留原 key 与配置）/ on / off / delete |
| `magpie_route_group` | 路由组 list / get / save / delete / found / ofone / arrange |
| `magpie_gateway_key` | 网关密钥 list / add（仅返回一次 secret）/ rename / remove / on / off / models |

写入安全限制：`magpie_write` 拒绝导致 Magpie 失联或影响宿主机的接口（quit、restart、update、uninstall、datafolder、open、window、cli、passkeys、remote、join，以及 settings 下的 https/port/lan/allowips/join/mtls/cors），并禁止通过聊天停用或卸载聊天插件自身；`magpie_read` 只允许 GET；工具结果裁剪到 16KB 再交给模型。

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 最小健康检查 `{ok, version}`（无需令牌） |
| GET | `/api/audio/:file.mp3` | 读取 AIVS 原声；需 `X-Chat-Token` 或 `?token=`，支持 Range/HEAD，私有缓存 |
| GET | `/api/bootstrap` | `{version, settings, providers, models, gatewayError, conversations, voice:{autoplay, aivs}}` |
| GET | `/api/models` | 刷新模型/供应商列表 |
| GET / POST | `/api/settings` | 读取 / 合并保存设置 |
| GET / POST | `/api/conversations` | 列表 / 保存（upsert，无 `id` 新建；标题缺失时取首条用户消息前 40 字） |
| GET / PATCH / DELETE | `/api/conversations/:id` | 读取 / 重命名 / 删除会话 |
| POST | `/api/chat` | SSE 对话：`{id?, model, messages, tools?, system?, reasoningEffort?}`；事件 `start / reasoning / delta / tool_start / tool_result / notice / usage / voice / error / done`；AIVS 模型直连本机 `/api/chat`，成功附带 `voice:{file,mime,bytes}` |
| POST | `/api/chat/stop` | `{id}` 中止生成 |

安全：服务只监听 `127.0.0.1`，由 Magpie 通过 `/_magpie/plugin/<token>/_magpie/service/` 反向代理给已登录后台页面。除 `/api/health` 外所有 API 校验页面注入的 `X-Chat-Token`（随机 24 字节，`timingSafeEqual` 比较；音频 GET 也接受 `?token=`）；CORS 只回显允许的 `Origin`（沙箱 iframe 的 `null` 或本机来源），不发送通配 `*`。前端与后端必须一起部署。

## 测试

```powershell
node --test .\tests\server.test.mjs
```

## 许可证

MIT，见 [LICENSE](LICENSE)。
