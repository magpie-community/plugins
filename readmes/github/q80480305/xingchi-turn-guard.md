# 百轮守护 (`xingchi-turn-guard`)

百轮守护是 Magpie 网关插件。可以为每个供应商选择按模型回复轮数压缩，或按预估的上下文 token 数压缩。

## 选择策略

| 配置区 | 触发条件 | 处理方式 |
| --- | --- | --- |
| 按 token 压缩（如 OpenMinds） | Responses 请求的预估上下文超过 26 万 token | 每批折叠约 5 万 token 的早期历史，按需重复 |
| 按轮数压缩（如星驰） | 模型回复超过 85 轮 | 可选锚点摘要或轻量交接，默认分别保留至少 30 或 12 轮 |

在任一策略卡片内点击供应商即可选中。在另一张卡片点击同一供应商会切换策略，再点已选标签可取消选择。手填的供应商 ID 也会出现在两张卡片中。升级时保留已选范围，默认将 `openminds` 分到 token 策略，其余供应商分到轮数策略。

每个供应商只使用一套规则。按 token 压缩仅处理 Responses 请求，Chat Completions 和 Anthropic Messages 请求原样通过。按轮数压缩支持这三种协议。

- 点选供应商或切换策略后自动保存，连续操作会合并写入。看到「已自动保存」后，下一个请求就会使用新配置。
- 按供应商 ID 匹配时可留空域名。插件会同步已知域名或名称、ID 中可识别的域名。Magpie 未提供的自定义上游地址仍需手动填写。
- 暂停任一策略会保留分组。总开关、缓存键和日志设置由两套策略共用。
- `providers` 和 `hostPatterns` 决定生效范围。`tokenProviders` 指定其中哪些 ID 按 token 压缩，默认为 `["openminds"]`，设为 `[]` 时所有匹配的供应商都按轮数压缩。域名匹配独立生效，取消 ID 后如需完全停用，请检查是否仍有域名命中。

> 离线图文版完整手册请直接用浏览器打开同目录下的 [`manual.html`](./manual.html)。

## 为什么采用 Magpie 网关中间件方案

1. **精确对口限制机制**：星驰按每次 `/v1/responses`（或 `/v1/chat/completions`）请求体中的连续模型回复块计数，满 100 轮即返回 `HTTP 400 当前会话模型已回复 100 轮`。而 Codex 原生自动压缩仅按 Token 阈值触发，工具密集型长任务往往未达 Token 阈值就先撞上 100 轮红线。
2. **按实际供应商匹配**。Magpie 完成路由后，插件在 `onProvider` 阶段用最终供应商 ID 和目标域名匹配配置。即使使用 `group/*`、`auto/*` 等路由组，也能应用对应策略。未匹配的请求原样通过。插件仅处理内存中的请求副本，保留 Codex 本地会话记录。
3. **按轮数压缩时有两种模式可选**
   - **锚点摘要压缩续跑 (`checkpoint`，默认推荐)**：当轮数超过 `maxTurns`（默认 `85` 轮）时，保留全部 `system`/`developer` 提示词与初始任务，把前 `55` 轮折叠为结构化交接摘要（完整保留全部用户中途补充指令、最新 `update_plan` / `goal` 状态、已改文件清单、子代理汇报与关键命令结果），并原样保留最近 `30+` 轮完整工具上下文与 `call_id` 配对。采用固定步长分段锚点，后续连续 55 轮前缀完全固定，最大化命中上游 Prompt Cache。
   - **轻量新会话交接 (`handoff`)**：快到上限时自动生成精简会话交接单、轮换 `prompt_cache_key` 会话缓存键，并仅携带最近 `12` 轮活跃工具链，等效无感开启新会话继续任务。
4. **已卡死在 100 轮的旧会话可直接复活**：开启插件后，此前已经报 100 轮错误的会话直接点重试或发送“继续”即可自动折叠并恢复执行。

## OpenMinds 的 32 万 token 上限

在「按 token 压缩」中选择 OpenMinds，无需填写域名。触发阈值可设为 10–30 万 token，每批折叠量可设为 1–8 万 token。该组共用原有参数 `openMindsEnabled`、`openMindsTokenBudget` 和 `openMindsFoldStep`，默认开启，后两项默认分别为 `260000` 和 `50000`。

插件会按完整轮次折叠携带 `input` 历史的 Responses 请求，保留初始任务、系统与开发者指令、最新用户消息及最后一轮工具交互。日志中的 `epoch tokens-…` 表示触发了这项保护。

估算会有误差。插件只处理经过网关的请求，不会修改本地会话或重试已失败的请求。若单次输入过大、缺少可折叠的历史或仍超限，可先尝试 `/compact`，必要时用 `/new` 新建会话并分批提供材料。

## 安装方式

### 方式一：从 GitHub 仓库直接安装（跨平台通用：macOS / Windows / Linux）
任何平台（macOS / Windows / Linux）只需执行一行命令即可安装：
```bash
magpie plugin add github:q80480305/xingchi-turn-guard
```
也可以在 Magpie 桌面端 **扩展 › 插件** 中填入 `github:q80480305/xingchi-turn-guard` 直接安装。

### 方式二：从离线压缩包 / 本地目录安装
从 [GitHub Releases](https://github.com/q80480305/xingchi-turn-guard/releases/latest) 下载离线包并解压，在包含 `xingchi-turn-guard` 文件夹的目录执行以下命令。
```bash
# macOS / Linux 一键安装并热加载启用
./xingchi-turn-guard/ctl.sh install

# 或使用 Magpie 原生命令（macOS / Windows / Linux 通用）
magpie plugin add ./xingchi-turn-guard
```

## 如何更新

- **从 GitHub 默认分支安装**时，Magpie 检测到新提交后会在「插件 › 已安装」显示更新。可在该页更新，或用 `magpie plugin update` 更新所有可更新的插件。此插件默认手动更新，按需在插件页面开启自动更新。
- **从 ZIP 或本地目录安装**时，请下载新包并替换原目录中的插件文件。固定到特定提交的安装也不会跟随默认分支更新。

详见 [Magpie 插件更新说明](https://usemagpie.ai/docs/zh/plugins)。

## 快速管理（图形界面 & 命令行双支持）

### 1. Magpie 图形界面操作
- **可视化配置面板**：打开 Magpie 主窗口 → 左侧边栏点击 **「百轮守护」**，可直接切换启用/暂停、压缩或交接模式、触发轮数阈值及生效供应商。
- **一键启用 / 关闭 / 卸载**：打开 Magpie → **扩展 › 插件**（或 **设置 › 插件 › 已安装**）→ 在 `xingchi-turn-guard` 行直接拨动开关启停，或点击移除卸载。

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

# 生成干净的可分享离线分发包（自动排除 .DS_Store / .git 等无关文件）
./ctl.sh pack

# 干净卸载（清除 Magpie 内全部注册项、选项与备份引用，不留任何残留）
./ctl.sh uninstall

# 彻底卸载并连同本插件文件夹自身一并删除
./ctl.sh uninstall --purge
```

## 开源协议

MIT License，不含任何私有密钥、账号凭据或本地绝对路径，可直接公开上传至 GitHub 或打包分享。
