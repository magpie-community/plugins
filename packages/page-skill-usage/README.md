# Skill Usage for Magpie

Shows observed skill activity as a Top 3 summary, a daily chart, an agent breakdown and a skill ranking. Filter by date, agent, source or skill name. The page uses Magpie's light and dark themes and follows the host's language.

## Install

From the Magpie community checkout:

```sh
magpie plugin add ./packages/page-skill-usage
```

Open **Skill Usage** in the Plugins sidebar. Magpie 0.1.6462 or newer is required. The service uses loopback port 3473. Change the plugin's `port` option if that port is in use.

## Data and counting

- Reads the local logs for Codex, Claude Code, Pi, OpenCode and Antigravity when the corresponding agent has session-reading permission in Magpie.
- Includes native subagent transcripts under supported session directories and child sessions in the supported native stores. Their usage follows the parent agent's permission and appears under the corresponding Agent and source filters.
- Includes the OpenResearch data directory automatically, using `ORX_DATA_DIR`, OpenResearch's Storage setting or its default data directory. Its isolated `agents/` stores and recognizable native session IDs are assigned to the OpenResearch source.
- Reads Pi's sessions from its agent folder (`PI_CODING_AGENT_DIR` or `~/.pi/agent`) and from the folder that `PI_CODING_AGENT_SESSION_DIR` or `sessionDir` in Pi's settings names.
- Includes Cindy automatically, and its global build: the Codex, Pi and Antigravity homes it keeps in its own data folder, for every account signed in there. They are read when **Cindy** has session-reading permission in Magpie. Its Claude Code sessions are in `~/.claude` and count under the default directories. Conversations in Pi's `imported` folder are left out, since the agent they came from may count them already.
- Add other directories in **Sources**. Paths are on the machine running Magpie. The plugin recognizes supported client directories under a supplied root or its `agents/` child. Removing a source removes the registration from the plugin's local settings.
- Explicit events include recognized native skill-tool calls, injections and manual commands. Inferred reads come from structured `SKILL.md` accesses, including successful Codex command completions. Repeated reads count once per skill and native turn when a turn is identifiable, or once per skill, session and day otherwise. An explicit event takes precedence within the same turn or fallback day.
- For file-based signals, the plugin uses the name of the directory containing `SKILL.md`. These reads also work for bundled skills and skills installed in custom locations.
- The Top 3 uses the sum of explicit calls and inferred reads. Each percentage is the skill's share of that total across all skills matching the active filters.
- Overlapping local and OpenResearch copies of the same native session are deduplicated. Historical counts depend on retained logs and observable event formats. Dates use the host's time zone.

There is no network telemetry or upstream model call. The local service reads permitted session data and sends the dashboard aggregate counts, source settings and coverage totals. It never adds data to agent session files.

The counting approach is informed by [skillusage](https://github.com/lovstudio/skillusage), and the cross-agent view by [Skill Tracker](https://github.com/CcZzJiooo/skill-tracker).

## 中文使用说明

在 Magpie 的插件侧栏打开「技能用量」。页面可按时间、Agent、来源和技能名筛选。OpenResearch 和 Cindy 是内置来源，Cindy 要在 Magpie 里允许读取它的会话。其他本机 `agents/` 目录可从右上角「数据来源」添加，插件会沿用 Magpie Sessions 的读取权限。显式调用与读取推断分开展示。

## Tests

Run `node --test` inside the package. Tests use synthetic sessions and require the SQLite CLI when running on Node. Magpie's Bun host uses its bundled SQLite runtime.
