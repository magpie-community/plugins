# magpie-agy-byom

在 Google Antigravity 的模型选择器里，直接选用本机 Magpie 网关提供的模型。插件在 Magpie 中显示为 **Antigravity Bridge**，保留原生 Google Gemini 模型、登录状态和配额信息，子智能体与 `/swarm` 仍由 Antigravity 管理。

## 一键安装

如果你用过改名前的版本，请先[用旧版撤销配置](#从旧版升级)，再安装新版。

**Magpie 图形界面**　Plugins → Discover → Have one in mind? → Install → `wm26hua/magpie-agy-byom`

在 **Discover** 页留空搜索框，点击 **Have one in mind?** 下的 **Install**，粘贴 `wm26hua/magpie-agy-byom` 并确认。全程无需打开终端。

也可以用 Magpie 命令行安装，两种方式任选其一。

```sh
magpie plugin add wm26hua/magpie-agy-byom
```

## 安装后三步启用

请先完全退出 Antigravity，启动本机 Magpie 网关，并确认至少有一个聊天模型可供智能体使用。本插件按 Magpie v0.1.6571 的插件接口开发，使用 Magpie 的 Bun 宿主运行，无第三方 npm 依赖，无需单独安装 Node.js 或启动后台服务。

1. **打开插件开关。** 在 Magpie 的 **设置 → 插件（Settings → Plugins）** 中启用 **Antigravity Bridge**。如果 **自动配置 Antigravity 环境** 未勾选，请勾选并保存。打开本机的[只读状态页](http://127.0.0.1:3426/)即可确认桥接服务是否已启动。
2. **连接智能体。** 在 **智能体（Agents）→ Antigravity Bridge** 中选择 **Magpie**，点击 **连接（Connect）**。注意区分名称相近的内置智能体 **Antigravity**。
3. **重新启动 Antigravity。** 新建对话，打开模型选择器，选择 Magpie 模型或原生 Gemini 模型。

日常使用时先启动 Magpie，再打开 Antigravity。对话期间请保持 Magpie 运行。桥接服务只监听本机的 `127.0.0.1:3426`，模型请求和状态页共用这一个端口。Magpie 网关默认使用 `3425`。

### 如果模型没有出现

- **状态页打不开**　确认插件开关已打开，`3426` 端口没有被其他程序占用。保存设置后若插件尚未重新加载，可重启 Magpie。
- **缓存模型数为 0**　桥接服务首次收到模型查询后才会填充缓存。打开模型选择器，再刷新状态页。状态页显示“运行中”只表示桥接服务已启动。
- **缺少某个模型**　在 Magpie 中检查该模型是否已共享给 **Antigravity Bridge**，并确认智能体已连接。更名或调整共享范围后，Magpie 会自动同步。等缓存过期后再打开模型选择器。

## 插件设置

在 **设置 → 插件 → Antigravity Bridge** 中修改并保存。Magpie 重新加载插件后设置生效。更改环境配置后，请完全退出并重新打开 Antigravity。面板中的 **复制只读状态页地址** 可用于在浏览器里查看运行状态。

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| Magpie 网关端口 | `3425` | 与本机网关端口一致，范围为 `1024` 至 `65535`，保留端口 `3426` 除外 |
| 请求超时 | `120000` 毫秒 | `5000` 至 `600000` 毫秒，包含流式响应时间 |
| 模型列表缓存时间 | `15000` 毫秒 | `1000` 至 `300000` 毫秒，过期后在下次查询时刷新 |
| 自动配置 Antigravity 环境 | 开启 | 对应 `autoConfigureShellHook`。取消勾选并保存后，插件会在重新加载时撤销环境配置 |

### 各系统会改动什么

连接智能体后，Magpie 在 Antigravity 设置中管理 `magpie-agy-byom/` 开头的模型条目和连接标记 `magpieAgyByomConnected`。即使共享列表暂时为空，标记也会保留，便于继续同步。断开连接时，Magpie 会恢复原有设置。

自动配置开关单独控制启动环境。插件通过 `CLOUD_CODE_URL` 和 `GOOGLE_GEMINI_BASE_URL` 将 Antigravity 的请求指向本机桥接服务。

| 系统 | 自动配置方式 | 撤销方式 |
| --- | --- | --- |
| Linux、macOS | 需要 `curl` 和可写的登录配置文件。插件在 zsh 的 `~/.zlogin`、bash 已有的 `~/.bash_profile` 或 `~/.profile` 中加入带标记的代码块。仅当 Antigravity 读取启动环境且桥接服务在 0.5 秒内通过健康检查时，才会设置变量。 | 取消勾选并保存，重新加载插件后移除启用标记和登录代码块，保留备份。 |
| Windows | 通过 Windows PowerShell 修改 `HKCU\Environment` 下的当前用户环境变量。该用户随后启动的其他程序也可能继承这些值。 | 取消勾选并保存，或让插件正常退出。插件会恢复仍由它管理的变量，保留外部修改。已有终端可能沿用旧值，请从开始菜单或资源管理器重新打开 Antigravity。 |

详见[环境配置与恢复](./DESIGN.md#环境配置与恢复)，其中也说明了如何处理旧版 `AICODE_ENDPOINT_URL` 设置。

### 从旧版升级

新版使用独立的状态目录，无法读取旧版的恢复记录。请先完全退出 Antigravity，保留旧版和备份，按以下顺序操作。

1. 保持旧版插件启用，取消勾选 **自动配置 Antigravity 环境**，点击 **保存设置**，等待插件重新加载。
2. 在 **智能体（Agents）** 中断开 **Antigravity Bridge**。
3. 如果曾用旧版命令行手动写入环境或模型设置，请退出 Magpie，再用**旧版命令行**执行 `rollback`。智能体仍连接时，旧版命令行会跳过模型回滚。

确认旧版已撤销配置后再升级，按[启用步骤](#安装后三步启用)重新配置环境并连接智能体。

### 暂停使用或卸载

- **临时停用**　关闭插件开关。Magpie 会断开智能体连接、还原其管理的设置并停止桥接服务。Linux 和 macOS 会保留登录代码块，服务离线时它不会改写环境。重启 Antigravity 后即可继续使用原生模型。再次启用时，请重新连接智能体。
- **卸载插件**　先保持插件开启，取消勾选 **自动配置 Antigravity 环境** 并保存。等插件重新加载后，在 **Agents** 中断开 **Antigravity Bridge**，再到插件设置中卸载并重启 Antigravity。请妥善保管 `~/.config/magpie-agy-byom/backups/` 中的登录配置备份，其中可能含有私人信息。
- **Windows 异常退出后恢复**　断电或强制结束进程可能使变量仍指向离线的桥接服务。重新启动 Magpie 并启用插件，取消勾选自动配置选项后保存。开发者也可关闭 Magpie，在源码目录用 Node.js 22 或更高版本运行 `node ./bin/magpie-agy-byom.mjs rollback`。恢复后请重新启动 Antigravity。

## 数据与安全

- 原生模型、账号和会话请求继续发往 Google。选择 Magpie 模型时，提示词、附件和工具调用数据会经本机网关发送给所选的模型服务商。请先确认该服务商适合处理这些数据。
- 转发到 Magpie 时，桥接服务会过滤 Google 的授权头、Cookie、API 密钥和其他专用请求头，查询参数只保留 `alt=sse`。桥接服务本身不执行工具。
- 状态页只显示本机地址和统计数字，无脚本、无操作按钮、无跨域访问权限。桥接服务不对本机进程进行身份验证，其他本机程序也可能发起请求、消耗配额。请勿把端口转发到外网。

## 开发与测试（可选）

从源码安装时，在仓库的上级目录运行 `magpie plugin add ./magpie-agy-byom`，并保留源码目录。以下命令在仓库根目录运行，需要 Node.js 22 或更高版本。

```sh
npm test
npm run smoke -- --skip-live-gen
```

`npm test` 使用临时用户目录和本机模拟服务。第二条命令使用模拟的 Google 服务，读取真实的 Magpie 模型列表，跳过实际生成。**直接运行 `npm run smoke` 会向模型服务商发送三次真实生成请求，可能消耗配额。**

运行 `node ./bin/magpie-agy-byom.mjs doctor --json` 可检查网关、桥接服务、环境配置和智能体连接标记。该命令只读，不会修改配置。若要单独调试桥接服务，请先停用插件，再运行 `npm start`。`start` 和 `doctor` 均可用 `--magpie-url` 指定本机网关地址。

命令行可通过 `MAGPIE_AGY_BYOM_HOST` 和 `MAGPIE_AGY_BYOM_PORT` 指定桥接服务的回环地址和端口。插件智能体写入的模型地址始终使用 `127.0.0.1:3426`。

`apply` 和 `rollback` 只配置或恢复启动环境，均支持用 `--dry-run` 预览。模型设置由 Magpie 在智能体连接期间管理。运行 `node ./bin/magpie-agy-byom.mjs help` 查看全部命令，输出字段见[开发者命令行](./DESIGN.md#开发者命令行)。

## 致谢与参考项目

- **[minhdevtry/agy-byom](https://github.com/minhdevtry/agy-byom)** 是本项目的主要灵感来源。`v1internal` 模型列表合并、`MODEL_PLACEHOLDER_M*` 槽位分配、Cloud Code 与 `gemini-api://` 双入口路由，以及跨平台设置 `CLOUD_CODE_URL` 的方案均参考了该项目。
- **[yetone/magpie](https://github.com/yetone/magpie)** 提供本机 AI 网关和原生插件运行环境，包括 `agent`、`panels` 与 Bun `main` 宿主。
- **[google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)** 的客户端实现为 Cloud Code `v1internal` 请求、响应及服务器发送事件（SSE）的格式提供了参考。
- **[NoeFabris/opencode-antigravity-auth](https://github.com/NoeFabris/opencode-antigravity-auth)** 为 `fetchAvailableModels` 接口的请求和响应结构提供了参考。

## 许可证

[MIT](./LICENSE) © 2027 wm26hua
