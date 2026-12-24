# Dream Skin for Magpie

给 Windows 上的 Codex 换整套外观的 [Magpie](https://github.com/yetone/magpie) 插件。插件自带主题管理页和社区市场，装好后会在 Magpie 侧栏出现「Codex 梦境皮肤」。

<p align="center">
  <img src="./docs/screenshot.png" alt="Dream Skin for Magpie 管理页面" width="860">
</p>

> 中文文档 · [English README](./README.en.md)

## 它解决了什么问题

Codex 本身没有主题管理入口，而且默认启动方式不会打开皮肤注入器需要的调试端口。这个插件把整条链路补齐：

1. 安装后自动部署主题引擎和内置主题。
2. 在当前用户的桌面和开始菜单创建一个 `Codex` 快捷方式。
3. 用这个快捷方式启动 Codex 时，自动带上调试端口。
4. 后台注入器连接这个端口，把所选主题应用到 Codex 窗口。
5. Codex 更新或重启后，插件会检查调试端口和注入器身份，必要时自动重建并重新连接。

你可以在 Magpie 侧栏里切换主题、恢复官方外观、编辑本地主题，或者从社区市场安装主题。

## 开始前需要什么

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10 / 11 |
| Codex | 已安装官方 Microsoft Store / MSIX 版，包名是 `OpenAI.Codex` |
| Magpie | 已安装并运行 |
| Node.js | 无需单独安装；插件使用本机已有的 Node.js，或 Magpie 自带运行时 |
| 权限 | 普通用户即可，不需要管理员 |

插件只识别官方 Store 版 Codex。直接解压的绿色版、非 Store 安装包不支持。

## 安装

### Magpie 插件市场安装（推荐）

1. 打开 Magpie → 插件 → 发现。
2. 搜索 `Dream Skin for Magpie` 或 `codex-dream-skin`。
3. 核对作者和仓库。此插件通过 GitHub 发布，Magpie 会标为「未审核」。请阅读安装提示，确认信任来源后安装并启用。
4. 打开 Magpie 侧栏里的「Codex 梦境皮肤」。

「发现」中的版本号可能暂时落后。要更新已安装的 GitHub 插件，请在「插件 → 已安装」中对该插件点「更新」，再从侧栏重新打开管理页。如果升级后操作一直提示「主题服务尚未就绪」，请先重启 Magpie。若旧版后台仍在运行，请保存工作，注销并重新登录 Windows，再打开 Magpie。

如果市场里暂时搜不到，可以直接添加 GitHub 仓库：

```text
github:Zyd-cloud/codex-dream-skin
```

### 用命令行安装

```powershell
magpie plugin add github:Zyd-cloud/codex-dream-skin
magpie plugin on codex-dream-skin
```

如果 `magpie` 不在 PATH 里，请换成 Magpie 可执行文件的完整路径。

## 第一次安装后会发生什么

插件启用后，后台 worker 会自动完成首次配置：

- 把引擎复制到 `%LOCALAPPDATA%\CodexDreamSkin\engine\`。
- 导入随插件附带的内置主题，默认应用「周青眉」。
- 在当前用户桌面创建 `Codex.lnk`。
- 在当前用户开始菜单创建 `Codex.lnk`。
- 启动后台注入器和状态监视器。

快捷方式路径会按当前用户解析，不会写死某个用户名。例如：

```text
C:\Users\<你的用户名>\Desktop\Codex.lnk
C:\Users\<你的用户名>\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Codex.lnk
```

如果桌面被重定向到 OneDrive 或其他目录，快捷方式会创建在实际桌面目录里。

快捷方式指向当前用户自己的 `%LOCALAPPDATA%\CodexDreamSkin\launch-codex-hidden.vbs`，再由它调用启动器。启动器负责：

- 等待旧 Codex 进程释放配置目录锁。
- 通过 Windows 包激活启动 Codex，保证任务栏图标正常。
- 加上 `--remote-debugging-port=9335`，让注入器能够连接。
- 如果已经有可用的调试端口，就直接复用，不重复启动 Codex。

插件每 6 小时会做一次自举检查。如果你删除了快捷方式，它会被重新创建。确实不想创建快捷方式时，在启动插件前创建标记文件：

```powershell
New-Item "$env:LOCALAPPDATA\CodexDreamSkin\no-shortcuts.flag"
```

这个标记只能阻止后续创建，不会删除已经存在的快捷方式。

## 日常使用

### 启动 Codex

请用桌面或开始菜单里新创建的 `Codex` 快捷方式启动。

直接从 Magpie 原生 Codex 入口启动通常也能在后续自动恢复，但首次使用时可能要等插件检测到没有调试端口并重建 Codex。想立刻生效，就用插件创建的快捷方式。

### 打开管理页面

在 Magpie 侧栏找到「Codex 梦境皮肤」，点击即可打开。

从 1.1.9 起，管理页优先使用 Magpie 支持的本地页面服务。通过该服务切换主题或加载预览时，插件无需反复保存选项，可避免由此触发的后台重启。服务页面的完整地址和插件目录下的 `page/connection.js` 都包含连接密钥，请勿分享。

页面顶部会显示：

- 本地主题数量
- 当前使用的主题
- Codex 和注入器状态

### 管理本地主题

| 操作 | 效果 |
| --- | --- |
| 「使用」 | 立即切换主题；Codex 不需要重启 |
| 「编辑」 | 修改名称、明暗外观、任务模式、安全区、焦点位置等 |
| 「删除」 | 删除本地主题；正在使用的主题需先切换掉 |
| 「应用皮肤」/「重新应用」 | 重新注入当前主题；Codex 已带调试端口时不会重启它 |
| 「恢复官方外观」 | 临时撤掉所有皮肤，回到 Codex 原版界面 |
| 「刷新」 | 重新读取状态并刷新预览 |

「应用皮肤」和「重新应用」会先看 Codex 当前的启动方式：

- Codex 已经带着调试端口（CDP）在运行：直接重新挂接注入器并应用主题，Codex 不重启。
- Codex 在运行但没带调试端口：先关闭这个普通实例，再以 CDP 方式重新启动 Codex，然后注入主题。界面会提示这次需要重启，耗时约半分钟。

页面顶部的 Codex 状态会显示当前属于哪一种。

### 使用社区市场

1. 点击「加载市场」。
2. 按名称或作者搜索。
3. 点击主题卡片预览。
4. 点击「安装」，插件会下载主题包、校验大小和 SHA-256，然后安装并应用。

市场目录来自 [dreamskin.cc](https://dreamskin.cc/gallery)。主题授权由各作者在 `manifest.json` 中填写；下载和使用主题时请以作者页面和包内声明为准。本插件只负责校验完整性并安装，不会改动授权信息。

## Codex 更新后自动恢复

Codex 更新后可能自己重启，并且没有带上插件需要的调试端口。插件会：

1. 检测端口是否消失。
2. 如果已有 Codex 进程稳定运行但没有调试端口，立即重建。
3. 如果 Codex 仍在启动，短暂等待后再判断。
4. 用正确参数启动 Codex。
5. 如果旧实例在正常关闭等待期内没有退出，受控结束仍属于官方 Codex 包的进程，再启动带调试端口的实例。

这一步只针对官方 Store 版 Codex，且会先等待正常退出。外部窗口管理器重新拉起普通 Codex 时，插件会再次识别并清理该普通实例。
6. 发现旧注入器还绑定着失效的浏览器身份时，替换它并重新连接。

这个过程通常不需要你手动重启 Codex。页面可能短暂显示注入器状态为「待刷新」，恢复后会自动变回正常。

## Magpie 后台重启时怎么办

插件启用期间，Magpie 的插件宿主会定期检查后台 worker，发现它退出后会尝试重新启动。页面会自动重试读取状态。后台恢复后，插件会读取已保存的操作结果，并可重试中断的刷新、市场目录和预览图请求。

对于切换、编辑、删除或安装主题等操作，后台重启后若无法确认结果，插件会避免重复执行。看到「无法确认上次操作结果」或操作超时，请等页面恢复后点「刷新」，核对当前主题和本地列表，确认未生效再重试。

## 数据放在哪里

主题、设置和后台记录默认保存在以下目录。

```text
%LOCALAPPDATA%\CodexDreamSkin\
```

常见内容：

| 路径 | 说明 |
| --- | --- |
| `engine\` | 部署后的引擎脚本和资源 |
| `themes\<id>\` | 本地主题库 |
| `active-theme\` | 当前生效的主题 |
| `images\` | 切换主题时归档的背景副本，会自动清理 |
| `paused` | 存在时表示当前为官方外观 |
| `settings.json` | 调试端口等配置 |
| `launch-codex.ps1` | 启动器脚本 |
| `launch-codex-hidden.vbs` | 无控制台启动包装 |
| `launch.log` | 启动器决策日志 |
| `plugin-autostart.log` | 插件、注入器和健康自检日志 |
| `codex-watch.log` | Codex 进程生命周期日志 |
| `state.json` | 当前 Codex 和注入器身份缓存 |
| `page-command.json`、`claims` | 页面最近提交的请求和近期操作结果 |
| `page-service.json` | 本地页面服务的连接密钥，请勿分享 |

## 卸载

1. 在插件页面点「恢复官方外观」，然后在 Magpie 中删除插件。
2. 等约两分钟，后台会确认插件已移除并退出。这个等待时间用于区分卸载和短暂的更新。
3. 可以保留本地主题和设置，方便重新安装。要彻底清理，再删除 `%LOCALAPPDATA%\CodexDreamSkin\` 和本插件创建的桌面、开始菜单快捷方式。

如果只想临时恢复 Codex 原版外观，用页面里的「恢复官方外观」即可，不需要卸载插件。

## 排查问题

先看管理页面顶部的状态。如果显示注入器「待刷新」，点一次「刷新」；如果一直不恢复，再看日志。

```powershell
$s = "$env:LOCALAPPDATA\CodexDreamSkin"
Get-Content "$s\plugin-autostart.log" -Tail 30
Get-Content "$s\launch.log" -Tail 20
Get-Content "$s\codex-watch.log" -Tail 30
```

| 症状 | 可能原因和处理 |
| --- | --- |
| 「暂时无法连接主题服务」或「主题服务尚未就绪」 | 等待页面重连。若仍未恢复或提示「主题服务连接已失效」，从 Magpie 侧栏重新打开页面，确认插件已启用。 |
| 「另一项操作正在进行」 | 等上一项操作完成后再试。若打开了多个管理页，请先在其中一个页面核对结果。 |
| 页面一直显示 `state.js 尚未生成` | 插件 worker 没启动；确认 Magpie 插件已启用，重启 Magpie 后再打开页面 |
| 皮肤没生效，状态显示 `injector=stale` | Codex 更新或重启后身份变了；点「刷新」，等待插件自动重建注入器 |
| 任务栏显示蓝色徽章图标 | Codex 没走包激活启动；用插件创建的 `Codex` 快捷方式重新启动 |
| 页面加载市场失败 | 网络不可达或 dreamskin.cc 暂时不可用；稍后点「加载市场」重试 |
| 从市场安装主题报 `找不到 "ExtractToDirectory" 的重载` | 旧版本用系统自带的解压命令，装在 PowerShell 7 的模块环境里就会失败；1.1.7 起插件自带解压实现，并让子进程只加载 Windows PowerShell 模块 |
| 页面提示「未就绪」 | 根据顶部错误提示检查官方 Store 版 Codex 和插件文件，修复后点「刷新」。首次配置失败时插件也会每分钟自动重试。 |
| Codex 关闭后打不开 | 查看 `launch.log` 中是否出现 `waiting`；启动器会等待旧实例释放配置目录锁 |

健康自检默认每 10 分钟运行一次，正常时每天只留一条基线。排查时可以临时提高频率：

```powershell
$env:CODEX_DREAM_SKIN_HEALTH_MS = "3000"
```

## 本地页面服务和调试端口

管理页服务默认只监听 `127.0.0.1:34974`。若 `plugin-autostart.log` 持续出现 `page service unavailable` 和 `EADDRINUSE`，可将该插件的 `port` 选项改为未占用的端口（1024–65535），再从侧栏重新打开页面。

Codex 调试端口默认为 `9335`，供注入器连接。可以用环境变量 `CODEX_DREAM_SKIN_PORT` 覆盖。

普通用户不需要修改端口。如果本机有其他程序占用 `9335`，先关闭那个程序，再重启 Magpie 和插件。

## 项目结构

```text
index.mjs                 Magpie 插件入口，启动页面服务并检查后台 worker
page-service.mjs          本地页面服务，提供状态、预览和操作接口
worker.mjs                长活进程：自举、守护、命令处理、状态发布和健康自检
psenv.mjs                 给子进程挑选 PowerShell 模块路径
proclive.mjs              worker 锁的存活判断
page/                     管理页面
engine/assets/            渲染资产
engine/scripts/           注入器、启动控制、自举、守护和 Codex 监视脚本
launcher/                 Codex 启动器和无窗口包装
themes/                   随插件附带的内置主题
docs/screenshot.png       README 截图
tests/                    无头浏览器测试与引擎回归测试
```

管理页在 Magpie 的沙箱 iframe 中打开。Magpie Web 通过自己的代理访问本地页面服务。初始页面未取得服务连接信息时，仍可通过 `state.js` 读取状态、通过 `options.request` 提交命令。该兼容方式在 Windows 上可能触发插件宿主重启。

## 许可证

[AGPL-3.0-only](./LICENSE)。第三方代码与修改说明见 [THIRD_PARTY.md](./THIRD_PARTY.md)。

本项目与 OpenAI 无关联。
