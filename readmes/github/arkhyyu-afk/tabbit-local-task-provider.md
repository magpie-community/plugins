# Tabbit 本地任务模式（tabbit-local-task-provider）

> **仅限 Tabbit（页问）国际版专业版会员使用。** 支持 `gpt-6.3-astra` 等 GPT 模型，支持原生工具调用、本地文件读写、代码修改、Shell 命令执行及项目自动化，需安装并登录 Tabbit 国际版客户端。

- 包名（机器标识）：`tabbit-local-task-provider`
- Provider ID（机器标识）：`tabbit-local-task`
- 插件显示名称：`Tabbit 本地任务模式`
- 当前正式版本：`0.3.1`（许可证：MIT；零第三方 npm 运行时依赖；默认 `full_access=true` + `auto_approve=true` 开箱即用）
- 开源仓库：https://github.com/arkhyyu-afk/tabbit-local-task-provider

> [English README](./README.en.md)

---

## 1. 专业版会员使用限制（必读）

**本插件的「本地任务模式」仅适用于 Tabbit（页问）国际版专业版会员**（`member_level` 为 `pro`、`ultra` 等付费专业版等级）。普通账号（`free` 或未开通付费会员的账号）不具备本地任务模式权限。

为避免安装后误以为插件故障，插件在以下位置明确提示该限制：

- 插件简介、插件卡片说明、添加账号入口及登录提示；
- 添加账号（连接客户端）时自动核验套餐：若识别为普通套餐，明确提示：
  > 当前账号不支持本地任务模式。本插件仅适用于 Tabbit（页问）国际版专业版会员，请确认账号套餐及客户端登录状态。
- 余额查询遇到普通套餐时也会给出同样的资格提示（并正确保持「登录态仍有效」，**不会**被误标成「登录失效」）。

**请勿混淆以下概念**（插件已分别处理）：

| 实际情况 | 插件行为 |
|---|---|
| 普通套餐（非专业版会员） | 明确提示仅限专业版会员；不判登录失效、不触发重登或换号 |
| 专业版会员额度已耗尽（剩余 `0%`） | 正常显示 `pro`/`ultra` 套餐徽标与精确 **`0%`**，并显示距离下次恢复的**实时倒计时** |
| 专业版会员套餐已过期 | 显示「专业版会员套餐已过期（登录态仍有效…）」，不误判为退出登录 |
| 已导入 Cookie/JWT 但未绑定本地运行时 | 允许独立查询账号套餐与余额；模型调用明确提示「尚未绑定本地任务运行时」，**绝不借用其他 Profile 的运行时** |
| 账号尚未登录 / 凭据过期（上游明确 401） | 明确提示重新登录客户端或重新导入 Cookie/JWT |
| 客户端版本不支持或未启用本地任务功能 | 明确提示客户端本地任务未启用或需升级支持本地任务的客户端版本 |
| 套餐信息暂时无法获取（限流/网络/上游 5xx） | 明确提示暂时无法获取，**绝不**冒充普通套餐或账号失效 |

---

## 2. 运行前提

1. **Tabbit（页问）国际版桌面客户端**（建议 2.2+，含 LocalAgent 本地任务运行时），从 Tabbit 国际版官方站点 `https://web.tabbit.ai` 获取并安装，使用**专业版会员账号**登录。
2. **Node.js 20 或更高版本**（`node.exe`）：本插件的本机桥接器（Bridge）用系统 Node.js 运行，并在需要时自动拉起。请确保 `node --version` 可用，或设置环境变量 `TABBIT_NODE_PATH` 指向 `node.exe`。
3. **Agent2API 网关**：支持 OpenCode v1 脚本插件的 Agent2API（本地生产宿主 v3.7.x / LP 系列已验证模块契约）。
4. 运行 Bridge 与 Agent2API 的电脑需要能访问 `https://web.tabbit.ai`。

---

## 3. 与普通 Tabbit 对话插件的区别

| 对比项 | 本插件（Tabbit 本地任务模式） | 普通 Tabbit 网页对话插件（如 Tabbit 国际版对话插件） |
|---|---|---|
| 执行核心 | Tabbit 客户端内置 **LocalAgent 本地任务运行时**（本机 Codex 运行时） | 网页聊天/云端会话接口 |
| 本地文件读写 / 代码修改 | 支持（在目标工作目录与授权权限范围内由本地运行时执行） | 不支持或仅限对话文本 |
| Shell 命令执行 / 项目自动化 | 支持（受权限上限与工作目录约束） | 不支持 |
| 工具机制 | **客户端原生内置工具**在本地任务运行时内部执行（不向外部客户端伪造 `tool_calls`） | 网页对话文本流 |
| 计费额度池 | Tabbit 账号主额度（与国际版同一账号级额度池） | 同一 Tabbit 账号额度体系（各自端点） |

> **关于 OpenAI Function Calling 的诚实说明**：本插件对接的是客户端原生本地任务运行时，运行时在内部调用自身工具完成任务，**不会向外部 API 调用方返回 `tools`/`tool_calls` 结构**（模型条目中如实声明 `tool_call: false` / `supportsToolCall: false`）。若外部请求声明了 `tools`，插件会把工具名称作为上下文说明传达给本地任务，由本地运行时自己的工具完成操作，不虚报外部工具协议能力。

---

## 4. 安装与升级方法

### 全新安装

1. 从本仓库 **GitHub Releases**（`https://github.com/arkhyyu-afk/tabbit-local-task-provider/releases`）下载正式资产：
   - `tabbit-local-task-provider-0.3.1.tgz`
   - `tabbit-local-task-provider-0.3.1.tgz.sha256`
2. （可选但推荐）核对 SHA-256：Windows PowerShell 执行
   `Get-FileHash .\tabbit-local-task-provider-0.3.1.tgz -Algorithm SHA256`
   确认哈希值与 `.sha256` 文件一致。
3. 打开 Agent2API 面板 → **插件** → **从文件安装**，选择该 `.tgz` 文件完成安装。
4. 安装后插件显示名称为 **Tabbit 本地任务模式**。带有 `magpie-plugin` Topic 的 GitHub 仓库也会被 Agent2API 社区插件目录自动巡检收录（收录/更新由官方巡检调度，推送正式版后如社区目录尚未刷新属正常同步延迟）。

### 从旧版本升级（0.2.x / 0.3.0 及更早预览 → 0.3.1）

1. **无需删除已有账号，也不需要重新填写 Cookie/Token**：插件包名与 Provider ID 不变；已有账号的凭据与备注保留。
2. 直接在面板「从文件安装」导入 `0.3.1` 的 `.tgz` 覆盖即可（或从社区目录/GitHub 来源更新）。
3. **旧桥接器（Bridge）驻留自动处理**：
   - `0.2.x`（旧协议）以及 `0.3.0-rc.1` / `0.3.0-rc.2`（虽然 `protocolVersion` 同为 `1`，但缺少 `0.3.0` 功能位）的桥接器，会被插件通过 `/health` 的 **`features` 功能位清单**识别出来，不再只看 `protocolVersion`。
   - 默认 `bridge_autostart` 开启时，若旧桥接器**当前没有正在运行的本地任务**（`activeTurns === 0`），插件会自动让它安全退出并用系统 Node.js 拉起 `0.3.0` 新桥接器。
   - **若旧桥接器有活跃本地任务（`activeTurns > 0`）**：为保护正在执行的任务，**绝不自动关闭或替换**——会提示稍后重试，余额查询故障也不会影响已有任务。
   - **若你手动关闭了 `bridge_autostart`**：插件绝不自动关闭或替换旧桥接器，只会给出明确指引（手动关闭旧桥接器或开启 `bridge_autostart`）。
4. **旧类型账号的兼容说明**：
   - `0.2.0-local.2` / `0.2.1` 时期仅有 `bridgeUrl` 的 `runtime-only` 账号仍可正常发起本地任务；建议方便时在「连接已登录的 Tabbit 客户端」重新绑定一次，升级为带 `ownerHash` 切号锁的绑定（相同 Profile + 归属的稳定 `uid` 会原地更新，不重复建号）。
   - `0.3.0-rc.1` / `0.3.0-rc.2` 创建的稳定 `uid` 账号公式完全未变，原地保留；升级后余额查询不再报 `externalSignal.addEventListener is not a function`。
   - 若旧版模型管理里手动关闭过某些模型，相关开关按宿主 `modelRules` 记录保留；如升级后个别模型未出现在对外列表，可在「模型管理」中勾选启用或点击刷新模型目录。

---

## 5. 添加账号的两种方式（及高级连接）

在 Agent2API「账号管理 → 添加账号 → Tabbit 本地任务模式」中，提供以下清晰入口：

### 方式一：连接已登录的 Tabbit 客户端（推荐，无需复制 Cookie）

适用：你在本机 Tabbit 国际版客户端里已经登录了该账号。

两个入口任选：
- **「连接已登录的 Tabbit 客户端（推荐 · 仅限专业版会员）」**：直接选择当前默认 Tabbit 实例下的 Profile（如下拉框中的 `Default`）。
- **「选择其他 Tabbit 实例 / Profile（多账号绑定 · 仅限专业版会员）」**：当你同时运行多个 Tabbit 实例（例如不同 `--user-data-dir`）时，在下拉框选择具体的「实例 + Profile」组合。

插件会自动完成：
1. 读取该 Profile 的本机归属标识（`Preferences` 中的 `tab.local_data_owner_account_id` 的不可逆哈希 `ownerHash`）；
2. 连接桥接器并核验该 Profile 的运行时与登录状态（不是只看 Bridge 进程存活）；
3. 通过该 Profile 网页会话请求官方 `base-info` 接口取得当前实际登录身份，计算脱敏指纹 `webUserHash`（**原始 `user_id` 不离开页面/不写入账号记录**）；
4. 查询一次套餐与主额度，确认不是普通套餐（免费套餐会明确提示仅限专业版会员）；
5. 保存账号，账号名称显示备注或 `Profile 名（账号 脱敏短指纹）`，你可以清楚看到绑定的是哪个 Profile 与哪个 Tabbit 身份。

### 方式二：导入 Cookie / JWT 并绑定客户端

适用：你希望像「Tabbit 国际版」插件一样直接粘贴凭据，或者暂时没有在本机客户端切换登录、只想先查余额。

入口：**「导入 Cookie / JWT 并绑定客户端（支持仅查余额）」**。

支持的粘贴格式（两个输入框二选一，也支持直接粘贴到任意一个框）：
- **网页 Cookie**：包含 `token=…` 与 `user_id=…` 的 Cookie 字符串；非关键跟踪 Cookie 会自动剔除。
- **Copy as cURL**：从浏览器开发者工具「网络（Network）」面板右键请求 →「Copy as cURL」整段粘贴即可（插件只安全提取其中的 `Cookie` 部分，**绝不执行任何命令**）。
- **登录 JWT**：直接粘贴 JWT 字符串（带或不带 `Bearer ` 前缀均可）。

获取方法简述：在浏览器打开 `https://web.tabbit.ai` 并登录本人账号 → 按 `F12` 打开开发者工具 →「网络」刷新页面 → 点击任意 `web.tabbit.ai` 请求 →「标头 / Headers」→ 复制「请求标头」中的 `Cookie` 整行值（确认包含 `token` 和 `user_id`）。

绑定流程（两种「绑定模式」）：

1. **绑定本机客户端 Profile（默认，可运行本地任务，限专业版会员）**
   - 在下拉框选择该账号所在的「Tabbit 实例与 Profile」。
   - 插件先用你粘贴的凭据调用官方 `base-info` 与额度接口，在**服务端**核验凭据有效性和所属账号（JWT 本地内容解析只做格式/过期/一致性预检，**绝不代替服务端身份核验**）。
   - 再查询所选 Profile 当前网页实际登录的 `base-info` 身份，对比两者的不可逆指纹 `webUserHash`：
     - **一致**：建立绑定（同时绑定授权凭据与该 Profile 运行时，记录稳定 `uid`）。若你的 `cookie` 里 `user_id` 或服务端身份与 JWT 内声明的用户不一致，也会明确拒绝并提示。
     - **不一致**：明确拒绝绑定并提示「导入凭据所属 Tabbit 账号与所选客户端 Profile 当前网页登录的账号不一致……」。**插件绝不会修改浏览器 Cookie、不会替你在浏览器里切换账号、也不会用其他账号冒充**。此时请在浏览器客户端中切换到对应账号（或改选正确的 Profile）后再试。
     - 若账号为普通套餐：提示仅限专业版会员（本地任务需要专业版）。

2. **仅绑定凭据查询套餐与余额（`credential-only` 模式，不绑定本地运行时）**
   - 只用经过服务端核验的凭据查询该账号自己的套餐、余额、有效期与刷新倒计时（普通套餐在此模式下也可查自己的余额）。
   - 账号名称与元数据明确标注「未绑定运行时」；对它发起模型对话会直接返回 `runtime_not_bound` 中文说明，**绝不回退到 `Default` 或借用任何其他 Profile 的运行时执行模型任务**。

**原生文件导入入口**：宿主还会自动显示一个「导入凭据文件」入口（由插件的 `auth.import` 提供），可选择或粘贴凭据文本/JSON 文件导入为「仅查余额」账号。

#### Cookie / JWT 安全承诺

- 凭据**只**保存到 Agent2API 宿主为插件账号提供的安全凭据存储通道（宿主数据库账号记录中的 `pluginSecret` 凭据保险柜字段），**绝不写入**普通 `metadata`、公开账号视图（`pluginPublic`/`public`）、URL、错误堆栈、日志、诊断结果或任何公开文件。
- 输入框以密码框（`secret: true`）形式呈现；宿主与插件双层脱敏确保错误消息中即使出现 token/Cookie 片段也会被替换为 `[redacted]`。
- 插件**绝不主动读取、导出或抓取**浏览器 Cookie 数据库中你未粘贴提供的凭据；也不修改浏览器 Cookie。

### 高级连接设置（保留给进阶用户）

入口：**「高级连接设置（Bridge 地址 / 运行时路径 / 确认绑定）」**。可自定义受信任的本机回环 Bridge 地址（仅允许纯 origin：`http://127.0.0.1:端口` 或 `http://localhost:端口`，端口 1–65535，不接受路径、查询参数或 `#` 片段；非规范写法由 `customFetch` 直接以 400 `untrusted_bridge_url` 拒绝）、指定 `endpoint.json` 路径、Profile 目录名，需勾选「确认绑定」后保存，同样执行专业版与运行时归属核验。

---

## 6. 多账号、身份与本地运行时的隔离机制

每个账号记录明确区分以下几个概念，并由插件在每次查询/执行时校验其对应关系：

```text
Agent2API 账号记录（记录 id / 备注 / 优先级，与宿主落库模型一致）
  ├─ Tabbit 用户身份（脱敏 webUserHash = SHA-256(域前缀 + 服务端核验的 user_id)，不可逆、不存原始 user_id）
  ├─ 授权凭据（仅 credential 模式：保存在 pluginSecret 的 Cookie/JWT）  或  Profile 网页登录态
  ├─ 客户端实例（instanceId，由实例 endpoint 路径 SHA-256 前 16 位派生，非 PID）
  ├─ 浏览器 Profile（如 Default、Profile 1）
  ├─ RuntimeContext（按 (endpointPath, Profile) 隔离的桥接运行时上下文）
  └─ 套餐与余额（按归属隔离的短期缓存与并发单飞）
```

- **稳定账号 `uid`**：
  - 绑定到 Profile 的账号沿用 `tlt_<hash(endpoint + Profile + ownerHash)>`（与 `0.3.0-rc.1` / `0.3.0-rc.2` 完全同公式），不含 PID/端口；同一账号重新绑定或升级不会生成孤儿记录。与宿主落库机制配合（`pluginSecret.uid` 优先），同 `uid` 原地更新并保留你的备注。
  - 纯凭据（`credential-only`）账号使用 `tlt_web_<hash(webUserHash)>`：同一 Tabbit 用户重新导入新 Cookie 时原地更新，不同 Tabbit 用户绝不合并。
- **双重归属核验（解决 Preferences 落盘滞后与网页切号不同步）**：
  1. **本地 `ownerHash`**：每次余额查询（含 Bridge 缓存命中）都先比对 Profile `Preferences` 的当前归属哈希（本地文件读取，零上游请求），变化立即拒绝并清缓存。
  2. **网页实际身份 `webUserHash`**：每次真正拉取上游额度前，页面会先查官方 `base-info` 拿到该次 Cookie 会话的真实 `user_id`，在页面内计算 `webUserHash` 与绑定期望值比对——**网页端已切号但 `Preferences` 还没来得及写盘时也能当场拦截**，绝不请求或返回另一个账号的余额。
- **双层防缓存串号**：插件层不做绕过 Bridge 归属检查的 TTL 缓存直返（只做并发单飞合并）；Bridge 侧短缓存（默认 30 秒）严格按 `ownerHash + webUserHash`（或凭据指纹 + `webUserHash`）分桶。401（登录失效）、409（切号/归属不符）、403（套餐过期/无权限）立即清空缓存，**绝不**把旧读数当可用缓存返回。
- **多账号互不影响**：账号 A 报错、限流、额度耗尽、未绑定运行时或登录失效，都不会切换成账号 B 的凭据或运行时；插件保留 `auth.cli` 带来的 `localErrorPolicy.stop = true` 与 `stopOnError = true`（本地任务失败绝不自动换号重放）。

---

## 7. 模型列表与原始模型名称说明

- 插件直接采用 Tabbit 运行时模型目录返回的**原始模型 ID** 作为模型名称，例如：
  - `gpt-6.3-astra`
  - `gpt-6-sol`
  - 以及其他上游实际返回的原始 ID（**绝不**美化成 `GPT-6.3 Astra`，**绝不**加 `Tabbit` 前缀、`本地任务模式` 后缀、积分倍率或说明文字）。
- 本插件自身的各层输出均为原始 ID：
  - Bridge `/v1/models` 的 `id` / `name` / `display_name` / `displayName` 均为原始 ID；
  - 插件 `provider.models` 返回映射的 key、`id`、`name`、`display_name`、`displayName`、`api.id` 均为原始 ID；
  - 经宿主归一后模型记录的 **`name`** 与内部 **`api.id`** 均为原始 ID；发往桥接器的上游请求 `body.model` 也是原始 ID。
- **关于你在模型管理列表或 `/v1/models` 看到的 `tabbit-local-task/` 前缀（宿主行为，如实说明）**：
  - Agent2API 宿主对声明了 `auth.cli` 的本地类脚本插件，会在宿主侧（`normalizeLocalModels`）把模型映射键和记录主键 `id` 强制写成 `tabbit-local-task/<原始ID>`，并保留 `name` 为原始 ID。宿主这么做是因为它同时把「本地 CLI 防失败换号重放（`stopOnError`）」绑定在 `auth.cli` 上。
  - 为守住**失败绝不自动换号重放**的安全底线，本插件选择保留 `auth.cli`，因此宿主记录主键 `id` 与宿主部分直接渲染 `model.id` 的界面列会显示 `tabbit-local-task/gpt-6.3-astra`；而 `name` 字段保持原始 `gpt-6.3-astra`。要消除宿主这一层的 `id` 前缀需要 Agent2API 宿主侧解耦（属于非阻塞的宿主配合事项，插件侧所有可实现的名称已使用原始 ID）。
- **路由与对外模型 ID 兼容**：
  - 带前缀的内部路由标识（`tabbit-local-task/gpt-6.3-astra`）可正常调用；发往桥接器前宿主会剥离前缀，本地运行时收到的是原始 `api.id`。
  - 宿主路由解析器在精确 `id` 匹配不到时也支持按模型记录 `name`（即原始 ID `gpt-6.3-astra`）匹配路由；注意若你的网关里其他提供商也启用了同名 `gpt-6.3-astra` 映射，裸名可能被先匹配的提供商承载，建议在模型管理中为本插件模型配置专用别名绑定。
  - 上游目录在线获取成功时以实际返回为准，不会被旧版静态模型表覆盖（静态列表仅在桥接器/上游目录不可达时作离线兜底，且同样只含原始 ID）。

---

## 8. 套餐、余额、0 余额与刷新倒计时说明

- **查询入口**：宿主检测到 `auth.usage` 后自动开启 `capabilities.usage` 与 `account_features.usage`，账号行会出现原生「余额/积分」入口，支持单账号点击、批量查询与宿主定时刷新。
- **额度口径**：展示的是当前 Tabbit 账号的**账号主额度**（与国际版同一账号级额度池），单位为**百分比**（上游返回已用百分比 `usage_percentage`，剩余 = `100 - 已用`）。不伪造具体积分点数或货币数值，也**绝不**调用已被官方禁用的 ChatGPT `getAccountUsage` 混充额度。
- **显示效果**：
  - 左上套餐徽标：`free` 显示「免费版」，`pro` / `ultra` 等按原名显示；
  - 窗口行「当前周期」显示剩余百分比（如 `72.5%`、`0%`）与剩余进度条（低于 20% 变色告警）；
  - 读数旁由宿主前端原生实时计算刷新倒计时（分钟级平滑递减，到期显示「应已恢复」，无负数，绝不按秒轮询上游）；
  - 展开卡片弹层底部附加行展示上游实际返回的：套餐有效期至、订阅续费日期或「已取消自动续费」状态、可用重置券张数（单位「张」，不与积分混算）、额度统计周期。
- **缓存说明**：Bridge 对每个归属指纹有 **30 秒短期缓存**（每次读取缓存前均已通过本地归属核验；插件层不另做绕过归属检查的缓存）。刚点过查询不足 30 秒再次点击时，可能由 Bridge 返回刚查到的读数（倒计时仍按绝对时间正常递减，不会卡住）；限流或普通瞬时失败且有同归属旧读数时，会保留旧读数并附带黄色提示说明原因；401/409/403 绝不使用旧读数。

---

## 9. 本地工具、工作目录与执行权限

- **权限分层与默认策略（0.3.1 正式版）**：
  - **默认开箱即用：`full_access=true` + `auto_approve=true`**：面板 `full_access` 默认开启；未显式保存 `metadata.permissionPreset` 的账号（含由 `0.3.0` 升级的存量账号）跟随面板开关：面板开启默认 `full_access`，面板关闭默认 `project` 沙箱；已显式保存 `read_only` / `project` / `auto_review` 的账号仍按自身保存档位运行并遵守「只缩不扩」。
  - **添加账号权限预设默认值**：表单默认选中 `full_access`（面板 `full_access` 关闭时默认 `project`），需确认后保存；保留全部 4 个预设选项与风险说明。
  - **自动始终允许授权（`auto_approve`，默认 `true`）**：外部客户端发起本地任务时，对属于本插件活跃任务且 `owned` 的命令执行/文件修改、权限请求、v1 审批请求自动以「本次会话始终允许」（`acceptForSession` / `scope:"session"` / `approved_for_session`）应答，避免切回 Tabbit 点弹窗或任务卡死；**`item/tool/requestUserInput` 绝不自动伪造答案**，仍会人工提醒；若自动应答失败/未被接受则降级为正常人工提醒且不循环重试。`auto_approve=false` 时完全恢复 Tabbit 原生弹窗 + 人工提醒 + 15 分钟保活预算 + 断线保留。
  - **安全风险与关闭方式**：`full_access` 允许本地任务在任意目录读写文件并执行 Shell 命令；`auto_approve` 自动放行授权弹窗。请只向可信客户端/可信任务开放。如需恢复沙箱与人工确认：在插件设置中关闭 `full_access`（未设预设账号回落 `project`，已存 `full_access` 账号安全压回 `project`）并关闭 `auto_approve`。
  - **面板 `full_access` 关闭时**：`full_access` 请求被拒/收敛；已存 `full_access` 账号压回 `project`；请求 `metadata.permission_preset` 只能收窄或维持上限；**`auto_review` 仅账号已显式保存 `auto_review` 才保持**，其余请求 `auto_review` 压回 `read_only`；`advanced` 与 `permissionProfile` 不绕过上限；被收敛时响应头带 `x-tabbit-permission-capped: 1`，`x-tabbit-effective-permission` 给出真实生效预设。
  - **未登记工作目录自动注册（`ensureProject`）**：新任务 `workdir` 非空且未在已登记项目列表命中时，页面控制器先调用 `agent.ensureProject({ path: targetWd })` 让 `workingDirectory` 真正对准目标目录（如「测试目录」）；调用失败或不支持时才静默回退 `ensureDefaultProject` 并在正文附加 `<tabbit_local_context>` 目录提示。
  - **模型刷新与旧桥安全**：`provider.models` 在端口无服务且面板 `bridge_autostart`（默认开）时自动拉起 Bridge，`/v1/models` 超时放宽到 25 秒；Bridge 内部首次 `refreshModels` 失败约 800ms 后重试一次。已有旧 Bridge 时 `provider.models` 与 `auth.usage` 绝不 `/admin/close` 或自动替换；仅 `customFetch` 对话所需功能位不匹配且旧桥空闲时才安全替换。
- **默认工作目录**：添加账号时可指定默认 `workingDirectory`（需为存在的文件夹），也可留空让运行时按客户端目录规则处理；Bridge 会校验目录有效性并做 Windows 路径保护。
- **防重复执行与断线恢复**：内置 `startKey` 幂等与链哈希多轮续接、断线重连与回执对账恢复；若任务启动回执丢失且无法确认未执行，拒绝盲目重发写操作（避免重复修改本地文件）。
- **自动归档**：`auto_archive` 默认开启，仅归档本插件创建且确认空闲（`onlyIfIdle`）超过 30 分钟的房间，绝不动你在 Tabbit 手动创建的任务。
- **会话与事件完整性**：复用浏览器 Worker 内的 In-Worker HTTP Hub（`controlToken` 保护），原地热升级时保留同端口、同 Hub 对象、活动任务账本与事件游标，不中断正在运行的本地任务。

---

## 10. 常见故障与处理办法

| 现象 / 提示 | 原因与处理办法 |
|---|---|
| 「当前账号不支持本地任务模式。本插件仅适用于 Tabbit（页问）国际版专业版会员…」 | 当前 Profile/凭据对应的是普通套餐（非专业版会员），不是插件故障。请换用专业版会员账号登录客户端或导入专业版凭据。 |
| 「当前账号仅绑定了 Cookie/JWT 凭据…尚未绑定本地任务运行时」 | 该账号是按「仅绑定凭据查询套餐与余额」模式添加的，只能查余额。请用方式一或方式二的「绑定本机客户端 Profile」重新添加绑定。 |
| 「导入凭据所属 Tabbit 账号与所选客户端 Profile 当前网页登录的账号不一致」 | 粘贴的 Cookie/JWT 属于账号 A，而所选 Profile 在浏览器里当前登录的是账号 B。请在客户端该 Profile 登录账号 A（或改选账号 A 所在的 Profile），插件不会替你改浏览器登录状态。 |
| 「Cookie / JWT 凭据未通过官方接口核验（…HTTP 401 / 已过期…）」 | 粘贴的凭据不完整或已过期。请回到 `https://web.tabbit.ai` 重新登录，重新复制完整的 `Cookie`（含 `token` 和 `user_id`）或最新 JWT。 |
| 「导入凭据所属账号与绑定账号不一致 / 当前 Profile 网页实际登录账号与绑定账号不一致」 | 绑定后在浏览器里切换了该 Profile 的登录账号。为防止串号已主动拒绝查询，请重新确认绑定或切回原账号。 |
| 「端口驻留的是旧版桥接器…缺少所需功能位」 | 后台还有旧版本（如 `0.2.x` 或缺少 `approval-awareness-v1` / `responses-native-v1` / `auto-approve-v1` 等 `CHAT` 功能位的 `0.3.x` 预览版）的旧 Bridge 进程在运行。`provider.models` 与余额查询只读复用旧桥不杀桥；对话时若旧桥空闲且保持 `bridge_autostart` 开启，会自动安全替换。若提示手动处理，请在确认无本地任务运行后结束旧 `tabbit-local-task-bridge.mjs` 进程再查询。 |
| 「未找到可用的系统 Node.js 20+」或找不到 `tabbit-cli.exe` | 请安装 Node.js 20+（并设置 `TABBIT_NODE_PATH` 如需要），同时确认已安装官方 Tabbit 国际版客户端（含 `LocalAgent/bin/tabbit-cli.exe`）。 |
| 模型管理列表显示 `tabbit-local-task/gpt-6.3-astra` 而不是纯 `gpt-6.3-astra` | 这是 Agent2API 宿主对 `auth.cli` 本地类插件自动加的路由 `id` 前缀；模型的 `name` 与发往本地运行时的模型名都是原始 `gpt-6.3-astra`。保留此前缀是为了不关闭失败禁止换号重放的安全保护（详见第 7 节）。 |
| 提示限流（HTTP 429）或暂时无法获取套餐 | 上游查询接口被临时限流或网络波动。插件有有界退避冷却且不会被标成登录失效，请稍后手动刷新。 |

---

## 参考项目与致谢

本插件（版本 `0.3.1`）以 MIT License 开源。以下项目与作者在协议事实或清单结构上提供了公开参考（完整许可证与借鉴形式说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）：

感谢以下开源项目与其维护者。本项目为非官方独立实现，与各参考项目作者无官方合作或背书关系；详细的许可证义务说明见随包分发的 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。

| 参考项目 | 作者或组织 | 借鉴内容（区分借鉴形式） | 许可证 |
|---|---|---|---|
| [magpie-aws-quick](https://github.com/httpdone/magpie-aws-quick) | httpdone / magpie-aws-quick contributors | **移植并改写部分代码结构**：`bridge/session-store.mjs` 的 `canonMessage`、`chainHashes` 滚动前缀哈希、`replyAnchor` 锚点思路与 `findContinuation` 前缀匹配/单次认领语义（源自 `lib/sessions.mjs`）；参考其 `@ai-sdk/openai-compatible` + 标准 Chat SSE 路线。原代码版权声明保留在 `THIRD_PARTY_NOTICES.md` | MIT（`Copyright (c) 2026 magpie-aws-quick contributors`） |
| [magpie-comate](https://github.com/httpdone/magpie-comate) | Yuri Liu（httpdone） | **算法思想源头参考**：链哈希会话复用首创设计（`magpie-aws-quick` 在源码头明确注明源自该项目）；本插件在其前缀哈希思想上扩展了按运行时/账号/目录/模型/权限隔离的 `scope` | MIT（`Copyright (c) 2026 Yuri Liu`） |
| [magpie](https://github.com/yetone/magpie) | yetone | **仅接口契约与生态约定参考（未复制代码）**：OpenCode v1 插件宿主契约、`x-magpie-session` 头约定、多账号由宿主池化管理边界 | MIT |
| [magpie-community/plugins](https://github.com/magpie-community/plugins) | magpie-community contributors | **仅打包与清单规范参考（未复制代码）**：根 `package.json`、`magpie` 清单字段（`name`/`summary`/`icon`/`providers`）、`magpie-plugin` topic 分发与「入口只导出插件函数」规范 | MIT |
| [OpenCode](https://github.com/anomalyco/opencode)（原 `sst/opencode`） | opencode contributors | **仅公开规范参考（未复制代码）**：OpenCode v1 Hooks（`auth` / `config` / `provider.models` / `chat.headers`）与 `variants` 推理档位结构 | MIT（`Copyright (c) 2025 opencode`） |
| [magpie-junie](https://github.com/aqiu817/magpie-junie) | aqiu817 | **仅架构思路与概念参考（未复制代码）**：本地回环 Bridge + `bridgeUrl` 转发模式，以及「CLI 自执行工具回文本 vs 模型原生返回 `tool_calls` 给外部客户端」两种工具能力的区分。注：该仓库 `LICENSE` 为 Apache-2.0（部分第三方镜像误标 MIT） | Apache-2.0 |
| [opencode-teleagent-auth](https://github.com/anbulang/opencode-teleagent-auth) | anbulang | **仅结构参考（未复制代码）**：复用桌面端登录态免 Key 插件的 `auth.methods` 与 `loader` 组织方式 | MIT |
| [magpie-PhanthyCode](https://github.com/Johorion/magpie-PhanthyCode) 及本地参考整合工程 `phanthycode-local-merged`（原署名白九 / baijiu666） | 白九（baijiu666）/ magpie-PhanthyCode contributors；现存同源仓库 Johorion | **仅模式参考（独立重写代码）**：测试网络隔离守卫概念（本插件重写为严格 Mock 白名单并硬封禁生产端口）、single-flight 缓存封装模式、错误码分层文档规范。原 `baijiu666` 仓库地址在溯源时已不可访问，链接为现存同源仓库 | MIT |
| [Agent2API](https://github.com/aimod-cc/Agent2API) | aimod-cc / Agent2Builder | **仅阅读宿主源码以核实插件接口契约（未复制任何 AGPL 代码）**：`entries.mjs` 工厂收集、`fetch.mjs` 请求头剥离规则、`auth-record.mjs` 与 Rust `account_identity` 身份字段、`local-provider.mjs` `stopOnError`/模型路由前缀、`models.mjs` 按账号缓存机制。全部经公开 Hook 与 HTTP 交互 | AGPL-3.0-only（仅接口契约参考，不触发代码派生） |
| Tabbit 国际版 WASM 插件（`agent2api-wasm-tabbit-intl` / 上游 `Agent2WebProviders` 的 `wasm/tabbit-intl`） | ProvidersPlugin / aimodcc 等 Agent2WebProviders contributors | **仅参考公开协议接口事实与字段约定（零 Rust/WASM 代码复制、零翻译、零链接）**：账号主额度接口路径 `/api/commerce/quota/v1/usage` 与参数名（`user_id`、`timezone`）、响应字段名（`member_level`、`usage_percentage`、`remaining_reset_minutes`/`hours`、周期与会员起止与重置券字段等）、请求头名（`x-timestamp`/`x-signature`/`x-nonce`）与 HMAC-SHA256 签名消息格式、公开回退签名键常量，以及 `/api/v0/user/base-info` 的 `user_info.user_id`。上述事实同时由 Tabbit 浏览器自身 `tab_membership_usage.cc` 接口字符串独立印证；本插件使用浏览器原生 Web Crypto API 在 `bridge/quota.mjs` 与 `bridge/page-controller.mjs` 完全独立实现并独立编写测试 | AGPL-3.0-only（仅协议/接口事实参考；无代码派生，与 MIT 兼容） |
| [tabbit2api-panel](https://github.com/misakano7545/tabbit2api-panel) | misakano7545 | **仅接口事实参考（未复制代码）**：网页用户信息查询端点路径 `/api/v0/user/base-info` 与 `user_info` 下身份字段名（上游公开代码注释亦引用该项目 `GetUserInfo` 契约）；本插件在 Profile 页面内用原生 `fetch` 与 Web Crypto 独立实现 | MIT |

其他说明：

- **许可证说明**：本项目自公开版 `v0.2.0` 起为 **MIT**。早期本地未跟踪开发版 `0.2.0-local.2` 的 `package.json` 曾误写 `AGPL-3.0-only`（从同工作区独立的 AGPL WASM 插件 `agent2api-wasm-tabbit-intl` 脚手架模板带入，非本 JS 脚本代码派生），`v0.2.0`/`v0.2.1` 与 `0.3.0` 均已统一为 MIT，且与移植的 MIT 代码完全兼容。
- **0.3.0-rc.2 套餐/余额功能借鉴说明**：参考了 `agent2api-wasm-tabbit-intl`（上游 [ProvidersPlugin/Agent2WebProviders](https://github.com/ProvidersPlugin/Agent2WebProviders) `wasm/tabbit-intl`，AGPL-3.0-only）与 `tabbit2api-panel`（MIT）的**公开接口路径、参数与字段名及 HMAC-SHA256 签名消息格式等协议事实**（与 Tabbit 浏览器 `tab_membership_usage.cc` 字段一致），未复制或翻译任何 AGPL 代码；JS 部分用浏览器原生 Web Crypto API 独立编写，与 MIT 许可证兼容。
- **图标**：`magpie.icon` 为作者脚本自绘的 64×64 纯色方块图标，未使用第三方图片素材。
- **商标**：`Tabbit`、`Codex`、`OpenAI`、`Agent2API`、`Magpie`、`OpenCode` 等商标归各自权利人所有。

### 0.3.0 额度查询与凭据接口协议事实的参考来源

| 参考项目 | 作者或组织 | 借鉴内容（区分借鉴形式） | 许可证 | 链接 |
|---|---|---|---|---|
| `agent2api-wasm-tabbit-intl` / `Agent2WebProviders`（`wasm/tabbit-intl`、`wasm/tabbit-common`） | `ProvidersPlugin` 组织、`aimodcc` 等 contributors | **仅公开接口协议事实**（套餐/主额度查询端点 `/api/commerce/quota/v1/usage`、身份接口 `/api/v0/user/base-info`、Cookie/JWT 白名单字段、`x-timestamp`/`x-signature`/`x-nonce` HMAC-SHA256 消息格式与公开回退签名常量）；零 Rust 代码复制/翻译、零 WASM 链接，JS 全部独立编写 | AGPL-3.0-only（本插件独立 JS 为 MIT） | https://github.com/ProvidersPlugin/Agent2WebProviders |
| `tabbit2api-panel` | `misakano7545` | 仅 `base-info` 接口路径与 `user_info.user_id` 字段契约事实参考 | MIT | https://github.com/misakano7545/tabbit2api-panel |

协议事实本身不受代码版权垄断，且相关端点与字段同时可由 Tabbit 客户端自身会员用量模块（`tab_membership_usage.cc`）印证。本插件未捆绑、未链接、未调用上述任何第三方 WASM 文件。

## 11. 已知限制

1. **专业版限制**：本地任务执行严格依赖 Tabbit 国际版专业版会员与客户端内置 LocalAgent 运行时，非专业版账号无法运行本地任务模型。
2. **运行平台**：桥接器与本地运行时面向 Windows 桌面客户端（`node.exe` 20+，命名管道/LocalAgent）；`credential-only` 凭据余额查询逻辑不依赖本地运行时，但模型推理必须绑定本机运行中的客户端 Profile。
3. **宿主模型 `id` 前缀**：宿主对 `auth.cli` 类本地脚本插件强制为 `record.id` 加 `<providerId>/` 前缀（`name` 与 `api.id` 保持原始 ID），模型管理页部分视图直接显示 `id` 字段——该层完全去除前缀需宿主侧支持。
4. **本地 tgz 安装卡片的简介显示**：Agent2API 当前前端对已安装脚本插件卡片的说明文字优先读取官方社区目录的 `summary`（本地从文件安装来源不读包内 `magpie.summary` 而显示通用接入说明）；插件包内的 `package.json` 简介、`magpie.summary`、Provider 名称、登录方式说明与社区目录源（GitHub `main`）均已更新为正式文案。
5. **凭据续期**：手动粘贴的 Cookie/JWT 到期后需重新登录网页并重新导入（上游令牌续期机制不适用于纯手动导入会话）；Profile 登录模式随浏览器内登录态自动使用当前会话。
6. **浏览器会话耦合**：本地任务运行时与余额查询依赖对应 Profile 的网页会话有效（页面需处于 `https://web.tabbit.ai` 域下；若未打开会自动复用或创建控制页连接本地运行时，不发起模型推理）。

## 附录 A：权限模式、「自动始终允许」与「等待授权」实时感知说明（0.3.1 正式版）

### A.1 四种官方权限预设怎么选、何时弹人工审批

Tabbit 本地任务运行时是客户端内嵌的 Codex 运行时（0.170.0），权限由 `permissionPreset` 决定底层沙箱与审批策略（`approvalPolicy` 不在 `TaskSettings` 字段中，由客户端按预设映射）：

| 预设 key | 官方中文名 | 沙箱与网络 | 谁审批 | 哪些操作触发人工弹窗 | 建议场景 |
|---|---|---|---|---|---|
| `project`（面板 `full_access` 关闭时的默认档） | 项目读写 | `workspace-write`（沙箱限制在项目目录内，`networkAccess` 按设置传递） | 人工用户（`approvalsReviewer=user`，`approvalPolicy=on-request`） | 越出工作目录写文件/执行沙箱外命令、或命中执行策略 `prompt` 规则的操作 | 希望在项目目录沙箱内运行、或关闭 `full_access` 后恢复的默认档 |
| `auto_review` | 智能审批 | `workspace-write`（同项目读写沙箱） | **Tabbit AI 审查子代理先审**（`approvalsReviewer=auto_review`），仅判为潜在风险才升级人工 | 被 AI 审查判定为有潜在风险的操作，或 AI 审查超时/无法判定的情形（插件仍会监听并提醒） | 希望减少重复人工点击、又不想关闭沙箱与审批的使用者 |
| `read_only` | 只读 | `read-only` 沙箱且强制 `networkAccess=false` | 人工用户（`on-request`） | 文件修改、写命令及多数需脱离只读限制的 Shell 命令（例如部分查询进程端口命令也会被要求授权） | 纯代码审查/分析；不适合无人值守执行修改类任务 |
| `full_access`（0.3.1 默认开启） | 完全访问 | `danger-full-access`（无目录沙箱限制） | 不审批（`approvalPolicy=never`） | 不弹人工审批——也因此最高风险 | 0.3.1 默认档，配合 `auto_approve=true` 实现免弹窗；请只用于可信客户端与可信任务，可通过关闭面板 `full_access` 切回 `project` 沙箱 |

- **权限上限与账号级持久化**：权限解析顺序为「账号显式保存 `metadata.permissionPreset`，未保存则跟随面板开关（开启 → `full_access`，关闭 → `project`） → 已存 `full_access` 受面板开关上限约束（关闭压回 `project`） → 单次请求 `metadata.permission_preset` 只缩不扩」。响应头 `x-tabbit-effective-permission` 返回真实生效预设，`x-tabbit-permission-capped: 1` 表示发生过收敛。
- **请求级选择预设**：外部客户端可在请求体传 `metadata.permission_preset`（值 `"project"` / `"auto_review"` / `"read_only"` / `"full_access"`）选择或收窄本次任务预设（别名 `workspace_write` → `project`、`danger_full_access` → `full_access` 兼容识别），但**不能通过请求参数把账号提升为 `full_access`，也不能在未选 `auto_review` 的账号上开启 `auto_review`**。
- **工作目录与权限范围**：请求中的 `workdir`（或 `metadata.magpie_workdir`）仅作为任务目录提示与显式重接校验依据，**不会静默扩大原 Tabbit 会话房间的工作目录或权限授权范围**；链式续接保留原房间 `workingDirectory`。从 `advanced` 预设切出时自动清除 `permissionProfile`。
- **默认自动始终允许（`auto_approve=true`）与安全关闭**：0.3.1 默认由插件对属于本插件活跃任务的审批请求自动调用 `respondToServerRequest`，以会话级始终允许（`acceptForSession` / `scope:"session"` / `approved_for_session`）应答，因此外部客户端通常无需切回 Tabbit 手动点弹窗；成功时会推精简脱敏的 `server_request_auto_approved` 诊断事件，不再把该请求推成阻塞 `waiting_approval`。`item/tool/requestUserInput` 绝不自动伪造答案，仍进入人工等待提醒与保活；自动应答失败或 `accepted===false` 时降级为正常 `server_request` 人工提醒（不循环重试）。若你希望**完全恢复人工审批**：在插件设置中关闭 `auto_approve`（保留 `full_access` 时仍免审批；如需沙箱+弹窗请同时关闭 `full_access` 使账号回落到 `project` 沙箱）——关闭后插件恢复「只检测与提醒、绝不自动调用 `respondToServerRequest` 批准」，仍保留超时/取消安全终止、15 分钟保活预算与断线保留。

### A.2 为什么以前会卡在弹窗直到 300 秒断流，现在如何解决

- **过去**：插件页面只放行 7 类文本/终态事件，完全不监听 `ServerRequest` 审批队列；默认 `read_only` 又让每条命令都弹审批。任务在 Tabbit 窗口等人点击时，外部流一个字节也没有，300 秒后宿主判定「流式响应空闲超时(300秒)」并下发 `proxy_error` 关流（`: keepalive` 注释不算有效载荷），外部 Codex 报 `stream disconnected before completion` 并可能自动重试。
- **现在**：
  1. 插件实时监听并核对 `onServerRequest` 与 `listPendingServerRequests({surfaceId})`（只跟踪本插件发起的 `local_<uuid>` 任务），精确区分 `running`、`waiting_approval`、`waiting_user_input`、`executing_tool`、`rejected`、`completed`、`interrupted`、`failed`，**绝不用「没文字输出」猜授权等待**。
  2. **仅真实审批/提问挂起才保活**：一旦确认处于 `waiting_approval` / `waiting_user_input`，立即并在心跳周期提醒你去 Tabbit 国际版客户端处理；**普通 `running` / `executing_tool` 没有挂起审批时绝不发送周期性 `tabbit.local_task.status` 或状态文字**（普通任务真卡死超过 300 秒仍会触发宿主与 Codex 的空闲超时保护，不会被假保活掩盖）：
     - **原生 Responses 直通路径（H05 新宿主）**：`approval_notice=true`（默认）时提醒在 Codex 思考过程区实时显示，使用**临时状态 reasoning 项**承载（从不发它的 `output_item.done`，也绝不放进 `response.completed.output`，不写入会话历史。若提醒触发时已有未闭合正文段：为遵守 Codex `OutputItemAdded` 会覆盖 `active_item` 的状态机约束，审批等待/拒绝/当前 pending 提醒会先按协议闭合当前正文段（`output_text.done` + `output_item.done`），再发临时状态 reasoning 项；模型随后续写的正文自动开启新 message 段，下一轮由 `preparePromptContext` 合并相邻 assistant 保证链哈希续接。非紧急的中性恢复确认在正文流式输出中跳过文字提醒，机器状态帧仍照常发送）。同时仅在有未决审批时发送 `tabbit.local_task.status` 非注释 JSON 数据事件刷新宿主 `SseActivityScanner` 与 Codex 非空 `data` 事件计时（Codex 对未知 `type` 返回 `Ok(None)` 忽略，不进正文/历史）。
     - **旧官方原版宿主或 Chat 接口降级路径**（如未开启 `localBridgeRawModels` 的官方宿主，包括现生产 `17b2f9ca`）：宿主用 `ChatFromResponsesStream` 把插件 Responses SSE 转回 Chat SSE，人类提醒进入 `delta.reasoning_content`（不进 `content` 正文）从而刷新宿主 300s 计时。如实说明两个边界：
       1. 非原生降级路径下，自定义 `tabbit.local_task.status` 机器帧会被宿主 Chat 转换器丢弃，**非注释保活依赖 `reasoning_content` 思考文字**。
       2. 当 `approval_notice=false` 时插件不发任何人类提醒文字：**原生 Responses 路径仍有 `tabbit.local_task.status` 机器状态帧保活；但非原生 Chat 降级路径没有可穿透宿主的非正文机器帧，超过宿主 300 秒空闲阈值仍会被宿主正常超时断开**（插件绝不伪造保活掩盖此边界）。
     - **Codex 顺序思考摘要模式（待真机确认项）**：Codex（`codex-turn.rs` 中 `uses_sequential_cutoff_reasoning_summaries`）开启时，`ReasoningSummaryDelta` 分支会 `continue` 跳过流式增量、改由 `ReasoningSummaryDone` 汇总展示，且若状态 reasoning 项未及时闭合可能表现为思考区暂时折叠。默认网关自定义提供商下该开关通常为 `false`（即时展示），但是否在你的 Codex CLI / Desktop 版本与配置组合中开启，**列入真机验收核对项**，不以离线推断替代。
  3. **用户点「允许一次 / 始终允许」**：原生运行时在原 turn 内继续执行（不会重发 prompt、不会重复执行命令），插件自动恢复 `running` 并继续把结果流式送给客户端。
  4. **用户点「拒绝」（`decline`）**：原生 turn **不会立刻结束**（模型会换方案或给出解释），插件识别到原生拒绝证据时发出 `rejected` 状态提醒但**保持流继续**，随后把模型的说明与后续终态如实传给客户端；若点的是「取消」（`cancel`），原生会中断 turn 并返回中断终态。

### A.3 断线、孤儿任务与超时预算协同

- **授权等待期间客户端断开**：处于 `waiting_approval` / `waiting_user_input` 的任务断开后**不适用普通 30 秒孤儿中断**，改走独立的审批保留窗口（默认 15 分钟，有界）：
  - 你完全有时间去 Tabbit 客户端点击允许或拒绝，任务不会在 30 秒后被悄悄杀掉；
  - 审批交互一旦发生，页面/运行时以首次审批设定的绝对保留截止时间 `approvalOrphanDeadline`（默认 15 分钟有界，不随中间切回 running 重置）保护窗口；因此**审批通过后进入长命令执行或二次审批空窗，也不会被普通 30 秒孤儿定时器误杀**。
  - 客户端稍后重连有两种可靠方式：携带同一显式 `Idempotency-Key`（或 `metadata.session_id` / 显式 `x-tabbit-session` 会话头组成的会话键）；或直接携带 **`x-tabbit-reattach-turn: <turnId>`**（或 `metadata.reattach_turn_id`）**显式重接**。显式重接**无需重新发送非空 prompt**，强校验运行时 `runtimeId`、账号 `accountUid` 与工作目录一致（任一不符返回 HTTP 409 `session_invalid`），通过后从头回放完整历史事件且**绝不重新 `startTask`**。
  - 重连/回放已解决的历史审批提醒不会刷屏重播；若追平后仍有未决审批只输出一次当前最新状态提醒；弹窗处理后提示为中性「授权/输入弹窗已处理，正在等待本地运行时反馈…」，若随后任务被取消/中断不会先播「本地任务继续执行」。
  - 若一直无人接管且超过审批保留窗口，才安全取消本地任务（不自动批准）。
- **非审批状态断线**：从未进入过审批等待的普通运行/工具执行任务断开且无人接管，仍按 `orphanGraceMs`（默认 30 秒）规则回收；用户显式取消（`client_abort`）立即中断，不等孤儿窗口。
- **会话与幂等键分离**：`prompt_cache_key` 是上游缓存亲和键（宿主常自动合成 UUID），**绝不再被当作会话合并键**。没有显式 `Idempotency-Key` 也没有显式会话头 / `metadata.session_id` 的请求一律视为独立任务，即使并发发送完全相同的文本（或同会话不同上下文进度的重复「继续」）也不会合并进正在等待审批的旧任务。
- **审批等待预算**：单次连续等待授权上限默认 15 分钟（可在添加账号下拉选 5/15/30 分钟，或请求 `metadata.approval_budget_ms` 指定 1 分钟～30 分钟，外部参数统一收敛到 1～30 分钟区间；单次预算起点不因重连/重复事件刷新）。此外单轮任务还有**累计审批等待总预算**（不超过 30 分钟与整体 `TURN_TIMEOUT_MS`），防止多次审批无限续期。超预算时插件安全取消本地任务并返回 `approval_timeout` 明确错误（原生 Codex 非重试码，不触发外部客户端 5 次自动重放）；终态失败还会写入 60 秒防重缓存，同幂等键 60 秒内重试直接回放同一失败结果，绝不二次 `startTask`。

### A.4 宿主兼容矩阵

| 环境 | 模型对外 ID | `/v1/responses`（Codex）路径 | 审批提醒与超时表现 | 结论 |
|---|---|---|---|---|
| **H05 候选宿主**（含 `localBridgeRawModels` / `pluginContext` / `Symbol.for("magpie.fellBack")` 识别）+ 本版本 Bridge | `gpt-6.3-astra` 原始 ID（`record.id`/`name`/`api.id` 均原始；旧前缀幂等兼容） | `script::native::forward` 原生 Responses SSE 直通 | `approval_notice=true`：思考区临时 reasoning 提醒（不进 `output_item.done`/`response.output`）+ `tabbit.local_task.status` 机器帧；`approval_notice=false`：无人类提醒，机器帧照常保活 | 功能最完整；**Codex CLI/Desktop 审批 UI、rollout 与 >320s 真实弹窗仍列真机验收项** |
| **现生产 `17b2f9ca` 宿主 / 官方原版宿主**（未含 H05 原生直通开关） | map key 与 `record.id` 带 `tabbit-local-task/` 前缀，`name` 与 `api.id` 保持原始；Bridge 调用仍用原始模型 ID | 宿主把请求转 Responses body 并用 `ChatFromResponsesStream` 把插件 Responses SSE 转回 Chat，再转下游 | `approval_notice=true`：提醒走 `reasoning_content`（不进正文）刷新宿主 300s 计时；`approval_notice=false`：无提醒文字且机器帧被 Chat 转换丢弃，长审批等待受宿主 300s 空闲限制 | 安全降级可用；`provider.models` 离线兜底带 `magpie.fellBack` 防止缓存 10 分钟 |
| **旧版宿主**（仅基础模型/凭据 Hook，无 `localBridgeRawModels` 等） | 走宿主原生模型名规则（可能有 `tabbit-local-task/` 前缀） | 走宿主支持的 Chat/Responses 转换路径 | 权限 `read_only` 安全继承、`options:{}` 思考档、模型只读探活兜底均可用；无原生直通增强 | 基础可用，建议升级 H05 获得完整体验 |
| **驻留旧版 `0.3.0` Bridge**（具 3 个 `BASE` 功能位，缺 `approval-awareness-v1` / `responses-native-v1` / `auto-approve-v1`） | `provider.models` / `auth.usage` 只读复用旧桥（绝不 `/admin/close`、不替换；空端口才按 `bridge_autostart` 自启） | 对话需 `CHAT` 功能位：仅 `customFetch` 在旧桥 `activeTurns=0` 且 `bridge_autostart=true` 时安全关闭并拉起新 Bridge；活跃任务报 `bridge_busy` 拒绝强杀，`autostart=false` 明确报错不替换 | 消除后台模型刷新/余额预热杀桥风险；升级后对话空闲自动替换以启用默认自动授权 | 平滑升级 |

## 附录 B：其他 LLM 客户端接入指南（Codex / Claude Code / Cherry Studio / Chatbox / OpenCode / 直连 OpenAI SDK）

本插件的「模型回答」来自 Tabbit 账号模型，但**文件读写、Shell 命令与本地工具全部由 Tabbit 客户端内置 LocalAgent 运行时在 Tabbit 本机执行**（不向外部客户端返回 `tool_calls`）。因此任何支持 OpenAI-compatible 协议的客户端都可接入，同时请留意：

### B.1 两种接入路径

1. **经 Agent2API（推荐）**：客户端把 Provider 配置为 Agent2API 网关（`baseURL: http://<Agent2API地址>:<端口>/v1`，API Key 使用宿主生成的密钥），模型选择本插件映射模型（如 `tabbit-local-task/gpt-6.3-astra` 或原始名 `gpt-6.3-astra`，以宿主模型列表为准）。此路径继承插件默认 `full_access=true` + `auto_approve=true` 的开箱即用设置，`customFetch` 始终强制向上游 `stream=true`。
2. **直连本机 Bridge**：`baseURL: http://127.0.0.1:17831/v1`（或面板自定义的 `bridge_url`），API Key 可填任意占位串（如 `tabbit-local-task`；Bridge 仅监听本机回环，严禁暴露公网）。直连请求未携带 `x-tabbit-full-access` 头时 Bridge 按 `project` 沙箱基线处理（未设账号预设且无头时 `allowFullAccess=false` → 归一到 `project`），仍默认 `auto_approve` 开启（未带 `x-tabbit-auto-approve` 头也默认 `"1"`）。直连 Bridge **支持流式 SSE 与 `stream: false` 非流式**两种模式；如直连需要完全访问可在受信客户端显式加 `x-tabbit-full-access: 1` 与（可选）`x-tabbit-auto-approve: 1/0`。

### B.2 常见客户端配置要点

| 客户端 | 推荐协议 / 配置 | 注意事项 |
|---|---|---|
| **Codex CLI / Desktop** | OpenAI Provider `base_url` 指向 Agent2API `/v1`（或直连 Bridge `http://127.0.0.1:17831/v1`）；模型填 `gpt-6.3-astra`；原生走 `/v1/responses` 流式 | 默认自动授权链路下审批由插件自动应答，不弹窗；`tool_choice` 仅支持 `auto` / `none`（可带 `disable_parallel_tool_use` 布尔），不支持 `required` 或强制指定工具 |
| **Claude Code** | 通过支持 OpenAI-compatible / 自定义模型端点的网关或接入层指向 Agent2API 或 Bridge 的 `/v1`；模型名填本插件模型 | Claude Code 自身工具不会在这里被调用——请用自然语言让模型在 Tabbit 本地执行命令/改文件；建议使用支持 `stream: false` 或标准 SSE 的网关 |
| **Cherry Studio** | 新建 OpenAI-compatible Provider：API 地址填 Agent2API 或 `http://127.0.0.1:17831/v1`，模型手动添加 `gpt-6.3-astra`（可点「获取模型」从 Bridge `/v1/models` 拉取） | 非编程客户端建议在账号设置里配置默认工作目录，或在对话中明确写「在 D:\测试目录 中…」；Bridge 直连可按客户端能力选择流式或 `stream: false` |
| **Chatbox** | 同上 OpenAI-compatible 配置；API 域名填网关或 `http://127.0.0.1:17831/v1`；模型手填或用目录刷新 | 不要期待客户端收到工具调用事件；本地工具由 Tabbit 运行时执行，回答回到 Chatbox |
| **OpenCode** | 配置为自定义 Provider（`baseURL` 指向 Agent2API `/v1` 或直连 Bridge `/v1`），模型 `gpt-6.3-astra` 等；也可直接安装本插件由宿主 `auth.loader` 提供 | OpenCode 若要求工具调用协议，请把本插件当纯文本本地任务代理使用；必要时指定工作目录 |
| **直连 OpenAI SDK（Node/Python）** | `new OpenAI({ baseURL: "http://127.0.0.1:17831/v1", apiKey: "tabbit-local-task" })`；`chat.completions.create({ model: "gpt-6.3-astra", messages, stream: true/false })` 或 `responses.create({ model, input, stream: true/false })` | 非流式 `stream: false` 返回标准 `chat.completion` 或 `responses` 的 `response` 对象；错误返回对应 HTTP 状态码 + `{ error: { message, type, code } }`；`tool_choice` 支持 `{ type: "auto" | "none", disable_parallel_tool_use?: boolean }` |

### B.3 通用提示与边界

- **工作目录**：非编程/聊天客户端（Cherry Studio、Chatbox、普通 SDK 脚本）通常只发聊天消息，不携带编辑器工作目录。请在账号里配置默认 `workingDirectory`，或在提示词中明确写目标目录（例如「请在 D:\测试目录 中读取并修改文件…」）。新建任务在未命中已登记项目时会先调用 `ensureProject({ path })` 把 `workingDirectory` 对准该目录；如该目录不可注册则回退默认项目并附带 `<tabbit_local_context>` 提示。
- **`stream: false` 与 `tool_choice`**：插件经 Agent2API 时固定 `stream=true`；Bridge 直连支持 `body.stream === false` 以适配不支持 SSE 的客户端或脚本。`tool_choice` 放行 `auto` / `none` 对象（含布尔 `disable_parallel_tool_use`），其余（`required`、强制指定函数工具、未知字段）返回 400 `unsupported_tool_choice`。
- **默认权限与风险**：直连 Bridge 不经过插件面板，默认按 `project` 沙箱基线 + 默认自动授权；经 Agent2API 使用插件默认 `full_access=true` + `auto_approve=true`（会话级自动允许本插件任务审批）。无论哪条路径，`item/tool/requestUserInput` 的用户输入提问都不会被自动作答。请仅在可信机器、可信客户端与可信工作目录使用。

## 附录 C：默认完全访问与自动始终允许授权（为什么默认开启、风险与如何关闭）

- **为什么默认开启**：0.3.0 及更早默认 `read_only` 且完全人工弹窗，外部客户端（Codex 等）在 Tabbit 弹窗等待期间容易卡住或切回点击，实机体验差。0.3.1 默认 `full_access=true` + `auto_approve=true`，同时未设权限预设的存量账号跟随面板默认 `full_access`，命令/文件/权限请求自动按会话级「始终允许」应答，实现外部客户端零弹窗、不卡死。
- **安全风险（必读）**：`full_access` 的 `danger-full-access` 无沙箱限制，本机任意路径可读写并执行 Shell 命令；`auto_approve` 默认放行本插件活跃任务的审批请求，不再逐项人工确认（但绝不自动回答 `requestUserInput` 提问）。请只把网关/Bridge 提供给可信客户端，避免在含敏感凭据的任意目录执行不可信提示词。
- **如何切回严格模式**：在 Agent2API 插件设置中关闭 `full_access`（未设预设账号回落到 `project` 沙箱；已存 `full_access` 账号被压回 `project`），并关闭 `auto_approve`（恢复 Tabbit 原生弹窗 + 人工审批提醒 + 15 分钟保活预算 + 断线保留）；两项均为动态读取，下一次请求生效。直连 Bridge 客户端可通过不发送 `x-tabbit-full-access: 1`（默认按 `project` 基线）与发送 `x-tabbit-auto-approve: 0`（或 `metadata.auto_approve: false`）回到人工确认模式。
