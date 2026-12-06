# 供应商自动新会话 · 90 轮

让 `chat`、`xingchiapi`、`omni-gpt` 各自每满 **90 次推理请求**先生成交接文档，再新建供应商对话，从文档继续任务。首次接管某供应商的线程时也先写文档再创建全新供应商会话；第 1～90 次共用该会话，第 91 次生成下一份文档并切换，第 181 次再次切换。即使在同一聊天中切换供应商，三者也分别计数，本地聊天连续执行。

安装后直接选择对应供应商的模型，继续原聊天即可，例如 `chat/gpt-6-astra`、`xingchiapi/gpt-6.1-sol` 或 `omni-gpt/gpt-6-astra`。当前版本保护直接使用这三个供应商 ID 的 Responses 请求；经 `group/`、`auto` 或别名间接路由的请求不在保护范围内。

安装脚本会配置本机已有的这三个供应商，缺少其中某个不影响其余供应商，无需填写 API Key：

```powershell
pwsh -NoProfile -File '.\scripts\install.ps1'
```

安装脚本从 PATH 查找 `magpie`。未加入 PATH 时，传入实际可执行文件路径：

```powershell
pwsh -NoProfile -File '.\scripts\install.ps1' -Magpie (Join-Path $env:LOCALAPPDATA 'Magpie\magpie.exe')
```

插件安装到 `~/.config/magpie/local-plugins/magpie-chat-autonew`，Magpie 插件列表显示 **供应商自动新会话 · 90 轮**。配置修改后会用于后续请求。

每次新建供应商对话前，插件先把当前任务写为独立 Markdown 交接文档，再从磁盘读回，准备新对话的首条请求。文档包含最新用户输入、继续说明和可恢复的完整原始上下文，保留目标、约束、代码、路径、工具参数和输出。新对话收到文档中的记录和绝对路径，直接从最新进度继续；模型无需自行读取本机文件。文档写入或读回失败时，该请求返回 409，计数和旧会话保持原值。

交接文档默认位于 `~/.config/magpie/chat-autonew/handoffs/<供应商>-<新会话UUID>.md`，每次切换生成新文件，旧文档保留。文档包含对话正文及工具记录，请按任务资料保管。设置 `XDG_CONFIG_HOME` 时跟随该目录。

插件在其他历史过滤中间件运行前封装已完成的旧记录；当前输入、近期记录、未完成工具调用和附件继续以原生形式发送。它更新 `prompt_cache_key`、thread/window metadata 和 HTTP 会话 header。安装时把目标供应商的三个会话 header 改为动态 `${threadId}` 模板，并分别保存原值供停用时恢复。

这里的一轮是客户端发给网关的一次推理请求。工具续接、已预留的失败请求也计数；同一次回复中的多个并行工具不会被重复计数。同一供应商下切换模型、客户端窗口变化或明文历史压缩均保留计数和当前供应商身份。计数持久化，重启 Magpie 后保留。

首次接管已有聊天也会立即创建新供应商会话，避免沿用已接近上限的旧会话。旧版状态会迁移到 v2，并保留原计数元数据。

从 0.1.0 或 0.1.1 升级可直接重跑安装脚本。已有计数及执行凭证继续使用；活动会话到下一次切换时生成交接文档。原来的 `chat` header 备份会迁移到多供应商格式，新供应商各自新增备份，重装不会覆盖已保存的原值。备份文件位于安装目录的 `install-backup.json`。

无损交接会减少原生历史条数，**不会降低 token 用量**。长上下文仍需客户端生成可移植的文字交接。只提供 `previous_response_id` / `conversation` 服务器引用、密文压缩块或无法解析的引用时，插件返回明确错误，要求先形成文字交接，避免丢失任务上下文。

安装器写入的默认选项：

```json
{
  "enabled": true,
  "providers": ["chat", "xingchiapi", "omni-gpt"],
  "roundLimit": 90,
  "keepRecent": 4,
  "gatewayTimeoutMs": 10000
}
```

安装器的 `providers` 只包含本机实际配置的目标供应商，还会生成内部执行凭证 `guardToken`。在插件 Options 中调整上述选项时保留该字段，供请求中间件核实计数 hook 已执行。

状态文件为 `~/.config/magpie/chat-autonew/state.json`，只保存会话指纹、轮数、归档边界、新的供应商 UUID 和交接文档路径，正文单独保存在交接文档中。XDG_CONFIG_HOME 已配置时跟随该目录。状态更新使用跨进程锁；文档读写失败、状态损坏、锁超时或交接包解析失败时返回错误，停止目标请求。

停用并恢复安装前的会话 header：

```powershell
pwsh -NoProfile -File '.\scripts\install.ps1' -Disable
```

验证结果及真实上游验收步骤见 [docs/verification.md](docs/verification.md)。开发验证：`node --test`；本地真实 Magpie 宿主 smoke：`node scripts/smoke-magpie.mjs`。宿主 smoke 从 PATH 查找 `magpie`，也可通过 `MAGPIE_BINARY` 指定路径；默认使用 Magpie 管理的 Bun，需要指定运行时时设置 `MAGPIE_BUN_BINARY`。
