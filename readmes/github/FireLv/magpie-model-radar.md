# 模型雷达 · Model Radar

一个 Magpie 页面插件：选择要看的供应商，定时获取它们最新的模型列表，并逐个模型检查可用性。

![模型雷达页面](docs/preview.png)

## 功能

- 从 Magpie 的供应商列表中选择一个或多个供应商（默认只显示已启用的供应商，勾选「显示全部」可看已停用的；支持全选/清空，选择保存在插件自己目录，不修改 `providers.json`）。
- 默认每 30 分钟自动运行一次，也可在页面点「立即运行一次」。间隔 1–1440 分钟可调。
- 每次扫描前可执行 `magpie provider refresh <id>`，让 Magpie 向供应商重新抓取模型列表（同 app 的「Fetch models」）。
- 把本次模型列表与上次快照比较，标出新增和已消失的模型（首次运行只建立基线，不会把所有模型报成新增）。
- 可用性探测：经本机 Magpie 网关向每个模型发一条 `max_tokens: 8` 的 chat 请求，显示「可用 / 限流 / 被拒 / 不可用 / 未知」、延迟、检查时间和错误说明。对 `codexAsSent: true` 的供应商（如星驰API）改走 Codex 形状的 Responses 流式探测（`/v1/responses` + `stream:true` + `client-shapes.json` 的 codex 请求头）。
- 每行「操作」列有「立即探测」：只探测该模型，结果弹框展示；「说明」列默认显示前 10 个字，鼠标悬浮看完整说明。
- 结果筛选与排序：可用性默认只看「成功」，可按 OpenAI（GPT 系列）/ Anthropic（Claude 系列）/ Gemini（Gemini Neon、Carbon 等）/ 国模（DeepSeek、MiniMax、Kimi、Qwen、GLM、豆包等）/ 其他 分类；可按名称（默认自然倒序，GPT-6.3 在 GPT-6.2 前）或按供应商（默认首字母正序）排序。分类按钮后面的数字随可用性筛选动态统计（默认只统计成功）。
- 时间统一显示为 `yyyy-MM-dd HH:mm:ss`；模型一栏为「显示名 / 模型 id · / 上下文 ctx / 输出 out」三行格式。
- 页面右上角「刷新到最新版」：等价于在插件列表里先停用、再启用（调 magpie plugin off/on），自动重载插件宿主并刷新页面，不用手动去插件页。右上角另有当前版本显示。
- 页面纯本地：服务只监听 `127.0.0.1`，所有 API 要页面随机密钥；不读取也不保存任何账号密钥或 token。

## 安装

### 远端安装

```powershell
magpie plugin add github:FireLv/magpie-model-radar
```

也可以在 Magpie 的插件列表里搜索「模型雷达」安装。装好后插件自动启用，侧栏的 Plugins 组出现「模型雷达」页；若被关掉：`magpie plugin on magpie-model-radar`。

### 本地开发安装

在仓库根目录执行（把 `<仓库目录的绝对路径>` 换成这个仓库在本机的位置）：

```powershell
magpie plugin add <仓库目录的绝对路径>
magpie plugin on magpie-model-radar
```

也可以把文件夹拖进 Magpie 的「插件 → 添加插件」。

## 使用

1. 打开「模型雷达」页，勾选要看的供应商。
2. 设好定时间隔（默认 30 分钟）和探测选项，点「保存设置」。
3. 点「立即运行一次」。结果按筛选与排序列出：每个模型的可用性、延迟、最后检查时间；新增模型有「新」标记。
4. 「运行记录」保留最近 20 次扫描的摘要。

### 列表筛选与排序

- 可用性：默认「成功」（`available`）；另有 全部 / 失败 / 未探测。
- 分类：全部 / OpenAI（只留 GPT 系列）/ Anthropic（只留 Claude 系列）/ Gemini（Gemini Neon、Carbon 等）/ 国模（DeepSeek、MiniMax、Kimi、Qwen、GLM、豆包、MiMo、Step 等）/ 其他；分类后的数字按上面的可用性筛选动态统计。
- 排序：按名称默认倒序（自然数字序，GPT-6.3 在 GPT-6.2 前）；按供应商默认首字母正序；箭头可反转方向。

### 设置项

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 供应商 | 空 | 勾选的供应商参与定时扫描，最多 64 个 |
| 定时间隔（分钟） | 30 | 1–1440；保存后从当前时间重新计时 |
| 启用定时 | 是 | 关掉只保留手动「立即运行一次」 |
| 启用可用性探测 | 是 | 每个模型发一条最小 chat 请求，可能计入该供应商的用量 |
| 探测范围 | 仅 Magpie 已启用模型 | `chosen`：`providers.json` 当前启用的模型；`all`：供应商列表里的全部模型 |
| 扫描前刷新模型列表 | 是 | 调 `magpie provider refresh <id>`；可能按 Magpie 自身规则改 pickedFrom/delisted |
| 单次探测超时 | 20000 毫秒 | 1000–60000；Codex 形状探测至少按 60000 毫秒走 |
| 并发 | 2 | 1–8 |

### 数据与文件

状态保存在 `<Magpie 配置目录>/plugin-data/magpie-model-radar/state.json`：

- `settings`：上面这些设置
- `snapshots`：每个供应商最近一次模型列表快照、`added` / `removed`、`fetchedAt`、`updatedAt`
- `availability`：按 `provider/model` 的最近一次探测结果
- `lastRun` / `history`：最近一次和最近 20 次扫描摘要

模型列表来自 `<Magpie 缓存目录>/magpie/providers-state.json`；配置读取自 `<Magpie 配置目录>/providers.json`，只取 `id` / `name` / `off` / `models` / `baseAPI` / `codexAsSent`，不读取、不返回 key 原文。Codex 形状探测的请求头只从 `<Magpie 配置目录>/client-shapes.json` 的 `codex` 块读入内存，不返回页面。缓存目录按 `XDG_CACHE_HOME` 或 `~/.cache` 下的 `magpie` 解析，配置目录按 `MAGPIE_CONFIG_DIR`、`XDG_CONFIG_HOME` 或 `~/.config/magpie` 解析。

## 可用性怎么判

- 2xx：`available`（可用）
- 429：`rate_limited`（限流）
- 401 / 403：`blocked`（被拒）
- 其它 HTTP 错误：`unavailable`（不可用）
- 超时 / 网络错误：`unknown`（未知，不能当失败）

探测请求走 `http://127.0.0.1:3425/v1/chat/completions`（或 `MAGPIE_ADDR`），与 agent 的请求同一条 Magpie 网关。对 `codexAsSent: true` 的供应商改用 `/v1/responses` 的 SSE 流：收到 `response.completed` 或 `response.incomplete` 才算可用（HTTP 200 里的 `response.failed` 也要按错误分类）。可以用 `probe: false` 关闭，只做列表快照。

## 本地服务

- 默认监听 `127.0.0.1:18791`，可在插件选项的 `port` 里改（服务会把 options.port 传给 `server()`）。
- 页面服务只在页面打开时启动；`magpie.page.keepAlive: true` 让页面在切走后仍保留，定时器不因切页而停。
- `/api/state`、`/api/settings`、`/api/run` 均要求首页注入的随机 `x-model-radar-key`，校验 Origin / Host；静态文件只从 `page/` 目录白名单读取。
- `/api/probe`（POST，`{key:"provider/model"}`）立即探测单个模型并把结果写入该模型的 availability。
- 服务进程是 Magpie 插件宿主的一部分，不创建计划任务、后台守护进程或系统服务。

## 开发

```powershell
node --test test/model-radar.test.mjs
node --check index.js
node --check src/service.js
```

测试只使用临时目录与假 provider 数据，不读写真实 Magpie 配置。

## 故障排查

- 页面出现「读取状态失败：Failed to fetch」：页面在 Magpie 的 sandbox iframe 中是 `Origin: null`，本地服务必须返回 `Access-Control-Allow-Origin: null` 并答 `OPTIONS` 预检。0.1.1 起已处理；更早版本请更新。
- 停用再启用时出现「Failed to start server. Is port 18791 in use?」：新的插件宿主会早于旧宿主释放端口。0.1.1 起服务会在 5 秒内重试绑定（150ms 一次），旧实例退出后自动接上；**0.1.10 起「刷新到最新版」会先等旧实例的 `/_health` 真正消失（最长 30 秒）再启用插件，端口重试窗也放宽到 20 秒**。0.1.11 起 GitHub 远端安装也按包名 `magpie-model-radar` 寻址，不再把 node_modules 路径当插件名。如果端口被其他程序占用，页面会给出明确提示，在插件选项把 `port` 换掉即可。
- 出现「页面密钥无效」：0.1.3 起 page key 持久化在 `plugin-data/magpie-model-radar/page-key`，插件宿主重载不再换新密钥；旧页面收到 401 会自动带 `auth-reload=1` 重载一次拿新页面。
