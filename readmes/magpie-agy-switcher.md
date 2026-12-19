# AGY Switcher (`magpie-agy-switcher`)

面向 **Antigravity 桌面端与 `agy` CLI** 的 [Magpie](https://usemagpie.ai) 页面插件：提供多账号本地库、分组管理、纯官方 `agy` CLI 额度体检与钥匙串安全切号。

![AGY Switcher 界面预览](https://raw.githubusercontent.com/Heiheiaoo/magpie-agy-switcher/main/docs/preview.jpg)

> [!CAUTION]
> **风险提示与免责声明（请务必阅读）**
>
> - 本插件为**非官方第三方工具**，与 Google、Antigravity 及 Magpie 官方无任何关联。
> - 在同一台设备或同一 IP 下管理、频繁切换多个 Google / Antigravity 账号，或批量刷新账号额度，**均可能触发 Google 风控机制，存在要求二次验证、功能受限、掉订阅乃至永久封号的风险**。
> - 尽管本插件仅调用本机官方 `agy` CLI、不包含任何模型反代逻辑，且后台自动刷新默认关闭，但**仍无法保证绝对安全或零封号风险**。
> - **本插件按“现状”免费提供，使用本插件产生的一切后果（包括但不限于触发验证、账号受限、掉订阅、封号或数据损失等）均由使用者自行承担，与插件作者无关。** 如无法接受上述风险，请勿安装或使用。

> **定位说明**：本插件**不是**模型 Provider，也**不包含**任何 HTTP 反代逻辑。与侧重只读看额度的 `magpie-agy-usage` 及提供模型接入的 `@magpie-community/opencode-agy-cli-auth` 不同，本插件专注于 **Antigravity 桌面端与 `agy` CLI 的多账号本地管理与一键安全切号**。

## 核心功能

- **多账号库与拖拽分组**：卡片 / 列表双视图，支持新建、重命名、删除分组以及顶部标签栏 / 弹窗内流畅拖拽排序。
- **档位筛选与多维排序**：支持 `ULTRA / PRO / FREE / 异常` 档位筛选，以及按综合配额、Gemini 5h / 周、Claude 5h / 周、刷新时间、切换时间、邮箱排序。
- **100% 官方 `agy` CLI 按需体检**：
  - 额度查询仅在隔离 `HOME` 中调用本机官方 `agy usage --json`（Gemini 5h / 周、Claude 5h / 周），并自动轮转清理隔离目录旧日志；设置页支持查看隔离目录缓存占用与一键安全清理（绝不触碰账号凭据）。
  - 档位核对仅通过官方 `agy acp` 握手读取 `_meta.antigravity.tier.id`，**不发送对话 prompt**；批量“智能体检”仅在窗口结构与原档位矛盾或档位未知时按需补查。
  - **Google 验证链接自动换新与诊断**：需验证账号点击「验证 / 复制」时自动处理短时效 `plt` 链接换新（若已通过验证则直接自动恢复配额）；支持优先用无痕窗口（Chrome / Edge / Brave / Firefox）打开验证与登录链接，并在账号详情提供脱敏后的 CLI 原始诊断原文查看与复制。
  - 批量刷新采用 2 并发错峰排队 + 流式进度条，可随时中止，并汇总掉订阅 / 异常 / 恢复变动。
  - **可选自动刷新（默认关闭）**：可在设置中按需开启 `smart` 低风控智能刷新（已过恢复时间的闲置号本地零请求归位 + 切号后仅后台轻刷刚切走的旧号一次）或 `interval` 定时轻刷（可分别为当前号与其他号设分钟间隔，填 `0` 禁用对应类别，每轮除当前号外最多刷新 2 个最久未刷的其他账号，仅跑 `agy usage --json` 并跳过异常号）。关闭总开关时不执行任何后台刷新。
  - **绝不拿 OAuth Token 直调 Google 内部接口。**
- **原子化安全切号与启动**：
  - 仅读写系统凭据项（同时兼容旧槽位与 Antigravity 2.41+ 统一会话槽位：macOS 钥匙串 `service="gemini", account="antigravity" / "antigravity-unified"`、Windows 凭据管理器 `gemini:antigravity` / `gemini:antigravity-unified`、Linux 回退文件，并同步维护 `~/.gemini/antigravity-unified-session` 槽位标记），切前写入 `0600` 备份、写后读回校验、失败自动回滚，并具备服务端单飞切号互斥锁防并发写凭据；不修改设备指纹，也不碰旧版 `state.vscdb`。
  - 切号前检测运行中的 `agy` 进程（区分受托管 `--hub` 与独立 CLI）；macOS 与 Windows 均支持自动启动或优雅重启 Antigravity 桌面端（当前生效账号也可直接点击启动/重启，重启时未配置参数则保留原有 `--remote-debugging-port`），macOS 额外提供默认关闭的「保留窗口热重载后台服务（实验性）」选项（失败自动回退为重启桌面端）；设置中支持受控的桌面端启动参数、脱敏切号诊断日志查看/复制，以及回到前台时自动感知外部切号。
- **灵活添加、迁移与导出**：
  - **官方 Google 登录**：弹窗内自动启动隔离 `agy acp --login`（支持默认或无痕窗口打开），授权完成后即时落盘并在后台异步刷新额度与档位，不覆盖当前桌面端登录。
  - **粘贴 Token / JSON**：支持通用数组 JSON 或逐行 `refresh_token` / `邮箱 refresh_token`。
  - **勾选式只读迁移**：用户主动勾选来源后，才只读扫描本机已有的 Antigravity-Manager、cockpit-tools 分组、Magpie `agy-cli` 登录或 Antigravity 桌面回退凭据（`~/.gemini/jetski-standalone-oauth-token*`），自动跳过回收站内已删除账号，绝不修改原软件文件。
  - **通用导出与回收站**：一键复制全平台通用的 `[{ "email": "...", "refresh_token": "1//..." }]` JSON，同时支持隐私打码、切换历史，以及支持搜索、全部恢复与一键清空的回收站。

## 安装与前置要求

### 前置要求

- 已安装 [Magpie](https://usemagpie.ai)（`>= 0.1.1340`）
- 本机已安装官方 Antigravity CLI（`agy`）
- 平台支持（**macOS、Windows 与 Linux**）：
  - **macOS**：完整支持 macOS 钥匙串（`security -i` 原地更新，保留 ACL 不弹框）与 `Antigravity.app` 自动启动/优雅重启及启动参数透传。
  - **Windows**：完整支持 Windows 凭据管理器（通过无窗口 PowerShell 调用 `advapi32.dll` `CredReadW`/`CredWriteW` 读写通用凭据 `gemini:antigravity`，凭据经 stdin 传入且自动适配 2560 字节上限）、`agy.exe` 自动发现与静默隔离运行、`Antigravity.exe` 进程检测/优雅关闭与带参数重启。
  - **Linux / WSL**：支持 `~/.gemini/antigravity-cli/antigravity-oauth-token` 回退凭据文件读写与官方 `agy` 额度体检。

### 安装命令

```sh
magpie plugin add magpie-agy-switcher
```

也可在已安装 Magpie 的设备上直接打开插件详情页：[usemagpie.ai/p/magpie-agy-switcher](https://usemagpie.ai/p/magpie-agy-switcher)（或 `magpie://plugin?name=magpie-agy-switcher`）。

安装并启用后，在 Magpie 顶部 / 侧边栏打开 **「AGY」** 页面即可使用。可在插件选项中修改 `port`（默认 `37429`）。

## 安全与本机读写边界

- **本地服务**：零第三方依赖，仅监听 `127.0.0.1:37429`（可通过插件 `port` 选项更改）；严格校验 `Host` 与 `Origin` 防 DNS 重绑定；`/`、`/index.html` 与静态资源**绝不返回 `Access-Control-Allow-Origin`**，且首页仅允许无 `Origin` 的浏览器文档导航访问；每次启动生成随机口令注入页面，所有 `/api/*` 请求必须携带 `X-Agy-Switcher-Key`（`timingSafeEqual` 校验）。
- **外部链接与命令安全**：`/api/open-url` 仅放行 `https://` 的 Google 官方域名链接（`google.com`、`*.google.com`、`antigravity.google`、`*.google`），不经过 shell 直接拉起系统默认浏览器或已安装的 Chrome / Edge / Brave / Firefox 无痕窗口（macOS `open`、Windows `rundll32` / 浏览器可执行文件、Linux `xdg-open` / 浏览器可执行文件）；设置中的 `agyPath` 严格校验为名为 `agy` / `agy.exe` 的可执行文件绝对路径；`desktopLaunchArgs` 过滤已知的 Electron/Chromium/Node 任意命令执行类参数后以参数数组形式直接传给桌面端（macOS `open -a Antigravity --args ...` / Windows 直接拉起 `Antigravity.exe`）。
- **本机写入范围**：
  - 插件数据目录（默认 `<magpie-config-dir>/agy-switcher/`，权限 `0700`，JSON 文件 `0600`）：保存账号库、分组、回收站、历史记录、设置、切前凭据备份及隔离 `homes/`。
  - 仅在用户主动点击「切换」时写入系统凭据项（macOS 钥匙串 `service="gemini", account="antigravity" / "antigravity-unified"`、Windows 凭据管理器 `gemini:antigravity` / `gemini:antigravity-unified`、Linux `~/.gemini/antigravity-cli/antigravity-oauth-token*` 及其对应的 `-unified-session` 槽位标记文件）。
- **本机只读范围**：加载页面时仅只读探测本机是否存在 `~/.antigravity_tools/accounts`、`~/.antigravity_cockpit/account_groups.sqlite`（仅读分组名）、`~/.local/state/magpie-agy-bridge/accounts` 及 `~/.gemini/jetski-standalone-oauth-token*` 桌面回退凭据与条目计数（仅在本地统计与校验格式，绝不外传凭据内容）；仅在用户打开「一键迁移本机」并手动勾选对应来源点击导入后，才只读导入所选账号/分组，绝不会修改或删除原工具的任何数据。
- **网络请求**：插件本身不向任何外部 API 发起 HTTP 请求；登录与额度查询全部委托本机官方 `agy` 二进制执行。

## 本地开发与测试

```sh
npm test
npm start
```

## 开源与致谢

- **开源协议**：本项目代码以 [MIT License](https://github.com/Heiheiaoo/magpie-agy-switcher/blob/main/LICENSE) 完全开源，源码托管于 [Heiheiaoo/magpie-agy-switcher](https://github.com/Heiheiaoo/magpie-agy-switcher)，零第三方运行时依赖、无混淆代码，欢迎审计与反馈 Issue / PR。
- **灵感与参考致谢**：
  - [Magpie](https://github.com/yetone/magpie) 与 [magpie-community/plugins](https://github.com/magpie-community/plugins)：参考了 Magpie Page 插件架构、主题变量同步、本地回环服务鉴权范式，以及 `agy-cli` 插件坚持仅调用本机官方 `agy` CLI 的低风控设计思路。
  - [jlcodes99/cockpit-tools](https://github.com/jlcodes99/cockpit-tools)：参考了账号配额卡片的直观排布与分组管理体验，并支持从其本地分组配置只读迁移。
- 以上致谢项目均为各自独立的开源项目并遵循其原有许可证；本插件所有代码均为独立实现，与上述项目作者无隶属关系。

---

## English Overview

**AGY Switcher (`magpie-agy-switcher`)** is an unofficial, local-first [Magpie](https://usemagpie.ai) page plugin for managing and switching multiple **Antigravity Desktop & `agy` CLI** accounts.

### Risk Warning & Disclaimer

- This is an **unofficial third-party plugin** and is not affiliated with Google, Antigravity, or Magpie.
- Managing, switching, or batch-refreshing multiple Google / Antigravity accounts on the same device or IP **carries a risk of triggering Google anti-abuse checks, verification prompts, subscription loss, service restriction, or permanent account suspension/ban**.
- Although this plugin invokes only the official local `agy` CLI with no reverse proxy and keeps background auto-refresh disabled by default, **zero ban risk cannot be guaranteed**.
- **Use strictly at your own risk.** Provided "as is" under the MIT License; **the author assumes no responsibility or liability for any account verification, restriction, suspension, ban, subscription loss, or data loss resulting from the use of this plugin.**

### Key Highlights

- **Not a model provider or reverse proxy**: Unlike read-only quota monitors (`magpie-agy-usage`) or ACP providers (`@magpie-community/opencode-agy-cli-auth`), AGY Switcher focuses on multi-account organization, drag-sortable groups, on-demand official `agy` CLI quota/tier checks, and atomic Keychain switching.
- **Official CLI only**: Uses isolated virtual `HOME` directories to run official `agy usage --json`, `agy acp` handshake (no chat prompts), and non-blocking `agy acp --login` (saves immediately and refreshes quota/tier in the background). Automatically rotates per-account CLI logs and exposes safe one-click cache cleanup in Settings (preserving tokens). Automatically refreshes short-lived Google verification URLs on click (and auto-recovers verified accounts), supports optional incognito browser launch (Chrome/Edge/Brave/Firefox), and displays redacted raw CLI diagnostics in account details. Never sends OAuth tokens directly to internal Google endpoints. Background auto-refresh is **off by default**; when opted in via Settings, supports `smart` mode or `interval` mode.
- **Safe switching, mutex & recycle bin (macOS, Windows, and Linux)**: Updates only the `go-keyring` slot entries (`service="gemini", account="antigravity"` / `"antigravity-unified"` in macOS Keychain, generic credential `gemini:antigravity` / `gemini:antigravity-unified` in Windows Credential Manager via hidden PowerShell `CredReadW`/`CredWriteW` over stdin with automatic 2560-byte payload fitting, or `~/.gemini/antigravity-cli/antigravity-oauth-token*` on Linux) alongside the corresponding `-unified-session` slot marker (preserving client-owned `writer_id`/`scope` in unified slots, syncing existing desktop/CLI fallback files, and detecting external switches on focus). Includes a server-side switch mutex, atomic `0600` pre-switch backup, read-back verification, exact snapshot rollback on mismatch, redacted switch diagnostics in Settings, optional experimental macOS `language_server` hot-reload (off by default, falls back to desktop restart), and optional launch or graceful restart of Antigravity Desktop on macOS and Windows (including optional validated `desktopLaunchArgs` passed directly with no shell). Local migration also supports opting in to desktop fallback files (`~/.gemini/jetski-standalone-oauth-token*`) and skips accounts currently in the recycle bin; the recycle bin supports search, restore-all, and empty-bin.
- **Local service security**: Zero runtime dependencies, bound strictly to `127.0.0.1:37429` (configurable via the `port` plugin option), protected by `Host`/`Origin` validation and a per-start random `X-Agy-Switcher-Key` header. `/` and static assets never emit `Access-Control-Allow-Origin` and reject cross-origin `Origin` fetches; `/api/open-url` invokes OS default or incognito browser launchers directly without a shell; `agyPath` only accepts absolute paths to an `agy` / `agy.exe` executable; `desktopLaunchArgs` blocks known Electron/Chromium/Node command-execution flags.

```sh
magpie plugin add magpie-agy-switcher
```

Or open the plugin sheet directly in Magpie: [usemagpie.ai/p/magpie-agy-switcher](https://usemagpie.ai/p/magpie-agy-switcher) (`magpie://plugin?name=magpie-agy-switcher`).

### Open Source & Acknowledgements

- **Open Source**: Fully open-sourced under the [MIT License](https://github.com/Heiheiaoo/magpie-agy-switcher/blob/main/LICENSE) at [Heiheiaoo/magpie-agy-switcher](https://github.com/Heiheiaoo/magpie-agy-switcher), with zero runtime dependencies and unminified source code for transparent inspection.
- **Acknowledgements & Inspiration**:
  - [Magpie](https://github.com/yetone/magpie) & [magpie-community/plugins](https://github.com/magpie-community/plugins): Page plugin architecture, theme token syncing, loopback service security pattern, and the official local `agy` CLI approach used by `agy-cli`.
  - [jlcodes99/cockpit-tools](https://github.com/jlcodes99/cockpit-tools): Quota card layout and group workflow inspiration, plus opt-in read-only local group migration compatibility.
- All credited projects remain independent open-source projects under their respective licenses; this plugin is independently implemented and not affiliated with their maintainers.

## License

[MIT](./LICENSE)
