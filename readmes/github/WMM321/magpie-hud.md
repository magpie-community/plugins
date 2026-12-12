# magpie-hud

Magpie 模型网关的 Windows 桌面悬浮窗仪表盘：只读网关的四个接口（trace、requests、usage、concurrency），一屏显示实时输出速率、今日消耗、缓存命中率与当前并发；不改 Magpie 的 provider、路由、额度或任何网关配置，应用自身只写 `%APPDATA%\magpie-hud`。

![Magpie HUD](docs/hud-340x150.png)

Magpie 插件页（状态、启停、实时读数与运行时配置）：

![Magpie HUD 插件页](docs/plugin-page.png)

> 只读网关，不修改 provider、路由组、额度或任何 Magpie 配置；数据来源与口径见下文。

## Requirements（Windows only）

- **悬浮窗只支持 Windows**：HUD 本体是 Electron 桌面应用，只有 Windows 能跑。
- **npm 包（`magpie-hud-plugin`）里不含悬浮窗**：它只提供插件页面、实时读数与五个工具；340×150 置顶悬浮窗是独立的 Electron 应用，需要你自行从本仓库构建。
- **没有窗口时插件仍然可用**：页面与工具照常工作，状态里的 `exe` 一栏会提示「未找到 HUD 可执行文件」。

构建悬浮窗：

```powershell
npm install
npm run build     # 产物默认在 %TEMP%\magpie-hud-dist\win-unpacked\Magpie HUD.exe
```

然后把路径配给插件（优先级从高到低）：插件选项 `exePath` → 环境变量 `MAGPIE_HUD_EXE` → `%LOCALAPPDATA%\Programs\magpie-hud\Magpie HUD.exe`。

## 目录

```
src/
  gateway.mjs       网关地址解析与四类只读请求（超时、串行去重、重试一次）
  trace.mjs         trace 增量合并（pid/seq 重建、按 id 覆盖、ids 裁剪）
  rates.mjs         实时速率采样、完成速率、滑动窗口/近 N 轮环形缓冲、时间戳解析
  metrics.mjs       快照汇总（Token/费用/缓存命中率/并发）
  collect.mjs       轮询编排（500ms/1s/15s/10s）、stale 与离线降频
  cli.mjs           --selftest：内置假网关跑一轮并输出 JSON 快照
  main.mjs          Electron 主进程：窗口、托盘、IPC、心跳、设置
  preload.cjs       contextBridge 白名单（沙箱 preload 必须是 CommonJS）
  renderer/         渲染页（原生 JS，无框架）
  format.mjs        展示格式化纯函数
  settings.mjs      设置默认值/校验/原子写入/位置回拉
  heartbeat.mjs     %APPDATA%\magpie-hud\alive 心跳
  selftest-ui.mjs   UI 自检入口（npm run verify）
  launch.mjs        启动器（Electron 缓存等环境变量可选）
  control.mjs       HUD 控制文件（control.json）的解析与序号判定
plugin/             Magpie 页面 + 工具插件（magpie-hud-plugin：看护、控制面、实时读数）
  index.mjs         插件工厂：起采集器、页面服务与看护
  watchdog.mjs      心跳幂等拉起与 30s 复查
  hud.mjs           心跳/设置/控制文件读写，启停与配置
  service.mjs       127.0.0.1:3500 的页面服务（状态、操作、配置 API）
  tools.mjs         hud_status / hud_start / hud_stop / hud_restart / hud_config
  lib/              数据层纯函数副本（gateway/trace/rates/metrics/collect/settings）
scripts/            构建、插件安装与数据层同步脚本
assets/icon.png     32×32 托盘图标
test/               node:test 单测与本地 JSON 夹具
```

## 安装

要求 Node.js ≥ 20 与 npm。在仓库根执行：

```powershell
npm install
```

Electron 下载慢时可选国内镜像与自定义缓存目录（默认走 npm 与系统临时目录，不写死任何盘符）：

```powershell
$env:ELECTRON_MIRROR = 'https://registry.npmmirror.com/-/binary/electron/'
$env:ELECTRON_CACHE = 'D:\caches\electron'
npm install
```

## 运行

```powershell
npm start
```

`launch.mjs` 会透传 `ELECTRON_CACHE`（设置了才生效）再启动 Electron。窗口默认 340×150（最小 320×120）、无边框、透明、置顶、跳过任务栏。

旧版（380×168）配置在首次升级时自动迁移到 340×150；手动改过尺寸的配置保持原样（`settings.json` 里的 `defaultsVersion` 标记）。

## 托盘与快捷键

- 拖动：面板空白区。
- 滚轮：背景不透明度 40%–100% 按 5% 步进，立即生效并持久化。
- 托盘菜单：显示/隐藏、鼠标穿透、置顶、透明度重置、退出。
- 关闭窗口 = 隐藏到托盘；真正退出用托盘菜单「退出」。

## 随 Magpie 自动启动（页面 + 工具）

`plugin/` 是 Magpie 插件 `magpie-hud`：既是启动器（看护 HUD），也带一个页面和五个工具。

### 安装

在仓库根执行：

```powershell
npm run install-plugin    # 同步 plugin/lib → 复制到 %LOCALAPPDATA%\magpie-hud\plugin → 注册稳定副本
npm run uninstall-plugin  # 从 Magpie 卸载并移除稳定副本
magpie plugin off <插件稳定目录的绝对路径>   # 临时停用（只停止看护与页面服务）
magpie plugin on  <插件稳定目录的绝对路径>   # 恢复
magpie plugin list                          # 应显示插件稳定目录  on
```

- 插件安装到稳定目录 `%LOCALAPPDATA%\magpie-hud\plugin`（可用 `MAGPIE_HUD_PLUGIN_DIR` 覆盖），**不注册 worktree 路径**；worktree 移动或删除不影响已装插件。
- 本地路径插件的 `rm`/`off`/`on`/`options` 只认**绝对路径**（`add` 可用相对路径）；用包名或 `.\plugin` 会报 `no plugin`。
- 改了 `src/` 数据层后执行 `npm run sync-plugin` 把纯函数副本同步到 `plugin/lib/`，否则插件页仍用旧逻辑；`npm test` 会检查两者是否一致。
- 回滚：`npm run uninstall-plugin` 后重新运行旧版本的 `npm run install-plugin`；插件不修改 Magpie 的 providers/groups/keys，回滚只涉及插件注册与 `%APPDATA%\magpie-hud`。

### 页面

Magpie 侧栏「插件 → Magpie HUD」，或 `magpie web` 后打开 `?view=plugin-magpie-hud`。页面显示：

- 状态卡：是否运行、pid、版本、心跳年龄、窗口尺寸/位置、透明度、置顶、鼠标穿透、可见性、exe 路径与网关在线标记。
- 操作：启动、停止、重启、显示/隐藏、刷新状态。
- 实时读数：实时速率、次级生成速度（口径可配置）、今日 Token、今日费用（含未定价次数）、今日/7 日缓存命中率、运行中/等待。
- 运行时配置：速率口径（近 5/10 分钟、今日平均、近 5/10 轮）、透明度、置顶、鼠标穿透、宽高、保存并应用、位置重置；写入 `%APPDATA%\magpie-hud\settings.json`，运行中的 HUD 会立即应用并在重启后保留。

页面通过插件自己的本地服务 `127.0.0.1:3500` 提供 UI 与 API：桌面窗口直接访问；`magpie web` 下由 Magpie 反代到 `_magpie/service/`。服务只绑定回环、校验 Host、拒绝跨站 POST，且只读网关四个接口。

服务的安全边界（对应市场 PR 的安全评审）：

- 每个服务进程生成一个随机令牌，页面 HTML 内联携带（`<meta name="magpie-hud-token">`）。
- 所有 `/api/*` 请求必须带自定义头 `x-magpie-hud-token`，缺失或不匹配一律 403；页面 HTML 永不带 CORS 头，跨站网页读不到令牌。
- CSP 的 `frame-ancestors` 只允许 `'self'`、`wails:` 与 `http://wails.localhost`，外部网页无法把页面嵌进 iframe。
- CORS 只对服务自身 origin、`http://wails.localhost` 与 `null` 下发；`magpie web` 的反代请求按本机回环来源放行。

### 工具

```powershell
magpie tools | Select-String hud
magpie tool magpie-hud-plugin_hud_status --json
magpie tool magpie-hud-plugin_hud_start
magpie tool magpie-hud-plugin_hud_stop
magpie tool magpie-hud-plugin_hud_restart
magpie tool magpie-hud-plugin_hud_config --width 340 --height 150 --opacity 0.8
```

| 工具 | 作用 |
| --- | --- |
| `hud_status` | 返回运行状态、pid、版本、心跳、窗口设置、exe 路径 |
| `hud_start` | 未运行时拉起 HUD（explorer.exe，独立于插件宿主） |
| `hud_stop` | 写 `quit` 控制指令，让 HUD 自己退出（不强杀） |
| `hud_restart` | 先优雅停止再拉起 |
| `hud_config` | 改宽高/透明度/置顶/鼠标穿透/窗口显示，可重置位置 |

### 看护规则

- 插件宿主启动时读 `%APPDATA%\magpie-hud\alive`：心跳新鲜（`now - ts < staleSeconds`）且 pid 存活就不动；否则用 `explorer.exe` detached 拉起，之后每 `respawnSeconds` 复查。
- `process.kill(pid, 0)` 判定存活，`EPERM` 也算存活。
- 托盘「退出」写 `quitByUser:true`；本次插件加载期间不再拉起。宿主重启后会按心跳时间与本次加载时刻重新判断，所以托盘退出只在本次宿主生命周期内生效。
- 停用插件只停止看护与页面服务，**不会结束已在运行的 HUD**；窗口仍由托盘菜单「退出」关闭。
- HUD 可执行文件优先级：插件选项 `exePath` → `MAGPIE_HUD_EXE` → `%LOCALAPPDATA%\Programs\magpie-hud\Magpie HUD.exe`。都找不到只记一条日志，不影响 Magpie 启动。
- 看护只在 Windows 上运行；其它平台不拉起悬浮窗，普通加载不写设置文件，但通过页面或 `hud_config` 保存设置时会写入该平台的配置目录（macOS `~/Library/Application Support/magpie-hud/settings.json`，Linux `$XDG_CONFIG_HOME/magpie-hud/settings.json` 或 `~/.config/magpie-hud/settings.json`，Windows `%APPDATA%\magpie-hud\settings.json`），页面与工具照常可用。

### 插件选项

`magpie plugin options <插件稳定目录的绝对路径> --json`（或在 Magpie 插件页）可设：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否看护启动 |
| `exePath` | `""` | HUD exe 路径，空则按优先级查找 |
| `respawnSeconds` | `30` | 复查间隔 |
| `staleSeconds` | `90` | 心跳过期阈值 |
| `controlPort` | `3500` | 页面服务端口 |
| `opacity` / `alwaysOnTop` / `clickThrough` | `0.9` / `true` / `false` | HUD 初值 |
| `width` / `height` | `340` / `150` | HUD 初值 |
| `rateView` | `5req` | 次级速率口径：`5m` / `10m` / `today` / `5req` / `10req` |

插件只在**首次**生成 `settings.json` 时使用这些初值；之后以页面或托盘里的修改为准。

## 构建

```powershell
npm run build   # 离线目录构建（scripts/build.mjs），产物在 %TEMP%\magpie-hud-dist\win-unpacked\（可用 MAGPIE_HUD_OUTPUT 覆盖）
npm run dist    # 同 build（当前只出目录版，未做安装包）
```

electron-builder 缓存默认在系统临时目录，可用 `ELECTRON_BUILDER_CACHE` 覆盖；Electron 缓存用 `ELECTRON_CACHE` 覆盖。

## 自检

```powershell
node --test                  # 纯函数与集成单测
node src/cli.mjs --selftest  # 数据层假网关快照，退出码 0
npm run verify               # UI 自检：固定假快照渲染后断言 DOM 文本
```

`npm run verify` 以 `MAGPIE_HUD_SELFTEST=1` 启动隐藏窗口，注入固定快照并断言页面里出现 `29`、`36.7`、`141.7M`、`$6.89`、`3 次未定价`、`81.3%`、`运行中 2`、`等待 1`。失败时退出码非 0。

`MAGPIE_HUD_START_CHECK=1 npm start` 会在窗口就绪后打印 `WINDOW_READY` 并 2 秒后优雅退出，用于冒烟验证。

截图：`MAGPIE_HUD_SHOT=<输出路径> npm start`，真实采集器跑起来、拿到首批快照后再等 1.5s 抓图并退出 0；`MAGPIE_HUD_START_CHECK_MS` 可调冒烟存活时长。

## 数据来源

只读以下四个接口（地址优先级 `MAGPIE_ADDR` → `MAGPIE_GATEWAY` → `http://127.0.0.1:3425`，有 `MAGPIE_KEY` 时带 Bearer 鉴权）：

| 接口 | 频率 | 喂给的指标 |
| --- | --- | --- |
| `GET /v1/magpie/trace?after=<seq>` | 500ms | 实时速率（`estTok`/`contentAt` 差分）、进行中路由、完成路由的真实 `out`/`ms`/`ttft` |
| `GET /v1/magpie/usage/requests?period=today&limit=500` | 10s | 滑动窗口与近 N 轮生成速度的回补行（按 `route_id` 去重，取 out 最大的重试行） |
| `GET /v1/magpie/usage?period=today` | 15s | 今日 Token、今日费用 `cost`、`unpriced` 次数、今日缓存命中率、今日平均速率（`decode_out ÷ decode_ms`）、小时桶 |
| `GET /v1/magpie/usage?period=7d` | 15s | 7 日缓存命中率（UI 放在 tooltip） |
| `GET /v1/magpie/concurrency` | 1s | 运行中（`requests`）与等待（`waiting`） |

同一接口同一时刻只保留一个在飞请求，重叠调用复用在飞 Promise；失败自动重试一次。

## 指标口径

- **实时速率**：每条进行中路由取最近 3 秒采样，速率 = ΔestTok / ΔcontentAt（tok/s），所有进行中路由求和；采样间隔 >5s 视为无效。`estTok` 是网关估算值，只有相邻采样差分可用，UI 不再标注「估算」而直接展示差分结果。
- **estTok 是估算值**：其绝对值与真实 `out` 最大约 -62% 偏差，**不可**直接当作已输出 token 数展示或累加；只有相邻采样差分可用于实时速率。
- **生成窗口 `genMs`**：`ms - start`，起点取 `ttft` / `firstReasoning` / `firstText`（requests 为 `ttft_ms` / `first_reasoning_ms` / `first_text_ms`）中最小的正数。含思考段时从思考首 token 起算，不把网络与排队算进去；没有正数起点按 unrated 处理，不用 0 兜底。
- **完成速率**：`out / (genMs / 1000)`；仅 `out > 0` 且 `200 ≤ genMs < 3600s` 可评分（rated），否则不参与，不用 `out/ms` 替代。
- **近 5 分钟**：**生成速度**，`Σrated_out ÷ Σrated_genMs × 1000`（加权，绝不逐请求算术平均）。只统计窗口内可评分行；首字等待、工具等待与空闲时间都不进分母。没有 rated 行返回 `null`，UI 显示「—」，不是墙钟吞吐（旧口径 `Σout / 300s` 会把空闲算进分母，实测低 5.7 倍）。完成路由（真实 out + 完成时刻）与 requests 回补行按 `route_id` 去重后进环形缓冲。回补行时间戳支持 ISO 8601（含时区）、毫秒、秒；无法解析或窗口外的行直接丢弃，不用 `now` 兜底。
- **次级速率口径可配置**：`settings.json` 的 `rateView` 支持近 5/10 分钟、今日平均（`decode_out ÷ decode_ms`）、近 5/10 轮（最近 N 条 rated 行的加权 `Σout ÷ ΣgenMs`），默认近 5 轮。完成条目保留 1 小时，页面与悬浮窗第二行同步跟随。
- **今日 Token**：`input + output + cache_read + cache_write`。
- **今日费用**：网关 `cost`（USD）。`unpriced > 0` 时单独显示「N 次未定价」；`credits` 不是 USD，不混算。
- **缓存命中率**：`cache_read / (input + cache_read + cache_write - cache_unknown)`；分母 ≤ 0 显示「—」。
- **并发**：运行中 = `requests`，等待 = `waiting`。
- **失败处理**：任一接口失败保留上次数据并标记 stale；网关连续不可达 >10s 置 offline 并降频到每 5s，恢复后复位。

## 已知取舍

- **只有目录版产物**：`npm run build` 与 `npm run dist` 同为 `--dir` 目录版（默认在 `%TEMP%\magpie-hud-dist\win-unpacked\`），不做 NSIS 安装包。
- **npm 插件包不含悬浮窗**：`magpie-hud-plugin` 里只有页面与工具；悬浮窗是独立的 Electron 应用，需自行 `npm run build`，且只有 Windows 能跑。非 Windows 平台插件会跳过看护；普通加载不写设置文件，但保存设置时仍会写入该平台的配置目录（macOS `~/Library/Application Support/magpie-hud/settings.json`，Linux `$XDG_CONFIG_HOME/magpie-hud/settings.json` 或 `~/.config/magpie-hud/settings.json`），页面与工具照常可用。
- **7 日缓存命中率只在 tooltip**：340×150 的空间留给实时速率、今日 Token/费用与今日命中率；未定价次数以角标呈现，不占主行。
- **插件安装在稳定副本**：`npm run install-plugin` 把 `plugin/` 复制到 `%LOCALAPPDATA%\magpie-hud\plugin` 再注册，worktree 可移动；代价是改完插件要重新执行安装脚本。
- **主题跟随 Magpie**：插件页在 Magpie 桌面窗口里通过 bridge 把 `theme`/`lang` 与主题 token 传给本地服务，服务端只接受白名单 token；未传主题时按系统浅/暗偏好回退。keep-alive 下切换 Magpie 主题后需重新打开插件页才会刷新。
- **托盘退出只在本次插件宿主生命周期内生效**：宿主重启后会按心跳重新判断并可能重新拉起。
- **停止是协作式的**：`hud_stop` 只能写控制文件让 HUD 自己退出；进程无响应时需要用户从托盘退出或手动结束，插件不做 `taskkill /F`。
- **插件页服务固定在本机回环**：`magpie web` 由 Magpie 反代；不开放局域网访问。

## 故障排查

- **网关离线**：窗口显示离线标记并降频到每 5s 重试；确认 Magpie 网关在监听（默认 `127.0.0.1:3425`），检查 `MAGPIE_ADDR` 是否被插件宿主注入了 `0.0.0.0:` 前缀（会自动归一为 `127.0.0.1`）。
- **穿透后找不到窗口**：托盘菜单是唯一入口；右键托盘图标关闭「鼠标穿透」，或选「显示」。
- **窗口跑到屏幕外**：重启后会自动检测并拉回主屏中心；也可删除 `%APPDATA%\magpie-hud\settings.json` 重置。
- **退出后又被拉起**：M2 启动器会读取 `%APPDATA%\magpie-hud\alive` 的 `quitByUser`；用户从托盘「退出」会写 `true`。
- **electron-builder 卡在下载 electron zip**：不要直接调 electron-builder，用 `npm run build`（`scripts/build.mjs` 固定 `--config.electronDist` 为已安装的 `node_modules/electron/dist`、缓存可由环境变量覆盖、关闭签名）。
- **构建报 `EPERM: ... unlink '...\Magpie HUD.exe'`**：正在运行的 HUD 锁住了产物；先从托盘退出（或 `magpie plugin off <绝对路径>\plugin` 并结束 HUD）再构建。
- **`magpie plugin` 报 `no plugin`**：本地路径插件的 `rm`/`off`/`on`/`options` 只认绝对路径；用 `npm run uninstall-plugin` 或在命令里写完整路径。
- **插件页一直显示「正在连接 Magpie HUD…」**：确认插件宿主起在 `127.0.0.1:3500`（`netstat -ano | findstr :3500`），旧宿主占用端口时重启 Magpie 或结束该 `magpie-bun` 进程；页面脚本在 `magpie web` 下由 Magpie 内联并按 CSP 哈希放行，改完 `page.js` 要重新 `npm run install-plugin`。
- **插件页能开但数据全是「—」/`Failed to fetch`**：多为旧宿主仍在跑旧代码，重新 `magpie plugin off/on` 或重启 Magpie；`magpie web` 下页面由 Magpie 反代，API 调用需要带上页面里的令牌头（`x-magpie-hud-token`），若反代剥掉了自定义头就会 403（见 `plugin/service.mjs`）。
- **页面提示「缺少访问令牌」或 403**：服务进程重启后令牌会变，刷新页面（或重启插件）即可拿到新令牌。
- **`hud_start` 报找不到 exe**：按上面的优先级设置 `MAGPIE_HUD_EXE` 或插件 `exePath`，或先 `npm run build` 生成目录版。
- **卸载与回滚**：`npm run uninstall-plugin` 会从 Magpie 移除插件并删除稳定副本；HUD 本身与 `%APPDATA%\magpie-hud` 不受影响，需要时从托盘「退出」并删除该目录。
- **卸载**：退出应用后删除 `%APPDATA%\magpie-hud` 与仓库目录；如设置过 `ELECTRON_CACHE` / `ELECTRON_BUILDER_CACHE`，对应缓存目录可一并删除。

## 许可证

MIT，见 [LICENSE](LICENSE)。

