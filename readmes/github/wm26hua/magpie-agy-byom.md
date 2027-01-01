# magpie-agy-byom

**magpie-agy-byom** 是一款 Magpie 插件，让你在 Google Antigravity 的模型选择器里直接使用本机 Magpie 网关提供的模型。原生 Gemini 模型、Google 登录状态和配额信息都会保留，子智能体与 `/swarm` 仍由 Antigravity 管理。

## 一键安装

在 Magpie 中打开 **Plugins → Discover**，留空搜索框，点击 **Have one in mind? → Install**，粘贴 `wm26hua/magpie-agy-byom` 并确认。

插件随 Magpie 的 Bun 宿主运行，无需另装 Node.js 或启动后台服务。喜欢用命令行的用户也可以运行 `magpie plugin add wm26hua/magpie-agy-byom`。

## 安装后三步启用

请先完全退出 Antigravity，启动本机 Magpie 网关，并确认至少有一个聊天模型可供智能体使用。

1. **启用插件。** 打开 **Settings → Plugins → magpie-agy-byom**，启用插件。确认已勾选 **自动配置 Antigravity 环境**，如有更改请保存。打开[只读状态页](http://127.0.0.1:3426/)确认服务已启动。
2. **连接智能体。** 打开 **Agents → magpie-agy-byom**，选择 **Magpie**，点击 **连接（Connect）**。列表中的 **Antigravity** 是 Magpie 内置的另一个智能体。
3. **重新启动 Antigravity。** 新建对话，打开模型选择器，选择 Magpie 模型或原生 Gemini 模型。

日常使用时先启动 Magpie，再打开 Antigravity。对话期间请保持 Magpie 运行。magpie-agy-byom 仅监听本机的 `127.0.0.1:3426`，模型请求和状态页共用这个端口。Magpie 网关默认使用 `3425`。

### 如果模型没有出现

- **状态页打不开**　确认插件开关已打开，`3426` 端口没有被其他程序占用。保存设置后若插件尚未重新加载，可重启 Magpie。
- **缓存模型数为 0**　状态页显示“运行中”只表示本机服务已启动。首次查询模型列表后才会填充缓存。打开模型选择器，再刷新状态页。
- **缺少某个模型**　在 Magpie 中检查该模型是否已共享给 **magpie-agy-byom**，并确认智能体已连接。调整模型名称或共享范围后，Magpie 会自动同步。等缓存过期后再打开模型选择器。
- **提示 `Unknown or unavailable Magpie model`**　请确认网关正在运行，重新打开模型选择器并选择可用模型。插件无法解析 `magpie/` 模型或本次运行分配的槽位时，会在本机拒绝该请求，避免将提示词发给 Google。

## 插件设置

在 **设置 → 插件 → magpie-agy-byom** 中修改并保存。设置会在 Magpie 重新加载插件后生效。更改环境配置后，请完全退出并重新打开 Antigravity。点击 **复制只读状态页地址**，将地址粘贴到浏览器即可查看运行状态。

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| Magpie 网关端口 | `3425` | 与本机网关端口一致，范围为 `1024` 至 `65535`，保留端口 `3426` 除外 |
| 请求超时 | `120000` 毫秒 | `5000` 至 `600000` 毫秒，包含流式响应时间 |
| 模型列表缓存时间 | `15000` 毫秒 | `1000` 至 `300000` 毫秒，过期后在下次查询时刷新 |
| 自动配置 Antigravity 环境 | 开启 | 对应 `autoConfigureShellHook`。取消勾选并保存后，插件会在重新加载时撤销环境配置 |

### 各系统会改动什么

连接智能体后，Magpie 在 `~/.gemini/antigravity/settings.json` 中管理 `magpie-agy-byom/` 开头的模型条目和连接标记 `magpieAgyByomConnected`。即使共享列表暂时为空，标记也会保留，便于继续同步。断开连接时，Magpie 会恢复原有设置。

自动配置开关单独控制启动环境。插件通过 `CLOUD_CODE_URL` 和 `GOOGLE_GEMINI_BASE_URL` 将 Antigravity 的请求指向本机服务；若 `GEMINI_API_KEY` 为空，还会自动补充本机占位值 `magpie-agy-byom-local` 以满足 Antigravity 的 Google AI 客户端初始化要求（不会覆盖你已有的密钥，且转发给 Magpie 前会自动剥离）。

| 系统 | 自动配置方式 | 撤销方式 |
| --- | --- | --- |
| Linux、macOS | 需要 `curl` 和可写的登录配置文件。插件在 zsh 的 `~/.zlogin`、bash 已有的 `~/.bash_profile` 或 `~/.profile` 中加入带标记的代码块。仅当 Antigravity 读取启动环境且本机服务在 0.5 秒内通过健康检查时，才会设置变量。 | 取消勾选并保存，重新加载插件后移除启用标记和登录代码块，保留备份。 |
| Windows | 通过 Windows PowerShell 修改 `HKCU\Environment` 下的当前用户环境变量。该用户随后启动的其他程序也可能继承这些值。 | 取消勾选并保存，或让插件正常退出。插件会恢复仍由它管理的变量，保留外部修改。已有终端可能仍使用先前的值，请从开始菜单或资源管理器重新打开 Antigravity。 |

### 从 agy-byom 切换（请勿同时启用）

[minhdevtry/agy-byom](https://github.com/minhdevtry/agy-byom) 与 `magpie-agy-byom` 都会设置 Antigravity 的 `CLOUD_CODE_URL`、`GOOGLE_GEMINI_BASE_URL` 和 `GEMINI_API_KEY`，**两者不能同时启用**，否则启动环境变量会互相覆盖冲突。

切换前请先停止并停用原来的 `agy-byom`（例如执行 `agy-byom sync-antigravity --remove` 并停止 `agy-byom` 后台服务），再启用 `magpie-agy-byom` 并完全重启 Antigravity。`magpie-agy-byom` 使用独立的状态目录，不会删改 `agy-byom` 原有的脚本和备份；若启动环境中仍残留 `AICODE_ENDPOINT_URL=http://127.0.0.1:24180`，插件会自动清除它以恢复原生 AICode 请求，其他地址保持不变。详见[环境配置与恢复](./DESIGN.md#环境配置与恢复)。

### 暂停使用或卸载

- **临时停用**　关闭插件开关。Magpie 会断开智能体连接、还原其管理的设置并停止本机服务。Linux 和 macOS 会保留登录代码块，服务离线时它不会改写环境。重启 Antigravity 后即可继续使用原生模型。再次启用时，请重新连接智能体。
- **卸载插件**　先保持插件开启，取消勾选 **自动配置 Antigravity 环境** 并保存。等插件重新加载后，在 **Agents** 中断开 **magpie-agy-byom**，再到插件设置中卸载并重启 Antigravity。请妥善保管 `~/.config/magpie-agy-byom/backups/` 中的登录配置备份，其中可能含有私人信息。
- **Windows 异常退出后恢复**　断电或强制结束进程可能使变量仍指向离线的本机服务。重新启动 Magpie 并启用插件，取消勾选自动配置选项后保存。开发者也可关闭 Magpie，在源码目录用 Node.js 22 或更高版本运行 `node ./bin/magpie-agy-byom.mjs rollback`。恢复后请重新启动 Antigravity。

## 数据与安全

- 原生模型、账号和会话请求继续发往 Google。选择 Magpie 模型时，提示词、附件和工具调用数据会经本机网关发送给所选的模型服务商。请先确认该服务商适合处理这些数据。
- 转发到 Magpie 时，插件会过滤 Google 的授权头、Cookie、API 密钥和其他专用请求头，查询参数只保留 `alt=sse`。插件本身不执行工具。
- 网关请求按 Antigravity 记账。当 Magpie 无法将网关记录与本地会话唯一匹配时，两行记录都可能显示。仅凭这两行无法判断是否重复调用或扣费。
- 状态页只显示本机地址和统计数字，无脚本、无操作按钮、无跨域访问权限。本机服务不验证客户端身份，其他本机程序也可能发起请求、消耗配额。请勿把端口转发到外网。

## 开发与测试（可选）

从源码安装时，在仓库的上级目录运行 `magpie plugin add ./magpie-agy-byom`，并保留源码目录。以下命令在仓库根目录运行，需要 Node.js 22 或更高版本。

```sh
npm test
npm run smoke -- --skip-live-gen
```

`npm test` 使用临时用户目录和本机模拟服务。第二条命令使用模拟的 Google 服务，读取真实的 Magpie 模型列表，跳过实际生成。**直接运行 `npm run smoke` 会向模型服务商发送三次真实生成请求，可能消耗配额。**

运行 `node ./bin/magpie-agy-byom.mjs doctor --json` 可只读检查网关、本机服务、环境配置和智能体连接标记。若要单独调试本机服务，请先停用插件，再运行 `npm start`。`start` 和 `doctor` 均可用 `--magpie-url` 指定本机网关地址。

命令行可通过 `MAGPIE_AGY_BYOM_HOST` 和 `MAGPIE_AGY_BYOM_PORT` 指定本机服务的回环地址和端口。插件智能体写入的模型地址始终使用 `127.0.0.1:3426`。

`apply` 和 `rollback` 只配置或恢复启动环境，均支持用 `--dry-run` 预览。模型设置由 Magpie 在智能体连接期间管理。运行 `node ./bin/magpie-agy-byom.mjs help` 查看全部命令，输出字段见[开发者命令行](./DESIGN.md#开发者命令行)。

## 致谢与参考项目

- **[minhdevtry/agy-byom](https://github.com/minhdevtry/agy-byom)** 是本项目的主要灵感来源。`v1internal` 模型列表合并、`MODEL_PLACEHOLDER_M*` 槽位分配、Cloud Code 与 `gemini-api://` 双入口路由，以及跨平台设置 `CLOUD_CODE_URL` 的方案均参考了该项目。
- **[yetone/magpie](https://github.com/yetone/magpie)** 提供本机 AI 网关和原生插件运行环境，包括 `agent`、`panels` 与 Bun `main` 宿主。
- **[google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)** 的客户端实现为 Cloud Code `v1internal` 请求、响应及服务器发送事件（SSE）的格式提供了参考。
- **[NoeFabris/opencode-antigravity-auth](https://github.com/NoeFabris/opencode-antigravity-auth)** 为 `fetchAvailableModels` 接口的请求和响应结构提供了参考。

## 许可证

[MIT](./LICENSE) © 2027 wm26hua
