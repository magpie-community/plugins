# dia-bridge

[![M8ven Score](https://m8ven.ai/badge/mcp/dabinbinah-dia-bridge-gxnj6d?v=882badd7f2fdf117a097976e3caf194)](https://m8ven.ai/mcp/dabinbinah-dia-bridge-gxnj6d?s=readme)

![Cherry Studio 使用效果 / Cherry Studio Demo](assets/cherry-studio-demo.png)

---

## 简体中文

把 Dia 里的 Claude 模型（`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-haiku-5-5` 等）直接接进 **Magpie** 当普通模型用。

支持流式输出和工具调用，接好后 **Cherry Studio、DSH、Claude Code、OpenCode、T3 Code** 都能直接用。

> **关于 HTTP 470 `counterabuse`（2026-12-07 起）**
>
> Dia 后端对「非官方客户端发出的请求」启用了反滥用拦截，直连会返回
> `HTTP 470 suspicious_activity / request blocked by counterabuse`。
> 这不是加密算法变更，也不是 IP 封禁（同一出口 IP 下官方客户端正常），补 header、重写加密都过不去。
> **实测判据是传输层指纹**：同一份请求，Node 发 → `470`，真 Chromium 页面发 → `200`。
> 所以直连默认改用「后台 headless Chromium 当最后一跳」（`direct_transport=auto`，需要机器上有
> Chrome / Chromium / Edge，或用 `DIA_CHROMIUM_BIN` 指定），**0.3.7 的直连体验由此恢复**；
> 万一 Chromium 也被拦，`local_browser_fallback` 会把同一请求自动改走本机官方 Dia 客户端。
> 复测方法见 [docs/HTTP-470-counterabuse.md](docs/HTTP-470-counterabuse.md) 与 `npm run doctor:remote`。

### 怎么用（3 步）

1. **安装**：在 Magpie 搜 `dia-bridge` 安装，或运行 `magpie plugin add dia-bridge`。
2. **选通路**：
   - **本地 Dia 浏览器后台模式（推荐，免登录、抗 470）**：Magpie 里 Dia 的 API Key 直接填 `local`。
     需要本机装了 Dia 并保持一个窗口在后台（**不用切到前台、不抢焦点**）；macOS 需在
     「系统设置 → 隐私与安全性 → 辅助功能」里勾选承载 Magpie 的进程，Windows 无需额外授权。
   - **直连（邮箱 SSO 登录 / 导入 Refresh Token）**：默认「直连走 Chromium」开着，请求经后台 Chromium 发出（抗 470）。
     两开关互相兜底：直连遇到 470 → 自动改走本地 Dia；本地 Dia 没开/没窗口/没授权 → 自动改走直连。
     想强制 Node 原生传输请设 `DIA_TRANSPORT=node`。
3. **开聊**：在任意接了 Magpie 的客户端里选 `dia/claude-opus-5-5` 等模型即可。

### 体检 / 排障

```bash
npm run doctor          # 本地检查：Dia 进程、辅助功能授权、contexts 落盘、agent-server 监听
npm run doctor:remote   # 额外做 A/B 对照：Node 传输 vs Chromium 传输，判断 470 是否还在
```

### 提醒

- 需要你自己的 Dia 账号（新用户官方有 14 天试用，到期后需官方订阅）。
- 别两台机器同时登同一个 Dia 账号（容易互踢），推荐只在一台机器跑 Magpie 网关。
- 第三方协议直连有触发限流或账号受限风险，请仅个人自用、风险自负。

联系：X [@yedabinbinah](https://x.com/yedabinbinah)

---

## English

Use Dia's Claude models (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, etc.) directly inside **Magpie** like any regular model provider.

Supports streaming and tool calling, ready for **Cherry Studio, DSH, Claude Code, OpenCode, T3 Code**, and more.

> **HTTP 470 `counterabuse` (since 2026-12-07)**
>
> Dia's backend now rejects requests that do not come from the official client:
> `HTTP 470 suspicious_activity / request blocked by counterabuse`.
> This is not an encryption change and not an IP ban (the official client works fine from the same IP);
> patching headers or reimplementing the crypto does not help. **The discriminator is the transport fingerprint**:
> the same request gets `470` from Node but `200` from a real Chromium page. Direct mode therefore sends the
> final HTTP hop through a background headless Chromium (`direct_transport=auto`; needs Chrome / Chromium / Edge,
> or point `DIA_CHROMIUM_BIN` at one), which restores the v0.3.7 direct experience. If Chromium is blocked too,
> `local_browser_fallback` replays the request through the local official Dia app.
> Repro matrix: [docs/HTTP-470-counterabuse.md](docs/HTTP-470-counterabuse.md), or `npm run doctor:remote`.

### Quick Start (3 Steps)

1. **Install**: Search `dia-bridge` in Magpie, or run `magpie plugin add dia-bridge`.
2. **Pick a transport**:
   - **Local Dia browser mode (recommended, no login, immune to 470)**: set the Dia API key in Magpie to `local`.
     Requires Dia installed with a window in the background (it never steals focus). macOS needs
     Accessibility permission for the process hosting Magpie; Windows needs nothing extra.
   - **Direct mode (email SSO / refresh token)**: `direct_transport=auto` sends the final hop through a background
     Chromium (fingerprint fix); set `direct_transport=node` (`DIA_TRANSPORT=node`) to force plain Node transport.
     A 470 automatically falls back to local mode.
3. **Chat**: Pick `dia/claude-opus-5-5` (or Sonnet / Haiku) in any client connected to Magpie.

### Diagnostics

```bash
npm run doctor          # Dia process, Accessibility, contexts, agent-server listener
npm run doctor:remote   # A/B probe: Node transport vs Chromium transport, shows whether 470 is still there
```

### Notes

- Requires your own Dia account (14-day trial for new users; paid Dia plan required afterward).
- Avoid signing into the same account on two machines at once (token rotation may sign out the other). Run Magpie on one machine and connect other devices to it.
- Unofficial direct protocol access may violate Dia / Atlassian Terms of Service and risk rate limits or account restrictions. Use at your own risk.

Contact: X [@yedabinbinah](https://x.com/yedabinbinah) · MIT License
