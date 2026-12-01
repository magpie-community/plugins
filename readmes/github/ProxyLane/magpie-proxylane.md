<p align="center">
  <img src="docs/banner.svg" alt="ProxyLane for magpie: one static IP per AI account" width="100%" />
</p>

<p align="center">
  <a href="https://youtu.be/3dix9-KkTjs"><img src="https://img.shields.io/badge/demo-30--sec%20video-ff0000" alt="demo" /></a>
  <a href="https://proxylane.dev/go/magpie"><img src="https://img.shields.io/badge/website-proxylane.dev-111418" alt="website" /></a>
  <a href="https://www.npmjs.com/package/magpie-proxylane"><img src="https://img.shields.io/npm/v/magpie-proxylane?color=00b3a1" alt="npm" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8a94a3" alt="license" /></a>
</p>

---

# ProxyLane for magpie

**One static IP per AI account, without leaving [magpie](https://usemagpie.ai).**

Claude, Codex and ChatGPT accounts that leave from your own computer, or share one IP, are the ones that get flagged. This plugin shows where each account really leaves from, gives each its own clean static IP, and buys more when you run short.

<p align="center">
  <a href="https://youtu.be/3dix9-KkTjs"><img src="docs/demo.gif" alt="Check accounts, connect ProxyLane, give each account its own IP, buy more" width="100%" /></a>
</p>

<p align="center"><a href="https://youtu.be/3dix9-KkTjs">▶ Watch the 30-second demo on YouTube</a></p>

## Install

```sh
magpie plugin add magpie-proxylane
```

Then open **Plugins › ProxyLane** in magpie.

## What it does

| | |
|---|---|
| 🔍 **Check** | Every account's real exit IP and country, checked when you open the page. No proxy and shared IP are flagged. |
| 🔗 **Connect** | Sign in to ProxyLane once in your browser. No API keys. |
| 🎯 **Give** | One click picks a free static IP for every account that needs one. Copy it into the account's proxy in magpie. |
| 🏷️ **Labels** | Your static IPs with their labels and who uses each. An IP you give an account is named after it; your own labels stay. |
| 🛒 **Buy** | Short of IPs? Price, confirm and pay from your ProxyLane balance right on the page. |

Have proxies from somewhere else? Paste a list under **Have proxies from somewhere else?** and the plugin checks each one and matches them to accounts, one IP each.

## Privacy

- Account emails, keys and prompts never leave your computer.
- Exit IPs come from `proxylane.dev/tools/api/my-ip`, asked through each proxy.
- Signed in, the plugin uses ProxyLane's MCP tools for your static IPs, labels and orders. The sign-in token stays in magpie's config folder, readable by you only.
- The page is served on `127.0.0.1:3519` (option `port`) and answers this computer only.

## Clean static IPs

Home ISP IPs that stay the same for the whole term, one per account: [proxylane.dev/go/magpie](https://proxylane.dev/go/magpie).

## Develop

```sh
bun test
magpie plugin add ./
```

`PROXYLANE_ORIGIN=http://127.0.0.1:8096` points the plugin at a local ProxyLane.

MIT licence.
