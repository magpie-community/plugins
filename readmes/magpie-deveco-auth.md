# magpie-deveco-auth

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
> | 1 | `TRY1H-E15D6D-6B4CB9` | 6 | `TRY1H-ED3962-6B80BE` |
> | 2 | `TRY1H-CA6722-BAB162` | 7 | `TRY1H-524A8D-B9D9DB` |
> | 3 | `TRY1H-FA9123-4293F2` | 8 | `TRY1H-ACF2D9-685195` |
> | 4 | `TRY1H-CFFDA7-5B7C70` | 9 | `TRY1H-15750A-5A55E6` |
> | 5 | `TRY1H-4A1098-221875` | 10 | `TRY1H-E8F11F-DC9567` |

Huawei **DevEco Code** (CodeGenie) native provider plugin for [Magpie](https://github.com/yetone/magpie).

No external bridge server, no local port, no startup scripts — Magpie loads this plugin directly and decrypts your local DevEco Code OAuth session on demand.

## Features

- **Zero-config local OAuth import**: Automatically locates `~/.local/share/deveco/auth.json` + `~/.config/deveco/token.dek` (or `$DEVECO_HOME`) and decrypts the AES-256-GCM token.
- **Automatic token refresh**: When the token is near expiry or returns `401`, invokes local `deveco models deveco` to refresh and retries once.
- **Stream & non-stream routing**: Automatically routes `stream: true` to `/chat/completions` and `stream: false` to `/no-stream/chat/completions`.
- **Manual Bearer Token sign-in**: Also supports pasting a Bearer token directly without installing the CLI.

## Included Models

- `DeepSeek-V4.1-Flash-1017` (1M context / 128K output)
- `GLM-5.3` (170K context / 32K output)
- `Qwen3_5_397B_A17B_w8a8_single` (32K context / 8K output)

## Installation

Add `magpie-deveco-auth@latest` in Magpie **Plugins**, or add to `~/.config/magpie/plugins.json`:

```json
{
  "plugins": [
    { "spec": "magpie-deveco-auth@latest" }
  ]
}
```

Then sign in under **Providers → DevEco Code** using **自动导入本机 DevEco Code 登录态**.

## Optional Environment Variables

- `DEVECO_HOME`: Custom DevEco data/config root (expects `<DEVECO_HOME>/data/auth.json` and `<DEVECO_HOME>/config/token.dek`).
- `DEVECO_EXE`: Explicit path to `deveco.exe` / `deveco` binary for automatic refresh.
- `DEVECO_UPSTREAM`: Custom upstream base URL.

## License

AGPL-3.0-only
