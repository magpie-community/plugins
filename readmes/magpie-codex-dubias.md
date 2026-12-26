# GPT 指纹检测 · Codex Dubias

[GitHub 仓库](https://github.com/real-Elysia886/magpie-codex-dubias) · [npm 包](https://www.npmjs.com/package/magpie-codex-dubias) · [在 Magpie 中查看报告](docs/magpie-web.png) · [深色报告示例](docs/report-dark.png) · [验证方法与结果](docs/verification.md) · [同类插件](#现有选择)

适用于 Magpie 的本地页面插件，当前只提供 GPT 目标。检测只使用原生 Codex 桌面端交互式对话：每条样本通过本机 `codex app-server --stdio` 发起一次临时会话，以官方 Codex Desktop 的客户端身份握手，适合只允许官方交互式编程客户端的中转站。回答结束后由 Dubias 的离线评分器（`lmfpd --input`）在本机比对参考库；`lmfpd` 不再作为联机采样器运行，旧的 `codex exec` 采样入口已移除。

**为什么还需要这个插件？** 大多数指纹插件经由 HTTP 直接向中转站发请求，只能附加自定义请求头；遇到只放行官方 Codex 交互式编程客户端的中转站时，仍会收到 HTTP 403。本插件让真实的原生 Codex CLI 进程发出请求，以 Codex 桌面端身份完成 app-server 握手，因此能通过这类限制。它还会核对 Magpie 实际转发的路由、指定账号和对话释放回执；不读取或填写 API Key，不复制桌面端登录、配置或聊天记录，参考库和评分都在本机完成。

**这份报告能帮你发现值得复测的线路。** Dubias 的候选范围有限，库内概率再高，也不能单独证明上游真实身份或中转站有意换模。

截图中的 Relay Test 是隔离的本机测试供应商，回答来自公开留出样本。

## Windows 快速安装

前置条件：较新的 Magpie 桌面版、Node.js 22 或更新版本、原生 Codex CLI（Codex 桌面版内置的 `codex.exe` 也可以）。测试环境是 Magpie 0.1.7760、Bun 1.5.0、Node 22.17.0、Codex 0.180.0-alpha.5.1（桌面应用构建 26.1218.51550）。插件本身只监听 `127.0.0.1`，手动检测会消耗所选供应商的额度。

**方式一：从 npm 安装**（Magpie 会拉取发布包并安装依赖）：

```powershell
magpie.com plugin add npm:magpie-codex-dubias
```

**方式二：直接从 GitHub 安装**（需要网络和 npm 源，Magpie 会用 Bun 拉取仓库并安装依赖）：

```powershell
magpie.com plugin add github:real-Elysia886/magpie-codex-dubias
```

也可以先克隆仓库，再按方式三从目录安装。安装后在 Magpie 的 **插件** 页启用，然后到 **供应商** 页面右键点目标中转站，选择 **用 Codex 桌面端测 GPT 指纹**；或从侧边栏 **GPT 指纹 · Codex 桌面端** 页面进入（英文界面名为 **Codex Dubias**）。也可以在 **插件 → 发现** 里搜索 `codex dubias`、`dubias` 或 `指纹`：仓库已打上 `magpie-plugin` 话题，社区索引刷新后卡片显示中文名 **GPT 指纹检测 · Codex 桌面端**；索引同步前，npm 区仍可能显示包名 `magpie-codex-dubias`。

**方式三：从 ZIP 或目录安装**

1. 如果拿到的是 ZIP，请先完整解压到长期保留的目录。包内含 npm 依赖与参考库，不含 Node、Codex 或 Magpie。直接在本项目目录使用时可省略解压。
2. 双击 [install.cmd](install.cmd)。它会检查本地 CLI，然后用 `magpie.com plugin add` 注册当前目录。请保留这个目录。若只复制了源码，脚本会先用 `npm ci --ignore-scripts` 按锁定版本安装缺失的依赖。
3. 在 Magpie 的 **供应商** 页面右键点目标中转站，选 **用 Codex 桌面端测 GPT 指纹**，页面会自动选中该供应商及其检测到的当前或首个 GPT 型号。也可以从侧边栏的 **GPT 指纹 · Codex 桌面端** 页面进入。如果暂时没有出现，先在插件列表检查是否已启用，必要时重新打开 Magpie。

等价的手动安装命令，在解压后的目录使用 PowerShell 运行。

```powershell
# 仅在缺少 node_modules 时执行
npm ci --ignore-scripts --no-audit --no-fund
npm run check
magpie.com plugin add (Get-Location).Path
```

卸载时，先结束正在进行的检测，再用 [uninstall.cmd](uninstall.cmd) 或在 Magpie 插件页移除当前插件。脚本只注销当前目录，保留源码。请勿在另一个位置重复安装同一插件。

## 第一次检测

- **选择供应商**　页面只列出检测到 GPT 型号的供应商，不再显示路由组或 `供应商/型号` 组合字符串。当前路由所在的供应商会带“当前”标记。路由组不在页面展示，也不能作为新检测目标。
- **选择标称型号**　“标称 GPT 型号”只提供所选供应商在 Magpie 目录中检测到的 GPT 型号；不再手填自定义型号或跨站选择。型号精确区分，比如 `gpt-6.3-astra` 和 `gpt-6.3-astra-mini` 分开处理。没有对应参考条目时只显示候选，不判断是否相符。
- **指定账号（可选）**　只有一个可用账号时自动选中，多个账号时按 Magpie 策略分配或手动指定一个，便于复测。指定账号使用 Magpie 的 `X-Magpie-Account`。若网关无账号列表，可按供应商策略分配。
- **先看费用和并发**　打开页面和刷新仅检查本地运行环境、网关模型和账号目录。点 **开始检测** 才启动采样。可选 1 或 2 条快速初筛，推荐 3 条完整检测；默认 `low`，单条时限 180 秒。**同时对话数**默认 3 条，可选 1 至 6 条，单次和批量检测共用这个上限；同一轮会同时打开多条临时对话，而不是逐条串行。采样不自动重试。CLI 的上下文、推理、重连和 Magpie 的路由回退都可能增加费用；取消会停止本次本地进程树，已发出的请求可能仍计费。
- **查看报告**　展开“采样与路由明细”，核对 Magpie 的最终转发型号、上游自报型号、网关尝试次数以及指定账号是否一致。账号序号只在同一轮内有效。可以复制摘要，沙盒不允许直接复制时会给出选中的文本。插件会在本机保存最近 100 项报告，并保留检测时间、路由摘要、判定和候选排名，不保存原始回答、提示词、密钥或 Codex 会话 ID。

## 批量检测

- 展开 **批量检测**，勾选一家或多家供应商即可一次加入，不用逐项切换上方选择器再加入。
- 每一行可选择该供应商检测到的 GPT 型号和账号：按 Magpie 策略分配、指定某个账号，或对多账号供应商选“全部账号”逐账号检测。只有一个账号时默认固定该账号。
- **加入所选** 会把勾选行展开成待测列表（每个账号选项一项）；加入时保存当前的推理强度、样本数和单条时限。**勾选同型号各站** 会勾选其他检测到当前所选型号且支持当前推理强度的供应商；**全选可检测**、**清空勾选** 便于快速操作。供应商行不支持当前推理强度时会禁用并提示。
- 待测列表最多 20 项；重复目标（相同路由、账号选项和推理强度）会自动排除；超出上限时整次加入不生效，不会只加入一部分。
- 开始批量检测后，各目标共享同一个“同时对话数”上限并发执行，某个对话槽位空出就启动下一项。每个目标开始前会再次核对 Magpie 目录，不会悄悄解除已指定的账号。单个目标失败不会停止其他目标；取消整批会停止正在运行的目标，尚未开始的项记为跳过且不写入报告。
- 同一目标内一条样本失败（包括上游拒绝）时，会停止为该目标发起后续样本，并中止同组仍在进行的对话。并发下如果其他样本已经被上游收到，它们可能仍会计费；被中止的样本会标记为 `stopped-early`，报告会列明并保留已完成的有效回答。

## 结果判断

| 页面提示 | 能从本轮得出的信息 |
| --- | --- |
| 指纹相符或有差异 | 3 个独立的 Codex 会话各有一条有效回答、路由记录完整、标称型号在库、首位候选库内概率至少 80%，再比较精确的参考库 ID。出现差异时应在同一账号、同一推理强度下独立复测。 |
| 仅供初筛 | 只有 1 至 2 条有效回答，只有排序分数，不提供概率。 |
| 候选证据不足 | 校准不可用或首位概率低于显示阈值。80% 是本插件的展示规则，由插件作者选定。Dubias 没有给出这种真伪界线。 |
| 样本分布异常 | 某条回答的有效整数全部不小于 200。按 Dubias 终端的提示，这种分布可能受题目影响，结果不可靠。插件会隐藏概率，保留排名供排查，建议重新抽题。 |
| 路由有变化或记录不完整 | 站点、账号、推理强度、发出的型号、返回自报型号发生混合，或无法从 Magpie 取到完整记录。不要把合并结果归给其中某个站点。 |
| 共用指纹或参考库未收录 | 当前参考库把 GPT-6 Astra 和 GPT-6.1 Sol 合并为一个条目。未收录的型号也可能与库内某个候选高度相似。 |
| 上游限制了客户端 | 上游给出仅允许官方交互式编程客户端的 HTTP 403。本次对话已按 Codex 桌面端（Codex Desktop）身份发起；若仍被拒绝，说明该站还限制客户端版本或采用了其他校验方式。报告会关联 Magpie 中同一会话的失败路由和状态码，但没有回答可供判型。请向供应商核实其允许的客户端和版本。 |
| 没有有效样本或无法评分 | 采样明细会列出安全的固定错误说明和 HTTP 状态码。原始上游错误可能包含本机路径，不会放进复制报告。 |

[Dubias 原理](https://lm.ikale.io/docs/principles)与[免责声明](https://lm.ikale.io/docs/disclaimer)解释了参考库的边界。当前打包的 `lmfpd@0.0.1798136798414` 含 2026-12-22 的 89 个候选、13 个 GPT 参考条目。为了识别跨系列的异常，评分保留 Dubias 所有候选。当前没有 Claude 或 Gemini 采样入口。

## 采样流程

```text
插件 → 原生 Codex CLI：codex app-server --stdio 临时对话 → 本机 Magpie → 所选中转站
插件 ← 最终数字回答 → 关闭并清理临时对话 → lmfpd --input 本机离线评分
```

插件会为每次检测准备隔离的临时配置。单独运行离线评分命令不会发起模型请求，但需要先用插件导出的回答文件；不要手工构造或上传真实回答。参考命令形态如下：

```powershell
node ./node_modules/lmfpd/bin/fpd.js --input outputs.json --json --no-update-check
```

“Codex 桌面端对话”模式通过原生 `codex app-server --stdio --strict-config` 为每条样本启动独立进程，并以官方 Codex 桌面端的客户端身份握手：`clientInfo` 的名称为 `Codex Desktop`，版本取本机已安装桌面应用的构建号（优先读取 `codex.exe` 同目录的 `owl-app.ini`，其次读取 Magpie 记录的同一 Codex 发行版对应的应用构建，最后使用已知桌面构建号），会话标记为用户发起的临时对话（`threadSource: user`）。临时配置还会附带桌面端会发送的 `version` 请求头和路由提示 `x-codex-routing-hint`。这些只是请求身份与路由元数据，不读取或使用桌面端的登录、配置和聊天记录。随后 Magpie 原样转发这些请求头，再到达中转站。

每条样本使用独立的临时 `CODEX_HOME`、配置和 `work` 工作目录；同一轮的所有样本位于一个临时根目录 `dubias-run-*` 下。临时对话都是 `ephemeral`，从不写入 Codex 聊天历史或桌面侧栏。收到最终回答（或失败）后，插件发送 `thread/unsubscribe` 释放对话并等待确认，随后关闭该进程，该样本的临时目录立即删除；整轮结束后删除临时根目录。离线评分也会把输出写入评分子目录并限制本机同时评分进程数。评分只读取临时文件，不访问网络，不接触上游凭据。

插件会核对所选路由、推理强度、样本数量、传输类型、参考库摘要、回答文本与预期整数数量。缺少 CLI 或启动失败时终止本轮。网页与插件服务均不直接发送模型推理请求。强制结束系统进程或磁盘被占用时可能残留 `dubias-run-*` 临时目录；可先确认没有检测在运行，再手动删除。

Codex CLI 通过 Magpie 的 Responses 网关与中转站通信。网关按已配置的供应商和账号处理上游鉴权。插件服务自身只从本机 Magpie 读取下列三个接口。

| 只读接口 | 用途 |
| --- | --- |
| `GET /v1/models` | 检测到 GPT 型号的供应商路由 |
| `GET /v1/magpie/accounts?models=1` | 启用账号、供应商显示名与检测到的型号 |
| `GET /v1/magpie/route?session=…` | 用每个 Codex 线程的会话编号查对应路由记录，仅取摘要 |

Dubias 采用每个会话最后一条模型消息。Codex 的系统指令、工具环境、供应商改写、推理强度都会影响数字分布。建议在同一 CLI 版本、同一强度、同一账号下复测。站点自报型号和转发型号单列，供核对别名和版本后缀。

**数据范围**　插件只读取 Magpie 目录中的路由、供应商显示名、检测到的型号和账号摘要；账号固定值只保存在本机插件服务内存中，不进入页面、历史或日志。每次检测在系统临时目录创建隔离的 `CODEX_HOME` 和工作目录，只指定回环网关，禁用搜索、Shell 工具与历史持久化。不会改写原有 `config.toml`，不复制原有登录文件或项目指令，也不把上游 API Key 填给 Dubias。对话只借用桌面端握手标识和构建号，不连接正在运行的桌面端进程，也不读写其会话。每条临时对话在回答后释放清理，不进入 Codex 聊天历史。旧的 `codex exec` 历史记录仍可查看、复制和删除；载入设置时会按当前目录核对供应商和检测到的型号，新检测只支持 Codex 桌面端对话。采样当然仍会经过你选的中转站，Magpie 和上游各自的日志、计费设置照常生效。

**本机使用范围**　网关需允许本机 CLI 访问。若网关强制要求单独鉴权，插件不会自动读取密钥去尝试登录。请核对网关访问设置，不要把 API Key 写进插件路径或模型名称。插件的页面服务只监听 `127.0.0.1`。宿主程序能访问本机文件，Magpie 会显示这项提示。请仅从可信目录安装。

## 插件选项和排查

| 选项 | 默认 | 用途 |
| --- | --- | --- |
| `port` | 37651 | 本地插件页面端口，冲突时在 Magpie 的插件选项中改成空闲端口。 |
| `gatewayPort` | 自动 | 优先使用 Magpie 的 `MAGPIE_ADDR`，单独运行默认为 3425。仅可填端口。 |
| `codexPath` | 自动 | 原生 CLI 的绝对路径。支持 PATH、常见 npm 原生目录及 Windows 商店 Codex 包。Windows 不能用 `codex.cmd` 或 `codex.ps1`。 |
| `nodePath` | 自动 | Node 22+ 的可执行文件绝对路径。 |
| `autoCheckUpdates` | `true` | 打开页面时检查 npm 上是否有新版离线评分器；只查询发布信息，不上传路由或样本。 |

若 CLI 找不到，先用 `npm run check` 检查。若 Magpie 中没有可用供应商，检查本机网关及相应账号是否启用。若只需在浏览器打开同一个页面，可在未运行 Magpie 插件服务的情况下使用 `npm start`，地址为 `http://127.0.0.1:37651/`。不要与插件同时占用相同的端口。

## English

**Codex Dubias** is a local Magpie page plugin for GPT fingerprint checks using native Codex Desktop conversations and [Dubias](https://lm.ikale.io/docs/principles)' offline `lmfpd` reference bank. It requires a recent Magpie with `page.service`, Node.js 22+, and a native Codex CLI (the `codex.exe` bundled with the Codex desktop app also works).

- **Codex Desktop conversation only**: each sample runs an isolated `codex app-server --stdio` with the official **Codex Desktop** client identity (its installed app build, user-originated ephemeral thread, desktop `version` and `x-codex-routing-hint` headers). This lets it pass relays that only accept the official interactive coding client. `lmfpd` is used only as the offline scorer (`--input`), never as a live sampler; the old `codex exec` sampler is gone.
- **Provider and detected-model selectors**: the route dropdown lists providers only, and the claimed-model selector offers only GPT models detected for that provider. Legacy `codex exec` history records can still be viewed, copied and deleted.
- **Concurrent multi-provider batch runs**: pick any number of providers in the checklist, choose a detected model and account policy per provider, and add them all at once. A shared **concurrent conversations** limit (default 3, range 1–6) is used by both single and batch runs, so multiple temporary conversations run at once. Within a target, a failed sample stops further samples for that target and aborts in-flight siblings; other targets continue. Requests already sent may still be billed.
- Every sample uses its own temporary `CODEX_HOME`, config and work directory; conversations are ephemeral (never written to Codex chat history), released with `thread/unsubscribe` when finished, and the temp directories are removed afterwards.
- It verifies the route Magpie actually used, pinned accounts and release receipts, keeps only sanitized local history, and never stores API keys, raw replies, prompts or session IDs. It only listens on `127.0.0.1` and reads the local Magpie gateway.

Install from npm (Magpie fetches the published package and installs its dependencies):

```powershell
magpie.com plugin add npm:magpie-codex-dubias
```

Or install from GitHub (Magpie fetches the repository with Bun and installs its npm dependencies):

```powershell
magpie.com plugin add github:real-Elysia886/magpie-codex-dubias
```

You can also search **Plugins → Discover** for `codex dubias`, `dubias`, or its Chinese keywords: the repository carries the `magpie-plugin` GitHub topic, so once the community catalog refreshes the card shows the Chinese name **GPT 指纹检测 · Codex 桌面端**. Until that index syncs, the npm section may still show the raw package name `magpie-codex-dubias`.

Manual runs consume your relay quota. Lower the concurrent conversation limit if a relay rate-limits or rejects requests. Candidate rankings are statistical evidence from a closed reference bank, not proof of upstream model identity.

## 现有选择

- [社区 Fingerprint](https://github.com/magpie-community/plugins/tree/main/packages/fingerprint) 适合通过 Magpie 网关选账号进行指纹检测。它的 Codex CLI 选项提供请求头预设。可对照[预设](https://github.com/magpie-community/plugins/blob/52d1dd9f0de74a7b47d540b337a64a0707ba818b/packages/fingerprint/src/header-presets.ts)和[采样代码](https://github.com/magpie-community/plugins/blob/52d1dd9f0de74a7b47d540b337a64a0707ba818b/packages/fingerprint/src/detector.ts)。
- [GPT Probe](https://github.com/Bjorne1/magpie-gpt-probe) 有 Dubias 行为指纹等分层检测。[L2 采样实现](https://github.com/Bjorne1/magpie-gpt-probe/blob/544f3bb9d4e1cd465bb536eae7df0a86c1090988/src/l2-fingerprint.mjs#L135)向 Magpie 网关的 Responses 或 Chat Completions 接口发请求。
- [Fingerprint Lab](https://github.com/2010384626/Magpie-Fingerprint-Lab) 支持对比多条路由。[Codex 客户端预设](https://github.com/2010384626/Magpie-Fingerprint-Lab/blob/HEAD/lib/engine/clients.mjs)按客户端请求特征配置采样。
- [Model Fingerprint](https://github.com/Shmi11y/magpie-model-fingerprint) 也提供基于 SDK 的指纹排名。

本项目专注于通过原生 Codex 桌面端对话采样。不启动定时检测，不自动停用账号、隔离路由或修改供应商设置。

## 开发和复测

```powershell
npm run check     # 版本、CLI 参数、Magpie 列表，不发送模型请求
npm test          # 本地单元测试、并发与批量调度、服务测试
npm run test:cli  # 真实 Codex 桌面端对话 + 本机模拟网关 + 离线 lmfpd 评分
node test/preview.mjs  # 浏览器预览使用模拟网关，终端打印本地地址
```

模拟网关只回放 [Dubias 官方留出样本](test/fixtures/README.md)，这些结果不代表任何真实中转站。额外的真实 Magpie 与宿主复测命令见 [验证记录](docs/verification.md)。

参考库和依赖锁定版本，以便复现。升级时更新 `lmfpd` 的精确版本和锁文件，再复测报告结构、元数据和本机 CLI。插件代码使用 MIT 许可，分布提示适配自 [Dubias 的终端逻辑](https://github.com/Ikaleio/dubias/blob/fec1f13a4a747eddbe6b787dd07d4d70a6eb5c08/shared/sample-distribution.ts)，见 [Dubias 许可](docs/Dubias-LICENSE.txt)。第三方依赖和测试数据保留各自许可。
