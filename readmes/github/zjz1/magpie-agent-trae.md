# Magpie Agent for Trae CN

[English](README.en.md)

在 Trae CN 的本地任务中使用 Magpie 模型和路由组，查看请求用量。0.5.6 支持在指定的 Windows 3.4.38、3.4.42、3.4.44 和 3.4.45 构建上更新已有托管模型。默认手动管理，首次添加仍需在 Trae 中完成。

本项目基于 [`lmy414/magpie-agent-trae`](https://github.com/lmy414/magpie-agent-trae) v0.4.1（commit `52c9f5b`）修改。用量统计、会话归因、诊断命令、版本适配和文档改动由本项目维护；原项目作者、贡献者和第三方说明见 [`NOTICE.md`](NOTICE.md)。

## 兼容性

**请选择本地任务。** 默认桥接地址是 `127.0.0.1:3498`。云端任务的这个地址指向云端环境自身，不能直接访问你电脑上的 Magpie。请以任务的执行位置为准，不能只看 IDE 或 Agent 界面。

**升级 Trae 后**，插件不会因为版本号陌生而关闭本地转发、流式响应或用量统计。已有模型的地址和 ID 仍匹配时可以继续使用。自动写入模型目录则只支持下表指定构建，未识别的构建回退到手动管理，不删除已有条目。

完整自动同步仅适用于下表中的已核验或候选构建。已有条目同步实验单独校验构建号和模块 SHA-256，不等于完整自动同步。

| 平台与 Trae CN 版本 | 接入方式 | 验证范围 |
| --- | --- | --- |
| Windows 3.4.18 | 已核验安装支持自动同步 | 目录同步和 DeepSeek 对话已验证。 |
| Windows 3.4.20 | 已核验安装支持自动同步 | 模型新增、修改、删除和回读已验证。 |
| Windows 3.4.24 | 已核验安装支持自动同步 | 凭据和登录会话已验证；测试创建的临时模型已清理。 |
| Windows 3.4.25（构建 2.3.108162） | 已核验安装支持自动同步 | 4 个现有模型的后台同步和 Trae 账户目录回读已验证。 |
| Windows 3.4.28 | 已核验构建支持自动同步 | 原生布局与凭据扫描单元测试通过；未进行该版本客户端实测。 |
| Windows 3.4.33 | 单 `harness.dll` 自动同步 | 安装发现、原生库哈希与只读凭据适配已验证；模型目录写入回归尚未完成。 |
| Windows 3.4.36 | 单 `harness.dll` 自动同步 | 真实目录凭据验证、8 模型写入回读、临时模型增改删烟测和供应商增删同步测试已通过。 |
| Windows 3.4.38（2.3.119685） | 默认手动；可选已有条目同步实验 | 已验证构建识别及模拟目录回读，未验证真实账户写入。不能首次创建模型。 |
| Windows 3.4.42（2.3.122315） | 默认手动；可选已有条目同步实验 | 已验证构建识别及模拟目录回读，未验证真实账户写入。不能首次创建模型。 |
| Windows 3.4.44（2.3.124243） | 默认手动；可选已有条目同步实验 | 候选列表和本地对话已实测。目录变更仅模拟验证，不能首次创建。 |
| Windows 3.4.45（2.3.125734） | 默认手动；可选已有条目同步实验 | 本地请求和用量、独立工具单条改名与还原已实测。常驻自动写入和重启后保留情况未实测。 |
| macOS 3.4.20 | 标准安装支持自动同步 | 已验证模型新增和移除，确认客户端文件未改动且应用代码签名有效。 |
| macOS 3.4.28、3.4.32 | 标准安装支持自动同步 | 仅通过布局单元测试；未进行 macOS 真机验证。 |
| 其他版本或构建（包括 macOS 3.4.24 和 3.4.25） | 手动接入 | 自动同步未经验证。 |
| Linux | 桌面端适配未经验证 | 可移植代码的单元测试可在 Linux 运行。 |

Windows 标准安装位于 `%LOCALAPPDATA%\Programs\Trae CN`。插件也能从注册表发现安装到其他目录的 Trae CN。对于移动过的安装，可以用 `TRAE_APP` 指向包含 `product.json` 的应用资源目录。感谢 CN-P5 分享 Windows 多盘安装的发现方法。[Magpie Trae Evergreen](https://github.com/CN-P5/magpie-trae-evergreen)

macOS 标准安装为 `/Applications/Trae CN.app` 或 `~/Applications/Trae CN.app`。其他位置的 macOS 安装请手动接入。

## 安装

先安装并登录 Trae CN，再在 Magpie 配置可用的模型。然后运行以下命令安装插件。

```sh
magpie plugin add "github:zjz1/magpie-agent-trae"
```

从 0.5.6 起，Git 导出包与 npm 运行包使用相同的文件清单。完整克隆仍包含开发文件。本地路径与 GitHub 是不同的安装来源；要让插件市场识别安装，请使用上面的 GitHub 地址，不要同时注册两份。

如果 Magpie 校验时列出了 `.github/workflows/ci.yml`、`scripts/magpie-acceptance.mjs` 或 `test/`，说明被检查的目录包含开发文件。CI 会下载并校验 Magpie 测试程序，验收脚本和桥接测试会请求本地测试服务。它们不属于插件运行所需的文件。

要只安装运行包，从[发布页](https://github.com/zjz1/magpie-agent-trae/releases)下载 `magpie-agent-trae-<version>.tgz` 和 `SHA256SUMS.txt`，核对 SHA-256 后解压到单独的长期目录，在其中的 `package` 目录运行 `magpie plugin add .`。请保留该目录；本地路径安装需要手动升级。若提示涉及其他文件，请先核对具体行为。

上面的 GitHub 安装命令不带 `#tag`，会跟随仓库默认分支。`#vX.Y.Z` 这类固定 tag 适合需要精确复现的安装，但会一直停留在该 tag，即使仓库已有新提交也不会发现更新。GitHub 插件默认不会静默自动更新；如希望 Magpie 自行更新，可运行：

```sh
magpie plugin autoupdate magpie-agent-trae on
```

在 Magpie 的 Agent 页面打开 Trae 接入开关。如果列表中看不到 Trae，展开底部的“显示其余”。插件在 Windows 和 macOS 上都使用 `dir: '~/.trae-cn'` 发现 Trae。`~/.trae-cn` 是 Trae 的跨平台产品数据目录。

### 从旧版本或固定 tag 升级

先确认当前安装是否被固定 tag 钉住：

```sh
magpie plugin list --json
```

如果 spec 中含任意 `#vX.Y.Z` 固定 tag，它不会发现后续提交。用不带 tag 的 spec 重装，并开启 Magpie 的自动更新：

```sh
magpie plugin add "github:zjz1/magpie-agent-trae"
magpie plugin autoupdate magpie-agent-trae on
```

不希望自动更新时，也建议先执行上面的重装命令，之后用 `magpie plugin update` 手动更新。该命令会更新所有已安装插件，不只是本插件。

### 完整自动同步（仅限支持的构建）

初次同步完成后，打开 Trae 的模型菜单，选择带“· Magpie”后缀的条目。安装后无需重启 Trae。

**先确认写入，再刷新菜单。** 在 Magpie 新增或移除模型后，等同步完成，再关闭并重新打开模型菜单。仍看不到变更时，可以切换项目或重启 Trae。重启只能重新加载已保存的目录，不能创建或更新条目。

修改 Magpie 供应商后，如果对 Agent 暴露的模型 ID、名称或能力发生变化，插件会监听 `connection.json` 并更新 Trae 目录。请先用 `magpie-trae status` 确认 `sync.state` 为 `synced`，再重新打开模型菜单或重启 Trae。若只修改上游 API Key、账号或实际地址而模型 ID 不变，Trae 无需修改：所有请求仍先到本地桥接，再由 Magpie 路由到新供应商。

`sync.state=manual` 表示当前不自动写入目录。可能是构建不支持、实验选项未开启，或缺少可管理的记录。插件会检测同一安装目录的版本变化，进入手动模式不会删除已有模型。

**Windows 3.4.38 / 3.4.42 / 3.4.44 / 3.4.45**：运行 `magpie-trae sync` 查看桥接地址和可用模型 ID。已有模型的 ID 和地址仍匹配时可先直接使用，无需重新添加。对常换供应商的模型，可在 Trae 中使用已配置的 Magpie 路由组 ID，后续保持组 ID 不变，在 Magpie 调整其目标。新增或删除模型 ID 时，仍需在 Trae 手动调整。

**只读自检**：在本地任务发消息前后各运行一次 `magpie-trae compat`。遇到 `4028 / ConnectionRefused` 时，若 `received` 未增加，先确认执行位置、Magpie 运行状态和端口。若已增加，再比对 `rejected`、`requests` 和 `withUsage`。用 `lastInboundAt` 和 `lastRequestAt`（UTC）核对时间，避免把上一次的 HTTP 200 当成本次结果。桥接重启会清零计数。`catalogSupport` 是命令行程序识别的能力，实际状态看 `bridgeVersion` 和 `runtimeSync`；请求成功不表示账户目录已同步。

`status` 中的 `sync.catalogChanged` 比较当前 Magpie 目录和上次无告警同步时的目标目录，不是 Trae 账户目录实况。缺少基线时不显示。手动模式下 `sync` 的模型数来自桥接，无法连接时为 `null`。

### Windows 3.4.38 / 3.4.42 / 3.4.44 / 3.4.45：已有条目同步实验

`syncExistingModels` 默认关闭。开启后，常驻插件可修改 **Trae 账户中的模型设置**。建议先在测试账户限定一个已有模型。单条改名后，设置页和聊天菜单都能显示新名称；若菜单未刷新，可先打开“设置 → 模型”，再重新打开菜单。刷新时机由 Trae 决定。

**仅同步一个模型**：在插件选项中先把 `syncManagedModelId` 设为完整 ID（例如 `provider/team/model`，不是展示名或 `group/` 路由组），再开启 `syncExistingModels`。`sync.scope=single` 表示仅核对这一条，可更新名称和能力，或恢复由插件停用的同 ID 条目。此模式不切换供应商、不停用、不新增。ID 缺失或无效时暂停；出现 `trae_scoped_journal_pending` 时，请先核对未完成的目录操作。**留空表示不限制范围**，如需退出，请先关闭 `syncExistingModels` 再清空 ID。

- 只处理当前账户、当前租户、同一桥接地址下由插件创建且有完整同步记录的条目。手动添加、接管、已编辑、缺失或存在冲突的条目不自动修改。
- Trae 的“模型展示名称”用于菜单显示，插件通常在 Magpie 提供的名称后加上“· Magpie”。仅改展示名称不会切换模型或供应商。在 Trae 内手动改名不会反向更新 Magpie；名称与上次同步记录不符时，插件会跳过该模型。
- 未限定单个 ID 时，匹配的模型可以更新名称和能力；从 Magpie 目录移除时尝试停用，按相同 ID 加回时尝试恢复。停用不是删除。断开连接或关闭实验不会撤销此前已完成的修改。新模型和空目录仍需手动配置。
- `syncProviderChanges` 默认关闭，必须同时开启 `syncExistingModels`。插件按首个斜杠后的完整 ID 匹配供应商，例如从 `a/team/model` 切到 `b/team/model`。连续切换时，优先匹配唯一的未停用来源；只有插件记录和 Trae 目录都确认停用，才将旧条目排除在优先匹配之外。若只剩一条已停用的来源，仍可复用。路由组、来源或目标不唯一时不改 ID，按普通增减处理。后续请求可能发送给不同的服务商。关闭选项不会回滚。
- 两边都有托管记录时，插件保留各自的 ID，先核对新条目的配置和启用状态，再停用旧条目。若出现 `trae_replacement_not_ready`，请检查目标条目是否缺失、被手动修改或存在冲突。旧条目暂不关闭，但 Magpie 已移除的 ID 不能再用于请求。仅旧条目有记录时，原位修改模型 ID 仍是未实机验证的实验。
- 升级后，插件可通过回读确认旧版已完成但未收到响应的新增或更新；这不代表新版可以首次创建模型。返回支持完整同步的版本时，常驻插件会先核对未确认的已有条目更新。遇到 `trae_native_change_unconfirmed` 或 `trae_managed_update_unconfirmed`，请先核对原账号的模型目录，不要删除同步记录或重复添加。
- `sync.state=managed` 表示对已有条目完成一轮核对，不表示全部模型已同步。查看 `reassigned`、`updated`、`disabled`、`restored` 及 `warnings`。`trae_managed_update_unconfirmed` 表示写入结果无法确认，暂停后续修改，请先核对 Trae 目录。`magpie-trae sync` 在此模式只报告桥接状态，实际写入由常驻插件调度。
- 常驻插件等待自身端口真实监听后才发布模型。端口占用期间显示 `trae_bridge_not_listening`；监听意外中断后重试，主动停止时不会重启。
- 目录未明确返回启用状态、同一条目在不同分组的回读冲突，或受检查的保留字段发生改变时，停止本轮写入。

### 手动接入

运行 `magpie-trae setup` 查看本地桥接 URL 和访问令牌，再运行 `magpie-trae models` 查看可用的模型 ID。如果在源码目录操作，可以用 `node cli.mjs setup` 和 `node cli.mjs models`。

在 Trae 的“设置 → 模型”中添加 OpenAI Chat Completions 自定义模型，打开“完整 URL”，填入桥接 URL、本地令牌和模型 ID。此后增删或修改模型时，也在 Trae 的设置中管理这些条目。[Trae 模型设置](https://docs.trae.cn/ide_custom-models)

**模型列表发现**：在支持读取模型列表的添加窗口中，选择 OpenAI Chat Completions，关闭“完整 URL”，填写基础地址 `http://127.0.0.1:3498/v1`（如改过端口请替换）和本地桥接标记。打开模型 ID 下拉框。若界面未列出模型，可按上面的完整 URL 方式手动填写。列表发现不会替你保存、修改或删除账户条目。

用 `magpie-trae compat` 对比操作前后：`catalogReads` 为成功读取列表的次数，`lastCatalogAt` 为最近读取时间，`chatReceived` 为收到的聊天 POST 次数，`received` 包含其他非健康检查请求。目录读取不计入推理用量。旧桥接缺少的计数显示为 `null`。`catalogReason` 描述本次安装探测，`runtimeCode` 来自运行中的插件；两者可能不同。

启动时未定位到应用目录，插件每分钟重试。已定位的安装迁移到其他目录后，请重启 Magpie。若原生同步报告 `trae_model_create_unverified`，请先核对 Trae 目录；插件保留待确认记录，避免重复创建。不要直接删除同步记录。仅安装一个版本，避免多个运行时管理同一配置。

## 能力

模型目录和能力的同步，以及移除和断开时的清理，仅适用于支持自动同步的构建。手动接入的模型也能使用本地桥接。

| 功能 | 行为 |
| --- | --- |
| 模型目录 | 同步 Magpie 提供的模型和路由组，在 Trae 内切换 |
| 模型能力 | 同步图片能力、上下文长度、输出长度和思考档位 |
| 请求转发 | 保留流式输出、图片、工具调用和思考参数 |
| 目录更新 | 写入后回读确认；菜单显示可能滞后 |
| 移除与断开 | 仅完整自动同步会删除插件新建且未手动修改的条目，恢复接管前已有条目的配置 |
| 资源库 | 在 Magpie Library 中选择要同步的规则、技能和 MCP 服务器。macOS 上仅规则和技能可自动同步 |

图片、工具和思考能力取决于所选上游。上游的套餐到期、限流和余额不足仍会原样报错。

### macOS 资源库限制

macOS 上的 `$APPDATA` 为空。`$APPDATA/Trae CN/User/mcp.json` 因此展开为绝对路径 `/Trae CN/User/mcp.json`。Magpie 尝试创建 `/Trae CN` 时会遇到只读文件系统错误，所以无法自动写入 MCP 配置。规则和技能使用 `~/.trae-cn`，可以正常同步。

## 工作原理

下图展示完整自动同步时的聊天请求、模型目录同步和凭据用途。

![Magpie 与 Trae 的聊天请求、模型目录同步和凭据用途](assets/architecture.zh-CN.svg)

### 模型怎样进入 Trae

`connect()` 返回 Magpie 网关地址、密钥和所选模型的能力信息。Magpie 宿主将这些信息写入 `~/.config/magpie-trae/connection.json`。Trae 的发现目录与连接配置分开，清空所选模型不会删除发现目录。[`trae.agent.js`](trae.agent.js)

同步器将选中的模型转换为 Trae 的自定义模型配置，写入 Trae 账户服务。模型地址统一指向本地桥接，上游供应商的密钥和实际地址留在 Magpie。插件使用当前系统已登录的 Trae 会话调用模型管理接口，不直接写入 Trae 的 SQLite 模型缓存。[`sync.mjs`](sync.mjs)、[`trae-api.mjs`](trae-api.mjs)

完整自动同步会按构建校验已安装的原生库。安装包不包含 Trae 原生库或内置密钥。已有条目同步实验只更新模型配置，不生成新凭据。[`managed-catalog.mjs`](managed-catalog.mjs)

### 聊天请求怎样转发

只有能访问桌面桥接的任务才能使用此转发路径。插件不提供云端隧道，实际供应商由 Magpie 的路由配置决定。

桥接默认监听 `127.0.0.1:3498`，只接受来自回环地址的请求。它拒绝带浏览器 `Origin` 的请求，并检查本地 `Host`、本地令牌和所选模型 ID。转发时使用 Magpie 网关密钥，保留消息体和响应流。流式请求会补上 `stream_options.include_usage: true`，让上游返回 token 用量。正常 SSE 分片按原字节转发；只有成功流缺少标准结束帧时，桥接才根据明确的结束证据补齐 `finish_reason` 或 `[DONE]`。下游连接提前关闭时，桥接会关闭对应的上游请求。[`bridge.mjs`](bridge.mjs)

### 同步与撤回

下图展示完整自动同步的目录写入和撤回流程，不适用于已有条目同步实验。

![模型同步、Trae 读取目录的时机与断开恢复](assets/lifecycle.zh-CN.svg)

同步器监听连接配置变化，并保留每 5 秒检查和每 60 秒核对作为回退。目录变化会立即进入串行对账；接口响应和回读确认也需要时间。没有变化时不重写 Trae。手动模式也会持续更新状态，但不会调用 Trae 云端写接口。[`sync.mjs`](sync.mjs)

每次写入前，插件先记录待完成操作，调用接口后再回读确认。若响应丢失，下次同步会先查询目录，再决定是否重试。移除模型或断开时，插件只处理日志记录的模型。用户在 Trae 中改过的条目会保留，并显示 `model_edited_in_trae`。账号变化后，插件会停止使用旧账号的日志。

批量新增或更新模型时，写入之间默认间隔约 250ms。遇到 429、5xx 或明确的临时网络错误时，插件会进行有限退避；但新增模型若无法回读确认，会保留 pending 状态交由下次同步处理，不会在当前批次盲目重试并创建重复条目。

如果端口或旧安装留下了不再使用的“· Magpie”条目，可先运行 `magpie-trae cleanup` 预览。命令只考虑未纳入恢复日志、未在当前选中目录中、指向回环地址且桥接不应答的条目；只有显式运行 `magpie-trae cleanup --apply` 才会删除。

## 恢复与卸载

- 手动接入时，在 Magpie 关闭 Trae 接入，再到 Trae 的“设置 → 模型”中移除不再使用的手动条目，然后卸载插件。
- 已有条目同步实验不会在断开时自动撤销更改。卸载前请在 Trae 中核对并处理不再使用的条目。
- 使用完整自动同步时，在 Magpie 关闭 Trae 接入，等待同步状态变为 `disconnected` 后再卸载插件。撤回完成前请保留 `managed-models.json`。

### 旧版客户端清理

插件仅在执行 0.3.x 遗留清理命令时修改 Trae 客户端文件。

旧版 Windows 安装可能在 `out/main.js` 末尾留下加载语句。对于 Windows 标准安装，在源码目录运行 `node cli.mjs restore-client`。命令只移除与旧版完全匹配的加载语句，并删除 `out/magpie-model-refresh.cjs`。在 macOS 上，该命令返回 `not_needed`。

## 会话与用量

Magpie 将桥接请求记到 `trae-local`。「概览」汇总所有请求；「会话」只汇总 `session` 非空的记录。桥接会自动归因：

- 优先使用请求中的显式会话头；
- 其次使用请求体中的 `initial_user_message_id` 或 `conversation_id`（如果 Trae 提供）；
- 有请求级关联 ID 时，从 Trae 渲染日志只读提取真实 `sessionId`，不猜测当前活跃窗口；
- 否则使用多组历史消息指纹续接。压缩后仍共享历史消息时可续接，单条历史消息唯一匹配时也可续接；如果请求只剩一条全新的摘要且没有请求级关联 ID，会保守创建新会话，不按时间窗口猜测。

桥接只保存会话 ID、哈希、时间和调用次数，不保存提示词、回复或图片正文。自动状态文件是同目录的 `session-state.json`（v2，兼容 v1），默认不按天数或会话数量截断；每个会话最多保留 12 组指纹快照，每组最多 32 个近期哈希。`"sessionAttribution": false` 关闭全部自动归因，`"traeSessionSource": false` 仅关闭日志关联。桥接不修改 Trae 数据，也不改写历史用量；会话正文和标题仍由 Magpie 的设置决定。

根因、边界和验收记录见 [`docs/session-attribution.md`](docs/session-attribution.md)。

### Token 用量

Trae 使用原生 `/v1/chat/completions`。OpenAI 兼容的流式接口只有在请求带 `stream_options.include_usage: true` 时才返回 token usage；Trae 默认不带。如果请求缺少该字段，调用仍可能出现在 Magpie 的 Requests 中，但 `in`、`out` 和费用会显示为 0。

桥接会在转发前补上该字段，由 Magpie 自己的 usage sniffer 计入 `trae-local`。这里不需要 `POST /v1/magpie/usage/requests`：该接口是给没有经过 Magpie 的外部调用补账用的，本插件的请求已经经过 Magpie，再次上报会重复计数。

升级后重启 Magpie，让新桥接加载。历史零 token 行不会被重写；只有升级后的新请求会带 token。用以下命令检查最近 7 天：

```sh
magpie-trae usage 7d
magpie-trae usage 30d --json
magpie-trae usage 7d --check
magpie-trae usage 30d --all
```

用量命令先读取总数，再以每页不超过 500 条读取明细。默认最多汇总 5,000 条，`--all` 最多读取 100,000 条；达到安全上限或读取期间总数变化时，结果会标记为不完整。`--check` 在没有记录、出现零 token 行或结果不完整时返回退出码 2，避免对抽样结果给出假通过。桥接同时把最近一次请求的 token 统计放在 `/health` 的 `usage` 和 `lastRequest.usage` 中。

如果某个供应商拒绝 `stream_options`，可在插件选项中设 `"includeUsage": false`。这样桥接不再补字段，但该供应商的 token 可能继续显示为 0。详细根因和验证记录见 [`docs/usage-accounting.md`](docs/usage-accounting.md)。

请求完成后，可用 `node cli.mjs status` 查看最近一次请求的 `lastRequest.sessionHeader`、`lastRequest.sessionSource` 和 `lastRequest.usage`。`sessionHeader` 显示识别到的请求头名称，自动归因时为 `null`；`sessionSource` 为 `header`、`body`、`first-user`、`continuation` 或 `none`。

`/health` 还提供 `streamRepair` 汇总和 `lastRequest.streamRepair`。后者只包含状态、布尔值和计数，不含响应正文。它用于判断 Trae 的流结束错误是否与上游缺少 `finish_reason` 或 `[DONE]` 同时出现。

## 诊断

运行 `magpie-trae status` 查看桥接与同步状态，`magpie-trae sync` 仅在完整自动同步构建上立即对账，其他构建只报告状态，运行 `magpie-trae cleanup` 预览遗留回环条目，运行 `magpie-trae models` 查看桥接提供的模型，运行 `magpie-trae usage 30d` 查看 Magpie 用量页中的 Trae 记录。在源码目录可改用对应的 `node cli.mjs` 子命令。

| 文件 | 位置 |
| --- | --- |
| 连接信息 | `~/.config/magpie-trae/connection.json` |
| 模型恢复日志 | 同目录的 `managed-models.json` |
| 同步状态 | 同目录的 `sync-status.json` |
| 会话归因状态 | 同目录的 `session-state.json` |

`~` 指当前用户的主目录。在 Windows 上对应 `%USERPROFILE%`。`node cli.mjs restore-client` 仅用于单独清理 0.3.x 的 Windows 遗留文件，不能用来恢复模型配置。

连接信息和恢复日志可能包含凭据，请勿上传到 Issue。报告问题时，提供插件和 Trae 的版本、错误代码以及已移除凭据的状态信息。

## 开发与验证

运行测试需要 Node.js 20 或更高版本，无需安装 npm 依赖。用 `npm test` 运行测试，用 `npm pack` 检查安装包。`magpie-trae sessions list` 和 `magpie-trae sessions explain <session-id>` 提供只读会话诊断。

`npm run acceptance` 需要已安装的 Magpie 与 Bun 宿主。脚本使用临时用户目录和本地测试服务，检查 Agent 注册、目录变化、转发、显式与会话自动归集、流式 token 用量、缺失 SSE 终止帧修复、用量分页和资源库恢复。测试夹具只在收到 `include_usage` 时返回 usage，因此能验证桥接补字段是否真的让 Magpie 记账；测试不调用真实模型账户。

`3003` 对应 Trae 的 `MODEL_FAIL`，`SSE finish` 表示流结束失败。桥接现在会修复成功 Chat SSE 流中缺失的标准结束帧，并通过真实 Magpie 隔离验收覆盖完整工具调用后的断尾场景。该修复针对的是上游缺少结束帧这一类问题；Trae 云端返回 HTTP 500、工具结果续接失败以及真实 Trae 长会话中的剩余根因仍未完全确认。

## 许可与来源

项目使用 MIT 许可证。安装包不附带 Trae 客户端文件。登录信息解码代码来自社区实现，图标的归属另有说明。[LICENSE](LICENSE)、[NOTICE.md](NOTICE.md)、[THIRD_PARTY.md](THIRD_PARTY.md)、[ASSET_NOTICE.md](ASSET_NOTICE.md)

项目使用 Magpie 的 Agent 接口，实现参考了社区插件。[Magpie Agent 文档](https://usemagpie.ai/docs/plugins#agents)、[Magpie 社区插件](https://github.com/magpie-community/plugins)
