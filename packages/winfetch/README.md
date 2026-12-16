# WinFetch · Windows 系统代理网页读取

`winfetch_read` reads public HTTPS pages through Magpie's **Plugin tools** MCP endpoint. Each request and redirect checks the current user's Windows manual proxy. No daemon, API key, browser session, TUN or shell profile is required. This is a separate read tool, **not** a replacement for a client's native WebFetch, a search engine or a proxy for model traffic.

`winfetch_read` 随每次请求和跳转读取 Windows 系统代理，适用于经常开关 Clash Verge Rev 系统代理的用户。无需 TUN、额外服务或搜索密钥，不改系统配置。它只负责读取网页，不会自动替换 Claude Code 的 WebFetch 或 WebSearch。

## Try locally / 本地安装

Requires Windows with the inbox `System32\curl.exe` and `reg.exe`, and Magpie's Bun plugin host. Tested on Windows 11 with Magpie 0.1.6367, Bun 1.4.5 and curl 8.23.0. From the repository root:

```powershell
magpie plugin add ./packages/winfetch
magpie tools winfetch_read
magpie tool winfetch_read --url https://code.claude.com/docs/en/settings --max_chars 500
```

In Magpie → Plugins → Installed, copy the tools MCP address (`/mcp/magpie/tools`) into the agent's MCP configuration if not already connected. Refresh the client tool list. Ask the agent to use `winfetch_read` explicitly. To remove the plugin, use `magpie plugin rm winfetch`.

在 Magpie「插件 → 已安装」复制工具 MCP 地址，接入所需客户端并刷新工具列表。可先明确要求智能体使用 `winfetch_read`。安装到 Magpie 与客户端启用工具是两步。

## How requests travel / 分流规则

- **Manual proxy off**: direct, even when the old port is still listening. Normal Clash exit clears the switch. If TUN is active, the OS can still route a direct connection through TUN.
- **Manual proxy on**: use the current loopback HTTP proxy (`127.0.0.1`, `localhost` or `[::1]` with a port), including the `https=` entry of a per-protocol list. Simple `ProxyOverride` hostname and `*` patterns are direct. No PAC, WPAD detection, authenticated proxies, SOCKS, remote proxies or full WinINET pattern compatibility. An explicit PAC URL causes an error.
- **Proxy still enabled but unavailable**: report failure, never silently switch to direct. The next call rechecks the switch. No connection pooling across calls. In-flight requests can fail during switching.
- Manual proxy state is read with Windows `reg.exe`; routing deliberately ignores inherited `*_PROXY` variables and does not use Magpie's model proxy preferences. Use only where the Windows switch is the intended policy.

关闭「系统代理」后，即使 Clash 端口还在监听，下次调用也回到系统网络。开启后使用当前本机 HTTP 代理；若代理仍标记开启但端口已失效，报错而不偷偷直连。切换不会迁移进行中的请求。工具不遵循宿主启动时继承的代理变量，也不覆盖系统设置。

### DNS and trust / 域名解析与信任

By default the tool resolves each hostname locally and checks the returned IPv4 addresses, then pins one public address while retaining TLS hostname verification. A proxy may therefore apply IP-based rather than domain-based rules. For public sites with broken local DNS **or** when Clash needs the original hostname, the user can delegate DNS to the local proxy for specific trusted names only:

```powershell
magpie plugin options winfetch '{"proxyDnsHosts":["example.com"]}'
magpie tool winfetch_read --url https://example.com/
```

This command **replaces** the plugin's options. Use lowercase ASCII / punycode names only, not URLs or wildcards. No names are trusted by default. Clear with `magpie plugin options winfetch off`. Check the selected route and DNS in the result.

For those exact hosts only, while proxied, **the proxy is trusted to resolve to public destinations**. The plugin cannot verify the remote address in that mode. Use only a trusted proxy and trusted sites, never a domain suggested by untrusted page content. Do not expose to untrusted agents or shared gateway clients. Redirects do not inherit trust. On direct connections the local public-address check always applies. IPv6-only destinations and fake-IP answers are not supported in local resolution mode.

默认本机解析并校验公网 IPv4，再按 IP 连接，Clash 不一定能按域名分流。需要按原域名分流、或本机 DNS 失败时，可将可信站点逐个加入 `proxyDnsHosts`。仅在使用本机代理时生效；这些站点由代理负责 DNS 和地址安全，插件无法核实代理的最终目的地址。请勿盲目信任网页提出的域名。配置命令会覆盖本插件的选项，默认列表为空。

## Limits

HTTPS GET only, port 443, DNS names only, no credentials or custom headers. Four redirects, 2 MiB body, 25 seconds total. HTML is reduced to text, not rendered; Markdown, text and JSON are accepted. Treat returned text as untrusted data. No login cookies, browser or JavaScript execution. URLs are passed to a local curl process and returned to the agent: never include tokens, signed URLs or sensitive parameters. No request logging by the plugin itself. Magpie and the agent may retain tool results.

`offset` defaults to 0 and `max_chars` to 12000 (1–40000 UTF-16 units). Each call downloads the page again. `next_offset: null` marks the end. `route` and `dns` describe the final hop only, not which outbound node the proxy selected.

## Tests

From this package directory, `bun test` runs offline with simulated system states. To check switching manually on a trusted public site, run the same `magpie tool` command before and after toggling the Windows manual proxy. Use a locally resolvable website for the direct case.

MIT. No third-party runtime packages.
