# <img src="page/icon.svg" width="36" height="36" alt=""> Smart Title · 智能标题

想找之前修登录问题的会话？在「智能标题」里搜「登录」，就能看到相关标题、使用的 Agent 和估计进度。带独立标识的 Codex 子任务也会单独列出。

Find a task across local coding agents without opening each conversation. The sidebar lists up to 200 recent sessions and identifiable subtasks. Filter by agent, task type or progress, or search titles and short session hashes. The UI and status labels are in Chinese. The topic keeps the language of the request.

The gateway hook uses local rules on user text and replies. It makes no additional model requests and leaves the request, reply and native session titles untouched. [Session Title](https://github.com/magpie-community/plugins/tree/main/packages/session-title) formats a client's native title requests. The two plugins can run together.

![Smart Title with three sample sessions and two subtasks](preview.png)

## Install and try

After listing, install **Smart Title** from the plugin catalog or run `magpie plugin add @magpie-community/page-smart-title`. To try the source from this repository, run the following in a sandbox profile from the repository root.

```sh
magpie plugin add ./packages/page-smart-title
magpie plugin list
```

Send a request from a local agent through Magpie and open **Smart Title** in the sidebar. The page refreshes while visible and has a manual refresh button. It needs a Magpie version with async gateway hooks and plugin pages. Tested on Windows with Magpie 0.1.6177 and a local mock model. For development, run `bun test ./packages/page-smart-title` from the repository root.

## Scope and privacy

- Supports Chat Completions, Responses, Anthropic Messages and Gemini replies, including streams aggregated by Magpie. Tool calls and failed checks indicate work in progress. Completion and verification labels are estimates.
- Requires a recognized agent and a stable session ID. **Codex subtasks** appear separately when the request supplies `client_metadata.thread_id` and `client_metadata.parent_thread_id`. Magpie reports `kind: "subagent"` without a subagent ID. Claude Code subtasks carrying only that flag are skipped to protect the parent title. If a client omits all subtask metadata, shared IDs cannot be distinguished.
- Only local and built-in Magpie key traffic is eligible. Remote forwarding and custom gateway keys are excluded. The page uses no `magpie.read` permissions and makes no network requests.
- The hook needs a writable plugin directory. It stores a short title, topic, category, progress, agent, task kind, hashed identifier and timestamps in `page/sessions.generated.js`. Titles and topics can contain user text, including sensitive project names. Anyone with access to the page, including signed-in Magpie Web users, may see them. Disable the plugin and delete that file to clear saved history. Changing the filters does not erase previous entries.

## 中文说明

在 Magpie 侧栏打开「智能标题」，按 Agent、主任务、子任务和进度筛选最近 200 个会话。标题来自用户文字，进度由本地规则估计，无需额外模型调用。插件保留客户端原生标题，可与「会话命名」一起使用。截图展示的是模拟会话。

插件需要经过 Magpie 的本机请求和稳定会话标识。支持本机直连及内置 Magpie 密钥流量，跳过远程转发和自定义网关密钥。仅在页面可见时自动刷新，也可以点「刷新」。

**Codex 子任务**可通过请求中的 `client_metadata.thread_id` 和 `client_metadata.parent_thread_id` 单独显示。Magpie 只标记 `kind: "subagent"`，不提供子任务 ID。Claude Code 子任务若只有这个标记，插件会跳过该请求，避免覆盖主任务标题。

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 控制是否记录后续请求 |
| `agents` | `[]` | 只记录指定的 Agent，空数组允许所有可识别的 Agent |
| `includeSubagents` | `true` | 单独记录有独立标识的子任务 |
| `maxTitleChars` | `40` | 标题和主题长度上限，允许 12–100 |

在插件设置中编辑 JSON 选项。例如，只记录以下三个客户端的主任务。

```json
{"agents":["codex","claude","opencode"],"includeSubagents":false,"maxTitleChars":36}
```

插件目录必须可写。`page/sessions.generated.js` 保存短标题、截断的主题、分类、进度、Agent、任务类型、会话哈希及时间。标题和主题可能包含敏感文字，登录 Magpie Web 的用户也可能看到。修改选项不会清除历史记录。要清空历史，请先停用插件，再删除该文件。

[Magpie plugin reference](https://usemagpie.ai/docs/plugins) · [MIT license](LICENSE) · Inspired by [codex-smart-title](https://github.com/chongchong59699/codex-smart-title).
