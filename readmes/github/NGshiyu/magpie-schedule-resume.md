<div align="center">

<img src="page/icon.svg" alt="Schedule Resume icon" width="112" height="112">

# @magpie-schedule-resume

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

“Executed” means the launch command was issued, not that the task finished. Keep Magpie running until launch. On macOS, the agent runs interactively in Terminal; permission prompts, exhausted quota, sleep, or closing the terminal can interrupt work.

## Design

- `magpie sessions --json --limit 1000` supplies session titles, working directories, resume commands, and handover targets.
- `magpie quota --json` supplies quota windows. Selected windows must have remaining quota; conditions support all or any windows recovering.
- The plugin combines those commands and conditions, saves plans to `~/.config/magpie/schedule-resume/jobs.json`, and launches the original or converted session when ready.

After a host restart, scheduled plans resume waiting; plans that were waiting for quota or launching are marked failed to prevent duplicate launches.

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

「已执行」仅表示启动命令已发出，不代表任务完成。启动前须保持 Magpie 运行。macOS 在 Terminal 中交互执行；权限确认、额度耗尽、休眠或关闭终端可能中断任务。

## 设计思路

- `magpie sessions --json --limit 1000` 提供会话标题、工作目录、恢复命令及接管目标。
- `magpie quota --json` 提供额度窗口。所选窗口须有剩余额度，可要求全部恢复或任一恢复。
- 插件组合命令与条件，将计划保存至 `~/.config/magpie/schedule-resume/jobs.json`，条件满足后启动原会话或转换后的会话。

宿主重启后，定时计划恢复等待；重启时正在等待额度或启动的计划标为失败，以免重复启动。

## 致谢

- [Kubai087](https://x.com/Kubai087)：提供界面所用的 Kubai Icons。
- [yetone](https://x.com/yetone) 与 [Magpie](https://x.com/magpie_router)：提供插件运行载体、会话管理、额度查询与 Agent 接管能力。

## 许可

[MIT](LICENSE)
