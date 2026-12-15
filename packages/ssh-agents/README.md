# SSH Agents

[English](#english) · [中文](#中文说明)

## English

SSH Agents is a [Magpie](https://usemagpie.ai) page plugin with a host part: it discovers coding agents on your SSH servers and exposes them on Magpie's Agents page (and `magpie ls`), like Magpie's built-in WSL support.

For example, after adding a server named `gpu-box`:

```
Claude Code · SSH gpu-box       claude-ssh
Codex · SSH gpu-box             codex-ssh
OpenCode · SSH gpu-box          opencode-ssh
Grok Build · SSH gpu-box        grok-ssh
DeepSeek Harness · SSH gpu-box  dsh-ssh
```

- **Discover and expose automatically.** Once a server is probed, each detected agent becomes a small generated Magpie agent plugin package (the equivalent of `magpie plugin add`, recorded in `plugins.json`). No binding or manual agent setup is needed.
- **Read-only until you choose a model.** Discovery only reads the server's config summaries. Configuration is written to the server only after you pick a model for that agent in Magpie's Agents page (or run `magpie <agent-id> <model>`). It reuses Magpie's own `agent-config` generator, merge rules and backup/restore flow.
- **Same icons and UI.** Each exposed agent uses the same icon as Magpie's built-in agent (SVG data URLs from Magpie's icons). The plugin page uses Magpie's page bridge, `--magpie-*` theme tokens and base styles, and follows the window's light/dark theme.

### How it works

```
Magpie window
  ├─ Agents page: Claude Code · SSH <server> / Codex · SSH <server> / …
  │      │ picking a model only updates the local mirror:
  │      │ ~/.config/magpie/ssh-agents/agents/<id>/mirror.json
  │      ▼
  └─ SSH Agents page → local service 127.0.0.1:3489 (token + Host/Origin/CSP checks)
         │ checks every mirror every 1.5 s; syncs on connect / model change / disconnect
         ▼
   SSH server (system OpenSSH, BatchMode, reuses ~/.ssh/config, keys and ProxyJump)
     probe: POSIX sh script reads config summaries; curl tests the reachable Magpie gateway
     write: calls local Magpie /v1/magpie/agent-config, merges, writes and backs up to
            ~/.magpie-ssh-agents/
```

- Servers are probed at startup, stale probe results refresh every 5 minutes, and **Rescan** on the page runs discovery again.
- Each (server, agent kind) gets its own generated agent plugin package at
  `~/.config/magpie/ssh-agents/agents/<id>/{package.json, agent.js, mirror.json}` and is registered in `~/.config/magpie/plugins.json`.
  - The first server exposing a kind gets the short id `claude-ssh`, `codex-ssh`, `opencode-ssh`, `grok-ssh`, `dsh-ssh`; additional servers get `<kind>-ssh-<serverId8>`.
  - The display name is `<Agent name> · SSH <server name>` (matching WSL's "Codex · WSL Debian" style).
  - `mirror.json`'s `model` shows the remote agent's current model while disconnected (read-only discovery; the server is not changed).
- When you pick a model in Magpie's Agents page, Magpie calls the generated agent plugin's `connect()`, which writes `selectedModel` / `gatewayUrl` / `gatewayKey` to `mirror.json`. The service picks that up and syncs the model to the server:
  - The remote config points at this computer's reachable LAN Magpie gateway (for example `http://192.168.1.10:3425`) using Magpie's LAN shared key (`lanKey` in `settings.json`).
  - Before writing, the original files are backed up on the server under `~/.magpie-ssh-agents/`. The generated config comes from Magpie's own `POST /v1/magpie/agent-config` and is merged to keep your other settings.
- Disconnecting / restoring default in Magpie (or `magpie <id> default`) restores the mirror to its disconnected shape, and the service restores the server's original files.
- Removing a server (or a probe finding that an agent is gone) removes the generated package and its `plugins.json` entry.
- Nothing needs to be installed on the server beyond a POSIX `sh`, `base64` (standard on Linux/macOS) and `curl`, plus reachable SSH.

### Install

From the community package (once listed):

```bash
magpie plugin add @magpie-community/page-ssh-agents
```

Or from a local checkout of this repository:

```bash
magpie plugin add .
```

After installing, **SSH Agents** (Chinese UI: 「SSH 远端 Agent」) appears under Plugins in the sidebar. Generated agent packages also appear as individual agent plugins in the Plugins list; that is how Magpie organizes agent plugins.

### Use

1. In a terminal, confirm `ssh <host>` works without a password (accept the host key on first use).
2. Open Magpie → **SSH Agents**:
   - Import hosts from `~/.ssh/config` or add a server manually; it is probed automatically.
   - The page shows system info, discovered agents, whether each is exposed in the Agents page / connected, and the synced model. It refreshes every 2 seconds.
3. Open Magpie → **Agents** and find e.g. **Codex · SSH gpu-box**. Pick a model like for any other agent (CLI equivalent: `magpie codex-ssh <model>`).
4. Within about 2 seconds the plugin syncs the model to that agent's config on the server; restart the remote agent to apply it.
5. Disconnect in Magpie's Agents page (or `magpie <agent-id> default`) to restore the server's original configuration.

Updating the remote agent CLI itself is left to you; this plugin does not update remote CLIs.

### Gateway address and key

- Uses `lanKey` from `~/.config/magpie/settings.json` (Magpie's LAN shared key).
- During probing, `curl` on the server tests this computer's LAN IPv4 addresses (`http://<LAN IP>:3425`) in order and picks the first one returning 200. You can also set a gateway URL on the server entry to override this.
- Magpie's LAN sharing (`lan`) must be enabled and the server's IP must be allowed in `allowIPs`.

### Options

Set in Plugins → Installed → SSH Agents → Options:

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `3489` | Local loopback port for the page service |
| `gatewayKey` | `lanKey` from settings | Overrides the gateway key used when syncing |
| `gatewayUrl` | auto-detected | Overrides the gateway URL written to remote configs (e.g. `http://192.168.1.10:3425`) |

### What it reads and writes

- **Reads (local):** `~/.config/magpie/settings.json` (`lanKey`), `~/.config/magpie/gateway.json` (gateway port), `~/.config/magpie/plugins.json` (to register generated agent packages), and `~/.ssh/config` when you click import. It calls local Magpie endpoints `GET /v1/models` and `POST /v1/magpie/agent-config`.
- **Writes (local):** `~/.config/magpie/ssh-agents/` (`servers.json` mode 600, `cache.json`, `exposed.json`, `token`, and `agents/<id>/`), and adds/removes its generated agent package entries in `~/.config/magpie/plugins.json`.
- **Reads (over SSH):** agent config files and summaries on servers you added (`~/.claude*`, `~/.codex`, `~/.config/opencode`, `~/.grok`, `~/.dsh`, and its own `~/.magpie-ssh-agents/state.json`).
- **Writes (over SSH):** agent config files only when you connect/change model/disconnect in Magpie, with backups under `~/.magpie-ssh-agents/`.
- **Network:** connects only to your added SSH servers and to this computer's local Magpie gateway. No external services, no telemetry.

### Local data and remote files

- `~/.config/magpie/ssh-agents/servers.json`: server list (mode 600)
- `~/.config/magpie/ssh-agents/cache.json`: last probe results
- `~/.config/magpie/ssh-agents/exposed.json`: exposed agent instances and sync state
- `~/.config/magpie/ssh-agents/agents/<id>/`: generated agent plugin package and mirror file
- On the server: `~/.magpie-ssh-agents/state.json` and `~/.magpie-ssh-agents/backups/<agent>-…/`

### Limitations

- **One agent per Magpie plugin package**, so each (server, agent) generates a small agent plugin package; these appear in the Plugins list.
- **DSH (DeepSeek Harness):** if `~/.dsh` already exists on the server, the plugin refuses to merge YAML profiles; the row reports a sync error and leaves the server config untouched. Without `~/.dsh` it writes a complete new config.
- **OpenCode:** if both `opencode.json` and `opencode.jsonc` exist, both are updated with the magpie provider and model; JSONC comments are normalized to plain JSON (the original file is backed up and restored verbatim on disconnect).
- **Reasoning effort:** generated agent rows only control the model (Magpie's agent-plugin effort field is not written to the mirror); set other fields in the remote agent's own settings.
- **SSH auth:** `BatchMode=yes`; no interactive password or host-key prompts. Default `StrictHostKeyChecking=accept-new`.
- **Gateway connectivity:** the server must reach this computer's Magpie gateway directly over the LAN; no SSH reverse tunnel is created.
- Agents appear in Magpie's Agents page when Magpie reloads its agent list (open/refresh the Agents page); `magpie ls` always reads the latest list.

### Security notes

- The host service listens on `127.0.0.1` only; every API/UI route requires the per-install token embedded in the page, and rejects cross-origin requests and unexpected `Host` headers. The served page sets a nonce-based CSP.
- The service only runs SSH commands against servers you add, and only writes remote files after you connect an agent in Magpie.
- Generated agent packages live in Magpie's config folder and call only this service's mirror file; they contain the local Magpie gateway key in `mirror.json` (mode 600) after you connect.

### Uninstall

Disconnect exposed agents in Magpie's Agents page first (or `magpie <id> default`). Then:

```bash
magpie plugin off @magpie-community/page-ssh-agents
magpie plugin rm @magpie-community/page-ssh-agents
```

(If installed from a local folder, pass that folder path / the plugin name shown by `magpie plugin list` instead.)

Generated packages and their `plugins.json` entries are cleaned up when their server is removed; you can also delete `~/.config/magpie/ssh-agents/` manually. `~/.magpie-ssh-agents/` on servers is not removed automatically.

### Development and tests

No dependencies to install; the code runs in Magpie's Bun host, and the UI is plain HTML/CSS/JS.

```bash
bun test
```

The integration tests run the same remote sh scripts locally through `sh` with a temporary `HOME` and a fake Magpie gateway, covering TOML/JSONC merging, config summary parsing, `~/.ssh/config` import, server validation, gateway helpers, probe output parsing, expose package generation and `plugins.json` registration, plus probe/connect/backup/restore/expose/disconnect flows for all five agents.

### Files

```
index.mjs             plugin entry (Bun host part, starts local service)
lib/service.mjs       local HTTP service + JSON API + static page (token/Host/Origin/CSP checks)
lib/expose.mjs        generated agent packages, mirror parsing, plugins.json registration
lib/actions.mjs       probe / connect / restore flows
lib/agents.mjs        agent definitions, summaries, config merge rules
lib/gateway.mjs       local Magpie settings / gateway / model list / agent-config API
lib/remote.mjs        SSH transport and remote sh scripts (probe/read/write/backup/restore)
lib/toml.mjs          line-level TOML editor (keeps comments and unrelated tables)
lib/jsonc.mjs         JSONC parser
lib/sshconfig.mjs     ~/.ssh/config host import
lib/store.mjs         server list and probe cache
assets/icons/         agent icons matching Magpie's built-ins (for generated agent modules)
page/                 Magpie page bridge entry (reads port then redirects to local service)
ui/                   plugin page (HTML/CSS/JS; bridge.js is Magpie's page bridge + base styles)
test/                 bun test suites
```

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.

## 中文说明

SSH Agents 是一个带 host 本地服务的 Magpie 页面插件：自动发现 SSH 服务器上的 coding agent，并把它们作为独立 agent 自动显示在 Magpie 的 Agents 页面（以及 `magpie ls` / CLI 中），效果类似 Magpie 对 WSL 的内建支持。

例如添加一台名为 `gpu-box` 的服务器后：

```
Claude Code · SSH gpu-box       claude-ssh
Codex · SSH gpu-box             codex-ssh
OpenCode · SSH gpu-box          opencode-ssh
Grok Build · SSH gpu-box        grok-ssh
DeepSeek Harness · SSH gpu-box  dsh-ssh
```

- **主动发现、自动显示**：服务器探测完成后，每个发现的 agent 自动生成一个 Magpie agent 插件包（`magpie plugin add` 的等价物写到 `plugins.json`），不需要任何绑定或手动配置。
- **不选择不修改**：发现阶段只读取服务器配置；只有在 Magpie 的 Agents 页面（或 `magpie <agent-id> <model>`）为它选择模型后，插件才会通过 SSH 把配置写入服务器（复用 Magpie 自己的 `agent-config` 生成器、合并逻辑和备份恢复）。
- **图标与界面一致**：每个 agent 使用与 Magpie 内建 agent 相同的图标（SVG data URL）；页面使用 Magpie 自己的页面桥接、`--magpie-*` 主题变量与基础样式，深浅色跟随窗口。

### 工作原理

```
本机 Magpie 窗口
  ├─ Agents 页面：Claude Code · SSH <服务器> / Codex · SSH <服务器> / …
  │      │ 选择模型时 Magpie 只改本机镜像：~/.config/magpie/ssh-agents/agents/<id>/mirror.json
  │      ▼
  └─ SSH Agents 页面 → 本地服务 127.0.0.1:3489（token + Host/Origin/CSP 校验）
         │ 每 1.5 秒检查所有镜像；发现/切换模型或断开时同步
         ▼
   SSH 服务器（系统 OpenSSH，BatchMode，复用 ~/.ssh/config、密钥、ProxyJump）
     探测：sh 脚本读取配置摘要，curl 验证服务器可达的本机 Magpie 网关
     写入：调用本机 Magpie /v1/magpie/agent-config 生成配置，合并后写入并备份到
           ~/.magpie-ssh-agents/
```

- 启动时自动探测所有已添加的服务器，之后每 5 分钟刷新一次过期的探测结果；也可以点页面上的「重新发现」。
- 每个 (服务器, agent 类型) 生成一个独立的 agent 插件包：
  `~/.config/magpie/ssh-agents/agents/<id>/{package.json, agent.js, mirror.json}`，并自动登记到 `~/.config/magpie/plugins.json`。
  - 第一台探测到某 agent 的服务器使用简短 id：`claude-ssh`、`codex-ssh`、`opencode-ssh`、`grok-ssh`、`dsh-ssh`；更多服务器上的同类型 agent 使用 `<kind>-ssh-<服务器id>`。
  - 显示名称是 `<Agent 名> · SSH <服务器名>`（对应 WSL 的 "Codex · WSL Debian" 风格）。
  - `mirror.json` 的 `model` 在没有连接 Magpie 时会显示远端当前的模型（只读发现，不改远端）。
- 在 Magpie Agents 页面选择模型后，Magpie 会调用插件 agent 的 `connect()`，把 `selectedModel` / `gatewayUrl` / `gatewayKey` 写进 `mirror.json`；插件服务检测到后，把模型同步到对应服务器：
  - 远端使用本机 `settings.json` 的 `lanKey`（Magpie 的局域网共享密钥）和服务器可达的局域网网关地址（如 `http://192.168.1.10:3425`）；
  - 写入前自动保存原文件备份到服务器 `~/.magpie-ssh-agents/`，配置由 Magpie 自己的 `POST /v1/magpie/agent-config` 生成并合并（保留用户其他配置）。
- 在 Magpie 里断开 / 恢复默认（或 `magpie <id> default`），镜像恢复为未连接形状，插件自动把服务器配置还原为插件首次改动前的原文件。
- 删除服务器（或探测发现某 agent 已不存在）时，插件会自动移除对应的生成包和 `plugins.json` 登记。
- 服务器上不需要安装任何东西：只需要 `sh`、`base64`（常见 Linux/macOS 自带）、`curl` 和可达的 SSH。

### 安装

从社区插件库安装（上架后）：

```bash
magpie plugin add @magpie-community/page-ssh-agents
```

或从本仓库本地安装：

```bash
magpie plugin add .
```

安装后在侧边栏 Plugins 组出现 **SSH Agents**（中文界面「SSH 远端 Agent」）。生成的 agent 包会作为独立插件出现在 Plugins 列表中（Agent 插件），这是 Magpie 对 agent 插件的组织方式。

### 使用

1. 先在终端确认 `ssh <主机>` 能免密登录（首次需确认主机指纹）。
2. 打开 Magpie → **SSH Agents**：
   - 从 `~/.ssh/config` 导入或手动添加服务器；添加后自动探测。
   - 页面显示服务器系统信息、发现的 Agent 列表、是否已显示在 Agents 页面 / 是否已连接、当前同步的模型；状态每 2 秒自动刷新。
3. 打开 Magpie → **Agents** 页面，找到例如 **Codex · SSH gpu-box**，像 Magpie 自己的 agent 一样给它选择模型（命令行等价：`magpie codex-ssh <model>`）。
4. 约 2 秒内插件把模型同步到服务器上的对应 agent 配置；重启远端 agent 后生效。
5. 在 Magpie Agents 页面断开（或 `magpie <agent-id> default`）即可恢复服务器上的原配置。

远端 Agent CLI 本身的升级更新由用户自行维护（本插件不提供远程更新功能）。

### 网关地址与密钥

- 默认使用 `~/.config/magpie/settings.json` 里的 `lanKey`（Magpie 的局域网共享密钥）。
- 探测时在服务器上用 `curl` 依次测试本机的局域网 IPv4 地址（`http://<LAN IP>:3425`），选第一个返回 200 的地址；也可在服务器设置中手动填写「网关地址」覆盖。
- 请确认 Magpie 已开启局域网共享（`lan`）且服务器 IP 在 `allowIPs` 中。

### 插件选项

在 Plugins → Installed → SSH Agents → Options 中设置：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `port` | `3489` | 页面服务监听的本地回环端口 |
| `gatewayKey` | 设置里的 `lanKey` | 覆盖同步时使用的 Magpie 网关密钥 |
| `gatewayUrl` | 自动探测 | 覆盖默认写入的网关地址（如 `http://192.168.1.10:3425`） |

### 读取与写入范围

- **读取（本机）**：`~/.config/magpie/settings.json`（`lanKey`）、`~/.config/magpie/gateway.json`（网关端口）、`~/.config/magpie/plugins.json`（登记生成的 agent 包）；点击导入时读取 `~/.ssh/config`。调用本机 Magpie 的 `GET /v1/models` 与 `POST /v1/magpie/agent-config`。
- **写入（本机）**：`~/.config/magpie/ssh-agents/`（`servers.json` mode 600、`cache.json`、`exposed.json`、`token` 及 `agents/<id>/`），并在 `~/.config/magpie/plugins.json` 中增删自己生成的 agent 包条目。
- **读取（经 SSH）**：已添加服务器上的 agent 配置与摘要（`~/.claude*`、`~/.codex`、`~/.config/opencode`、`~/.grok`、`~/.dsh` 以及自己的 `~/.magpie-ssh-agents/state.json`）。
- **写入（经 SSH）**：仅在你于 Magpie 中连接 / 切换模型 / 断开时写入 agent 配置文件，并在 `~/.magpie-ssh-agents/` 留有备份。
- **网络**：只连接你添加的 SSH 服务器和本机 Magpie 网关；不访问外部服务，无遥测。

### 本机数据与远端文件

- `~/.config/magpie/ssh-agents/servers.json`：服务器列表（mode 600）
- `~/.config/magpie/ssh-agents/cache.json`：最近一次探测结果
- `~/.config/magpie/ssh-agents/exposed.json`：已暴露的 agent 实例及同步状态
- `~/.config/magpie/ssh-agents/agents/<id>/`：生成的 agent 插件包与镜像文件
- 服务器上：`~/.magpie-ssh-agents/state.json` 与 `~/.magpie-ssh-agents/backups/<agent>-…/`

### 限制

- **一个 Magpie 插件包只能声明一个 agent**，所以每种 (服务器, agent) 会生成一个独立的小 agent 插件包；它们会出现在 Plugins 列表里。
- **DSH（DeepSeek Harness）**：服务器上已有 `~/.dsh` 时不会自动合并 YAML profile，该行会显示同步错误并保持服务器原配置；没有 `~/.dsh` 时会写入完整的新配置。
- **OpenCode**：若同时存在 `opencode.json` 与 `opencode.jsonc`，两者都会被写入 magpie provider 与模型；写入会把 JSONC 注释规范化为纯 JSON（原文件已备份，断开时原样还原）。
- **推理强度**：生成的 agent 插件行只控制模型（Magpie agent 插件的 effort 字段不会写入镜像）；其他字段请直接在远端 agent 自身设置。
- **SSH 认证**：`BatchMode=yes`，不会交互式询问密码或主机指纹；默认 `StrictHostKeyChecking=accept-new`。
- **网关连通性**：服务器需能直接访问本机 Magpie 网关（局域网可达）；不建立 SSH 反向隧道。
- 在 Magpie 的 Agents 页面显示需要 Magpie 重新读取 Agents 列表（打开/刷新 Agents 页面即可）；`magpie ls` 每次读取最新列表。

### 安全说明

- host 服务只监听 `127.0.0.1`；所有 API/页面路由都要求页面内嵌的按安装生成的 token，并拒绝跨源请求和异常的 `Host` 头。页面响应带 nonce CSP。
- 服务只对你添加的服务器执行 SSH 命令，并且只在你于 Magpie 中连接 agent 后才写入远端文件。
- 生成的 agent 包位于 Magpie 配置目录中，只读取本服务的镜像文件；连接后 `mirror.json`（mode 600）中会保存本机 Magpie 网关密钥。

### 卸载

卸载前先在 Magpie Agents 页面断开由本插件暴露的 agent（或直接 `magpie <id> default`）。然后：

```bash
magpie plugin off @magpie-community/page-ssh-agents
magpie plugin rm @magpie-community/page-ssh-agents
```

（如果是从本地目录安装的，请改用 `magpie plugin list` 中显示的插件名或目录路径。）

生成包与 `plugins.json` 中的登记会在删除服务器时自动清理；也可以手动删除 `~/.config/magpie/ssh-agents/`。服务器上的 `~/.magpie-ssh-agents/` 不会自动删除。

### 开发与测试

不需要安装依赖；代码运行在 Magpie 的 Bun 宿主中，页面是原生 HTML/CSS/JS。

```bash
bun test
```

测试覆盖：TOML/JSONC 合并、配置摘要解析、`~/.ssh/config` 解析、服务器校验、网关地址、探测输出解析、expose 生成与登记（id 规则、agent.js/package.json/图标 data URL、镜像种子、plugins.json 清理），以及五种 agent 的探测、连接、备份、恢复、自动暴露与断开的完整流程。

### 文件结构

```
index.mjs             插件入口（Bun 宿主 host 部分，启动本地服务）
lib/service.mjs       本地 HTTP 服务 + JSON API + 静态页面（token/Host/Origin/CSP 校验）
lib/expose.mjs        agent 插件包生成、镜像解析与 plugins.json 自动登记
lib/actions.mjs       探测、连接、恢复的高层流程
lib/agents.mjs        agent 定义、摘要解析、各 agent 配置合并
lib/gateway.mjs       本机 Magpie 设置/网关/模型列表/agent-config API
lib/remote.mjs        SSH 传输与远端 sh 脚本（探测/读写/备份/恢复）
lib/toml.mjs          行级 TOML 编辑器（保留注释与无关表）
lib/jsonc.mjs         JSONC 解析
lib/sshconfig.mjs     ~/.ssh/config 主机导入
lib/store.mjs         服务器列表与探测缓存
assets/icons/         与 Magpie 内建一致的 agent 图标（用于生成 agent 模块）
page/                 Magpie 页面桥接入口（读取端口后跳转到本地服务）
ui/                   插件页面（HTML/CSS/JS；bridge.js 为 Magpie 页面桥接与基础样式）
test/                 bun test 测试
```

第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
