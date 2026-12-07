<img src="assets/icon.svg" width="64" height="64" alt="">

# Magpie Colab CLI 多账号路由与故障切换插件

[English](README.md)

为多个独立 Google Colab CLI 账号汇聚 **Compute Units（CU，计算单元）** 余量，跳过耗尽或异常账号，按顺序故障切换，支持冷却恢复和事件状态输出。

插件使用 Magpie 官方 v1 插件协议，提供两个计算工具及 `colab-cli` 账号用量 provider。Colab 是计算服务，provider 的模型列表为空；执行任务走工具入口。可选择保留上次成功账号、优先余额最高的健康账号，或轮询健康账号。

**执行默认关闭（`allowExecution: false`）**，可选的多账号 Colab 控制台工具与后台服务同样保持安全关闭默认态（`enableConsoleTools: false`、`autoStartConsole: false`）。默认 CLI 工具只查询 CU 余量或向已存在的具名会话提交代码，不会创建运行时或申请 GPU；当您主动启动或开启 Colab 控制台后，可使用多账号实时监控、4 分钟双态 WebSocket 保活与自动抢卡队列。

## 环境与兼容性

- 开发和测试：Node.js 22+；Magpie 在其自己的 Bun 插件宿主中加载插件。
- 已在 **Magpie 0.1.4685** 上验证本地安装、账号引用注册与 CU 上报，验证日期为 **2026 年 11 月 23 日**。
- 本机 Windows PowerShell 实测环境为 **Node.js 22.19.0 / Magpie 0.1.4682**。Windows 账号目录须位于支持 ACL 的 NTFS 文件系统且归当前用户所有；插件通过 Windows PowerShell 检查 ACL，新建目录设置私有 ACL，已有目录向其他身份开放访问时拒绝使用（SYSTEM、Administrators 除外）。POSIX 系统保留 `0700` 检查。
- 真实使用需自行安装 Google 官方 [`colab` CLI](https://github.com/googlecolab/google-colab-cli)，具备 `--auth`、`--config`、`usage` 和 `exec --session`。本机 WSL 已安装 **0.7.4**，已核查其 help 与认证源码，支持 `adc` / `oauth2`；未访问 Google 或读取凭证。
- 操作者提前为各账号建立独立 ADC 或 OAuth2 认证。插件自身不打开或解析凭证文件；后续真实使用时由官方 CLI 在隔离配置内自行认证。

无 npm 依赖、无安装脚本。安装、mock 测试、读取缓存状态均不需要 Google 凭证。

**Windows → WSL 桥接**：Windows 正式版 Magpie 现在可通过 `wsl.exe` 调用 Linux Colab CLI。配置 `wsl`，每个账号自动映射独立 Linux HOME、XDG、ADC 与 sessions 路径；无需在 WSL 再安装 Magpie。见 [WSL 配置示例](examples/options.wsl.json)与[正式版安装、搜索发现及多账号验收指引](docs/INSTALL-AND-ACCEPTANCE.zh-CN.md)。已验证实际 WSL 上的 fake CLI；真实 Google 身份验收由用户操作。

## 本地安装

在本仓库执行：

```sh
npm test
npm run check
magpie plugin add "$PWD"
magpie plugin options "$PWD" "$(cat examples/options.json)"
magpie plugin list --json
```

设置 options 前，请编辑不含秘密的示例配置，为每个账号指定自己有权限使用的绝对目录。`/srv/magpie-colab/accounts/...` 只是示例，安装不会创建这些账号目录；也可使用当前用户 HOME 下的独立子目录。既有账号目录必须属于当前用户，POSIX 权限为 `0700`，Windows 使用私有 ACL；目录不能相同、互相嵌套或经过符号链接。

请保留仓库目录。Magpie 可安装本地包目录，入口还会导入 `src/` 中的模块。真实宿主确认的工具名称为：

- `magpie-colab-cli-plugin_status`
- `magpie-colab-cli-plugin_execute`

工具前缀来自包名。

原生 Windows 模式的 JSON 路径使用 `C:\\ColabProfiles\\research-a` 这样的带盘符绝对路径，`colabExecutable` 使用原生可执行文件或 JavaScript 入口；`.cmd`/`.bat` 包装器被拒绝。JavaScript 由宿主 Node/Bun 解释执行，不依赖 POSIX 可执行位或 shebang。WSL 模式统一填写 Linux 绝对路径，账号 home 默认取 `<wsl.profilesRoot>/<id>`，不能混用 Windows 路径。

可在 PowerShell 执行 `npm run test:magpie` 复现隔离验证。脚本将 `HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、XDG 和临时目录全部指向新建测试目录，使用本机 `magpie.com`，测试含空格路径，并启动专用回环端口的临时 gateway 调用刷新/缓存状态工具，结束后停止该 gateway 并删除测试目录。Magpie 不在 `PATH` 时可用 `MAGPIE_TEST_EXECUTABLE` 指定绝对路径。首次运行可能下载 Bun 插件宿主到测试缓存；Colab 始终为 fake CLI。

## 独立认证与账号注册

默认 `colabAuth: "adc"`，逐账号设置显式 `GOOGLE_APPLICATION_CREDENTIALS`。执行时 `CLOUDSDK_CONFIG` 指向 `.config/gcloud-runtime`，显式 ADC 保留在 `.config/gcloud`；两个路径不同，避免缺失 ADC 时回退发现其他机器凭证。原生 Windows 的 HOME、app-data 与临时目录也独立隔离。

本机 CLI **0.7.4** 的 OAuth2 已使用 HOME 下的 `.config/colab-cli/token.json`，不同于早期调研固定版本的 keyring 实现。选择 `colabAuth: "oauth2"` 即可使用各 profile 自己的登录；不要复制或轮流覆盖普通 HOME 的共享文件。缺失凭证时插件在启动 CLI 前返回认证不可用；已有凭证由官方 CLI 管理，过期或撤销后可能需要用户重新认证。

WSL 通过 `--exec` 和 `env -i` 清空继承环境。固定准备脚本只检查目录及文件元数据，路径以独立 argv 传入；检查所有目录组件无符号链接、profile 目录归当前 WSL UID 所有且为 `0700`，禁止 profile 包含 WSL 用户实际 HOME。账号目录必须位于 `wsl.profilesRoot` 下的 Linux 文件系统，不接受 `/mnt` 挂载盘。0.7.4 源码未发现可用于存储隔离的 `COLAB_CLI_*` 环境变量，因此采用 HOME 与 `--config`。Linux 端另有 GNU `timeout` 限制子进程运行时间；取消 Windows 客户端并不保证远端代码停止。

下面是操作者自行执行的**手工认证示例**，会启动 Google 登录流程；每个账号分别使用不同目录、不同 Google 身份。本次开发没有执行这些真实登录命令：

```sh
profile_home=/srv/magpie-colab/accounts/research-a
install -d -m 700 "$profile_home" "$profile_home/.config" "$profile_home/.config/gcloud"
env -i PATH="$PATH" HOME="$profile_home" \
  XDG_CONFIG_HOME="$profile_home/.config" \
  CLOUDSDK_CONFIG="$profile_home/.config/gcloud" \
  gcloud auth application-default login \
  --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory
```

不要把 Google Token 粘贴到 Magpie 或 options。插件不读取凭证验证 Google 身份，操作者需确保不同目录登录了期望的不同账号。

随后重复注册不含秘密的账号 ID：

```sh
magpie plugin login colab-cli
# 在提示中输入 research-a。
magpie plugin login colab-cli
# 在提示中输入 research-b。
magpie quota colab-cli --json
```

插件借助宿主 OAuth hook 保存多个**账号引用**，结果中只有 profile ID 和空的 access/refresh 字段；此步骤不会发起 Google OAuth。真正的 Google 登录由 `gcloud`/Colab 负责。Magpie 的订阅发现功能需要开启，`MAGPIE_NO_ACCOUNTS=1` 同样会隐藏插件订阅的用量。

## 余量与健康状态

运行着包含此插件的 Magpie gateway 时：

```sh
magpie tool magpie-colab-cli-plugin_status --json
magpie tool magpie-colab-cli-plugin_status --refresh true --json
```

不带 refresh 时只读缓存，无子进程和网络请求。refresh 有限并发调用各账号的 `colab ... usage`；冷却中的账号继续休息，不会因强制刷新被提前启用。`auth.usage` 按需查询对应单个账号。插件没有常驻后台轮询定时器。

解析的是官方当前真实输出格式：

```text
Current balance: 25.00 compute units
Usage rate: 1.00/hr
Active assignments: 1
```

每个账号状态包含余额、每小时消耗率、活动分配数、检查时间、可用性、是否过期、失败类别、冷却截止时间、执行成功数和失败数。汇总字段：

| 字段 | 含义 |
|---|---|
| `currentAccount` | 上次执行成功的账号 |
| `routing` | 当前选择策略 |
| `totalKnownComputeUnits` | 最近已知 CU 余额之和，包括过期与冷却账号，不代表均可立即使用 |
| `availableComputeUnits` | 健康、余额新鲜且超过保留阈值的账号 CU 之和 |
| `unknownAccounts` | 从未成功取得余额的账号数 |
| `events` | 最近 100 条带序号、时间的选择、尝试、冷却与恢复事件 |

未知余额不会伪装成 0 或虚构额度。CU 是剩余余额，不是百分比；Magpie 的通用字段可能自行补入默认 `used`/`remaining`，本服务应读取 `windows[].balance`、`unit: "CU"` 和 `display`。

## 执行与故障切换

真实执行前，操作者需在各账号中提前准备**相同本地会话名称**的运行时，并在明确允许使用这些运行时后设置 `allowExecution: true`。插件不创建会话。修改 options 后，如 gateway 未重载插件，请自行重载或重启。

工具参数示例：

```json
{
  "session": "prepared-session",
  "code": "print(sum(range(10)))",
  "replaySafe": true
}
```

通过已有 gateway 调用：

```sh
magpie tool magpie-colab-cli-plugin_execute \
  --session prepared-session \
  --code 'print(sum(range(10)))' \
  --replaySafe true --json
```

执行规则：

1. 检查余量缓存，跳过余额未知、CU 小于等于 `minComputeUnits` 或仍在冷却的账号。
2. `sticky` 保留上次成功账号；`highest-cu` 按新鲜余额降序，余额相同时从上次成功账号之后轮换；`round-robin` 每次成功后轮换。首次并列按配置顺序。
3. 遇到 CU 耗尽、429/quota、认证失效、临时服务错误时记录冷却。已提交的任务只有显式 `replaySafe: true` 才会在下个健康账号重新执行，每个账号每次请求最多尝试一次。
4. 冷却到期后重新探测，余额正常则恢复，并按所选策略重新参与路由。
5. 成功返回账号 ID、尝试列表和 stdout；全部不可用时返回 `error`、尝试列表与状态快照。

提交代码前的预检查可以直接跳过故障账号。提交后，进程失败或超时并不能证明远端没有开始运行，因此 `replaySafe` 默认是 `false`，只应为可安全重复的幂等任务开启。Python/业务代码错误不会被当成额度耗尽，也不会自动重复执行。普通 CLI 错误由 Magpie 工具错误机制呈现。

故障切换是向另一个账号的已准备会话重新提交同一份代码，**不迁移内存、文件、GPU、检查点或 notebook 状态，也不保证恰好执行一次**。代码经 stdin 传输，不读取本地代码文件、不经过 shell。成功 stdout 会作为结果返回，请避免让远端代码打印敏感数据。

## 多账号 Colab 控制台与 Magpie 原生侧栏页面（可选开启）

除隔离多账号 CLI 路由与故障切换外，本包内置一套**零外部依赖的多账号 Colab 控制台**，既可脱离 Magpie 独立运行（`npm run console`）和通过 Stdio MCP 接入（`npm run mcp`），也通过 `package.json` 的 `magpie.page` 原生嵌入 Magpie 客户端侧栏（[`ui/magpie-bootstrap.html`](ui/magpie-bootstrap.html)）：

- **多账号 OAuth 自动发现与原子续期（`src/console/token-store.mjs`）**：自动发现本地 `colab-cli` 账号（支持 Linux 原生与 Windows → WSL 自动探测）并原子刷新令牌，全程不输出、不泄露密钥。
- **直连 Colab 隧道与 Jupyter Proxy 实时监控（`src/console/colab-api.mjs`）**：直连官方 `https://colab.research.google.com/tun/m/*` 接口（`ccu-info`、`assignments`、`assign`/`unassign` XSRF 握手），并实时采集 Jupyter Proxy 的 RAM/VRAM 占用与空闲倒计时。
- **4 分钟双态 WebSocket 真保活**：内核 `idle` 时发送静默执行，内核 `busy` 时仅发送轻量 `kernel_info_request`，在不打断运行中任务的前提下维持运行时活跃。
- **自动抢卡队列（`src/console/manager.mjs`）**：支持 `auto` 最高余额选号与 HTTP 429 指数退避。
- **零依赖免 TUN 代理引擎（`src/console/proxy.mjs`、`src/console/proxy-detect.mjs`）**：支持 HTTP/HTTPS/SOCKS5 + WebSocket 代理转发及本机外部代理智能探测与退让。
- **实时 SSE Web 面板与 `bridge.json` MCP 解耦（`src/console/server.mjs`、`src/console/mcp-server.mjs`）**：默认监听 `http://127.0.0.1:17865`，Stdio MCP 服务通过 `bridge.json` 与常驻控制台进程解耦通信。

```sh
# 独立启动多账号 Web 控制台（默认 http://127.0.0.1:17865）
npm run console

# 独立启动 Stdio MCP 服务（后台控制台运行时自动通过 bridge.json 桥接）
npm run mcp
```

在 Magpie 中，`autoStartConsole` 与 `enableConsoleTools` **默认均为 `false`**。如需在 Magpie 侧栏 **Colab 多账号控制台** 自动拉起本地服务，请在插件 Options 中开启 `autoStartConsole: true`（端口由 `consolePort` 控制，默认 `17865`）；如需通过 Magpie 工具入口直接调用控制台工具（`console_overview`、`console_specs`、`sniper_start`、`sniper_status`、`sniper_stop`、`runtime_keepalive`、`runtime_delete`），请显式开启 `enableConsoleTools: true`。

## 配置

完整示例见 [examples/options.json](examples/options.json)。未知配置字段会被拒绝，配置不接受凭证。

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `accounts` | `[]` | 最多 32 个按顺序排列的 `{id, home}`；唯一小写账号 ID |
| `colabExecutable` | `colab` | 通过 PATH 查找，或指定可执行文件绝对路径 |
| `wsl` | 未设置 | `{distribution, executable, profilesRoot, user?}`；Linux 绝对路径，与显式 `colabExecutable` 互斥 |
| `colabAuth` | `adc` | `adc` 或 `oauth2`，必须与 profile 登录方式一致 |
| `routing` | `sticky` | `sticky`、`highest-cu` 或 `round-robin` |
| `allowExecution` | `false` | 操作者明确允许在已有运行时执行 |
| `minComputeUnits` | `0` | 余额必须严格大于此阈值 |
| `pollIntervalMs` | `30000` | 按需余量缓存时长；`0` 表示不缓存 |
| `probeTimeoutMs` | `8000` | 单次余量子进程超时，最大 45000 |
| `executionTimeoutMs` | `30000` | 单次执行子进程超时，最大 45000 |
| `pollConcurrency` | `4` | 余量查询并发数，范围 1–8 |
| `cooldownMs` | `30000` | 临时服务错误或未知查询错误的休息时间 |
| `quotaCooldownMs` | `300000` | CU 耗尽/限流后的休息时间 |
| `authCooldownMs` | `900000` | 认证失效后的休息时间 |
| `maxCooldownMs` | `86400000` | 含 `Retry-After` 的冷却上限，需覆盖所有基础冷却时间 |
| `enableConsoleTools` | `false` | 是否在 Magpie 中启用 Colab 控制台工具（`console_overview`、`sniper_*`、`runtime_*`） |
| `autoStartConsole` | `false` | 是否随插件加载自动启动本地 Colab 控制台 HTTP/SSE 服务以供 Magpie 侧栏页面连接 |
| `consolePort` | `17865` | 本地 Colab 控制台回环监听端口（`1024`–`65535`，对应 `magpie.page.service`） |
| `consoleBridgePath` | `""` | 可选的自定义 `bridge.json` 路径，用于对接外部运行的控制台守护进程 |

时间均为整数毫秒。每个 hook 总预算 50 秒，低于 Magpie 文档的一分钟限制；执行在插件实例中串行，账号探测去重并限制并发。冷却、当前账号、事件历史仅存在于单个插件宿主进程内存，宿主重启会重置；独立 CLI/宿主进程不共享路由状态。

零付费 CU 账号默认不参加路由，即使仍可能使用免费 CPU。余额精度受官方 CLI 两位小数输出限制。

工具作用于 options 指定的整个账号组。Magpie 语言模型路由组、模型账号 allowlist 不会进一步筛选此计算工具中的账号；共享 gateway 应通过工具访问控制或独立 gateway/configuration 隔离授权范围。

## 无凭证验证

```sh
npm test
npm run check
npm run test:coverage
npm pack --dry-run
# 可选：要求本机有 Magpie，并允许下载其 Bun 宿主。
npm run test:magpie
```

Windows 下可显式开启真实 WSL mock 及 Magpie → WSL 宿主验收：

```powershell
$env:MAGPIE_TEST_WSL = "Ubuntu"
npm test
npm run test:magpie
```

测试仅在 WSL `/tmp` 创建私有临时目录和 fake CLI，无 Google 请求，结束后清理。不设置该变量时真实 WSL 集成用例跳过，其余测试正常运行。

单元与子进程测试使用 mock/fake CLI，不访问 Google 服务、凭证内容或真实运行时。覆盖多账号余量汇聚、并发轮询、缓存、零/负/未知余额、quota/auth/临时异常切换、冷却恢复、粘性路由、重放许可、取消、超时、输出上限、目录与环境隔离、过期查询竞态等。

可选宿主验收脚本会创建并清理临时 HOME/config，在里面安装本地插件，注册两个合成账号，只用 fake CLI 验证两个 CU 用量卡片，不修改日常 Magpie 配置。普通 quota loader 只在空的测试 HOME 中运行，其中的账号引用完全由测试生成。

另见[接口调研与设计](docs/RESEARCH.md)、[验证记录](docs/VALIDATION.md)及[向 Magpie 提交的清单](docs/SUBMISSION.md)。

## 许可证与贡献

本项目采用 MIT 许可证，详见 [LICENSE](LICENSE) 与第三方声明 [NOTICE](NOTICE)。欢迎在 [github.com/lele183/magpie-colab-cli-plugin](https://github.com/lele183/magpie-colab-cli-plugin) 提交 Issue 或 Pull Request。

## 致谢与借鉴（Credits）

特别感谢开源项目 **[`cyscjl/agy-colab-panel`](https://github.com/cyscjl/agy-colab-panel)**（MIT License）：

- 本项目中的 `src/console/proxy.mjs` 与 `src/console/proxy-detect.mjs` 按 MIT 协议移植改编自 `cyscjl/agy-colab-panel`（完整授权与声明见 [NOTICE](NOTICE)）。
- 多账号 Colab 控制台的多项核心设计——包括 4 分钟双态 WebSocket 真保活（`idle` 静默执行 / `busy` 仅发 `kernel_info_request`）、Jupyter Proxy 实时 RAM/VRAM 与空闲倒计时监控、GPU 自动抢卡 429 指数退避，以及基于 `bridge.json` 的 MCP 解耦架构——均深受 `cyscjl/agy-colab-panel` 启发。
