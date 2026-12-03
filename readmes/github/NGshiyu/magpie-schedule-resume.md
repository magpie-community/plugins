<div align="center">

<img src="page/icon.svg" alt="Schedule Resume icon" width="112" height="112">

# magpie-schedule-resume

A Magpie utility plugin with a scheduling page and local service. Resume an agent session at a chosen time or when quota recovers; the plugin does not register a model provider.

**[English](#magpie-schedule-resume)** · **[简体中文](#计划恢复)**

</div>

## Installation

Requires Magpie 0.1.1340 or later and the target agent installed locally. From this repository's directory:

```sh
magpie plugin add "$(pwd)"
magpie plugin on magpie-schedule-resume
```

Open “Schedule resume” in Magpie. Default port: `3488`, configurable with the plugin's `port` option.

## Usage

1. Select a session, then choose a countdown, a specific time, or quota conditions. Select at least one condition; with both time and quota enabled, quota is checked after the scheduled time.
2. Resume with the original agent or choose another agent to take over. Optionally add arguments and a question, review the command, and schedule it.
3. Filter and page through plans on the right. Pending plans can be edited or cancelled; any plan can be deleted. Deletion stops pending scheduling, but does not stop a launched agent or delete its source session.

“Executed” means the launch command was issued, not that the task finished. Time and quota conditions use 18px headings, share equal columns, and stack on narrow screens. Agent choices show official icons and names; a green dot marks the original. Colored status icons also appear in plan details and follow status changes. Command preview stays visible, showing `-` while loading or unavailable; completed plans show their saved command. Exit plan details uses the primary button style. Compact Cancel and Delete buttons stay left and right. Delete sends the request immediately without confirmation; the plan remains until deletion is persisted. Failures are shown and can be retried.

The “Plan” preview lists local date and time, quota checks, session conversion when needed, then the launch command. AND/OR conditions poll `magpie quota --json` every 20 seconds until selected windows have remaining quota > 0; legacy conditions show the actual shell-quoted `magpie quota wait` command. Finished plans show saved details without converting or launching again. The conversion note reserves its wrapped height even when empty. Save and Exit buttons have a 10px gap and wrap on narrow screens. Cancel and Delete have 32px visual outlines inside separate 44px touch targets.

Clicking Save immediately shows a local “Saving (not yet confirmed queued)” row before fresh session/quota validation starts. Its filter and page reset to reveal it; polling cannot remove it. This row is not durable. A failed or unconfirmed save keeps a visible error and “Retry save”; retries use the same request ID to recover a retained saved record without creating or launching another plan. Reloading the page discards local placeholders, so check the persisted list after a connection failure. New and edited plans are then saved as “Waiting for activation”, inserted at the top of the list, and revealed by resetting its filter and page. Saved order persists across polling. If an activation retry returns a completed plan, its details show the actual saved command. The browser acknowledges activation after a paint opportunity; only then can time/quota dispatch begin, including zero-second countdowns. Activation requests identify the saved version and are safe to retry. If activation cannot be confirmed, the page shows an error; refresh to check the status, then use “Activate plan” if it is still pending. Closing the page before acknowledgement or restarting the host leaves the plan visibly pending, never silently launching it. Pending plans remain editable, cancellable and deletable. API clients must POST the returned `activation` value to `/api/jobs/:id/activate` after displaying each saved version.

Keep Magpie running until launch. On macOS, the agent runs interactively in Terminal; permission prompts, exhausted quota, sleep, or closing the terminal can interrupt work.

Countdown hours, minutes and seconds start at 0; empty or negative entries return to 0. Use Up/Down while focused in a session or plan list to select adjacent items. Quota waiting requires at least one available window before saving, even when a time condition is also enabled. Editing a legacy account-only wait requires choosing windows again.

AND/OR applies to the selected windows, not to whole accounts. For example, with a five-hour window at 0% and a weekly window at 50%, AND keeps waiting while OR allows launch. Only finite numeric remaining quota above zero satisfies a condition. Unknown text cards, account errors and missing windows never count as recovered; a reset timestamp alone does not count either. Quota is not reserved for the scheduled agent. Account read errors appear in the quota list instead of being hidden behind “no windows”.

## Design

- Official agent icons come from the running Magpie host (SVG, PNG, and custom `file:` icons), proxied locally without exposing its web key. No other plugin's install cache is required. The host page service must be reachable; `MAGPIE_PAGE_PORT` selects its port (default `3430`).
- `magpie sessions --json --limit 1000` supplies session titles, working directories, resume commands, and handover targets.
- `magpie quota --json` supplies accounts and quota windows. Account IDs are matched exactly against this list, including spaces and plan labels such as `· Team`. New conditions match each account and window, then recheck every 20 seconds; `remaining > 0` counts as recovered. AND requires all windows; OR requires any. Legacy conditions still run `magpie quota wait <target> --quiet`.
- The plugin saves plans to `~/.config/magpie/schedule-resume/jobs.json`. When time and quota are both set, it waits for the scheduled time, then polls quota before resuming or converting the session.
- New quota waits last at most 366 days. After a host restart, quota-waiting or launching plans fail to prevent duplicate launches.

Only one process may serve or restore a data directory, regardless of its UI port. A separate loopback TCP guard, derived from the data directory in ports 40000–59999, stays owned even while synchronous CLI validation blocks JavaScript. The OS releases it when the owner exits. Other CLI/plugin hosts wait for ownership before listening or restoring; a replacement host can take over after the owner exits. A port collision fails closed and waits. Plugin-owned session/quota CLI calls carry `MAGPIE_SCHEDULE_RESUME_CLIENT=1`, so their nested hosts skip scheduler startup instead of delaying the query. After an actual owner restart, scheduled plans resume waiting; plans that were waiting for quota or launching are marked failed to prevent duplicate launches. A successful launch clears any previous error. Fresh session and quota CLI calls still run serially before durable save; the early local row removes that latency from initial feedback, not from validation itself.

## Acknowledgments

- [Kubai087](https://x.com/Kubai087): Kubai Icons for interface icons.
- [yetone](https://x.com/yetone) and [Magpie](https://x.com/magpie_router): the plugin host, session management, quota queries, and agent handover.

## License

[MIT](LICENSE)

---

<div align="center">

# 计划恢复

Magpie 工具插件，提供计划页面与本地服务，按指定时间或额度恢复条件自动恢复 Agent 会话；不注册模型供应商。

**[English](#magpie-schedule-resume)** · **[简体中文](#计划恢复)**

</div>

## 安装

需要 Magpie 0.1.1340 或更高版本，并在本机安装目标 Agent。在仓库目录执行：

```sh
magpie plugin add "$(pwd)"
magpie plugin on magpie-schedule-resume
```

在 Magpie 中打开「计划恢复」。默认端口为 `3488`，可通过插件选项 `port` 修改。

## 使用

1. 选择会话，设置倒计时、指定时刻或额度条件，至少选择一项。定时与额度同时启用时，到时后再检查额度。
2. 使用原 Agent 恢复，或选择其他 Agent 接管。可填写附加参数与本次问题，核对命令后排入计划。
3. 在右侧筛选、翻页查看计划。待执行计划可编辑或取消，所有计划均可删除。删除会停止待执行调度，不会终止已启动的 Agent，也不会删除源会话。

「已执行」仅表示启动命令已发出，不代表任务完成。等待额度与定时执行使用 18px 标题，等宽并排，窄屏堆叠。Agent 选项显示官方图标与名称，绿点标记原 Agent。彩色状态图标同步显示于计划详情，并随状态变化更新。命令预览始终保留，读取中显示生成中提示，不可用时显示 `-`；已结束计划显示保存的命令。退出计划详情使用主按钮样式。取消与删除按钮保持紧凑，分别居左、居右。点击删除立即发出请求，无确认框；持久化成功后才移除计划。失败显示原因，可重试。

「计划」预览依次列出本地年月日时间、额度检查（旧版条件显示经 shell 安全引用的真实 `magpie quota wait` 命令，AND/OR 条件每 20 秒轮询 `magpie quota --json`）、原会话（含 agent 与会话 id）由 magpie 转换为接管会话，以及实际启动命令；预览读取期间显示「正在读取 magpie 会话与额度，生成计划…」。已结束计划只展示保存的详情，不再转换或启动会话。交接提示即使为空也预留完整换行高度。保存与退出按钮间距 10px，窄屏可换行。取消与删除视觉边框高 32px，独立点击区高 44px。

点击保存即显示本地「正在保存（尚未确认入队）」行，再开始实时会话与额度校验；自动重置筛选与页码，轮询不会移除此行。此时尚未确认持久化。保存失败或响应未确认时保留错误与「重试保存」按钮；重试复用请求标识，找回仍保留的已保存记录，不再新建或重复启动。刷新页面会丢弃本地占位，连接失败后应核对持久化列表。新增或覆盖计划随后保存为「等待启用」，立即插入列表首项，并重置筛选与页码以显示该计划；轮询后仍保留保存顺序。启用重试若返回已完成计划，详情显示实际保存的命令。浏览器获得绘制机会后才确认启用；服务端收到确认后才开始定时或额度调度，零秒倒计时亦如此。启用请求绑定保存版本，可安全重试。启用未确认时显示错误；刷新查看状态，若仍等待启用，可点击「启用计划」。确认前关闭页面或宿主重启，计划仍显示等待启用，不会自行启动；仍可编辑、取消或删除。API 客户端须在展示每次保存的版本后，将返回的 `activation` 值 POST 至 `/api/jobs/:id/activate`。

启动前须保持 Magpie 运行。macOS 在 Terminal 中交互执行；权限确认、额度耗尽、休眠或关闭终端可能中断任务。

倒计时时、分、秒均默认 0；清空或输入负数后恢复为 0。焦点位于会话或计划列表时，可用上下方向键选择相邻项。启用等待额度后，须选择至少一个可用窗口才能保存，同时启用定时也不例外。编辑旧版仅指定账户的额度计划时，须重新选择窗口。

AND/OR 判断所选窗口，不判断整个账户。例如五小时窗口剩余 0%、周窗口剩余 50%：AND 继续等待，OR 允许启动。只有有限数字且大于 0 的剩余额度才满足条件；未知文本卡片、账户错误或缺失窗口均不算恢复，重置时间已过也不算。插件不为目标 Agent 预留额度。额度列表显示账户读取失败的原因，不再仅显示「没有窗口」。

## 设计思路

- 官方 Agent 图标取自运行中的 Magpie 宿主，支持 SVG、PNG 及自定义 `file:` 图标；由本地服务转送，不向页面暴露宿主密钥，不依赖其他插件的安装缓存。宿主页面服务须可访问，端口由 `MAGPIE_PAGE_PORT` 指定，默认 `3430`。
- `magpie sessions --json --limit 1000` 提供会话标题、工作目录、恢复命令及接管目标。
- `magpie quota --json` 提供账户和额度窗口。账户标识按此列表精确匹配，支持空格与 `· Team` 等套餐标签。新版等待条件逐项匹配账户与窗口，每 20 秒重查，`remaining > 0` 算恢复；AND 要全部恢复，OR 任一恢复。旧版条件仍运行 `magpie quota wait <target> --quiet`。
- 插件将计划保存至 `~/.config/magpie/schedule-resume/jobs.json`。定时与额度同时设置时，先等指定时刻，再轮询额度；满足后恢复原会话或转换至其他 Agent。
- 新版额度等待最长 366 天；宿主重启后，等待额度或启动中的计划标为失败，以免重复启动。

同一数据目录只允许一个进程提供服务或恢复计划，不受 UI 端口变化影响。额外的回环 TCP 独占端口由数据目录映射至 40000–59999；即使同步 CLI 阻塞 JavaScript，独占权仍由系统持有，进程退出后自动释放。其他 CLI 或插件宿主先等待独占权，再监听或恢复；替代宿主可在原执行者退出后接续。端口冲突时拒绝取得执行权并等待。插件自身的会话与额度 CLI 携带 `MAGPIE_SCHEDULE_RESUME_CLIENT=1`，其嵌套宿主直接跳过调度服务启动，避免拖慢查询。真正的执行宿主重启后，定时计划恢复等待；重启时正在等待额度或启动的计划标为失败，以免重复启动。真实启动成功会清除旧错误。持久化前仍串行执行实时会话与额度 CLI 校验；本地占位消除的是首次反馈等待，并未省略或缓存校验。

## 致谢

- [Kubai087](https://x.com/Kubai087)：提供界面所用的 Kubai Icons。
- [yetone](https://x.com/yetone) 与 [Magpie](https://x.com/magpie_router)：提供插件运行载体、会话管理、额度查询与 Agent 接管能力。

## 许可

[MIT](LICENSE)
