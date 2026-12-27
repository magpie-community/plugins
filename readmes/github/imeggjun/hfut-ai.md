# HFUT AI

在 [Magpie](https://usemagpie.ai/) 或任何 OpenAI 兼容客户端中使用合肥工业大学 AI4S 平台的模型。社区维护，非学校官方客户端。

支持 **macOS / Windows 独立运行**（不需要 Magpie），也保留完整的 Magpie 插件模式；两种模式共用同一套本地代理、配置与登录态。

**使用前请准备好学校账号和 AI4S API Key。** 学校统一认证用于访问平台，API Key 用于调用模型。两者都需要。

## 独立运行（无需 Magpie）

需要 Google Chrome、Node.js 22+，并按学校要求连接校园网。macOS 与 Windows 均已通过真实 Chrome + 模拟网关的端到端测试（`npm run test:e2e`），真实学校环境仍需自行验证。

```bash
# macOS / Linux
git clone https://github.com/imeggjun/hfut-ai.git
cd hfut-ai
npm ci
node bin/hfut-ai.mjs doctor --network   # 检查 Node、Chrome、校园网连通性
node bin/hfut-ai.mjs start --daemon     # 后台启动代理（日志写入数据目录/daemon.log）
node bin/hfut-ai.mjs login              # 打开专用 Chrome 完成学校统一认证
node bin/hfut-ai.mjs models --api-key <AI4S_KEY>  # 查看可用模型与上限
```

Windows PowerShell 中把上述 `node` 命令直接执行即可（例如 `node .\bin\hfut-ai.mjs start --daemon`）。也可以在浏览器打开 `http://127.0.0.1:8787/login` 使用本地控制台登录 / 打开 AI4S 平台。

独立模式下任意 OpenAI 兼容客户端的配置：

| 设置 | 填写内容 |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API Key | AI4S 平台签发的密钥（密钥本身，不加 `Bearer`） |
| Model | 平台返回的原始模型 ID，例如 `GLM-5.3`，**不加** `hfut-ai/` 前缀 |

常用命令：

```bash
node bin/hfut-ai.mjs status --json   # 自动从状态文件发现端口，查看登录与并发状态
node bin/hfut-ai.mjs usage [--json]  # 查看额度，需要代理运行
node bin/hfut-ai.mjs logs --lines 50 # 查看后台日志（已脱敏）
node bin/hfut-ai.mjs doctor          # 排障
node bin/hfut-ai.mjs stop            # 关闭代理和专用 Chrome，保留登录资料
node bin/hfut-ai.mjs logout          # 清除专用 Chrome 的学校登录状态
```

### 配置与数据目录

配置优先级：**命令行参数 > 环境变量 > `<数据目录>/config.json` > 默认值**。可用 `node bin/hfut-ai.mjs config show|get|set|unset|path` 管理，无需在启动终端里长期设置环境变量。

```bash
node bin/hfut-ai.mjs config set maxConcurrency 2
node bin/hfut-ai.mjs config set loginHoldMs 180000   # 登录过期时挂起等待，登录后自动继续
node bin/hfut-ai.mjs config set webRecovery true
node bin/hfut-ai.mjs config set bufferChat false
```

| 配置项 | 说明 | 默认 |
| --- | --- | --- |
| `port` / `target` / `gateway` | 本地端口、内网目标、学校 WebVPN 网关 | `8787` / `http://172.31.243.207` / `https://webvpn.hfut.edu.cn` |
| `chromePath` / `nodePath` | 找不到 Chrome 或 Node.js 时手动指定 | 自动探测 |
| `bufferChat` | 缓冲完整 chat 响应以保证工具调用完整 | `true` |
| `webRecovery` | 网页工具 400 时降级恢复 | `false` |
| `maxConcurrency` | 代理并发上限（1-16） | `4` |
| `loginHoldMs` | 登录过期挂起等待毫秒数（`0` 为立即 401） | `0` |
| `watchdogMs` | 浏览器断连自动恢复检查间隔（`0` 关闭） | `30000` |
| `logRequests` | 请求日志开关 | `true` |
| `apiKey` | 可选：显式写入本地配置（0600）；通常建议由客户端或 Magpie 管理 | 空 |

数据目录：`HFUT_AI_DATA_DIR` > `~/.local/share/hfut-ai`（macOS 新安装为 `~/Library/Application Support/hfut-ai`，已有旧目录会继续沿用）；内含独立 Chrome profile、`config.json`、`daemon.json`（运行状态）和 `daemon.log`。

## 接入 Magpie

需要 Google Chrome、Node.js 22+ 和 Magpie。请按学校要求连接校园网。macOS 与 Windows 均已通过模拟网关端到端测试；真实 Windows 校园网环境仍需实机验证。

### 1. 安装插件

```bash
git clone https://github.com/imeggjun/hfut-ai.git
cd hfut-ai
npm ci
magpie plugin add "$PWD"
```

在 macOS 上，如果终端找不到 `magpie`，可将最后一行换成 `/Applications/magpie.app/Contents/MacOS/magpie plugin add "$PWD"`。插件从本地目录加载，安装后请保留该目录。

**Windows 压缩包安装**　解压到新目录，在含有 `package.json` 的文件夹打开 PowerShell。请保留原来的启动脚本、配置和自定义插件目录，避免覆盖已有改动。更新前先等当前任务完成，退出 Magpie，并关闭旧版代理。确认旧服务确实是 HFUT AI 后可在新版目录执行 `node bin/hfut-ai.mjs stop`，无需执行 `logout`。

```powershell
node --version
npm.cmd ci
magpie plugin add "$($PWD.Path)"
```

如果 `magpie` 不在 PATH，使用已安装的 Magpie 可执行文件完整路径调用同一命令。找不到浏览器或 Node.js 时，可用 `HFUT_AI_CHROME_PATH`、`HFUT_AI_NODE` 指定对应的可执行文件。安装后重新启动 Magpie。使用 DeepSeek Harness 连接 Magpie 时，保留 Magpie 网关地址，选用 `hfut-ai/GLM-5.3` 等带前缀的模型。只有直连代理才使用下方的 8787 地址和无前缀名称。

### 2. 填写密钥并登录

1. 打开[学校信息门户](https://one.hfut.edu.cn/)，进入「业务系统 → 教学科研 → AI4S 科研一体化平台」，在「API 与模型接入 → API 密钥」创建密钥。已有密钥可跳过。
2. 在 Magpie 的「插件 → HFUT AI → 填写 AI4S API Key」粘贴密钥本身，**不要加 `Bearer` 前缀**。
3. 如果弹出专用 Chrome 窗口，请完成学校统一认证。插件会在获取有效模型列表后确认登录成功。

### 3. 验证调用

在 Magpie 选择一个 `hfut-ai/` 开头的模型，发送一条短消息。账号具备用量接口权限时，可在账号卡片查看额度和用量。

模型示例包括 `DeepSeek-V4.1-Flash`、`GLM-5.3`、`GLM-5.3-Flash` 和 `Qwen3.8-Flash`。可用模型和额度以平台账号页面为准。[查看四款模型的小样本评测](bench/REPORT.md)

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 学校已登录，仍提示缺少或无效 API Key | 在插件里重新填写 AI4S 密钥。仅登录学校账号无法调用模型。 |
| 学校会话过期，或误关登录窗口 | 在插件卡片点「切换登录窗口」，完成认证后重试。无需更换有效密钥。 |
| 能看到模型，但对话失败 | 在平台检查该模型的调用权限、剩余额度和限流提示。 |
| 代理版本或目标不匹配 | 确认端口上运行的是旧版 HFUT AI 后，在项目目录执行 `node bin/hfut-ai.mjs stop`，再重试。 |
| 找不到 Chrome 或 Node.js | 运行 `node bin/hfut-ai.mjs doctor` 定位；用 `config set chromePath` / `config set nodePath` 或 `HFUT_AI_CHROME_PATH` / `HFUT_AI_NODE` 指定路径。 |
| 登录过期导致 Agent 任务中断 | 设置 `loginHoldMs`（例如 180000）后，等待中的请求会在重新登录完成后自动继续。 |
| 并发高时请求失败 | 调低 `maxConcurrency`（建议 1–2），并开启 `watchdogMs` 自动恢复浏览器。 |

## 长对话、工具调用与流式兼容

从 0.4.0 起，上述四款模型的 `POST /v1/chat/completions` 默认先收取完整 JSON。确认结束原因及工具参数后，代理按客户端要求返回 JSON 或标准 SSE。**首字会晚一些**，等待时每 15 秒发送 SSE 保活注释。保活后出现的错误会通过 SSE 错误事件返回。单份上游回复最多缓冲 32 MiB。要恢复原始透传，可在启动代理前设置 `HFUT_AI_BUFFER_CHAT=0`。其他模型及接口继续透传。

- **只看到 Time Context** 时，在 PowerShell 运行下面的命令。`version` 应与插件版本一致，`loggedIn` 表示学校会话状态。`bufferedChat.active` 大于 0 表示还有请求在处理，先不要重复提交。`completed` 统计本次启动后成功处理的模型请求，一轮工具任务可能包含多次请求。
- **临时故障** 包括断流、残缺 JSON、408、临时 429 及常见 5xx。交付正文或工具前最多再试两次，默认等 3 秒、8 秒。有有效 `Retry-After` 时按其等待，超过 10 分钟则停止。重试可能额外消耗平台额度。登录失效、权限不足、明确的额度不足或长度截断不重试。
- **Token 上限** 要区分上下文、单次输出和账号额度。优先采用平台返回的有效限制。平台未声明时，DeepSeek 的上下文和单次输出回退值为 1,048,576 和 393,216，另三款为 1,000,000 和 131,072。这些值来自客户端配置，未经满长度验证。代理不会自动调高请求里的 `max_tokens`。

```powershell
Invoke-RestMethod 'http://127.0.0.1:8787/__hfut/status' |
  Select-Object version, loggedIn, bufferedChat, recovery | ConvertTo-Json -Depth 4
```

### 网页工具后出现 400

`data_inspection_failed` 表示平台审核未通过，单凭错误码无法定位触发内容。默认保留原文并返回错误。若允许在缺少部分网页资料时继续，可在启动代理的 PowerShell 窗口运行以下命令，并保持窗口打开。已经启动的代理需要先退出。

```powershell
$env:HFUT_AI_WEB_RECOVERY = '1'
node bin/hfut-ai.mjs start
```

只有平台明确拒绝输入、且能对应到完整的工具批次时，才会在请求副本里将该批次的 `web_fetch` 和 `web_search` 文本结果标为缺失，再试一次，计入上述重试上限。用户问题、其他工具结果和本地聊天记录保持原样。普通文本回答会提示缺失，结构化输出和工具参数不会插入提示。请另行核对重要结论。

若客户端提供稳定的 `prompt_cache_key`，代理用它区分会话，兼容模式下不向平台转发该键。仅在相同凭据、模型、会话和工具批次匹配时复用处理结果。已追加追问的失败批次还须有此前的输入拒绝记录，且之后只有用户消息。指纹仅存在内存中，最多 256 条，有效期一小时。代理重启后无法核验旧失败记录，也不会读取 Harness 的历史文件。

## 其他 OpenAI 兼容客户端

独立运行方式见上文「独立运行（无需 Magpie）」。若 Magpie 已启动代理，直接用 `http://127.0.0.1:8787/v1`、AI4S 密钥与原始模型 ID（不加 `hfut-ai/` 前缀）即可。独立模式与 Magpie 模式共用同一份 `daemon.json` 状态，不会互相启动第二个代理。

## 隐私与开发

代理仅监听本机 `127.0.0.1`，校验 Host/Origin，不读取日常浏览器的 Cookie，不使用 macOS Keychain。学校登录使用独立的 Chrome 用户目录，登录态只保存在该 profile 中。API Key 由 Magpie、调用方或可选的配置文件管理，请勿将密钥、Cookie 或含凭据的截图提交到仓库或 Issue。

运行 `npm test` 检查插件、代理、配置与状态逻辑（33 项）。运行 `npm run test:e2e` 使用真实 Chrome、模拟网关和测试凭据验证登录、四路并发、流式响应、会话恢复、独立守护模式及状态自动发现，无需学校账号（16 项）。

代码采用 [MIT 许可](LICENSE)。[校徽](assets/hfut-logo.png)来自[合肥工业大学官网](https://www.hfut.edu.cn/images/favicon.ico)，版权归学校所有。
