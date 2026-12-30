# 百轮守护 (`magpie-turn-guard`)

百轮守护是 Magpie 网关插件。可以为不同供应商独立配置按 token 压缩、按轮数压缩，或 Pirten 合规保护。

## 选择策略

| 配置区 | 触发条件 | 处理方式 |
| --- | --- | --- |
| 按 token 压缩（如 OpenMinds） | Responses 请求的预估上下文超过 26 万 token | 每批折叠约 5 万 token 的早期历史，按需重复 |
| 按轮数压缩（如百轮上限中转站） | 模型回复超过 85 轮 | 可选锚点摘要或轻量交接，默认分别保留至少 30 或 12 轮 |
| Pirten 合规保护（仅 `pirten`） | 选中 `pirten` 且启用 Pirten 保护 | 不折叠历史、不改写会话 ID/请求头、不注入提醒；含 `compaction` 项原样透传；默认开启敏感凭据与误复制 `pirten_ref:` 脱敏及可选 65,535 最大输出，长任务配合官方 `HANDOFF.md` 78~80 轮交接 |

在「按 token 压缩」或「按轮数压缩」中点击供应商即可选中或切换策略；`pirten` 固定位于「Pirten 合规保护」卡片，不参与历史折叠。再点已选标签可取消选择。手填的供应商 ID 也会自动同步到对应卡片中。

每个供应商只使用一套规则。按 token 压缩仅处理 Responses 请求，Chat Completions 和 Anthropic Messages 请求原样通过。按轮数压缩支持这三种协议。

- 点选供应商或切换策略后自动保存，连续操作会合并写入。看到「已自动保存」后，下一个请求就会使用新配置。
- 按供应商 ID 匹配时可留空域名。插件会同步已知域名或名称、ID 中可识别的域名。Magpie 未提供的自定义上游地址仍需手动填写。
- 暂停任一策略会保留供应商选择。总开关和日志设置由三套保护共用；Pirten 携带 Responses `compaction` 项时为保护服务端 vault 引用而原样透传。
- `providers` 和 `hostPatterns` 决定生效范围。`pirten` 固定走 Pirten 合规保护，`tokenProviders` 指定按 token 压缩的 ID（默认 `["openminds"]`），其余匹配供应商按轮数压缩。域名匹配独立生效，取消 ID 后如需完全停用，请检查是否仍有域名命中。

> 离线图文版完整手册请直接用浏览器打开同目录下的 [`manual.html`](./manual.html)。

## 为什么采用 Magpie 网关中间件方案

1. **精确对口限制机制**：部分上游按每次 `/v1/responses`（或 `/v1/chat/completions`、`/v1/messages`）请求体中的连续模型回复块计数，满 100 轮即返回上限错误。而 Codex 原生自动压缩仅按 Token 阈值触发，工具密集型长任务往往未达 Token 阈值就先撞上轮数红线。
2. **按实际供应商匹配**。Magpie 完成路由后，插件在 `onProvider` 阶段用最终供应商 ID 和目标域名匹配配置。即使使用 `group/*`、`auto/*` 等路由组，也能应用对应策略。未匹配的请求原样通过。插件仅处理内存中的请求副本，保留 Codex 本地会话记录。
3. **按轮数压缩时有两种模式可选**
   - **锚点摘要压缩续跑 (`checkpoint`，默认推荐)**：当轮数超过 `maxTurns`（默认 `85` 轮）时，保留全部 `system`/`developer` 提示词与初始任务，把前 `55` 轮折叠为结构化交接摘要（完整保留全部用户中途补充指令、最新 `update_plan` / `goal` 状态、已改文件清单、子代理汇报与关键命令结果），并原样保留最近 `30+` 轮完整工具上下文与 `call_id` 配对。采用固定步长分段锚点，后续连续 55 轮前缀完全固定，最大化命中上游 Prompt Cache。
   - **轻量新会话交接 (`handoff`)**：快到上限时自动生成精简会话交接单、轮换 `prompt_cache_key` 会话缓存键，并仅携带最近 `12` 轮活跃工具链，等效无感开启新会话继续任务。
4. **Pirten 的 100 次限制按服务端累计调用计算**。达到上限后需新建会话。下方客户端工具可在上限前接力。

## OpenMinds 的 32 万 token 上限

在「按 token 压缩」中选择 OpenMinds，无需填写域名。触发阈值可设为 10–30 万 token，每批折叠量可设为 1–8 万 token。该组共用原有参数 `openMindsEnabled`、`openMindsTokenBudget` 和 `openMindsFoldStep`，默认开启，后两项默认分别为 `260000` 和 `50000`。

插件会按完整轮次折叠携带 `input` 历史的 Responses 请求，保留初始任务、系统与开发者指令、最新用户消息及最后一轮工具交互。日志中的 `epoch tokens-…` 表示触发了这项保护。

估算会有误差。插件只处理经过网关的请求，不会修改本地会话或重试已失败的请求。若单次输入过大、缺少可折叠的历史或仍超限，可先尝试 `/compact`，必要时用 `/new` 新建会话并分批提供材料。

## Pirten 合规保护与官方交接方案

### 在 Magpie 面板启用 Codex 自动续跑

自动续跑读取交接轮次的推理强度，通过 Codex CLI 的 `--effort` 继承；缺失时使用客户端默认值。桌面草稿不设置强度。

**会话健康（v1.5.0）**　页面每 5 秒刷新最近一条已选中且带显式 Pirten 或别名前缀的 Responses 数组请求。模型轮次按连续模型消息分组，上下文为本地估算，待返回工具按调用 ID 统计。本机请求数包含预检前观察到的请求，依赖会话标识，缺失时显示「—」。计数保留最近 256 个会话，宿主重载后重置。观察次数、模型轮次或上下文任一达到 70 / 160K、78 / 180K、90 / 220K 时，依次提示整理、交接、接近上限。服务端实际计费及限额以供应商为准。

监听器每 30 秒报告就绪数量，页面显示本次宿主运行期间最近的交接结果。若结果待核对，先检查已有 Codex 会话，再按需复制手动续接指令。插件在本机 page 目录原子更新 session.css、listener.css，仅写数字指标、状态码和时间。目录只读或宿主不支持钩子时，页面可能没有数据。启用日志后，中间件对结构化失败事件输出分类提示，保留上游响应。

**Responses 折叠保护**　按轮数或 token 折叠时，插件按调用 ID 与结果类型检查工具组。交错调用会一起保留或一起折叠，未完成的调用留在原始历史中。遇到重复 ID、结果类型错误或没有安全切分位置时跳过折叠。按 token 折叠还会复核含摘要的请求估算值，若末轮和固定内容仍超预算，开启日志时会提示。

**Pirten 别名**　在「Pirten 供应商别名」填入供应商 ID（字母、数字、点、下划线或连字符，多个用逗号分隔），再选中对应标签。已在生效范围内的 ID 会直接切换到 Pirten 保护。`pirtenAliases` 默认为空，只影响网关保护。自动续跑使用下文列出的原生路由。

**授权预检**：开启保护后，显式使用已选中的 `pirten/` 或已配置的 `别名/模型名` 时，普通版权页脚仅在开启日志时提示。受限许可、专有保密声明、明确限制复制的版权声明或附保留权利声明的疑似源码会触发本地 403。提示只报告类别与请求内位置，不记录原文。仍检查历史，不删除或改写声明。若历史材料授权不明，在插件点「复制安全恢复指令」，在同项目新会话确认目标和授权范围后继续，不复制旧记录。规则可能误报或漏报，不能证明授权，也不覆盖未配置的别名、压缩端点及图片。参见 [Pirten 授权协议](https://free.pirten.com/contribute)。

**桌面交接（macOS）** 勾选「交接时打开 Codex 桌面新对话」时，默认只预填草稿。再勾选「全自动」，插件会用原项目、供应商和模型执行一次 CLI 续跑，然后通过 [Codex 官方链接](https://developers.openai.com/codex/app/commands/) 打开已启动的会话，不需要点击发送。桌面打开失败不重发，实时同步与停止能力取决于客户端。仅适用于开启监听后的新交接。

每个目录独立监听自己的 `HANDOFF.md`，续跑使用该项目原有的模型和工作目录。重复路径和指向同一目录的符号链接只启动一个监听器。旧版单路径配置可直接沿用。不同项目可并行续跑，仍受 Pirten 账号并发限制。同一目录的多个会话共用一个交接文件，请避免同时交接。

首次使用时，在「百轮守护」打开总开关和 Pirten 保护，选中 `pirten`，填入一个或多个可信 Git 项目根目录的绝对路径，每行一个，勾选「启用 Pirten 交接监听」。等待自动保存，在 `magpie log` 确认「已开始监听 Pirten 交接」。需要本机 Windows、macOS 或 Linux（桌面交接仍仅 macOS）、Python 3.9+ 和 Codex CLI。保持 Magpie 插件宿主运行即可。Windows 下写入项目交接规则需要 PATH 中有 `bash`（如 Git for Windows），没有时跳过该步，不影响监听和续跑。

- 仅在原会话使用直连供应商 ID `pirten` 或 Magpie 明确的 `pirten/模型名` 时使用。聚合路由和其他别名无法确认目标，监听器会跳过。请在同一 Codex 配置环境运行。
- 助手按规则写入包含目标、已完成、验证、下一步、约束的五节 `HANDOFF.md`，并以规则中的交接提示正常结束。监听器检查启动后的文件变更和当前项目的本地 Codex 会话记录。旧文件、中断、普通完成均不会启动续跑。请避免同一项目同时进行多个交接。
- 插件宿主在缺少交接规则时将 Pirten 规则追加至项目 `AGENTS.md`，新开 Codex 会话加载。关闭开关会停止后续监听，项目规则保留。助手需在服务端上限前写好交接文件并正常结束。
- 未勾选桌面模式时，后台用 `codex exec` 创建独立 CLI 会话，沿用项目、供应商和模型，使用 workspace-write 沙箱。需要审批时可用日志中的会话 ID 执行 `codex resume <会话ID>` 接手。每次有效交接仅启动一次，结束后继续等待下一份交接。
- 监听器在本机核对 Codex 会话记录，在 `CODEX_HOME/magpie-turn-guard` 按项目加锁并原子保存最近 128 份交接文件的哈希与状态。只有 CLI 进程创建失败才会在 2 秒后复核文件并重试一次。若提示结果待核对，请先检查 Codex 是否已有对应会话。记录损坏时保留原文件并停止该项目的监听。交接文件请排除隐私和凭据。旧版宿主或手动调试可在插件目录执行 `./ctl.sh pirten-auto --prompt-project`，此命令仅监听一次。

遵循 Pirten 管理员提醒（不建议使用会自动折叠历史消息、改写请求体或篡改会话标识的第三方插件/中间件），**`v1.3.12` 已彻底移除旧版按调用轮换会话 ID、轮换边界历史折叠、质量提醒注入与 `sync-headers` 请求头覆写逻辑**。OpenMinds、OmniAi 及其他供应商的既有策略完全不受影响。

当前插件对 `pirten` 仅保留合规、低侵入保护（均可在「Pirten 合规保护」卡片中独立开关）：

1. **严守不折叠、不轮换、不注入**：对 `pirten` 永不折叠历史消息、永不修改 `prompt_cache_key` / `client_metadata` 或 HTTP 会话请求头、永不向 `instructions` 注入提醒文本。
2. **保护 Responses `compaction` 引用（Issue #6）**：任何 `/compact` 请求或 `input` 含 `type: "compaction"` 项的 Pirten 请求都会 100% 原样透传，避免破坏服务端 vault 引用。
3. **敏感凭据与误复制历史引用脱敏（`pirtenRedactionEnabled`，默认开启）**：在发往 Pirten 的请求副本中清理常见 API Key、Token、数据库密码、PEM 私钥、代码/日志中残留的认证头（如 `Authorization`、`X-API-Key`，含空值与占位凭据）以及误复制进纯文本的 `pirten_ref:` 引用；同时保留 Magpie 原生占位符（`{{...}}`）与 JSON 64 位长整型精度，不触碰 `reasoning.encrypted_content`、二进制字段、实际 HTTP 认证头或本地文件。开启日志时仅记录脱敏类别和次数，不输出明文。规则不能替代凭据隔离，若仍报错请清理敏感内容或新开会话。
4. **Responses 最大输出 65,535 tokens（`pirtenOutputLimitEnabled`，默认开启）**：仅对 `pirten` 的普通 Responses 请求设置 `max_output_tokens = 65535`；关闭后若无脱敏内容则请求体零改动。含 `compaction` 标记的请求、`/compact` 及非 Responses 协议均原样透传。
5. **只读交接预警与一键安装官方客户端交接规则**：受 Magpie 网关中间件无本地文件写入权限及 Pirten 禁止改写请求体的双重要求，中间件本身**不会自动写入 `HANDOFF.md` 或改写历史**；开启日志时仅只读监测当前会话轮次与估算体积，在达到 Pirten 官方交接点（78 轮 / 180K tokens）以及插件自定义的临近上限预警点（90 轮 / 220K tokens）时于 `magpie log` 输出提示。配合 `./ctl.sh pirten-handoff --fix-config` 可一键将 Pirten 官方 6 条避坑与 78~80 轮 `HANDOFF.md` 交接规则（[`https://free.pirten.com/handoff`](https://free.pirten.com/handoff)）安全写入 `~/.codex/AGENTS.md` 与 `~/.codex/skills/session-handoff/SKILL.md`，并在 `~/.codex/config.toml` 顶层补齐 `approvals_reviewer = "user"`，由编程客户端助手按规则在本地落盘 `HANDOFF.md`（规则限定 Pirten，顶层审批设置全局生效）。

```bash
# 安装规则并设置 Codex 全局审批人，影响此配置下所有供应商。只安装规则可省略 --fix-config
./ctl.sh pirten-handoff --fix-config

# 仅检查本地客户端是否已配置官方交接规则（只读）
./ctl.sh pirten-handoff --check
```

> **Pirten 合格率与官方交接建议**：
> 1. Pirten 服务端硬限制单会话累计 **100 次调用**与 **250K 输入上下文**，且严禁插件篡改会话标识或折叠历史；**官方交接建议**是在客户端配置 [`https://free.pirten.com/handoff`](https://free.pirten.com/handoff) 规则，在 **78~80 轮**或 **180K~200K tokens** 时由客户端助手按规则写入 `HANDOFF.md` 并提示开新会话继续（插件中间件仅做 `magpie log` 只读预警，不写本地文件；新会话首句发送：`请先阅读项目根目录的 HANDOFF.md，核对当前代码与进度后，直接从「下一步」继续完成剩余任务。`）。
> 2. 每个独立会话在同一窗口完成端到端开发与验证，满足 **15–100 轮助手/工具回复**、**≥2 轮真实用户互动**并等待回复完整结束。并行使用子代理时各自负责独立模块，不要重复派发同一任务或相同提示词。
> 3. 遇到额度提示或 `429` 时先查看 `/usage` 并稍等后重试；若持续每次立即 `429`，停止连续重试并保存报错截图供 Pirten 排查。
> 4. Pirten 仅支持 OpenAI Responses 协议（`/v1/responses`）与纯文本，不支持图片输入；图片任务请改用支持图片的供应商。关闭客户端自动压缩且不要对 Pirten 使用 `/compact`。

**从旧版升级的用户**：`v1.3.12` 不再需要也不再提供 `sync-headers`。如果你此前在旧版本中执行过 `sync-headers`，请运行一次以下命令清理残留的 8 个 `${threadId}` 请求头模板，恢复原生会话透传：

```bash
# 清理所有供应商上旧版残留的会话轮换请求头（或指定 clear-headers pirten）
./ctl.sh clear-headers
./ctl.sh clear-headers pirten
```

> 提示：macOS 若终端提示 `command not found: magpie`，可将命令中的 `magpie` 替换为 `/Applications/magpie.app/Contents/MacOS/magpie`（`./ctl.sh` 会自动探测该路径）。

## 安装方式

### 方式一：从 GitHub 仓库直接安装（跨平台通用：macOS / Windows / Linux）
任何平台（macOS / Windows / Linux）只需执行一行命令即可安装：
```bash
magpie plugin add github:q80480305/magpie-turn-guard
```
也可以在 Magpie 桌面端 **扩展 › 插件** 中填入 `github:q80480305/magpie-turn-guard` 直接安装。

### 方式二：从离线压缩包 / 本地目录安装
从 [GitHub Releases](https://github.com/q80480305/magpie-turn-guard/releases/latest) 下载离线包并解压，在包含 `magpie-turn-guard` 文件夹的目录执行以下命令。
```bash
# macOS / Linux 一键安装并热加载启用
./magpie-turn-guard/ctl.sh install

# 或使用 Magpie 原生命令（macOS / Windows / Linux 通用）
magpie plugin add ./magpie-turn-guard
```

## 如何更新

- **从 GitHub 默认分支安装**时，Magpie 检测到新提交后会在「插件 › 已安装」显示更新。可在该页更新，或用 `magpie plugin update` 更新所有可更新的插件。此插件默认手动更新，按需在插件页面开启自动更新。
- **从旧仓库名迁移**：仓库已从 `q80480305/xingchi-turn-guard` 更名为 `q80480305/magpie-turn-guard`。GitHub 会自动重定向旧地址；如需彻底切换为新标识，可在 Magpie 移除旧条目后执行 `magpie plugin add github:q80480305/magpie-turn-guard`。
- **从 ZIP 或本地目录安装**时，请下载新包并替换原目录中的插件文件。固定到特定提交的安装也不会跟随默认分支更新。
- **自动审查与短后台请求**：插件只能改写送往供应商的单次请求，不能把 Codex 自动审查/回顾或其他后台请求合并为用户会话，也不能让服务端把它们重新分类。群里有人提到自动回顾出现「用户 2 轮、助手 0 轮」记录，但我们未看到管理员对这一具体来源的答复，不能断定一定由自动回顾造成。若 Magpie/Codex 将这类独立请求路由至 Pirten，它们仍可能成为独立短会话；请检查相应的审查/子代理模型路由，必要时改走其他供应商。不要让插件伪造轮次或静默丢弃请求。
- **桌面端界面刷新说明**：Magpie 后端会立即热加载修改后的中间件代码，但桌面端对已打开过的插件页会保留 `<iframe>` 缓存（离开页面 10 分钟后才会自动卸载）。本地更新文件后若左侧「百轮守护」页仍显示旧界面，在 **扩展 › 插件** 把「百轮守护」先关再开（约 2 秒，不断网关），即可立刻看到标题旁的新版本号（如 `v1.5.0`）与最新界面。

详见 [Magpie 插件更新说明](https://usemagpie.ai/docs/zh/plugins)。

## 快速管理（图形界面 & 命令行双支持）

### 1. Magpie 图形界面操作
- **可视化配置面板**：打开 Magpie 主窗口 → 左侧边栏点击 **「百轮守护」**，可直接切换启用/暂停、压缩或交接模式、触发轮数阈值及生效供应商。
- **一键启用 / 关闭 / 卸载**：打开 Magpie → **扩展 › 插件**（或 **设置 › 插件 › 已安装**）→ 在 `magpie-turn-guard`（旧版安装显示为原路径/仓库名）行直接拨动开关启停，或点击移除卸载。

### 2. 命令行一键操作
```bash
# 安装并启用
./ctl.sh install

# 查看状态与微秒级耗时统计
./ctl.sh status

# 临时关闭 / 重新启用
./ctl.sh disable
./ctl.sh enable

# 切换为「轻量新会话交接」模式（85 轮触发，保留最近 12 轮）
./ctl.sh mode handoff 85 12

# 切换回「锚点摘要压缩」模式（85 轮触发，保留最近 30 轮）
./ctl.sh mode checkpoint 85 30

# 清理旧版残留的会话轮换请求头（仅从旧版升级时按需执行一次）
./ctl.sh clear-headers

# 安装或检查 Pirten 官方 78~80 轮 HANDOFF.md 自动交接规则（合规避开 100 次上限）
./ctl.sh pirten-handoff --fix-config
./ctl.sh pirten-handoff --check

# 生成干净的可分享离线分发包（自动排除 .DS_Store / .git 等无关文件）
./ctl.sh pack

# 干净卸载（清除 Magpie 内全部注册项、选项与备份引用，不留任何残留）
./ctl.sh uninstall

# 彻底卸载并连同本插件文件夹自身一并删除
./ctl.sh uninstall --purge
```

## 开源协议

MIT License，不含任何私有密钥、账号凭据或本地绝对路径，可直接公开上传至 GitHub 或打包分享。
