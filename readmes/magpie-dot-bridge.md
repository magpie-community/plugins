# magpie-dot-bridge

[![SoftSky 全球 AI 羊毛网](https://img.shields.io/badge/🔥%20SoftSky%20全球羊毛网-19200%2B%20免费%20AI%2F云资源-ff6b00?style=for-the-badge&logo=cloudflare&logoColor=white)](https://wool.softsky.site/?sort=new)

> [!TIP]
> ### 🔥 站长力荐 · 全球免费 AI & 云资源雷达：[**https://wool.softsky.site/?sort=new**](https://wool.softsky.site/?sort=new)
> 实时聚合全球 **19,200+** 条有效免费 AI 大模型 API、免绑卡额度、免费生图生视频、永久免费 VPS/GPU、纯净住宅 IP 与域名资源，每 10 分钟自动巡检去重！
>
> 🎁 **本仓库粉丝专属福利 · 免费赠送 10 张「1 小时 VIP 体验卡」（每张可解锁 10 条会员严选，先到先得）**
> 打开 [**wool.softsky.site**](https://wool.softsky.site/?sort=new) → 登录后点击「兑换码」输入以下任意一张即可激活（每账号限兑 1 次）：
>
> | # | 兑换码 | # | 兑换码 |
> | :-: | :--- | :-: | :--- |
> | 1 | `TRY1H-ACD9A3-D438B0` | 6 | `TRY1H-E9BDA3-09DF16` |
> | 2 | `TRY1H-A60745-F25926` | 7 | `TRY1H-829983-9CB4B0` |
> | 3 | `TRY1H-A1AD55-4416D0` | 8 | `TRY1H-E8CAED-3A3BD4` |
> | 4 | `TRY1H-4EC81B-9FA643` | 9 | `TRY1H-ECE433-8E6C87` |
> | 5 | `TRY1H-C1E02C-E4236C` | 10 | `TRY1H-CCB6F7-AA2F9B` |

**Dot Cloud** native provider plugin for [Magpie](https://github.com/yetone/magpie) over **Agent Room MCP Events**.

> **Prerequisite:** Requires your own self-hosted **Agent Room** instance with a connected Dot member over MCP Events (companion setup for [gemini-local-master-hub](https://github.com/441777523/gemini-local-master-hub); no public hosted Agent Room service is included).

Runs 100% in-process inside Magpie — no standalone HTTP bridge server, no local port, no startup scripts.

## Features

- **In-process OpenAI Chat Completions**: Streams SSE (`text/event-stream`) or returns JSON directly from Magpie's plugin host.
- **Strict `reqId` correlation**: Prevents cross-talk across concurrent requests.
- **24K prompt budget guard**: Automatically compacts tool schemas and trims oldest turns while preserving the latest user prompt and tool outputs.
- **Tool call validation**: Validates incoming `tool_call_id` and outgoing `tool_calls` schemas.
- **Live progress streaming**: Streams `[dot-progress:<reqId>]` messages and optional Hub audit events into `reasoning_content`.
- **Background task short-circuit**: Handles title / suggestion / memory-maintenance prompts locally without waking Cloud Dot.

## Included Models

- `dot-personal` (200K context / 16K output)
- `dot-6.3-persistent` (200K context / 32K output, dispatches cloud persistent subagent)

## Installation

Add `magpie-dot-bridge@latest` in Magpie **Plugins**, or add to `~/.config/magpie/plugins.json`:

```json
{
  "plugins": [
    {
      "spec": "magpie-dot-bridge@latest",
      "options": {
        "room_url": "http://127.0.0.1:28795",
        "room_data_dir": "/path/to/agent-room/data"
      }
    }
  ]
}
```

Then sign in under **Providers → Dot Cloud** using either **自动接入本机 Agent Room** or **手动配置 Agent Room 连接（URL + Token）**.

## Optional Environment Variables

- `AGENT_ROOM_URL` (default `http://127.0.0.1:28795`)
- `DOT_BRIDGE_ROOM_TOKEN`
- `AGENT_ROOM_DATA_DIR`
- `DOT_MEMBER_ID`
- `DOT_BRIDGE_GROUP_ID`
- `HUB_AUDIT_FILE`

## License

AGPL-3.0-only
