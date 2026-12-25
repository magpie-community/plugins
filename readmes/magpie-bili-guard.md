# magpie-bili-guard

一个常驻在 Magpie 插件宿主里的**后台看门狗插件**（基于 OpenCode 插件接口运行，不注册 provider、不改写任何请求体）：定时探测本机 billion-context（bili）代理端口是否在监听，当端口持续返回 `ECONNREFUSED`（无进程监听）时，自动以脱离父进程的方式把 `bili` 代理拉起来。

## 为什么需要它

当客户端（如 Claude Code、cc-haha）的 `ANTHROPIC_BASE_URL` 指向本地 bili 代理（例如 `http://127.0.0.1:18789/bili/http://127.0.0.1:3425`），而 bili 的代理进程因进程树清理、异常退出等原因被杀掉时，客户端会直接报 `API Error: Unable to connect to API (ECONNREFUSED)`。

这种失败发生在**客户端连接 bili 的阶段**，请求根本到不了 Magpie，因此普通的 Magpie 网关中间件（`onRequest` 等请求钩子）无法拦截或修复它。本插件作为后台插件常驻在 Magpie 的插件宿主中，用定时器在带外（out-of-band）检测并恢复 bili 代理端口。

## 默认行为

- **监控端口**：默认读取 `~/.local/state/billion-context/port-zone.json` 中 `lanes.claude` 的端口号；读取不到时回退到 `18789`。
- **探测策略**：每 `10s` 对 `127.0.0.1:<port>` 做一次 TCP 连接探测（超时 `1.5s`）：
  - 能连上：正常，不做任何操作，并重置失败计数。
  - 明确 `ECONNREFUSED`：连续 `2` 次（默认约 20 秒）后才判定为已停止，避免在 bili 自身正常重启的几秒窗口内误启第二个实例。
  - 连接超时或其他错误：视为“端口可能正忙”，**不拉起**，避免产生重复实例。
- **拉起方式**：执行 `node <bili dist/index.js> start --port <端口>`，使用 `detached: true` + `windowsHide: true` 并 `unref()`，使其不随本插件宿主或普通客户端退出而被带走。同一端口冷却 `60s` 内最多尝试拉起一次，拉起后最多等待 `20s` 确认端口恢复监听。
- **退出语义**：正常关闭 Magpie 时，已经拉起的 bili 代理会继续保留运行；如果对 Magpie 强制做整个进程树终止，新拉起的子进程可能一并结束，下次 Magpie 启动后会由本插件重新检测并拉起。

## 环境要求

- Windows（路径与进程隐藏逻辑按 Windows 设计）。
- 本机已安装 Magpie，并已安装 `billion-context`（默认在全局 npm 目录 `%APPDATA%\npm\node_modules\billion-context` 查找；非默认位置可通过 `biliScript` 选项指定）。
- 本机有 Node.js（默认从 `PATH` 查找 `node.exe`，可通过 `nodeExe` 选项指定绝对路径）。

## 安装与管理

在 Magpie 的插件页搜索 `magpie-bili-guard` 安装，或使用 Magpie CLI：

```powershell
magpie plugin add magpie-bili-guard
magpie plugin list --json
magpie plugin off magpie-bili-guard
magpie plugin on magpie-bili-guard
magpie plugin rm magpie-bili-guard
```

安装后自动开始后台监控，无需配置 provider 或改写客户端路由；原有指向 bili 的 `baseUrl` 保持不变即可。

## 状态文件

运行状态默认写入 `~/.cache/magpie/bili-guard/status.json`，包含：

- `lastTickAt`：最近一次后台探测的时间（确认插件是否在正常心跳）；
- `ports.<端口>.lastProbe`：最近一次探测结果（`open` / `refused` / `unknown`）；
- `ports.<端口>.healCount`、`lastHealAt`、`lastHealOk`、`lastHealNote`：拉起的次数与最近一次结果。

## 可选配置

通过 Magpie CLI 的 `plugin options` 传入 JSON 配置（修改后插件重新加载时生效）：

```powershell
magpie plugin options magpie-bili-guard '{"ports":[18789],"intervalMs":10000,"graceFails":2,"cooldownMs":60000,"healTimeoutMs":20000}'
```

支持的字段：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `ports` | `port-zone.json` 的 `lanes.claude`（回退 `18789`） | 要监控的端口数组；留空时恢复按 zone 文件自动读取 |
| `intervalMs` | `10000` | 探测间隔（毫秒） |
| `graceFails` | `2` | 连续多少次 `ECONNREFUSED` 才触发拉起 |
| `cooldownMs` | `60000` | 同一端口两次拉起尝试之间的最小冷却时间（毫秒） |
| `healTimeoutMs` | `20000` | 拉起后等待端口恢复监听的最长时间（毫秒） |
| `biliScript` | 自动查找 `%APPDATA%\npm\node_modules\billion-context\dist\index.js` | `billion-context` 的 CLI 入口 `index.js` 绝对路径 |
| `nodeExe` | 自动从 `PATH` 查找 `node.exe` | Node.js 可执行文件绝对路径 |
| `statusFile` | `~/.cache/magpie/bili-guard/status.json` | 状态文件写入路径 |

也可以通过环境变量 `BILI_GUARD_CONFIG` 指向一个包含上述字段的 JSON 文件（插件选项 `plugin options` 的优先级高于该文件）。

## 适用边界

- 只负责把“已停止监听”的 bili 代理端口重新拉起来；**不会**把配置错误的客户端地址改成 bili，也不负责解决客户端本地预检拦截（`Prompt is too long` 但请求根本没发出的情况）。
- 若 bili 代理进程还在监听但自身内部逻辑异常（假死但仍接受 TCP 连接），TCP 探测会认为端口存活而不重启——这是有意保守的设计，避免误杀正在处理请求的代理。

## License

MIT
