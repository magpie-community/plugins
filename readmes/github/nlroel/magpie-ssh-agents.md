# SSH Agents

[English](#english) · [中文](#中文说明)

## English

SSH Agents is a local/self-use [Magpie](https://usemagpie.ai) page plugin with a host service: it discovers coding agents on your SSH servers and exposes them on Magpie's Agents page (and `magpie ls`), like Magpie's built-in WSL support. Requires Magpie 0.1.5054 or newer for `POST /v1/magpie/agent-config`.

For example, after adding a server named `gpu-box`:

```
Claude Code · SSH gpu-box       claude-ssh
Codex · SSH gpu-box             codex-ssh
OpenCode · SSH gpu-box          opencode-ssh
Grok Build · SSH gpu-box        grok-ssh
DeepSeek Harness · SSH gpu-box  dsh-ssh
```

- **Discover and expose automatically.** Once a server is probed, each detected agent becomes a generated Magpie agent plugin package under `~/.config/magpie/ssh-agents/agents/<id>/` and is registered in `~/.config/magpie/plugins.json`. The first server exposing a kind gets the short id (`codex-ssh`); later servers get `<kind>-ssh-<serverId8>`.
- **Read-only discovery.** Probing only reads config summaries. The gateway key is not sent while probing; reachability is checked without credentials (any HTTP answer, including 401, counts as reachable). No key appears in a remote `curl` command line.
- **Explicit gateway key, set up automatically.** The plugin does not copy Magpie's LAN master key. On startup, if no active key exists, it automatically creates (or rotates) a named gateway key `SSH Agents` with Magpie's own CLI, keeps it in `~/.config/magpie/ssh-agents/gateway-key.json` (mode 600) and starts syncing connected agents with it—no manual setup is needed. The plugin page shows only whether the key is usable and a **Rotate key** button (double-click to confirm); no key material or masked key text is shown. Rotation calls Magpie's own `gateway-key rotate`, updates the internal key file and rewrites connected remote configs with the new key without touching plugin options or restarting the plugin host. A fresh install gets a stable random `pageKey` plugin option written once for the page capability. Older installations with `gatewayKey` in plugin options are migrated automatically: the active key moves to `gateway-key.json`, `gatewayKey` is removed from `plugins.json`, and a random `pageKey` replaces it as the page capability (one plugin host restart). If the CLI is unavailable, set `gatewayKey` manually in Magpie Plugins → Installed → SSH Agents → Options (a manual non-empty `gatewayKey` takes precedence over the stored key).
- **Safe permissions and restore.** Files that carry the key are written `0600` (existing files are tightened when they hold the key; other existing files keep their mode). Remote writes use a temporary file plus atomic `mv`. Disconnecting removes only values the plugin wrote, compares against a backup, and preserves settings/projects added while connected. A missing backup is reported and keeps the manifest instead of claiming success. `~/.claude.json` is never created or deleted by the plugin.
- **Codex settings.** Generated `codex-ssh` rows expose Codex-native settings in Magpie's Settings box (approval policy, sandbox mode, reasoning effort/summary, verbosity, personality, reasoning visibility, update/shell/apps/environment toggles, service tier, review model, default subagent model/effort). Values live in the mirror and are folded into the remote `~/.codex/config.toml`. The model list narrowed for a generated agent on Magpie's Agents page is applied to its remote catalog (`/agent/<id>/v1/models`), and changing it triggers a resync. Core-only Magpie Codex controls (subagent routing override, opening Codex, client identity, long-conversation compaction) are not available to plugin agents.
- **Same look and icons.** The page uses Magpie's own page bridge, `--magpie-*` tokens and base styles; exposed agents use Magpie's agent icons.

### How it works

```
Magpie window
  ├─ Agents page: Claude Code · SSH <server> / Codex · SSH <server> / …
  │      │ picking a model / settings updates the mirror:
  │      │ ~/.config/magpie/ssh-agents/agents/<id>/mirror.json
  │      ▼
  └─ SSH Agents page → local service 127.0.0.1:3489 (page capability + Host/Origin checks + CSP)
         │ checks every mirror every 1.5 s; syncs on connect / model or setting change / disconnect
         ▼
   SSH server (system OpenSSH, BatchMode, `--` before host, reuses ~/.ssh/config, keys, ProxyJump)
     probe: POSIX sh reads config summaries; unauthenticated curl checks gateway reachability
     write: local Magpie /v1/magpie/agent-config + merge, atomic write, backups in ~/.magpie-ssh-agents/
```

### Install

From this folder:

```bash
magpie plugin add .
```

### Use

1. Confirm `ssh <host>` works without a password in a terminal.
2. Open Magpie → **SSH Agents**; the plugin creates its named gateway key automatically on first start. Import hosts from `~/.ssh/config` or add a server manually. It probes automatically.
4. Open Magpie → **Agents**, pick a model for e.g. **Codex · SSH gpu-box**. For Codex, open its settings box to change the additional Codex options.
5. Within about 2 seconds the service syncs the model/settings to the server; restart the remote agent to apply.
6. Disconnect in Magpie's Agents page (or `magpie <agent-id> default`) to remove only the plugin's changes.

### Options

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `3489` | Local loopback port for the page service |
| `gatewayKey` | `""` (optional fallback) | Manual gateway key override; otherwise the plugin manages the named key automatically |
| `gatewayUrl` | auto-detected | Optional gateway URL override (e.g. `http://192.168.1.10:3425`) |
| `probeIntervalMin` | `30` | Minutes between automatic probes; `0` disables periodic probes (startup and manual Rediscover still run) |

### What it reads and writes

- **Reads (local):** `gateway.json` (gateway port), `plugins.json` (register generated agent packages and find the plugin entry for key rotation), `settings.json` (`lan`/`allowIPs` status), `~/.ssh/config` on import; calls local Magpie `GET /v1/models` and `POST /v1/magpie/agent-config`.
- **Writes (local):** `~/.config/magpie/ssh-agents/` (`servers.json` mode 600, `gateway-key.json` mode 600, `cache.json`, `exposed.json`, `token`, `agents/<id>/`), its generated entries in `plugins.json` (mode 600, never overwriting an unreadable file), and a one-time `pageKey` option for fresh installs.
- **Reads (over SSH):** agent config summaries and files on servers you added.
- **Writes (over SSH):** agent config files only on connect/setting change/disconnect, with backups under `~/.magpie-ssh-agents/`. Automatic expose syncs use two SSH connections per write (read + atomic write); periodic probes default to every 30 minutes (`probeIntervalMin`, `0` disables them).
- **Network:** only added SSH servers and this computer's local Magpie gateway; no telemetry.

### Local data and remote files

- `~/.config/magpie/ssh-agents/gateway-key.json`: active managed gateway key (mode 600)
- `~/.config/magpie/ssh-agents/servers.json`: server list (mode 600)
- `~/.config/magpie/ssh-agents/cache.json`: last probe results
- `~/.config/magpie/ssh-agents/exposed.json`: exposed agent instances and sync state
- `~/.config/magpie/ssh-agents/agents/<id>/`: generated agent package and mirror file
- On the server: `~/.magpie-ssh-agents/state.json` (mode 600) and `~/.magpie-ssh-agents/backups/<agent>-…/`

### Security notes

- The host service listens on `127.0.0.1` only; rejects non-loopback `Host`/`Origin` (the sandboxed page's opaque `null` origin is accepted only with the API token) and requires the API token for every `/api/` route.
- The UI HTML (which embeds the API token) is served only to a page capability derived from `gatewayKey`; an unauthenticated `GET /` gets 401. CSP has no `uiOrigin` widening and sets `frame-ancestors` to Magpie/loopback origins.
- Generated `agent.js` packages are created dynamically for local convenience; this design is not used for the official community plugin listing.

### Limitations

- One agent per generated Magpie package, so each (server, agent) creates one small package.
- DSH refuses to merge an existing `~/.dsh`; OpenCode normalizes JSONC to JSON; reasoning effort for non-Codex agents is left to the agent's own settings.
- SSH uses `BatchMode=yes`; the server must reach this computer's Magpie gateway over the LAN.
- The page capability key (`pageKey`, or an existing `gatewayKey` option) is set up automatically; gateway key creation and rotation happen internally without restarting the plugin host.

### Tests

No dependencies; tests use temporary directories and fake remotes/gateways.

```bash
bun test
```

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.

## 中文说明

SSH Agents 是一个本地自用的 Magpie 页面插件（带 host 本地服务）：自动发现 SSH 服务器上的 coding agent，并把它们作为独立 agent 显示在 Magpie 的 Agents 页面（以及 `magpie ls` 中），效果类似 WSL。需要 Magpie 0.1.5054 或更新版本（`POST /v1/magpie/agent-config` 最早版本）。

例如添加 `gpu-box` 后：

```
Claude Code · SSH gpu-box       claude-ssh
Codex · SSH gpu-box             codex-ssh
OpenCode · SSH gpu-box          opencode-ssh
Grok Build · SSH gpu-box        grok-ssh
DeepSeek Harness · SSH gpu-box  dsh-ssh
```

- **自动发现、动态创建 agent 包**：每台服务器上探测到的 agent 会在 `~/.config/magpie/ssh-agents/agents/<id>/` 生成本地 agent 插件包，并登记到 `~/.config/magpie/plugins.json`。第一台服务器使用短 id（`codex-ssh`），更多服务器使用 `<kind>-ssh-<服务器id>`。
- **探测只读，不发送密钥**：探测只读取配置摘要；网关连通性用不带密钥的 `curl` 测试（401 等任何 HTTP 响应都表示可达），远端命令行中不会出现网关密钥。
- **显式且可撤销的网关密钥，自动配置**：不再复制 Magpie 的 `lanKey` 主密钥。插件启动时如果没有可用密钥，会自动通过 Magpie 自带 CLI 创建（或轮换）名为 `SSH Agents` 的具名网关密钥，保存在 `~/.config/magpie/ssh-agents/gateway-key.json`（mode 600）并同步已连接的 agent——用户无需手动操作。页面只显示密钥是否可用和**轮换密钥**按钮（再次点击确认），不显示任何密钥内容或脱敏文本；轮换调用 `gateway-key rotate`，更新内部密钥文件并自动重写已连接的远端配置，不修改插件选项、不重启插件宿主。新装时只写入一次稳定的随机 `pageKey` 插件选项用于页面能力令牌。已有 `gatewayKey` 选项的旧安装会自动迁移：当前有效密钥转到 `gateway-key.json`，从 `plugins.json` 中删除旧 `gatewayKey`，并用随机 `pageKey` 作为页面能力（会重启一次插件宿主）。如果 CLI 不可用，可在 Magpie 插件 Options 中手动填写 `gatewayKey`（手动填写会优先于内部保存的密钥）。
- **权限与恢复更安全**：含密钥的文件写为 `0600`（已有文件在写入含密钥内容时收紧；其他已有文件保留原权限）。远端写入使用临时文件 + 原子 `mv`。断开连接时只撤销插件写入的值，并与备份三方比较，保留连接期间用户添加的项目/设置；缺少备份会报错并保留恢复记录，不再假装成功。插件不会创建或删除 `~/.claude.json`。
- **Codex 设置**：生成的 `codex-ssh` 行会在 Magpie 的设置区显示 Codex 原生选项（审批策略、沙盒模式、推理强度/摘要、回复详细程度、人格风格、推理显示、更新/登录 shell/Apps/环境上下文开关、服务层级、审查模型、子代理默认模型/推理强度等）。这些值保存在镜像中，并同步到远端 `~/.codex/config.toml`。在 Magpie Agents 页面为生成的 agent 收窄的模型列表会应用到远端模型目录（按 `/agent/<id>/v1/models` 获取），列表变化也会触发重新同步。Magpie 核心自身的 Codex 控制（子代理路由覆盖、打开 Codex 方式、客户端身份、长对话压缩）无法提供给插件 agent。
- **界面与图标一致**：页面使用 Magpie 页面桥接、`--magpie-*` 主题变量与基础样式，agent 图标与 Magpie 内建一致。

### 安装

在本目录执行：

```bash
magpie plugin add .
```

### 使用

1. 先在终端确认 `ssh <主机>` 能免密登录。
2. 打开 Magpie → **SSH Agents**；插件首次启动会自动创建具名网关密钥。从 `~/.ssh/config` 导入或手动添加服务器，自动探测。
4. 打开 Magpie → **Agents**，为例如 **Codex · SSH gpu-box** 选择模型；Codex 还可以在设置区修改额外的 Codex 选项。
5. 约 2 秒内同步到服务器对应配置；重启远端 agent 后生效。
6. 在 Agents 页面断开（或 `magpie <agent-id> default`）只会移除插件写入的配置。

### 插件选项

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `port` | `3489` | 本地回环服务端口 |
| `gatewayKey` | `""`（可选覆盖） | 手动网关密钥；留空由插件自动管理具名密钥 |
| `gatewayUrl` | 自动探测 | 覆盖默认写入的网关地址（如 `http://192.168.1.10:3425`） |
| `probeIntervalMin` | `30` | 自动探测间隔（分钟）；`0` 关闭周期探测（启动探测和手动「重新发现」仍会执行） |

### 读取与写入范围

- **读取（本机）**：`gateway.json`（网关端口）、`plugins.json`（登记生成的 agent 包及轮换密钥时定位插件条目）、`settings.json`（局域网状态）、点击导入时读取 `~/.ssh/config`；调用本机 `GET /v1/models` 与 `POST /v1/magpie/agent-config`。
- **写入（本机）**：`~/.config/magpie/ssh-agents/`（`servers.json` mode 600、`gateway-key.json` mode 600、`cache.json`、`exposed.json`、`token`、`agents/<id>/`），`plugins.json` 中自己生成的条目（mode 600，无法解析时不覆盖），以及新装时一次性写入的稳定 `pageKey` 选项；轮换密钥不再改写插件选项。
- **读取（经 SSH）**：已添加服务器上的 agent 配置摘要与文件。
- **写入（经 SSH）**：仅在连接 / 修改设置 / 断开时写 agent 配置文件，备份在 `~/.magpie-ssh-agents/`。自动暴露同步每次写入只建立两次 SSH 连接（读 + 原子写）；周期探测默认 30 分钟一次（`probeIntervalMin`，设为 `0` 关闭周期探测）。
- **网络**：只连接添加的 SSH 服务器和本机 Magpie 网关；无遥测。

### 安全说明

- host 服务只监听 `127.0.0.1`；拒绝非回环的 `Host`/`Origin`（沙箱页面的不透明 `null` 来源只有带 API token 时才接受），所有 `/api/` 路由都要求 API token。
- 包含 API token 的 UI HTML 只对由 `pageKey` / `gatewayKey` 派生的页面能力令牌开放；未认证的 `GET /` 返回 401。CSP 显式允许本机 loopback 来源并带 `frame-ancestors` 限制。
- 生成的 `agent.js` 包是为本地自用动态创建的，不用于官方社区插件库上架。

### 限制

- 一个 Magpie 插件包只能声明一个 agent，所以每个 (服务器, agent) 生成一个独立包。
- DSH 拒绝合并已有 `~/.dsh`；OpenCode 会把 JSONC 规范化成 JSON；非 Codex agent 的推理强度留给远端 agent 自身设置。
- SSH 使用 `BatchMode=yes`；服务器需能直接访问本机 Magpie 网关。
- 页面能力密钥（`pageKey` 或已有的 `gatewayKey` 选项）会自动配置；网关密钥的创建和轮换在内部完成，不重启插件宿主。

### 测试

不需要安装依赖；测试使用临时目录和模拟的远端/网关。

```bash
bun test
```

第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
