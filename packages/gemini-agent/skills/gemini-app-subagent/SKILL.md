---
name: gemini-app-subagent
description: >-
  通过已安装的 `gemini-agent` MCP 服务或 Magpie 插件工具调用 macOS `Gemini.app`（任务模式，纯后台零弹窗）执行异步子任务、独立代码审计、大仓调研、Git Worktree 隔离试写与同会话追问。当用户说“让本机 Gemini / Gemini App / gemini-agent 后台看/审/做/改……”“丢给 Gemini 后台跑”“让 Gemini 开 worktree 写一版”“查 Gemini 后台任务进度/结果”“接着刚才的 Gemini 会话追问”或“取消 Gemini 后台任务”时激活本技能；普通当前对话时不激活。
---

# macOS Gemini.app 后台子代理规范（`gemini-agent`）

调用 `gemini-agent` 工具（`submit`、`submit_followup`、`get_task`、`get_result`、`cancel`、`capabilities`、`dispatch`、`followup`、`status`，以及 Magpie 插件场景下可选的 `prepare_pool`）时，严格遵循以下默认习惯：

## 1. 模式与参数默认规则
1. **默认异步派发（优先 `submit`）**：
   - 除非用户明确要求“同步等它跑完再回复”，一律使用 `submit`（避免 `dispatch` 长阻塞主会话）。
   - 提交成功后立即向用户回报 `task_id`、`conv_id` 及隔离模式；除非用户明确要求继续盯完，否则把控制权交还主会话，待用户询问或需要汇总时再查 `get_task` / `get_result`。
2. **写代码开 `worktree`，只读分析不开 `worktree`**：
   - **只读调研 / 架构梳理 / 代码审计 / 排障定位**：设 `isolation: "none"`，并在 `brief_text` 明确写明“仅只读分析，严禁修改或创建任何项目文件”。
   - **改代码 / 写测试 / 重构 / 文档修改**：默认设 `isolation: "worktree"`；若主仓存在未提交变更，先向用户说明并确认后再决定是否传 `allow_dirty_base: true`。完成后通过 `get_result(task_id=..., include_patch=true)` 读取补丁并先审查再合入。
3. **追问自动复用 `conv_id`（优先 `submit_followup`）**：
   - 同一项目的连续追问，直接复用前序任务返回的 `conv_id` 调用 `submit_followup(conv_id=..., dir=..., text=...)`，不另开冷启动会话。
   - 若可预见用户紧接着会多轮追问，首轮 `submit` 可将 `reserve_minutes` 设为 `10`～`15`；一次性独立任务保持默认 `0`（完成后立刻回池）。
4. **交付质量门禁（按需）**：
   - 当用户要求产出正式调研报告、审计报告或重构方案时，可传 `quality_gate: true`。

## 2. 读取结果与进度查询
- 查实时状态与审计事件：调用 `get_task(task_id=...)`；查看全部在跑/历史任务调用 `status(all=true)`。
- 读取终态产物：调用 `get_result(task_id=..., offset_chars=0, max_chars=32768)`；若 `truncated: true`，按 `next_offset_chars` 分页读完。
- 取消任务：调用 `cancel(task_id=...)`。

## 3. 异常、槽位与安全边界处理
1. **首次初始化与缺少可用槽位（`code: 13` / `UNMOUNTED_OR_NO_SLOT`）**：
   - **情况 A：目录已授权，仅缺后台槽位（返回 `slot_status: "no_slots"`）**：
     - 无需二次询问，简短提示用户“正在为该已授权目录自动初始化 1 个后台槽位（可能短暂闪一下 `Gemini.app` 菜单）”：
       - 若当前工具集提供 `prepare_pool`，直接调用 `prepare_pool(dir="<目标绝对路径>", count=1)`。
       - 否则在插件安装目录执行：`PYTHONPATH="<插件根目录>" python3 -m gemini_agent.cli --json prepare-pool --project "<目标绝对路径>" --count 1`。
     - 建槽成功后，**自动重新调用 `submit`** 完成派发，全程不额外打断用户；若建槽失败则如实汇报错误并停止，绝不循环重试。
   - **情况 B：目录未授权或账号不明（无 `slot_status`，返回 `code: 13` 或 `20`）**：
     - 绝不尝试自动操作 macOS 系统授权弹窗。停下来提示用户在 `Gemini.app` 中授权目标目录（推荐一次性授权公共项目父目录如 `~/dev/projects`，后续子项目均可免重复授权），授权完成后再继续。
   - **情况 C：槽位忙碌或隔离/退役（`slot_status: "all_busy"`，或 `code: 18`）**：
     - `all_busy` 时提示用户槽位正忙或处于追问保留期；涉及 `quarantined` 异常隔离态时绝不擅自解除隔离，须提示用户核查 `pool-status` 后处理。
2. **人工工具审批挂起（`state: "waiting_approval"`）**：
   - 读取 `waiting_tool_name` 并清晰告知用户前往 `Gemini.app` 确认或拒绝；严禁擅自放宽默认 `manual` 策略或把写/执行类危险工具加入自动批准白名单。
3. **环境异常**：
   - 先调用 `capabilities()` 做只读诊断，再向用户给出最小化排障建议（如确认处于 macOS、`Gemini.app` 已运行、侧边栏展开、辅助功能权限有效、已安装 Xcode Command Line Tools 的 `swiftc`）。
4. **合规与隐私红线**：
   - 严禁在 `brief_text` 中写入 API Key、密码、私钥等敏感凭证；严禁短时间高频并发刷量（尊重内置护栏限频）。
