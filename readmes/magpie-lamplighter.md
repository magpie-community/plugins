<p align="center"><img src="./assets/logo.png" alt="" width="128"></p>

# Lamplighter

[English](./README_EN.md)

> 当他点燃路灯时，就像他又创造了一颗星星，或者一朵花——《小王子》

Lamplighter（点灯人）是 [Magpie](https://github.com/yetone/magpie) 的插件，npm 包名为 `magpie-lamplighter`，在 Magpie 中显示为 **Lamplighter**。它监控 Magpie 中 ChatGPT（Codex）和 Claude 订阅账号的额度，通过 [Bark](https://github.com/Finb/Bark) 或通用 webhook 推送提醒，并在每天固定的点火时刻经 Magpie 向每个账号发送一个极小的请求，让 5 小时额度窗口连续滚动（窗口已在计时时，这个请求不改变它）；Antigravity 账号显示 Magpie 已有的额度读数，并且可以点火。编码 Agent 可以通过 MCP 查询额度和读取通知。

![管理页面：各账号额度和自动点火计划](./docs/images/overview.png)

![额度变化图表：12 小时范围的 5 小时额度，Claude 的两个账号展开显示](./docs/images/chart.png)

![额度变化图表：8 天范围的 7 天额度和 Claude 两个账号的合计曲线](./docs/images/chart-accounts.png)

## 功能

- **额度监控**：定时查询 Codex 账号的额度，读取 Magpie 记下的各账号额度，用额度卡和图表显示。Claude 账号的额度只来自 Magpie，见[已知限制](#已知限制)。
- **重置**：对照 [Did Codex Reset](https://didcodexreset.com/zh.html) 和 [Agy Reset](https://agyreset.com/zh) 的预告、公告、重置时间与账号首次测到提前恢复的时间。实测取自本地额度历史，最多回看 40 天。相近的记录可能来自不同原因，单个账号回满不代表全局重置。
- **通知**：经 Bark 或 webhook 推送，也可以由 Agent 经 MCP 读取，各渠道分别选择接收的范围和类型。单个账号或多账号合计的剩余额度降到 50%、20%、10% 和耗尽时提醒；可选恢复通知、重置前提醒和第三方重置信号转发。见[通知](#通知)。
- **自动点火**（默认关闭）：每天在固定的时刻向每个账号发送一个最小请求，让 5 小时窗口连续滚动。
- **MCP**：编码 Agent 可以查询额度、历史和事件，读取通知，并刷新额度。

| 服务 | Magpie 中的来源 | 监控范围 | 自动点火 |
| --- | --- | --- | --- |
| ChatGPT / Codex | Magpie 的 Codex 账号 | 5 小时、7 天 | 支持 |
| Claude | Magpie 的 Claude 账号 | 5 小时、7 天，以及 Fable 等单独计算的额度 | 支持，只点 5 小时窗口 |
| Antigravity | agy-cli 插件（`@magpie-community/opencode-agy-cli-auth`）的账号 | Gemini、Claude & GPT 两个额度池的 5 小时、7 天，只显示 Magpie 已有的读数，只能逐个账号手动刷新 | 默认不点；开启后默认只点 Gemini |

Magpie 自带的 Antigravity 账号（服务为 `antigravity`）和 API key 不监控，需要为 Antigravity 点火时经 agy-cli 插件添加账号。没有 5 小时窗口的账号（例如 ChatGPT Pro）只监控其他窗口，不点火。

## 要求

- Magpie v0.1.4634 或更新版本。更早的版本可能没有 Lamplighter 读取账号列表所用的接口，例如 v0.1.4479 读不到账号。
- 桌面版、`magpie web` 和 Docker 部署都可以使用。插件带有 Linux、macOS 和 Windows 的 amd64、arm64 程序，安装时不需要另外下载。
- 需要为 Antigravity 点火时，在 Magpie 中安装 agy-cli 插件并添加账号。
- 需要推送通知时，一台装有 Bark 的 iPhone，或者一个能接收 webhook 的服务。只由 Agent 经 MCP 读取通知时不需要。

## 安装

在 Magpie 的“插件”页面打开“发现”，在“已有想装的？”输入框中填写 `magpie-lamplighter`，点击“安装”。也可以使用命令行：

```sh
magpie plugin add magpie-lamplighter
```

Docker 部署时在容器中运行这条命令，例如容器名为 `magpie` 时：

```sh
docker exec magpie magpie plugin add magpie-lamplighter
```

Magpie 读不到社区插件列表时，这条命令会报错，可以改用 `magpie plugin add npm:magpie-lamplighter`，直接按 npm 包名安装。

安装后，侧边栏的“插件”分组中出现 **Lamplighter** 页面，打开它即可启动插件。能访问 `magpie web` 的设备可以直接在 Magpie 中打开这个页面；绕过 Magpie、直接访问 Lamplighter 时需要开启对外监听，见[对外访问](#对外访问)。

新安装的插件不自动点火。开启前依次完成：

1. 在“设置”视图的“时区”区设置时区，点“保存”。点火时段和页面、通知中的时间都按这个时区计算；没有设置时，点火和通知按程序所在系统的时区计算，Magpie 的 Docker 镜像为 UTC。
2. 关闭 Magpie 自带的预热，见[与 Magpie 预热的冲突](#与-magpie-预热的冲突)。
3. 在“设置”视图的“自动点火”区勾选“启用自动点火”。

### 插件选项

插件只有一个选项 `port`：内部监听的端口，默认 `8317`，Magpie 的插件页面和 tool 都经它访问 Lamplighter。默认端口 8317 和对外监听的 8318 与 CPA 和 CPA 版 Lamplighter 相同，同机运行时修改 `port` 或 `public_listen`（对外监听地址）；Magpie 运行在 Docker 中、与 CPA 不在同一个网络命名空间时不冲突。修改 `port` 时，在 Magpie 的“插件”页面打开“已安装”，点击 Lamplighter 一行的“选项”填写 `{"port": 8320}`，或运行：

```sh
magpie plugin options magpie-lamplighter '{"port": 8320}'
```

### 更新

有新版本时，页面标题栏的版本号右边出现更新图标。在 Magpie 的“插件”页面中更新，或运行 `magpie plugin update`。

### 数据目录

插件的配置（`config.json`）、状态、额度历史和内部监听的接口令牌（`api-token`）保存在以下目录中：

| 环境 | 目录 |
| --- | --- |
| Magpie 的 Docker 镜像 | `/config/state/lamplighter`，位于 `/config` 卷中，升级 Magpie 或重建容器后保留 |
| Linux、macOS | `$XDG_STATE_HOME/lamplighter`，没有设置 `XDG_STATE_HOME` 时为 `~/.local/state/lamplighter` |
| Windows | `%LOCALAPPDATA%\lamplighter` |

其他取值规则见[进程和数据目录](./docs/architecture.md#进程和数据目录)。

### CPA 版用户

Lamplighter 原先是 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)（CPA）的插件，仓库为 [PosvdM/cpa-plugin-lamplighter](https://github.com/PosvdM/cpa-plugin-lamplighter)。改用 Magpie 后安装本插件即可。本插件不读取 CPA 版的配置和历史数据，设置需要重新填写；两者同机运行时端口可能冲突，见[插件选项](#插件选项)。

## 配置

设置在页面的“设置”视图中修改，保存后立即生效。配置文件的位置、手动编辑方法和完整的配置项见[配置文档](./docs/configuration.md)。

## 自动点火

5 小时额度窗口从重置后的第一个请求开始计时，重置后没人使用时窗口不会开始。自动点火默认关闭；开启后，Lamplighter 按“设置”视图中的时区，默认每天在 `07:00`、`12:00`、`17:00`、`22:00` 向每个要点火的账号发一次点火请求，不管 5 小时窗口这时是否在计时：窗口已在计时时，这个请求不改变它的重置时间，代价只是一个很小的请求；窗口没在计时时，它开始一个新窗口。请求在时刻后 3 秒发出；窗口在时刻之后约 9 分钟内重置时（例如上一个时刻点出的窗口），在重置后 3 秒发出。5 小时额度已用完时，重置之前的时刻跳过，不发请求也不推送通知。一个时刻成功一次就结束，重启后也不重复。时刻之后 10 分钟内没点上（例如 Lamplighter 没在运行、Magpie 读不到 Claude 账号），就等下一个时刻，不补点。第一个时刻和最后一个时刻可以修改，设置页列出由它们算出的点火时刻；夏令时跳过的钟点当天没有这个时刻，见[配置文档](./docs/configuration.md#自动点火)。

请求经 Magpie 网关发送，并锁定到这个账号，网关不会改用其他账号；Claude 的请求在 Magpie 中经过 Claude Code 转发，带有 Claude Code 的系统提示词，输入 token 比直接请求多。定时点火遇到临时错误时先重试，多次失败或遇到限流、模型不可用等错误时暂停到下一个点火时刻，一段连续失败只在第一次暂停时推送通知，成功后重新计；重试和暂停只按时间结束或在点火成功后结束，不因读到的额度提前结束；凭证失效或账号停用时暂停，在 Magpie 中重新登录或“立即点火”成功后恢复。“立即点火”失败只显示错误。规则见[点火](./docs/architecture.md#点火)。

同时启用 Antigravity 的 Gemini 和 Claude / GPT 两个额度组时，请留空通用模型或[按组指定模型](./docs/configuration.md#服务)。模型不属于目标额度组时，插件不会发出点火请求。账号解封后，点“立即点火”并成功即可清除停用标记，仅刷新额度不会清除。

**Antigravity 全局重置后立即点火**（默认关闭）：如果额度提前恢复，Magpie 可能仍按旧时间暂停某个模型。开启此项后，Lamplighter 会读取第三方站点 Agy Reset 的新公告，核实已选额度组中哪些模型仍因重置前的额度限制而暂停，分别解除暂停并点火一次。指定点火模型后只处理该模型。这可能在时刻表外消耗额度。点火成功只能说明模型可用，不能确认还剩多少额度。见[自动点火设置](./docs/configuration.md#自动点火)。

### 与 Magpie 预热的冲突

Magpie 自带的预热（内置插件“预热与签到”）也会在窗口重置后或设定的时间点发送请求，开启 Codex 和 Claude 的 5 小时窗口。它与 Lamplighter 的自动点火同时开启会重复点火。Lamplighter 开启点火、Magpie 也为同一账号开启了 5 小时窗口的预热时，页面顶部列出这些账号；请在 Magpie 中关闭它们的预热。只在 7 天窗口重置时预热的设置不冲突。

## 通知

在“设置”视图的“通知渠道”中配置。有三个渠道，可以同时使用：

- **Bark**：填写推送地址。
- **Webhook**：见 [Webhook](#webhook)。
- **MCP**：勾选“启用 MCP 通知”，默认关闭。通知保存在 Lamplighter 中，由 Agent 读取，不需要配置 Bark 或 Webhook，用法见[读取通知](#读取通知)。

“各渠道接收范围与类型”表中，每个渠道分别选择：

- **范围**：“单账号”按每个账号的额度通知，“合计”按同一服务、同一额度组中多个账号的加权平均通知。
- **类型**：三档额度提醒、耗尽、额度恢复、重置前提醒，以及第三方站点的重置排期和重置完成。

Bark 和 Webhook 默认接收单账号的全部类型。MCP 默认只接收合计的告急、耗尽和恢复，以及站点的重置完成。提醒阈值、恢复通知、重置前提醒和站点转发的开关对所有渠道生效，这里只在它们的基础上选择。

### 预计恢复

耗尽通知附带预计恢复的时间、等待时长和届时可用的百分比。例如两个权重相同的账号先后重置，合计先恢复到 50%，再到 100%。5 小时和 7 天额度同时用完时，按较晚的重置时间计算。

这是按已知重置时间、期间没有新用量得出的估算，不考虑付费的额外用量，也不表示额度已经恢复。有账号的恢复时间未知时，通知会注明，只列出已知的部分。

### 合计通知

- 两个权重相同的账号分别剩余 0% 和 80% 时，合计为 40%，不算耗尽。全部账号都用完时才发送合计耗尽。权重默认取自套餐，可以用 [`account_weights`](./docs/configuration.md#配置项) 修改。
- 各账号的重置时间不同，合计没有统一的重置时间。恢复以读到的额度为准，可能晚于账号的重置时间。
- 只有一个账号时，它的额度同时算作单账号和合计：勾选任意一种都会收到，两种都勾选也只收到一次。只勾选合计时，通知使用“GPT 合计”这样的名称，不写账号名。
- 合计需要每个账号都有有效读数。某个账号读不到时，相关窗口的合计通知暂停，恢复读取后继续；长期读不到时一直暂停，直到这个账号恢复，或在 Magpie 中关闭或删除它。其他账号的单账号通知和站点信号照常发送。
- 在 Magpie 中关闭的账号立即不再计入合计。账号从 Magpie 的列表中消失（例如被删除）时，可能只是 Magpie 在重新加载，所以相关窗口的合计通知先暂停 30 分钟。这段时间即使只剩一个账号，它的通知也只发给选择了“单账号”的渠道，MCP 默认没有选择。30 分钟后按剩下的账号重新开始比较，不补发期间的变化。

### 其他通知

站点的重置排期和重置完成来自 Did Codex Reset 和 Agy Reset，需要先[开启转发](./docs/configuration.md#重置信号转发)，不受范围限制。它们不表示自己的账号已经重置或有额度可用，请以 `list_quotas` 或页面的读数为准。

凭证异常、套餐变化和点火暂停的通知总是发给已配置的 Bark 和 Webhook，不发给 MCP。

配置项和各类型的说明见[配置文档](./docs/configuration.md#通知渠道)。

## 对外访问

对外监听让其他设备通过浏览器或 MCP 访问 Lamplighter，默认关闭。在“设置”视图的“高级”中，勾选“对外访问”下的“在对外监听上提供页面和接口”开启页面，勾选“MCP”下的“启用 MCP 接口”开启 `/mcp`；监听地址默认为 `127.0.0.1:8318`。

- 管理密钥：用于页面和接口，经对外地址打开页面时输入，保存在当前浏览器中。
- MCP 密钥：只用于 `/mcp`，见 [MCP](#mcp)。

两把密钥互不通用；开启时没有密钥，页面会生成一个。

不建议直接监听公网。保持对外监听在回环地址上，由同机的反向代理终止 TLS，并按需增加防火墙或访问白名单。代理需要保留 `Authorization` 和 `MCP-Protocol-Version` 请求头。

Docker 部署时，对外监听位于容器内。把对外监听地址设为 `0.0.0.0:8318`，创建容器时发布这个端口（例如 `-p 127.0.0.1:8318:8318`），再由宿主机上的反向代理转发。

Nginx 示例（替换域名和证书路径）：

```nginx
server {
    listen 443 ssl;
    server_name quotas.example.com;
    ssl_certificate /etc/letsencrypt/live/quotas.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/quotas.example.com/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:8318;
        proxy_set_header Authorization $http_authorization;
        proxy_set_header MCP-Protocol-Version $http_mcp_protocol_version;
        proxy_read_timeout 190s;
    }
}
```

Caddy 示例（域名解析到代理，Caddy 自动申请 HTTPS 证书）：

```caddyfile
quotas.example.com {
    reverse_proxy 127.0.0.1:8318 {
        transport http {
            response_header_timeout 190s
        }
    }
}
```

相关配置项见[对外监听](./docs/configuration.md#对外监听)，鉴权细节见[架构文档](./docs/architecture.md#对外监听)。

## MCP

MCP 让编码 Agent 查询额度和读取通知。有两种接法：

| 接法 | 地址 | 鉴权 | 工具名 |
| --- | --- | --- | --- |
| Magpie 的插件 tool | Magpie 网关的 `/mcp/magpie/tools/magpie-lamplighter` | 与 Magpie 网关相同 | 不带前缀，例如 `list_quotas` |
| 对外监听 | 对外监听的 `/mcp`，默认 `http://127.0.0.1:8318/mcp` | MCP 密钥 | 不带前缀 |

**Magpie 的插件 tool**：插件启用后即可使用，不需要在 Lamplighter 中设置。Magpie 也会在“资源库”的 MCP 中添加名为 `magpie-lamplighter` 的服务，开启 MCP 路由时直接提供给 Agent。Magpie 的“插件”页面中，Lamplighter 一行可以复制 MCP 地址，网关为默认的 `127.0.0.1:3425` 时是 `http://127.0.0.1:3425/mcp/magpie/tools/magpie-lamplighter`。Magpie 的汇总入口 `/mcp/magpie/tools` 也提供这些工具，名称带 `magpie-lamplighter_` 前缀，例如 `magpie-lamplighter_list_quotas`。从其他机器或 Docker 容器外访问时，需要带 Magpie 的网关密钥。

**对外监听的 /mcp**：按[对外访问](#对外访问)开启，“MCP”区给出客户端配置。以下示例中的 `<key>` 是 MCP 密钥，远程连接时把地址换成反向代理的 HTTPS 地址。

Claude Code：

```sh
claude mcp add --transport http lamplighter http://127.0.0.1:8318/mcp --header "Authorization: Bearer <key>"
```

通用客户端配置示例（字段格式以客户端文档为准）：

```json
{"mcpServers":{"lamplighter":{"type":"http","url":"http://127.0.0.1:8318/mcp","headers":{"Authorization":"Bearer <key>"}}}}
```

Codex CLI（密钥放在环境变量 `LAMPLIGHTER_MCP_KEY` 中）：`codex mcp add lamplighter --url http://127.0.0.1:8318/mcp --bearer-token-env-var LAMPLIGHTER_MCP_KEY`

只支持 stdio 的客户端：`npx mcp-remote http://127.0.0.1:8318/mcp --header "Authorization: Bearer <key>"`

工具：

| 工具 | 用途 |
| --- | --- |
| `list_quotas(provider?, account?, model?)` | 当前各账号的额度窗口、合计、重置和预计耗尽时间、凭证状态及下次点火时间 |
| `get_quota_history(provider?, account?, window?, range?)` | 额度历史，包括已消失的窗口 |
| `refresh_quotas(account?)` | 刷新全部账号或一个账号的额度，见[刷新额度](#刷新额度) |
| `get_quota_events(since?, limit?)` | 最近的重置、耗尽、点火结果和凭证问题 |
| `get_notifications(after?, since?, limit?)` | 读取额度提醒、恢复和重置站点信号，见[读取通知](#读取通知) |

工具返回的账号标识中，邮箱只留用户名的最后两个字符（如 `***rk`），不返回完整邮箱。字段的含义见[工具数据](./docs/architecture.md#工具数据)。

### 读取通知

先在[通知](#通知)中启用 MCP 通知。经 Magpie 的插件 tool 读取时，不需要开启对外监听。Lamplighter 不主动唤醒 Agent，由客户端定时调用 `get_notifications`：

1. 第一次调用 `get_notifications({"after": "latest"})`，不返回已有的通知，只返回当前位置的 `cursor`。
2. 之后定时调用 `get_notifications({"after": "<cursor>"})`，返回这个位置之后的通知，从旧到新排列。每次保存返回的 `cursor`，供下次使用。`has_more` 为 `true` 时立即读下一页。
3. 按 `id` 去掉重复的通知。

不带 `after` 时返回最近一页；`since` 按时间读取，不能与 `after` 同时使用。读取不会删除通知，多个客户端互不影响。最多保留 1000 条、30 天；关闭 MCP 通知时清空。返回 `gap: true` 表示有通知已不再保留，当前额度请用 `list_quotas` 查询。全部字段见[通知收件箱](./docs/architecture.md#通知收件箱)。

在 [Pi Roam](#pi-roam-和其他-harness) 中，可以由插件代为定时读取，并把通知送到正在工作的主会话。其他客户端需要自己定时读取。

### 刷新额度

`refresh_quotas` 全局每 60 秒最多刷新一次。在限制时间内调用时不刷新，返回原因，通常还带有需要等待的秒数。

- **Codex**：直接查询额度。
- **Claude**：请 Magpie 重新读取，同一账号 10 分钟内最多一次。
- **Antigravity**：只在用 `account` 指定一个账号时，请 Magpie 重新读取，同一账号 10 分钟内最多一次。刷新全部账号和定时查询都不读取 Antigravity 账号。

10 分钟的限制与页面上的“刷新”按钮共用。Magpie 通过官方 agy 客户端读取 Antigravity 的额度，一次读取可能向 Google 发出多个请求。频繁读取可能给账号带来风险，不要让 Agent 定时或反复刷新 Antigravity 账号，只在确实需要最新读数时刷新。

### Pi Roam 和其他 Harness

在 Pi Roam 中，可以用独立插件 [pi-roam-lamplighter](https://github.com/PosvdM/pi-roam-lamplighter)。它把上面的五个工具作为 Pi Roam 的原生工具提供。0.2.0 或更高版本可以为每个连接开启自动接收（默认关闭），把新通知送到正在工作的主会话，不需要逐个会话订阅，也不唤醒空闲的会话。工具和通知共用一份地址和 MCP 密钥，不需要在 Pi Roam 中另外配置 MCP 服务器。插件只连接 Lamplighter 自己的 `/mcp`，不使用 Magpie 的插件 tool，所以需要先[开启 MCP 接口](#对外访问)。

为其他 Harness 编写插件时，见 [Harness 插件接入](./docs/harness-plugins.md)，其中有工具调用和接收通知的示例代码。

## Webhook

除了 Bark，还可以配置一个 webhook，把通知发到飞书、ntfy、钉钉、Telegram 等服务或者自己的程序。在“设置”视图的“通知渠道”中，把下表的 `url` 填入“Webhook 地址”，`body` 填入“请求体”，`success_json` 填入“成功条件（可选）”。配置项、不写请求体时发送的 JSON 和占位符的转义规则见[配置文档](./docs/configuration.md#webhook)。

使用表单或纯文本请求体时，插件不显示响应正文，以免泄露服务端回显的密钥。仍可用 `success_json` 检查是否推送成功。

地址、请求头和请求体中可以使用占位符：

| 占位符 | 内容 |
| --- | --- |
| `{{title}}` | 通知标题 |
| `{{body}}` | 通知正文 |
| `{{text}}` | 标题和正文，中间换行 |
| `{{url}}` | 跳转链接：Did Codex Reset 和 Agy Reset 通知为历史页面，账号停用通知为 https 申诉链接，其余为空 |
| `{{priority}}` | 额度降到第三档或耗尽、套餐变化、点火暂停、凭证失效、账号停用、被限流时为 `high`，其余为 `normal` |
| `{{kind}}` | 通知类型：`quota` 额度下降、`recovery` 额度恢复、`reminder` 重置提醒、`plan` 套餐变化、`circuit` 点火暂停、`credential` 凭证失效、`suspended` 账号已停用、`rate_limited` 被限流、`credential_ok` 凭证已恢复、`codex_reset` Did Codex Reset、`agy_reset` Agy Reset、`test` 测试推送 |
| `{{label}}` | 额度组，例如 `GPT#rk` 或 `GPT#主力号`，合计通知为 `GPT 合计`；与额度组无关的通知为空 |
| `{{time}}` | 发送时间，RFC 3339 格式，使用插件时区 |

常见服务的写法如下。这些是按各服务文档整理的格式示例，没有逐一实测。

| 服务 | `url` | `body` | `success_json` |
| --- | --- | --- | --- |
| ntfy | `https://ntfy.sh/` | `{"topic":"<topic>","title":"{{title}}","message":"{{body}}"}` | 不需要 |
| 飞书 | `https://open.feishu.cn/open-apis/bot/v2/hook/<token>` | `{"msg_type":"text","content":{"text":"{{text}}"}}` | `{"code":0}` |
| 钉钉 | `https://oapi.dingtalk.com/robot/send?access_token=<token>` | `{"msgtype":"text","text":{"content":"{{text}}"}}` | `{"errcode":0}` |
| 企业微信 | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>` | `{"msgtype":"text","text":{"content":"{{text}}"}}` | `{"errcode":0}` |
| Discord | `https://discord.com/api/webhooks/<id>/<token>` | `{"content":"{{text}}"}` | 不需要 |
| Slack | `https://hooks.slack.com/services/<path>` | `{"text":"{{text}}"}` | 不需要 |
| Telegram | `https://api.telegram.org/bot<token>/sendMessage` | `{"chat_id":"<chat_id>","text":"{{text}}"}` | 不需要 |

- 飞书、钉钉和企业微信在发送失败时也返回 HTTP 200，错误码写在响应里，所以要设置成功条件，否则失败的推送会被当作成功。
- 插件不支持飞书和钉钉机器人的“签名校验”。请在机器人的安全设置中改用“自定义关键词”或 IP 白名单；使用关键词时，把它写进请求体，例如 `"text":"Lamplighter {{text}}"`。

## 已知限制

- Lamplighter 随 Magpie 的插件宿主运行。安装、更新插件或修改插件选项后，以及插件宿主因内存占用过高被替换后，Lamplighter 要等到下一次插件调用才重新启动，期间不查询、不点火、不通知。打开 Lamplighter 的页面、调用它的工具，或经 agy-cli 等插件服务发送请求都会启动它，所以这些操作后请打开一次页面。常驻后台需要 Magpie 支持，已向上游提出（[yetone/magpie#7114](https://github.com/yetone/magpie/issues/7114)）。
- Claude 的额度和套餐只来自 Magpie 记下的读数：Magpie 从 Claude Code 的回复中记下额度，也会运行 Claude Code 的 `/usage` 读取，Lamplighter 每 60 秒读一次 Magpie 记下的读数。在 Magpie 以外（如 Claude 网页版、其他机器上的 Claude Code）用掉的额度，要等 Magpie 重新读取这个账号后才显示。读数超过 6 小时没有更新时，Lamplighter 请 Magpie 刷新一次；刷新后仍没有新读数时，下次刷新的间隔从 30 分钟起加倍，最长 6 小时，Magpie 上次读取失败的账号每 6 小时最多刷新一次。也可以在页面上点账号的“刷新”或调用 `refresh_quotas`，同一账号 10 分钟内只能刷新一次。这些间隔保存在 `state.json` 中，重启插件后仍然有效；修改账号备注时，Claude 账号只更新显示，不请 Magpie 刷新。收到刷新请求后，Magpie 可能运行 `/usage`，也可能延后读取或读取失败，例如用 setup-token 添加的账号无法用 `/usage` 读取。
- 窗口过了重置时间而读数没有更新时，按已回满显示。Magpie 上次读取这个账号失败时，账号显示失败原因，这张卡上的额度不显示、不计入合计，原有的窗口不按回满处理，也不自动点火，仍可以手动“立即点火”；卡上只有失败原因、没有额度时，账号的窗口从页面上移除，账号仍留在原来的额度组中，显示“读不到”，不计入合计，要等 Magpie 重新读到额度才自动点火；Magpie 说要重新登录这个账号时显示“登录失效”，卡上即使还有旧额度也从页面上移除，按凭证失效记录并通知，在 Magpie 中重新登录、Magpie 读到额度后恢复。5 小时额度的读数没有重置时间、没有用过、而上次读到的重置时间还没到时，Magpie 只是没有读出重置时间，这次的读数不显示：页面保留原来的窗口（窗口已被移除时仍不显示），到上次读到的重置时间后再按回满处理。Magpie 不再给出的窗口（例如某个单独计算的周额度）从页面上移除。
- Antigravity 的额度只来自 Magpie 记下的读数。Magpie 只在账号被单独刷新时读取（在 Magpie 中、在 Lamplighter 页面上点账号卡片上的“刷新”，或用 `refresh_quotas` 指定这个账号），也可能自己定时读取 agy 当前登录的账号。每次读取都会通过官方 agy 客户端向 Google 发请求，可能不止一个，所以定时查询、“立即刷新全部”和不指定账号的 `refresh_quotas` 都不读取 Antigravity 账号，也不建议反复刷新。同一账号 10 分钟内只能刷新一次，间隔保存在 `state.json` 中，重启插件后仍然有效。卡片显示 Magpie 读取的时间，读数可能已经很旧。Magpie 还没读过的账号没有额度，卡片写明这一点，剩余额度未知；Magpie 读取失败时，卡片照常显示上一次的读数，并显示失败原因。agy 拒绝查询额度、也没有读数时，卡片改为显示 Magpie 记下的已用完额度的模型和预计恢复时间。这些记录只涉及所列模型，不计入图表、提醒或定时点火判断。额度提前恢复时，Magpie 仍可能保留记录，直到解除暂停或模型再次成功回答。
- Antigravity 的点火同样每个点火时刻都点，只在读数显示 5 小时额度已用完、还没到重置时间，或其他窗口已用完时跳过。Magpie 读到满额、重置时间在读取后约 5 小时的窗口时，这个窗口是还没开始的窗口（不是上次点火成功开始的），页面显示“窗口未开始”，不显示它的重置时间，也不按它发重置前提醒。Magpie 读取失败时照常定时点火，不像 Claude 账号那样暂停。全局重置点火只接受正常读数、尚未读取或明确拒绝查询额度的状态。
- Lamplighter 每次为 Antigravity 点火前核对 agy 当前登录的是不是这个账号，核对不通过时不点火，事件中写明原因。agy 自己登录的第一个账号，在 macOS 和 Windows 上的凭证在系统钥匙串中，Lamplighter 不读取，所以无法核对；在 Linux 上，agy 改登其他账号或没有记下账号邮箱时也无法核对。在 Magpie 中用 agy-cli 插件的“添加另一个 Google 账号”重新添加该账号后即可点火；agy 只是改登了其他账号时，在 agy 中改回原账号即可。
- Magpie 的 `MAGPIE_ADDR` 设为局域网地址时，网关要求网关密钥，Lamplighter 无法访问网关。

## 安全与风险

- Magpie 的插件页给本插件标出“程序文件”警告，因为包中带有各平台的编译程序，Magpie 的本地检查无法读取其中的内容。这些程序由本仓库的 GitHub Actions 从源码构建，npm 上的[构建来源证明](https://www.npmjs.com/package/magpie-lamplighter#provenance)列出对应的提交和构建记录。
- 插件读取 Magpie 配置目录中的 Codex 账号登录、代理设置、预热设置、限额和暂停记录。Codex 的 token 只在内存中使用，用于查询额度，不写入日志或磁盘。插件不读取 Claude 账号的 token 和凭证文件。Antigravity 账号的 agy 登录文件只用于核对身份和计算指纹，其中的 token 不用于任何请求，也不写入日志或磁盘。读取的具体文件见架构文档的[凭证](./docs/architecture.md#凭证)、[网络出口](./docs/architecture.md#网络出口)、[Magpie 的预热](./docs/architecture.md#magpie-的预热)和[额度记录](./docs/architecture.md#额度记录)。
- Codex 的额度直接向 OpenAI 的额度接口查询，不经过 Magpie 网关，使用与 Magpie 对同一账号相同的代理；代理无法解析时跳过这次查询，不改用直连。
- Claude 的额度和套餐只经 Magpie 网关读取，插件不向 Anthropic 发请求。Magpie 重新读取 Claude 账号时可能运行 Claude Code，所以空闲的 Claude 账号最多大约每 6 小时运行一次 Claude Code。
- 插件只读取、不刷新 Codex 的 token：刷新 token 时会更换 refresh token，插件刷新会让 Magpie 掉线。token 过期时，插件请 Magpie 重新读取这个账号的额度，自动查询时每个账号每 30 分钟最多一次。
- 插件不向 Google 发请求。Antigravity 的额度只经 Magpie 网关读取；只有在页面上或用 `refresh_quotas` 单独刷新一个 Antigravity 账号时，插件才请 Magpie 读取，Magpie 每次读取都通过官方 agy 客户端向 Google 发请求。
- 插件连接的外部地址：`chatgpt.com`（Codex 额度）、`api.github.com`（检查新版本）、`didcodexreset.com` 和 `agyreset.com`（打开额度页、转发对应站点的通知，或为 Antigravity 全局重置点火而查询 Agy Reset 时），配置的 Bark 和 webhook 地址，以及所配置的代理服务器。点火请求和 Claude 额度的读取只发给 Magpie 网关。Magpie 网关的请求不跟随重定向。启用全局重置点火时，Agy Reset 的后台查询也不跟随重定向，包括与通知转发共用的查询。其余外部请求跟随重定向。
- 错误文字写入日志、状态、事件和历史，以及在页面、接口、MCP 和推送中显示之前，邮箱只留用户名的最后两个字符（如 `***rk`），网址去掉查询参数和用户信息，看起来像 token 的字符串换成省略号。规则见[错误文本的脱敏](./docs/architecture.md#错误文本的脱敏)。
- `bark_url`、`webhook`、`admin_key` 和 `mcp_key` 以明文保存在 `config.json` 中（文件权限 600），能读取数据目录、能访问内部监听或持有管理密钥的人都可以读取。
- 内部监听只供 Magpie 使用，只绑定回环地址，只接受 Host 为回环地址的请求。它的接口要求令牌，令牌每次启动时重新生成，保存在数据目录的 `api-token` 中（文件权限 600）。浏览器中的其他网页拿不到令牌，不能调用接口。内部监听的页面不需要令牌，页面中带有令牌，所以同一台机器（Docker 部署时为同一个容器）上的程序仍可以从页面或 `api-token` 取得令牌并访问接口。
- 各服务对第三方工具使用订阅账号有不同限制。通过 Magpie 使用账号、定时发送点火请求和查询额度，都可能带来账号风险，请自行判断。

## 开发

插件结构、数据流和设计约束见[架构文档](./docs/architecture.md)，构建、测试和发布见[开发文档](./docs/development.md)。

## 许可证

[AGPL-3.0-or-later](./LICENSE)。分发修改后的版本，或通过网络向他人提供修改后的版本时，需要按同一许可证公开源代码。
