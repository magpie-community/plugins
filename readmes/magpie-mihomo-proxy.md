<div align="center">

<img src="icon.svg" alt="magpie-mihomo-proxy" width="56" height="56" />

# magpie-mihomo-proxy

Standalone **mihomo** core manager, verified exit-IP node deduplication, per-account proxy assignment, and real-time traffic monitoring plugin for **[Magpie](https://github.com/magpie-community)**.

**English** · [简体中文](README.zh-CN.md)

</div>

---

## Features

- **Managed Private Mihomo Core (Windows)**
  - Auto-discovers kernels in order: `Custom path` → `MIHOMO_EXE` env → plugin `bin/` → common Clash Verge / Clash Party install locations.
  - Supports manual path configuration, one-click download from `MetaCubeX/mihomo` GitHub Releases, or manual placement.
  - Launches mihomo as a detached Windows background process via PowerShell (`Start-Process`), kept alive by a 15-second watchdog, and validates PIDs against executable/config paths before signaling.
- **Subscription & Link Importer**
  - Imports Clash YAML and Base64 subscription URLs or pasted Clash YAML / `ss://`, `vmess://`, `vless://`, `trojan://`, `hysteria2://` / `hy2://`, `socks5://`, and `http(s)://` share links.
  - Automatically filters promotional/info nodes and preserves currently bound nodes (`retired` protection) on subscription refresh.
- **Verified Real Exit-IP Deduplication & Service Probes**
  - Probes each node's real public exit IP across multiple HTTPS endpoints (never relying on local DNS / TUN Fake-IPs) and merges multi-protocol duplicates sharing the same verified exit IP into `url-test` groups.
  - Built-in reachability checks (`ChatGPT / Codex`, `Claude`, `Antigravity / Gemini`) plus customizable HTTP(S) probe targets to filter out false-positive nodes.
- **Per-Account Assignment, Diagnostics & Auto-Failover**
  - Assigns distinct exit IPs per provider account (`providers.json`) with duplicate-IP warnings, one-click diagnostics/replacement, and optional background auto-failover when Magpie quota updates stall and probes fail.
  - Supports physical outbound NIC binding (`interface-name`) and isolated public DNS to prevent local TUN loopback leaks.
- **Event-Driven Traffic Monitoring & Opt-In Global Proxy Sync**
  - Streams `/connections` over WebSocket with adaptive 0.8s–5s UI polling backoff, collapsible 5-row top lists, and a searchable full connection history subpage.
  - Optional Magpie global proxy sync (`proxy` / `pluginProxy` / `updateProxy`), **disabled by default**.

---

## Production Benchmark & Audit Summary

Measured on real Magpie gateway logs (`10,459` non-probe Codex attempts across a 20-account pool; `47.5h` shared TUN baseline vs `12.1h` on `magpie-mihomo-proxy` with `1` verified exit IP per account):

| Metric | Before | After | Delta |
| --- | ---: | ---: | --- |
| Single-attempt `529` overload rate (`2h` cutover window) | 81.2% | **44.6%** | **-36.6 pp** |
| Avg attempts per completed request (`2h` cutover window) | 5.55 | **1.80** | **-67.6%** |
| User-visible final `200 OK` rate (`route_id`, high-load vs after) | 95.84% | **98.80%** | **+2.96 pp** |
| Severe `≥ 10`-attempt retry storms (`12-13` peak vs after) | 45 requests (max 24) | **1 request** (max 11) | **-97.8%** |
| Proxy & account reliability (`excl. upstream 529 & 499`) | 94.18% (`488` `401` / `14` `429`) | **99.84%** (`0` `401` / `0` `429`) | **+5.66 pp** |

> *Note: Keep global proxy sync off (default) or explicitly bind domestic Chinese providers (e.g. Volcengine, AMD Cloud) to `Direct` so they are never routed overseas.*

👉 **[Read the full production audit & benchmark report](docs/BENCHMARK.md)**

---

## Screenshots

### Per-Account Proxy Assignment
![Per-Account Proxy Assignment](assets/preview-assign.png)

### Live Speed & Traffic Ranking
![Live Speed and Traffic Ranking](assets/preview-traffic.png)

### Subscriptions, Multi-Protocol Deduplication & Reachability
![Subscriptions and Nodes](assets/preview-nodes.png)

### Core, Global Sync & Network Settings
![Core and Network Settings](assets/preview-settings.png)

---

## Installation & Quick Start

```powershell
# Install from npm (recommended)
magpie plugin add magpie-mihomo-proxy

# Or install from GitHub
magpie plugin add github:tja414312570/magpie-mihomo-proxy
```

Open **Plugins → Mihomo Proxy** (`Mihomo 代理`) in Magpie's sidebar:

1. **Kernel**: Confirm auto-detected mihomo in **Settings** (`设置`), specify a custom path, or click **Auto Download Kernel**.
2. **Subscriptions**: In **Subscriptions & Nodes** (`订阅与节点`), click **+ Import** to add a subscription URL or share links, then run **Test Speed & IP** (`测速并验 IP`).
3. **Assign**: In **Proxy Assignment** (`代理分配`), toggle **Per-Account** (`按账号分配`), click **Auto Spread** (`自动分配`) for unique exit IPs, and click **Apply** (`应用`).
4. **Monitor**: Inspect live per-account speeds, cumulative ranking, and full connection history in **Traffic Monitor** (`流量监控`).

---

## Global Proxy Sync & Restore

> [!IMPORTANT]
> Global proxy sync is **off by default**. When opted in, it sets `proxy` (and optionally `pluginProxy` / `updateProxy`) via `magpie settings` using a pre-edit snapshot for restoration:
> - Stopping the mihomo core (or next plugin start if the core disappeared) restores your prior settings automatically.
> - **Because Magpie plugins do not run a cleanup hook on disable or uninstall, click Restore (`还原`) in the plugin UI before disabling or removing this plugin** if global proxy sync is enabled. Otherwise Magpie will keep pointing at `127.0.0.1:18280` once the standalone core is stopped.

---

## Architecture, Ports & Network Scope

| Component | Details |
| --- | --- |
| **Local Ports** | `127.0.0.1:18280` (mixed HTTP/SOCKS5 gateway with generated password) and `127.0.0.1:19290` (mihomo controller with generated secret); auto-increments to the next free port if busy and syncs `providers.json`. |
| **Plugin Data Dir** | `~/.config/magpie/mihomo-proxy/` (`store.json`, `restore-snapshot.json`, `traffic.json`, `bin/`, `runtime/`). |
| **Magpie Files** | Reads `providers.json`, `logins.json`, `quotas.json`, `limit-notices.json`; writes per-provider `proxy` and `accountProxies` back to `providers.json` (fails closed on parse error) and updates `settings.json` only when global sync is opted in. |
| **Outbound Requests** | User-configured subscription URLs; `MetaCubeX/mihomo` releases (on explicit kernel download); exit-IP/geo probes (`icanhazip.com`, `checkip.amazonaws.com`, `whatismyip.akamai.com`, `1.1.1.1`, `api.ipify.org`, `geojs.io`); reachability targets (`chatgpt.com`, `api.anthropic.com`, `generativelanguage.googleapis.com` or custom URLs); public DNS (`223.5.5.5`, `119.29.29.29`, `8.8.8.8`). |

---

## Local Development

```powershell
node build.mjs
magpie plugin add <path-to-magpie-mihomo-proxy>
```

## License

[MIT](LICENSE)
