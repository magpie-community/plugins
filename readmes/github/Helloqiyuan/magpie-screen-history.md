# magpie-screen-history

把「每秒截屏、保留最近一小时」做成 Magpie 插件：Magpie 运行期间后台每秒截取所有显示器画面，保存为 PNG 到 `~/mcp-screenshots`，并通过 Magpie 自动暴露成 MCP 工具，供 ZCode 等 agent 回看任意时刻的屏幕内容。

- 仅支持 **Windows**（使用系统自带 PowerShell + .NET 截屏，零第三方依赖）
- 不依赖某个 agent 会话是否打开：Magpie 在运行、插件处于开启状态就会持续记录
- 无需修改 Magpie 源码，也不用额外安装 Python / Node 包

## 安装

### 方式一：Magpie 界面安装

1. 打开 Magpie → **Plugins → Discover → Unofficial**（仓库带有 `magpie-plugin` topic，可能需要等待 Magpie 刷新列表，最多约 10 分钟）。
2. 找到 **Magpie Screen History** 并点击 **Install**。
3. 打开 **Library → MCP servers**，勾选要给哪些 agent（例如 `ZCode`）。
4. 重启对应 agent（或新开会话）即可使用。

也可以直接打开分享页，点 **Install**：

```text
https://usemagpie.ai/p/github/Helloqiyuan/magpie-screen-history
```

### 方式二：命令行安装

```powershell
magpie plugin add github:Helloqiyuan/magpie-screen-history
magpie library mcp agents magpie-screen-history zcode
```

安装后确认插件与工具状态：

```powershell
magpie plugin
magpie tools
magpie tool magpie-screen-history_status
```

安装完成后，Magpie 会做两件事：

- 在后台启动截屏 worker，开始写入 `~/mcp-screenshots`
- 在 Library 里自动创建名为 `magpie-screen-history` 的 HTTP MCP 服务器：
  `http://127.0.0.1:3425/mcp/magpie/tools/magpie-screen-history`

在 agent 的 MCP 列表中，工具名会按 agent 自己的命名规则出现（例如 ZCode 里是 `mcp__magpie-screen-history__status`）。该 HTTP 端点本身的工具名是不带前缀的 `status`、`list_screenshots` 等；`magpie tools` 里则显示为 `magpie-screen-history_<tool>`。

## 工作方式

- 插件入口是 `index.mjs`，通过 OpenCode 风格 `tool` 钩子注册 5 个工具；Magpie 负责把这些工具以 HTTP MCP 提供出去。
- 插件加载时启动后台 worker `capture.ps1`（`powershell.exe -File capture.ps1`）：
  - 对齐整秒，每秒用 `System.Windows.Forms.Screen` + `Graphics.CopyFromScreen` 截取每块显示器；
  - 用 `.NET` 的 PNG 编码器保存到截屏目录；
  - 每次截屏后清理超过保留时长的旧文件；启动时也会清理上次遗留的过期文件与残留 `.tmp`；
  - 同一截屏目录使用 Windows 命名互斥量保证只有一个 worker；旧 worker 在插件重启后自动退出，新 worker 等待接管。
- 插件进程每 2 秒更新一次 `.worker-heartbeat`，worker 同时检查父进程 PID：插件关闭或 Magpie 退出后，worker 会在约 10 秒内自动退出，不会残留后台截屏进程。
- 插件带有看门狗：若 worker 意外退出或插件重载时旧 worker 尚未释放互斥量，会在几秒内自动重新拉起 worker。

## 文件与存储

- **目录**：默认 `~/mcp-screenshots`（本机 `C:\Users\Hello\mcp-screenshots`），首次启动自动创建。
- **命名**：`yyyy-MM-dd_HH-mm-ss_monN.png`，例如 `2026-12-24_15-04-05_mon0.png`。
  - Windows 文件名不允许冒号，所以时分秒使用 `-` 分隔，24 小时制；
  - `mon0` 是主显示器，其余显示器按系统枚举顺序为 `mon1`、`mon2`…（`status` 工具可查看每块显示器的位置与分辨率）。
- **格式**：PNG 无损。1920×1080 桌面实测约 0.3–0.6 MB/张；单显示器 1 小时约 1–2 GB，多显示器按屏幕数线性增加。
- **滑动窗口**：默认保留最近 3600 秒；每截屏一次清理一次过期文件，窗口内最多约 3600 张/显示器。
- 目录中的隐藏文件：
  - `.worker.json`：当前 worker 的 PID、启动时间、显示器几何信息与最近错误；
  - `.worker-heartbeat`：插件存活心跳（worker 用它判断插件是否仍在运行）。
  手动删除这两个文件不影响已保存的截图，但请避免在 worker 运行时删改。

## MCP 工具

HTTP MCP 端点 `http://127.0.0.1:3425/mcp/magpie/tools/magpie-screen-history` 提供以下工具（`magpie tools` 中带 `magpie-screen-history_` 前缀）：

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `status` | 无 | 返回运行状态、目录、间隔、保留时长、显示器信息、窗口内文件数、worker 最后错误等 JSON |
| `list_screenshots` | `start?`、`end?`、`monitor?`、`limit=100` | 列出窗口内截屏（新到旧），返回 JSON 元数据；`limit` 范围 1–2000 |
| `latest_screenshot` | `monitor?` | 返回最近一次截屏的 PNG；不指定 `monitor` 时返回该时刻所有显示器的图片 |
| `get_screenshot` | `at`、`monitor?`、`tolerance_seconds=5` | 返回最接近 `at` 的截屏 PNG；超出容差返回文字提示 |
| `capture_now` | 无 | 等待下一次截屏（通常 1 秒内）并返回所有显示器的最新 PNG |

时间参数为本地时间，支持 `2026-12-24 15:04:05`、`2026-12-24_15-04-05`、`2026-12-24T15:04:05`、`2026-12-24` 等格式。

图片类工具返回两部分内容：

1. 文本 JSON 元数据（时间戳、文件名、显示器编号、字节数）；
2. 一个或多个 `image/png` 内容块（base64），可直接被支持多模态的模型查看。

## 环境变量

通常不需要设置；默认值如下（在 Magpie 进程的环境变量中设置后重启 Magpie 生效）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SCREENSHOT_MCP_DIR` | `~/mcp-screenshots` | 截屏保存目录 |
| `SCREENSHOT_MCP_INTERVAL` | `1` | 截屏间隔（秒，最小 0.2） |
| `SCREENSHOT_MCP_RETENTION` | `3600` | 保留时长（秒，最小 1） |

## 注意事项与限制

- **仅 Windows**：依赖 Windows PowerShell 5.1 与 .NET `System.Drawing` / `System.Windows.Forms`。
- **锁屏 / 安全桌面**：Windows 锁屏或 UAC 安全提示界面可能截到黑屏或失败，错误会记录在 `status` 的 `worker_last_error` 中，解锁后自动恢复。
- **运行前提**：截屏只在 Magpie 运行且本插件开启时进行；关闭插件或退出 Magpie 后会停止（worker 自动退出）。
- **隐私**：截屏包含屏幕上的全部可见内容（含密码框明文以外的画面）。文件只保存在本机 `~/mcp-screenshots`，1 小时后自动删除；请不要在共享电脑上长期开启。
- **多实例**：同一截屏目录只允许一个 worker（命名互斥量保证）；不要手工再启动一个 `capture.ps1` 指向同一目录用于长期运行。

## 开发

仓库本身没有构建步骤，入口文件直接提交：

```powershell
git clone https://github.com/Helloqiyuan/magpie-screen-history.git
cd magpie-screen-history
magpie plugin add .
```

本地修改 `index.mjs` 或 `capture.ps1` 后，可执行 `magpie plugin off magpie-screen-history` 再 `magpie plugin on magpie-screen-history` 重新加载插件。

## 许可证

MIT
