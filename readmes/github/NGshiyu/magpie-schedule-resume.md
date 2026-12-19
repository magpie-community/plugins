<div align="center">

<img src="page/icon.svg" alt="Schedule Resume icon" width="112" height="112">

# magpie-schedule-resume

Resume an agent session later, or wait until quota is available.

Current version: **0.0.2**.

**[English](#installation)** · **[简体中文](#计划恢复)**

</div>

## Installation

Requires [Magpie](https://usemagpie.ai/) 0.1.1340 or later and the agent you want to use installed on your computer.

```sh
magpie plugin add github:NGshiyu/magpie-schedule-resume
magpie plugin on magpie-schedule-resume
```

Open **Schedule resume** in Magpie's plugins. You can also find it under **Discover → Unofficial plugins · GitHub**; new versions and icons may take time to appear in the discovery list.

To install a local checkout instead, run `magpie plugin add "$(pwd)"` from this repository's directory.

In Magpie Web, the page uses the host-provided service proxy. Styles, scripts, icons, and API requests retain its path prefix. Sessions come from the machine and account running Magpie, not the browser's computer.

Browse sessions by agent or search their titles, combine a countdown or a specific time with a quota wait, and resume the original session or hand it to another available agent. The plan list shows what is waiting, what started, and what needs attention.

## Schedule a session

1. Select a session on the left.
2. Choose a countdown, a specific time, or **Wait for quota**. If you enable both time and quota, the plan waits for the time first, then checks quota.
3. Keep the original agent or choose another available agent to take over. Optionally enter a question to send when it starts.
4. Review the plan and click **Schedule**. The saved plan appears on the right before live session/quota validation and dispatch. Wait for confirmation before closing the page.

Select a pending plan to edit or cancel it. Click a session or plan, then use ↑ / ↓ to select nearby items. Deleting a plan does not delete its source session or stop an agent that has already started.

**Extra arguments** are optional command-line options for the selected agent. For Codex, for example, `-c model_reasoning_effort=low` sets reasoning effort. Uppercase `-C` sets the working directory instead.

## Waiting for quota

Select the quota windows you want to check, then choose:

- **All (AND):** wait until every selected window has quota left.
- **Any (OR):** start as soon as one selected window has quota left.

For example, if the five-hour window is empty but the weekly window has quota left, AND keeps waiting; OR allows the plan to start. Checks run about every 20 seconds. Unreadable quota does not count as available, and the plugin does not reserve quota or switch the agent's account for you.

## Things to know

- Keep Magpie running and your computer awake. On macOS, the agent opens in Terminal. “Terminal opened” means it was launched, not that it finished the task.
- A Windows browser can access Magpie Web running on another machine; execution happens on that host. Native Windows execution is not currently supported: non-macOS hosts use `sh` without an interactive terminal, and extra arguments reject backslashes and quoted paths containing spaces. Installing Git Bash alone does not establish Windows compatibility.
- After restarting Magpie, plans waiting for a time or quota continue waiting. If a plan was already launching, it is marked failed to avoid launching it twice; check the terminal before scheduling it again.
- If saving fails, use **Retry save**. Saved plans are validated and dispatched automatically after appearing in the list; connection failures retry through polling. Previously saved plans awaiting activation also continue automatically when you reopen the page. A closed page cannot confirm that a new plan was displayed, so reopen it to finish dispatch. Validation failures appear on the plan. After a connection error, check the list before creating another plan.
- After Magpie restarts, an old page may reload automatically. Unsaved edits will be lost.

Plans are stored locally in `~/.config/magpie/schedule-resume/jobs.json`. Open **日志 (Log)** on a plan to inspect timestamped CLI calls, selected session and quota data, decisions, and terminal launch results. Logs update automatically. Authorization and cookie headers are masked in new log entries, including quoted JSON keys.

Logs for launched, failed, or cancelled plans are cleared 24 hours after the plan ends. Cleanup runs every minute and at service startup; it preserves plans and logs for active plans. For older records without an end time, the last dated log supplies that time. If no dated log exists, history stays for another 24 hours from its first cleanup check. “Ends” refers to the scheduler's result, not completion of the agent's work.

## Acknowledgments

- [Kubai087](https://x.com/Kubai087): interface icons.
- [yetone](https://x.com/yetone) and [Magpie](https://x.com/magpie_router): session management, quota queries, and agent handover.

## License

[MIT](LICENSE)

---

<div align="center">

# 计划恢复

让 Agent 会话到点继续，或等额度恢复后再运行。

当前版本：**0.0.2**。

**[English](#installation)** · **[简体中文](#计划恢复)**

</div>

## 安装

需要 [Magpie](https://usemagpie.ai/) 0.1.1340 或更新版本，并在电脑上装好要使用的 Agent。

```sh
magpie plugin add github:NGshiyu/magpie-schedule-resume
magpie plugin on magpie-schedule-resume
```

然后在 Magpie 的插件中打开 **「计划恢复」**。也可在 **「发现 → 非官方插件 · GitHub」** 中查找；新版与图标可能需要等待发现列表刷新。

如需安装本地副本，在本仓库目录运行 `magpie plugin add "$(pwd)"`。

在 Magpie Web 中，页面使用宿主提供的服务代理，样式、脚本、图标与 API 请求均保留代理路径前缀。会话来自运行 Magpie 的机器与账户，而不是浏览器所在电脑。

按 Agent 浏览会话或搜索标题，把倒计时、指定时刻与额度等待组合使用，再恢复原会话或交给其他可用 Agent。计划列表会显示哪些仍在等待、哪些已经启动、哪些需要处理。

## 排一个计划

1. 在左侧选择要继续的会话。
2. 设置倒计时、指定时刻，或勾选 **「等待额度」**。两者同时启用时，先等到指定时间，再检查额度。
3. 继续使用原 Agent，或选择其他可用 Agent 接管。需要它开始后做什么，就填在「本次问题」里；留空则只恢复会话。
4. 核对计划，点击 **「排入计划」**。已保存的计划先显示于右侧列表，再自动读取会话与额度、校验并调度；等确认成功后再关闭页面。

点击待执行计划可以修改或取消。点击任一列表中的条目后，可用 ↑ / ↓ 切换选择。删除计划不会删除原会话，也不会停止已经启动的 Agent。

**「Agent 附加参数」可以留空。** 它用于填写所选 Agent 的命令行选项。例如 Codex 的 `-c model_reasoning_effort=low` 用来设置推理强度。

## 等待额度怎么选

勾选要检查的额度窗口，再选一种方式：

- **全部恢复（AND）**：所选窗口都有剩余额度，才开始。
- **任一恢复（OR）**：只要一个所选窗口有剩余额度，就开始。

例如，五小时额度用完了，但周额度还有剩余：选 AND 会继续等，选 OR 就允许启动。插件约每 20 秒检查一次；读取失败不算恢复，也不会替你预留额度或切换 Agent 的登录账户。

## 使用时留意

- 保持 Magpie 运行，电脑不要休眠。macOS 会在 Terminal 中打开 Agent。「已打开终端」只表示启动了，不代表任务已经做完。
- Windows 浏览器可以访问其他机器上的 Magpie Web，计划在宿主机器执行。目前不支持原生 Windows 执行：非 macOS 宿主依赖 `sh` 且没有交互终端，附加参数也拒绝反斜杠和带引号的含空格路径。仅安装 Git Bash 不能视为完成 Windows 适配。
- 重启 Magpie 后，等待时间或额度的计划会继续等待。如果重启时正在启动 Agent，计划会标为失败，避免重复打开；重新排入前，先检查终端是否已启动。
- 保存失败可点「重试保存」。保存后，列表显示计划，再自动校验与调度；连接失败会随轮询自动重试，旧版遗留的待启用计划也会自动继续。若提前关闭页面，重新打开即可补完显示确认；校验失败会显示在计划上。连接出错后，先查看列表，避免另建重复计划。
- Magpie 重启后，旧页面可能自动刷新，未保存的修改会丢失。

计划保存在本机的 `~/.config/magpie/schedule-resume/jobs.json`。展开计划卡片的「日志」，可按时间查看 CLI 调用、所选会话与额度数据、判断及终端启动结果；日志自动更新。新增日志会隐藏 Authorization 与 Cookie 请求头，包括 JSON 中带引号的键名。

已打开终端、失败或取消的计划，结束满 24 小时后自动清空日志。服务每分钟检查一次，启动时补清；计划本身与活跃计划日志保留。旧记录缺少结束时间时，采用最后一条带时间的日志；没有可用时间时，从首次清理检查起再保留 24 小时。「结束」指调度结束，不代表 Agent 已完成工作。

## 致谢

- [Kubai087](https://x.com/Kubai087)：提供界面图标。
- [yetone](https://x.com/yetone) 与 [Magpie](https://x.com/magpie_router)：提供会话管理、额度查询与 Agent 接管能力。

## 许可

[MIT](LICENSE)
