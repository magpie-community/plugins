# magpie-joywork-auth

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
> | 1 | `TRY1H-483532-058623` | 6 | `TRY1H-4C39A2-906064` |
> | 2 | `TRY1H-122324-94CB70` | 7 | `TRY1H-025795-541D05` |
> | 3 | `TRY1H-DA2130-8CD690` | 8 | `TRY1H-1BFD3B-9FC458` |
> | 4 | `TRY1H-43DCF0-06AB2B` | 9 | `TRY1H-FB0F07-CB3306` |
> | 5 | `TRY1H-0DA3A2-F354CE` | 10 | `TRY1H-18C9D9-9C73C2` |

**JoyAgent Work** (京东 JoyAgent 工作台) native provider plugin for [Magpie](https://github.com/yetone/magpie).

No external bridge process, no local port, no startup scripts — Magpie loads this plugin directly and reads the latest `agentrs_pt_key` from your local JoyAgentWork SQLite database (with zero third-party dependencies via built-in `node:sqlite` / `bun:sqlite`).

## Features

- **Zero-config local import**: Automatically locates `%APPDATA%\JoyAgentWork\app_db` (Windows), `~/Library/Application Support/JoyAgentWork/app_db` (macOS), or `~/.config/JoyAgentWork/app_db` (Linux).
- **Live token sync**: Reads the freshest token from local SQLite on each request, falling back to stored credentials if unavailable.
- **Manual Token sign-in**: Also supports pasting a `jca_...` token directly without installing the desktop client.

## Included Models

- `MiniMax-M3` (200K context)
- `jd/deepseek-v4-pro-0813` (200K context)
- `GLM-5.3` (1M context)
- `kimi-k3` (2M context)

## Installation

Add `magpie-joywork-auth@latest` in Magpie **Plugins**, or add to `~/.config/magpie/plugins.json`:

```json
{
  "plugins": [
    { "spec": "magpie-joywork-auth@latest" }
  ]
}
```

Then sign in under **Providers → JoyAgent Work** using **自动导入本机 JoyAgentWork 登录态**.

## Optional Environment Variables

- `JOYWORK_DB_DIR`: Custom path to JoyAgentWork `app_db` directory.
- `JOYWORK_UPSTREAM`: Custom upstream OpenAI-compatible base URL.

## License

AGPL-3.0-only
