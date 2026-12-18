# Antigravity · native + magpie

简体中文 | [English](README.en.md)

`magpie-agy-native` 是一个 [magpie](https://github.com/yetone/magpie) 插件，把 magpie 里的模型追加进 Antigravity 自带的模型列表，桌面 App 和终端里的 `agy` 都适用。

- Antigravity 保持 Google 登录，Google 的模型一个不少。
- magpie 的模型排在 Google 模型后面，可以在模型选择器里直接选，也能担任 Orchestrator 的编排模型和执行模型。
- Antigravity 无需修改或重新签名，可照常更新。

> [!IMPORTANT]
> **0.1.17 的凭据与隐私说明**
>
> - 旧版的「读取凭据」告警来自 Windows 启动脚本复制全部环境变量。0.1.17 改为按需传递。插件不查系统钥匙串、Google 登录凭据文件、服务商密钥库或 Antigravity 设置文件。
> - **Google 登录令牌会经过本地端点的内存**，用于转发到指定的 Google Cloud Code 服务。插件不把令牌写入文件、日志或发给 magpie。混用模型时，对话历史和安全检查的内容仍可能发给 Google。
> - **本机回环网关免密**。插件不取用、保存或发送 magpie 提供的本机网关 Key。非回环地址（包括部分 WSL 环境）仍需保存和发送网关 Key。强制本机认证的网关暂不兼容。
> - 在 macOS 和 Linux 上，默认 `shell=all` 会读写整份 Shell 配置，**文件里的密钥也会随之读入内存**。只有开启 `backupProfiles` 才会备份原文件。如需完全禁止插件读写 Shell 配置，请在启用前选 `shell=off`。从自动模式切换时，先保持原选项并关闭 Agents 页的插件行，等旧配置块或 Windows 易失变量移除后再改为 `off` 并重新启用。[查看升级步骤与数据清单](#隐私)。

## 适合谁

- 你在用 Antigravity，同时在 magpie 里接了别的模型（API Key、订阅、路由组），想在 Antigravity 里直接用。
- 你用过 magpie 内置的 Antigravity 接入（网关模式），但不想丢掉 Google 登录。网关模式下 Antigravity 不再连 Google，Google 自己的模型，以及 `/boost`、`/teamwork` 等账号功能都会消失。
- 你希望长对话按模型真实的上下文窗口压缩，而不是被卡在 256K。

支持 macOS、Linux 和 Windows。整条链路在 macOS 和 Windows 上验收过；Linux 上，插件自己的部分在 GitHub Actions 和服务器上验证过，还没配合 Antigravity 跑过，见[需要注意什么](#需要注意什么)。

0.1.13 起，Google 流量改用 Go 转发，修掉了旧版 Bun 的 TLS 和附加请求头差异；仍不能保证 Google 把它当作原版客户端，具体边界见[需要注意什么](#需要注意什么)。

## 如何快速开始

请先安装 Antigravity 和 magpie，并保持 magpie 运行。0.1.16 在 macOS 上用 agy 1.6.0、magpie 0.1.6482 和本地模拟模型验证了对话、工具、路由组与协作。桌面端核对了 Antigravity 2.41.3 的环境变量与目录接口，完整桌面流程上次验收于 2.36.0。

1. 如果 magpie 的 **Agents** 页里，内置的 **Antigravity** 那一行是打开的，先关掉它。
2. 安装插件。`magpie` 不在 PATH 里时，macOS 上改用 `/Applications/magpie.app/Contents/MacOS/magpie`，Windows 上是 `magpie.exe`：

   ```sh
   magpie plugin add github:hina1016/magpie-agy-native
   ```

   连不上 GitHub 的话，可以先把仓库下载到本地，再用 `magpie plugin add <本地路径>` 安装。

3. 在插件选项里确认 Shell 模式。若不允许访问 Shell 配置，请先将 `shell` 设为 `off`。再到 **Agents** 页打开 **Antigravity · native + magpie**。
4. 自动模式下重启 Antigravity，使用 `agy` 时新开终端。手动模式请按[隐私](#隐私)中的步骤设置 `CLOUD_CODE_URL`。
5. 打开 Antigravity 的模型选择器，Google 模型后面就是 magpie 的模型，带 `magpie` 标签。在终端里，可以用 `agy models` 查看列表，用 `agy --model magpie-…` 指定模型。

**换注入的模型**：在 Agents 页这一行的「模型列表 → 筛选」里勾选，然后重启 Antigravity。

**看每一轮用了哪个模型**：

```sh
tail -f ~/.config/magpie/agy-native/daemon.log
```

Windows 上（PowerShell）：

```powershell
Get-Content -Wait "$HOME\.config\magpie\agy-native\daemon.log"
```

## 功能

- **追加，不替换**：Google 下发的模型条目原样保留，magpie 的模型带 `magpie` 标签排在后面。有推理档位的模型，和 Gemini 一样带档位子菜单。
- **通过 magpie 网关调用模型**。服务商、订阅、路由组、故障转移、用量统计和隐私脱敏按 magpie 的配置生效。图片附件已验证能传到模拟服务商，识别效果取决于模型。
- **按真实窗口压缩上下文**：magpie 模型的压缩点跟着模型自己的上下文窗口走，不受 Antigravity 给 Google 系模型设的 256K 上限。例如窗口 92.2 万、输出 12.8 万的模型，约到 79 万 token 才压缩。
- **Orchestrator**：magpie 模型可以选作编排模型，也可以选作执行模型；也能和 Google 模型混搭，比如 Gemini 规划、magpie 模型执行。
- **终端里的 `agy` 同样生效**。
- **不改 App**：不修改、不重签 Antigravity，它照常自动更新。自动模式下，关闭插件行并重启客户端后即可直连 Google。手动模式下请先移除自己设置的 `CLOUD_CODE_URL`。
- **省心**：本地端点是一个独立进程，magpie 的插件宿主重启不影响它；插件更新后，会自动换成新版本的端点，正在进行的请求不受影响。

### 协作和推理档位

- **Orchestrator** 在同一会话里先规划再执行。桌面端在「设置 → 模型 → Orchestrator」里选，终端在 `/model` 中选 Orchestrator，按 Tab 分别设置 Planner、Executor 和各自的档位。两个角色选完全相同的模型与档位时，agy 会直接使用单个模型。用 `--settings` 时，`orchestrator.planner` 和 `orchestrator.executor` 请填 `agy models` 第二列的完整显示名（含档位）。实测 agy 1.6.0 在这里填第一列 ID 可能用回默认的 Google 组合。普通 `--model` 仍可使用 ID。
- **`/swarm`** 可让工作代理并行运行，并从已列出的模型中为它们单独指定模型。**`/boost`** 由客户端调度子代理。两者都不受 `orchestrator` 选项控制。
- **`/teamwork`** 原生设置可能强制子代理使用 Google 模型。希望子代理能继承父模型时，在插件选项里把 `teamwork` 改为 `inherit`，然后重启客户端。这个选择也影响使用 Google 父模型的会话，可能改变费用和配额消耗。它只在服务端已开放 Teamwork 且返回对应开关时生效。明确指定的其他模型、客户端的安全检查和摘要仍可能使用 Google。协作功能的可用性由账号和客户端决定，各代理会各自产生用量。
- **推理档位**。magpie 0.1.6482 的 Gemini 网关跨协议转发时会把 `none` 和 `minimal` 当作 `low`，把 `ultra` 当作 `max`。0.1.16 起隐藏这三个档位。若仅有这些档位，保留一个按模型默认设置运行的入口。旧会话若选过隐藏档位，请重新选一次模型。`persistent` 仅在支持该档位的服务商上按原义生效，其他路由可能使用最高可用档位。

### 选项

在插件页点「选项」修改。也可以先用 `magpie plugin list` 查看安装标识，再用 `magpie plugin options "<安装标识>"` 查看当前配置。本地安装时，标识是插件目录的完整路径。magpie 0.1.6482 用 `magpie plugin options "<安装标识>" '{…}'` 写入时会替换整组选项，请一并保留想继续使用的自定义设置。

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `port` | `47390` | 本地端点的端口，只监听 127.0.0.1。 |
| `shell` | `all` | `all` 用于 App 和交互式终端，`app` 仅用于 App。Windows 上两者都会设置用户易失环境变量。`off` 完全停止读写和清理 Shell 配置，Windows 上也不管理该变量。 |
| `backupProfiles` | `false` | 仅在 macOS 和 Linux 的自动模式生效。设为 `true` 才会在首次添加配置块前备份已有文件的完整内容，包括其中可能存在的密钥。 |
| `maxEntries` | `120` | 最多注入多少个条目，每个推理档位算一个。 |
| `orchestrator` | `both` | magpie 模型可担任的角色有 `both`（编排和执行）、`executors`（只执行）、`off`（都不参与）。 |
| `teamwork` | `native` | `native` 原样保留 Teamwork 的模型选择，`inherit` 允许子代理继承父模型。 |
| `upstream` | `https://daily-cloudcode-pa.googleapis.com` | 仅允许指定的 Google Cloud Code HTTPS 地址接收登录令牌。其他远程地址会被拒绝。 |
| `proxy` | 空 | 连接 Google 的 HTTP(S) 代理，留空使用 `HTTPS_PROXY`。无效的代理会阻止转发。请勿将带密码的 URL 粘贴到日志、截图或问题报告中。 |
| `apiProvider` | `API_PROVIDER_OPENAI_RESPONSES_VERTEX` | 注入条目声明的 apiProvider。改成 Google 系的值，会重新受 256K 上限约束。 |

## 需要注意什么

- **平台**：此前版本在 macOS（Apple Silicon）和 Windows 11 上验收过。0.1.17 在 macOS 上验证了本机免密调用和用量上报，新的 Windows 启动流程尚未在 Windows 真机复测。在 Windows 上，Antigravity App 2.37.0 列出了 magpie 的模型，Google 的回合和 magpie 的回合都正常。Linux 上只在服务器上配合 magpie 跑过插件这一侧（端点、shell 配置块、经端点转给 magpie 的请求都正常），还没配合 Antigravity 用过。三个平台上，GitHub Actions 都用 node 和 magpie 用的 Bun 跑全部测试，也验证插件依赖的系统行为：同一端口只能有一个端点，端点不随 magpie 的插件宿主退出，Windows 的易失环境变量能传给之后启动的程序。WSL 没试过。遇到问题欢迎提 issue。
- **依赖未公开的机制**：改道靠的是 Antigravity 语言服务认的环境变量 `CLOUD_CODE_URL`。Google 没有公开这个变量，新版本可能会去掉。去掉之后，插件只是不再生效，Antigravity 本身照常可用。
- **与网关模式互斥**：magpie 内置的 Antigravity 那一行（网关模式）开着时，Antigravity 不连 Google，插件也就无从追加。
- **会改 shell 配置**（macOS、Linux）：
  - 打开这一行时，插件会在登录 shell 的配置文件（zsh 是 `~/.zshrc`）里写入一段带标记的代码。Linux 上用 bash 时还会写入 `~/.bashrc`，因为 Linux 终端开的 bash 只读它。`all` 在交互式 Shell 里运行这段代码，`app` 仅在 Antigravity 读取环境时运行。代码用 curl 或 wget 检查本地端点，响应里有插件名称才导出 `CLOUD_CODE_URL`。这项检查无法验证本机程序的真实身份。
  - 默认仅记录受管理文件的文件名和插件新建文件的空标记。开启 `backupProfiles` 才会把原文件复制到 `~/.config/magpie/agy-native/backups/`。
  - 关掉这一行时，这段代码会被删掉，文件恢复成写入前的样子。配置文件如果是插件新建的，删完变空后整个文件也会删掉。
  - 在这一行开着时直接删除插件，本地端点会在两分钟内自己删掉这段代码。如果那时端点没在运行，请手动删掉 `# >>> magpie agy-native >>>` 到 `# <<< magpie agy-native <<<` 这两行及其之间的内容，它可能在 `~/.zshrc`、`~/.bash_profile`、`~/.bash_login`、`~/.profile`、`~/.bashrc` 或 `~/.config/fish/config.fish` 里。删掉之前，这段代码也不会生效，因为端口上已经没有本插件的端点。
  - 以上自动写入和清理只适用于 `all` 和 `app`。`off` 不读取、备份或删除 Shell 配置，也不会清理以前留下的配置块。
- **会改用户环境变量**（Windows）：
  - 在自动模式下，插件会在当前用户的 `HKCU\Volatile Environment` 设置 `CLOUD_CODE_URL`，仅在本地端点在线并通过检查后设置。关闭插件行、端口被其他程序占用或端点退出时，插件会移除自己设置的值。`off` 保留现状，不读写这个注册表变量。
  - 设置之后启动的程序都能看到它，包括新开终端里的 `agy`；已经在运行的程序看不到，所以要重启 Antigravity。`shell` 设为 `app` 也一样，Windows 上没法只对 App 生效。
  - Windows 在注销时清空这个键，重启后不会残留。`setx` 写的 `HKCU\Environment` 不会被改动。
  - 端点意外退出、magpie 又没在运行时，这个变量会留到 magpie 下次检查（每 30 秒一次）或你注销为止，这期间新启动的 Antigravity 连不上 Google，打开 magpie 就会恢复。也可以手动删除：`Remove-ItemProperty 'HKCU:\Volatile Environment' CLOUD_CODE_URL`。
- **改动要重启才生效**：打开或关闭这一行、调整注入的模型之后，都要重启 Antigravity；`agy` 要新开终端。
- **本地端点承载 Antigravity 的全部 Google 流量**：所有请求都经过 `127.0.0.1:47390`。只要这一行开着、magpie 在运行，端点退出后插件会把它重新拉起。端点不在的那段时间，已经开着的 Antigravity 连不上 Google，重启 Antigravity 就能恢复直连。
- **退出 magpie 时端点不退出**：已经开着的 Antigravity 照常使用 Google 的模型，magpie 的模型要等 magpie 回来才能用。magpie 退出 2 分钟以上、并且 30 分钟里没有任何请求（说明 Antigravity 也关了）时，端点会退出。自动模式还会移除配置块或 Windows 易失变量，再打开 magpie 时恢复。手动模式下请自行管理 `CLOUD_CODE_URL`。电脑睡眠的时间不计入这两个时长。
- **更新插件时**（`magpie plugin update`）：新版本的端点先启动，等旧端点手上的请求都跑完才接手，正在进行的任务不会被打断。如果 30 分钟里始终有请求在进行，旧端点到时也会让位，那时还没完成的请求会中断。
- **协作开关**。Google 下发的 `use-aicode-mendel` 会让客户端改从 AICode 刷新开关。为了在刷新后保留 Orchestrator 名单或 Teamwork 继承设置，插件在应用这些配置时将它设为 false，让刷新继续走 Cloud Code。`teamwork=inherit` 还会将 `disable-teamwork-forced-flash-model` 设为 true。Google 能看到刷新路径的差异。若要完全保留原生开关，请同时使用 `orchestrator=off` 和 `teamwork=native`。
- **账号风险**：
  - 0.1.13 起，Google 请求由随包附带的 Go 1.27.4 客户端转发，而不是旧版 Bun 的 `fetch`。Go 不再自动加 `Accept: */*`、`Connection: keep-alive` 等头；TLS 使用 Go 的 `crypto/tls`，ALPN 限定为 HTTP/1.1。在本机 Antigravity 2.36.0 的隔离 HTTPS 采样中，密码套件、曲线、签名算法、TLS 扩展顺序与原版一致。原版用 Google 内部的 Go 1.28 构建，本插件用公开 Go 1.27.4，不能保证其他版本、平台或代理下也一致。
  - 缺少对应平台的 Go 二进制或启动失败时，会回退到旧 Bun 转发，日志和健康检查会明确显示 `bun-fallback`；这时旧版 TLS 和附加请求头差异仍在。Go 进程已经接手的请求失败时不会改由 Bun 重放。
  - 请求体和 Antigravity 带的请求头仍原样交给 Google，但 Go 会按 `net/http` 的规则重排普通请求头，不会保留 Bun 的任意顺序。
  - 在同一个会话里混用模型时，Google 还会看到不是它的模型生成的回合（见[隐私](#隐私)）。
  - 所以 Google 能分辨出这套组合和原版客户端，不能保证不被识别或限制。是否使用、是否符合服务条款，请自行判断。
- **注入数量有上限**：默认最多注入 120 个条目。另外，magpie 默认只给这一行开放一部分模型，可以在 Agents 页调整。

## 隐私

### 升级和手动运行

1. 如果以前用过自动模式，**先关闭 Agents 页的插件行，再改 `shell=off`**。这给原来的自动模式一次机会移除旧配置块，Windows 上也能清除原来的易失变量。已经切换的用户可手动检查[需要注意什么](#需要注意什么)列出的标记。已启动的程序请重新打开。
2. 旧版 `agy-native.json` 可能仍有本机 `gatewayKey` 字段。新端点加载旧文件时忽略它，magpie 下次同步这行配置时会移除插件以前写入的字段。旧的 Shell 备份保留在原处，可能包含个人配置和密钥。请检查后自行决定是否保留，勿公开分享。
3. 使用 `off` 时，确认本地端点已运行后，把 `CLOUD_CODE_URL` 传给要使用的客户端。例如在 macOS 或 Linux 终端运行 `CLOUD_CODE_URL=http://127.0.0.1:47390 agy models`，仅对这一条命令生效。桌面端需要在启动时获得相同的变量。若更改端口，请替换示例中的端口。停用时也请移除自己设置的变量。

### 为什么旧版会显示「读取凭据」

magpie 的[插件检查](https://github.com/yetone/magpie/blob/v0.1.6651/internal/library/plugin_scan.go#L18-L49)会检查包中各平台的代码。旧版 Windows 启动脚本为子进程复制整个环境，命中了[环境变量检查规则](https://github.com/yetone/magpie/blob/v0.1.6651/internal/skillscan/scan.go#L847-L861)。0.1.17 按用途只传递指定的系统路径、临时目录、证书、代理和插件运行参数。用这版规则复查发布包，凭据告警为 0。检查结果仍会列出网络请求和六个原生转发器，运行时只启动与当前平台匹配的一个。静态检查无法证明程序的全部运行行为。

### 认证和数据流

- magpie 的 Agent 接口会提供网关地址和 Key。插件通过 User-Agent 标识[本机调用](https://github.com/yetone/magpie/blob/v0.1.6482/docs/integrating.md#L44-L56)，不会取用本机 Key。若启用了新版 magpie 的「本机也需要密钥」，生成和用量上报都可能返回 401，插件不会尝试读取本机密钥补发。非回环连接需使用 magpie 提供的授权，请优先使用可信的 HTTPS 网关。
- Google 登录由客户端管理。允许的上游包括 `daily-cloudcode-pa.googleapis.com`、`cloudcode-pa.googleapis.com` 和 `daily-cloudcode-pa.sandbox.googleapis.com`、`autopush-cloudcode-pa.sandbox.googleapis.com`，均要求 HTTPS。若旧版 `upstream` 指向其他远程地址，升级前请改回默认值，否则 Google 转发会返回 502。测试用的回环上游拒绝带登录头的请求。转发器不跟随重定向。
- 自动模式读取 Shell 配置内容以维护带标记的块。文件未变化时，定期检查只核对文件属性。旧版升级后可能需要一次检查来定位旧块。插件不再打开 Antigravity 设置文件来判断网关模式，请自行确认内置接入已关闭。
- 插件设置的代理仅用于 Google 请求。使用带认证的代理时，端点通过插件专用的环境变量接收代理地址和认证信息，再通过标准输入传给 Go 转发器。可查看进程环境的本机程序也可能看到它。插件不把它写入自己的选项文件、进程命令行、日志或健康检查响应。填入 magpie 插件选项的值仍可能由 magpie 保存。

**magpie 模型的请求**：只发给 magpie，再由 magpie 发给你配置的服务商。这些请求不经过 Google，也不带你的 Google 令牌。如果你开启了 magpie 的隐私脱敏，同样会生效。

**Google 模型的请求**：经本地端点转发给 Google，请求体不做改动（连接上的差异见[需要注意什么](#需要注意什么)里的账号风险），端点不记录内容。

插件开启时，`generateContent` 和 `streamGenerateContent` 返回的 `usageMetadata` 会计入 magpie 的用量。0.1.16 起，桌面端和 CLI 的 Google 请求分别记在 `antigravity` 和 `agy`，来源为 `reported`，方便 magpie 按时间和 token 数匹配本地会话记录。旧版 `agy-native` 上报和历史重复记录不会被改写。无法匹配时，查看 Google 用量可单独筛选 `reported`。magpie 只估算金额，不扣网关 key 的预算。缺少用量时跳过，上报失败不会重发生成请求。

端点上报时间、耗时、状态码、客户端类别、模型、推理档位、token 数和去重用的请求 ID（缺失时用请求体的 SHA-256 摘要）。不发送提示词、回复正文、会话 ID 或 Google 令牌。原始模型 ID 保存在 `req`，旧网关拒收该字段时省略。请求类型仍可在 `daemon.log` 查看。

**仍会发给 Google 的内容**：下面两种情况来自 Antigravity 自身，和本插件无关。

- 同一个会话里切回 Google 模型时，整段历史（包括 magpie 模型的回合）都会发给 Google。
- Antigravity 的安全检查会发送最近几步操作的摘录。客户端也可能向 Google 请求会话摘要。

**本地保存的文件**：

| 路径 | 内容 |
| --- | --- |
| `~/.config/magpie/agy-native.json` | magpie 写入的开关状态、网关地址和模型列表。仅非回环网关需要 Key。 |
| `~/.config/magpie/agy-native/options.json` | 后台进程启动选项，省略代理地址。 |
| `~/.config/magpie/agy-native/control.token` | 插件自建的本地管理令牌，用于端点退出和更新。请勿分享。 |
| `~/.config/magpie/agy-native/profiles.json` | 自动模式下管理的 Shell 配置文件名，不含文件内容。 |
| `~/.config/magpie/agy-native/daemon.log` | 端点日志：每一轮用了哪个模型、耗时和 token 数，以及拒绝某个请求时是因为哪个请求头；不记请求头的值、对话正文或令牌。 |
| `~/.config/magpie/agy-native/placeholders.json` | 模型 ID、归属摘要与占位编号，防止筛选同名模型时选错。旧编号有歧义或编号池用尽后被回收时，需要重新确认选择。 |
| `~/.config/magpie/agy-native/signature-vault.json` | 按会话和模型隔离的工具调用推理签名，最多 5000 条索引。载入、读写时清理满 30 天的记录。归属不明的旧签名不再恢复。 |
| `~/.config/magpie/agy-native/backups/` | 标识插件新建文件的空标记、用户主动开启的完整备份和旧版留下的备份。 |

Windows 上 `~` 是 `%USERPROFILE%`。

本地端点只监听 `127.0.0.1`，并检查以下请求特征。
- Host 必须是 `127.0.0.1:端口` 或 `localhost:端口`；
- 带 `Origin` 或任何 `Sec-Fetch-*` 请求头的请求（浏览器发出的）会被拒绝；
- 生成请求还必须是 `Content-Type: application/json`。

这些检查会拒绝常见浏览器请求。其他本机程序也可能发出符合条件的请求，请只在可信的本机环境使用。管理接口另需本地令牌。

## 许可证

[MIT](LICENSE)。

- 灵感来自 [AGY Lab](https://github.com/Fanch-hui/agy-lab)：在语言服务和 Google 之间放一个本地端点，在模型目录里追加条目，再接管这些条目的生成请求。本项目没有使用 AGY Lab 的代码。
- 两者做法不同。AGY Lab 重新打包并签名一份 App，修补语言服务和界面。本项目不改 App：用 `CLOUD_CODE_URL` 改道，用条目的 `apiProvider` 避开 256K 上限，用实验开关加入 Orchestrator 名单，模型由 magpie 提供。详见 [NOTICE.md](NOTICE.md)。
- 插件图标是 Antigravity 的标志，取自 magpie 自带的图标（MIT）；标志本身归 Google 所有。
- Antigravity、agy 和 Google Cloud Code 是 Google 的产品。本项目与 Google、magpie 的作者以及 AGY Lab 均无关联。
