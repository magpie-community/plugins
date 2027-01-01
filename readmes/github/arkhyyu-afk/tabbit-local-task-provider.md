# Tabbit 本地任务模式（tabbit-local-task-provider）

> **仅限 Tabbit（页问）国际版专业版会员使用。** 支持 `gpt-6.3-astra` 等 GPT 模型，支持原生工具调用、本地文件读写、代码修改、Shell 命令执行及项目自动化，需安装并登录 Tabbit 国际版客户端。

- 包名（机器标识）：`tabbit-local-task-provider`
- Provider ID（机器标识）：`tabbit-local-task`
- 插件显示名称：`Tabbit 本地任务模式`
- 当前正式版本：`0.3.0`（许可证：MIT；零第三方 npm 运行时依赖）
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
   - `tabbit-local-task-provider-0.3.0.tgz`
   - `tabbit-local-task-provider-0.3.0.tgz.sha256`
2. （可选但推荐）核对 SHA-256：Windows PowerShell 执行
   `Get-FileHash .\tabbit-local-task-provider-0.3.0.tgz -Algorithm SHA256`
   确认哈希值与 `.sha256` 文件一致。
3. 打开 Agent2API 面板 → **插件** → **从文件安装**，选择该 `.tgz` 文件完成安装。
4. 安装后插件显示名称为 **Tabbit 本地任务模式**。带有 `magpie-plugin` Topic 的 GitHub 仓库也会被 Agent2API 社区插件目录自动巡检收录（收录/更新由官方巡检调度，推送正式版后如社区目录尚未刷新属正常同步延迟）。

### 从旧版本升级（0.2.0-local.2 / 0.2.1 / 0.3.0-rc.1 / 0.3.0-rc.2 → 0.3.0）

1. **无需删除已有账号，也不需要重新填写 Cookie/Token**：插件包名与 Provider ID 不变；已有账号的凭据与备注保留。
2. 直接在面板「从文件安装」导入 `0.3.0` 的 `.tgz` 覆盖即可（或从社区目录/GitHub 来源更新）。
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

入口：**「高级连接设置（Bridge 地址 / 运行时路径 / 确认绑定）」**。可自定义受信任的本机回环 Bridge 地址（仅允许 `http://127.0.0.1:端口` 或 `http://localhost:端口`）、指定 `endpoint.json` 路径、Profile 目录名，需勾选「确认绑定」后保存，同样执行专业版与运行时归属核验。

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

- **权限默认只读（安全默认）**：面板选项「允许本地任务读写文件与执行命令（完整权限）」（`full_access`）默认 **关闭**（`read_only`）。开启时会弹出风险确认提示；该开关是最终权限上限，外部请求参数无法把只读提升为完整权限。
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
| 「端口驻留的是旧版桥接器…缺少 0.3.0 功能位」 | 后台还有 `rc.1` / `rc.2` / `0.2.x` 的旧 Bridge 进程在运行。若你没有正在跑的本地任务，保持 `bridge_autostart` 开启即可自动替换；若提示你手动处理，请在确认无本地任务运行后结束旧 `tabbit-local-task-bridge.mjs` 进程再查询。 |
| 「未找到可用的系统 Node.js 20+」或找不到 `tabbit-cli.exe` | 请安装 Node.js 20+（并设置 `TABBIT_NODE_PATH` 如需要），同时确认已安装官方 Tabbit 国际版客户端（含 `LocalAgent/bin/tabbit-cli.exe`）。 |
| 模型管理列表显示 `tabbit-local-task/gpt-6.3-astra` 而不是纯 `gpt-6.3-astra` | 这是 Agent2API 宿主对 `auth.cli` 本地类插件自动加的路由 `id` 前缀；模型的 `name` 与发往本地运行时的模型名都是原始 `gpt-6.3-astra`。保留此前缀是为了不关闭失败禁止换号重放的安全保护（详见第 7 节）。 |
| 提示限流（HTTP 429）或暂时无法获取套餐 | 上游查询接口被临时限流或网络波动。插件有有界退避冷却且不会被标成登录失效，请稍后手动刷新。 |

---

## 参考项目与致谢

本插件（版本 `0.3.0`）以 MIT License 开源。以下项目与作者在协议事实或清单结构上提供了公开参考（完整许可证与借鉴形式说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）：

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
