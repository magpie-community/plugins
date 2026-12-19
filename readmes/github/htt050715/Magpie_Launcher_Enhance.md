# Magpie_Launcher_Enhance

Windows 上的 Magpie 智能体启动工作台。读取 Magpie 已有配置，核实本机程序后启动；不改模型、密钥或登录，不下载应用。独立插件，零 npm 运行时依赖。

## 安装与使用

需要 Windows 10/11、Magpie、Node.js 22 或更新版本，以及要启动的智能体。先在 Magpie 设置 → 关于 → 命令行添加 PATH。

```powershell
magpie plugin add github:htt050715/Magpie_Launcher_Enhance
```

本地开发安装：

```powershell
magpie plugin add C:\path\to\magpie-launcher-enhance
```

在 Magpie 的 **Agent 页面底部**使用「Agent 快速启动」按钮，直接启动对应的桌面或终端智能体。安装缺失的程序会显示原因并禁用；已经运行的应用不会重复开启。独立的「智能体启动工作台」用于勾选“随 Magpie 启动”并保存设置，下次打开 Magpie 桌面端时执行。修改设置不会立即启动应用，运行 `magpie plugin list/add/update` 等命令不会触发自动启动。

独立运行可用 `npm start`，打开输出的本机地址。独立模式只提供手动启动。地址含本机授权凭据，请勿分享。插件加载时会将持久连接地址写到 `page/connection.js`，让 Magpie 嵌入页跳转到本地工作台。端口固定 47824。

1.1.0 起，两个嵌入入口都会完成 Magpie 页面握手并持续报告面板高度，避免宿主在 10 秒后误报未响应。程序发现与运行状态分开缓存，读取状态有超时，失败后可刷新重试，并保留未保存的自动启动选择。

## 发现与启动规则

官方发现入口为 `magpie agents` 和 `magpie ls`；当前 Magpie 的前者不接受 `--json`，后者仍返回文本，因此解析其显示名称与检测结果。DreamSkin 安装状态使用官方 `magpie plugin list --json`。不会读取智能体密钥文件，也不会执行配置里提供的命令。

启动器查 PATH、Start Menu 中不带额外参数的 `.exe` 注册入口和已知安装位置。Codex 桌面端独立于 Codex CLI，使用 `Get-AppxPackage -Name OpenAI.Codex` 返回的真实安装位置。不会把 Codex++ 或命名相似应用当作 Codex。

已提供明确映射：Claude Code、Codex CLI、Gemini CLI、Antigravity CLI、OpenCode、Pi、omp、DeepSeek Harness、VS Code、VS Code Insiders、VSCodium、ZCode、WorkBuddy AI、WorkBuddy、Tuanjie Cowork、Claude Desktop、Zed、Cursor CLI、Copilot CLI、Kimi Code、Qwen Code、Goose、Crush、Droid、Mistral Vibe。其他已配置智能体也保留行：能找到名称完全匹配的注册桌面程序就使用它；找不到时说明原因并禁用启动，不静默遗漏。

本机已实际发现可启动的 Codex 桌面端、Codex CLI、OpenCode 桌面端、Pi、VS Code、DeepSeek Harness、omp、ZCode、WorkBuddy AI。Claude Code 与 Tuanjie Cowork 的配置存在，但本次未找到可验证的程序。Tuanjie Devops 与 Tuanjie Cowork 并非同一个产品，不混用入口。安装后刷新即可重新发现。

终端智能体优先使用 Windows Terminal，否则打开 PowerShell。所有进程通过参数数组、`shell:false` 启动；npm 的已知 shim 只提取自身目录中的 JavaScript 入口，不执行 batch 文本。固定 PowerShell 脚本使用 `-File`、Base64 JSON 参数和调用运算符参数数组，不使用 `Invoke-Expression`。DSH NEXT 使用本机已有 Electron 程序和捆绑 CLI，保留现有 DSH 环境变量，默认桌面配置。

## 自动启动与状态

只接受当前插件宿主进程的祖先链中实际 `magpie.exe gui ...` 的 PID 和创建时间，作为桌面会话身份。原子会话标记保证每个实际桌面会话仅执行一次，插件重新加载、多个宿主及重复请求不会再次启动。命令行宿主即使与桌面应用同时运行也不触发。

设置和连接凭据保存在 `%LOCALAPPDATA%\MagpieLauncherEnhance`，升级或替换插件目录不会丢失。初始自动启动列表为空。已有桌面进程和启动器拥有的终端进程会被去重，正在启动的请求不重叠。终端脚本记录真实 PID/创建时间及退出结果；桌面启动响应说明请求已发送，后续刷新再根据进程更新运行状态。

每次会话先原子领取再执行；如果系统或宿主在启动中退出，本次会话不会自动重试，可手动启动。不会尝试抢占外部服务启动的同类 CLI；仅根据已验证入口及启动器终端记录去重。Windows 进程查询权限不足时会显示错误，而不是声称未运行。

## Codex DreamSkin 联动

读取 `%LOCALAPPDATA%\MagpieDreamSkin\connection-47823.json` 的本机凭据，通过固定回环地址请求 `api/connection`。启用主题时，手动/自动启动都交给 DreamSkin 的 `api/enable {}`，由其准备 CDP 并恢复主题。现有 Codex 需要重启时，手动操作显示明确确认对话框；只有确认后才提交一次性 `restartToken`。自动启动不弹窗、不强制重启，保留“需要重启”结果。已经运行且确认主题应用时跳过重复启用。

服务不可达或安装状态未知时阻止无主题启动，并指引恢复服务；只有确认未安装、插件停用或主题未启用时才直接启动普通 Codex。快捷方式按钮调用 DreamSkin `api/shortcut`，由该插件建立持久的开始菜单“Codex - DreamSkin”快捷方式。DreamSkin 未提供新 API 时须更新其插件。

## 开发与验证

```powershell
npm run check
npm test
npm start
```

测试覆盖配置发现、映射、启动参数数组、并发凭据创建、一次桌面会话启动、重叠启动保护、未知皮肤状态阻止普通启动和显式重启确认。不会真的启动智能体。UI 在真实本机能力 URL 打开后可验证刷新、设置保存、手动启动与主题重启对话框。

PowerShell 使用 `RemoteSigned`。浏览器下载 ZIP 可能带互联网来源标记；确认来源可信后，可仅对本项目的固定脚本执行 `Unblock-File .\scripts\terminal.ps1`。不会永久修改系统 ExecutionPolicy，也不会绕过组策略。

## 安全与许可

只监听 `127.0.0.1`，使用持久随机 256 位能力地址、Host/Origin 校验、固定静态资源列表与无外部脚本。Magpie 沙箱嵌入页使用 opaque `null` 来源；仅持有能力地址的此类请求得到 `Access-Control-Allow-Origin: null`，其余外站来源被拒绝。凭据文件创建权限为 `0600`，目录为 `0700`（Windows 最终访问控制继承当前用户目录 ACL），拒绝目录或文件符号链接。能力地址等同本机授权；同一账户下恶意进程不属于隔离边界。详见 [SECURITY.md](SECURITY.md)。MIT 许可。
