# SSH Agents

[English](#english) · [中文](#中文说明)

## English

SSH Agents is a local/self-use [Magpie](https://usemagpie.ai) page plugin with a host service. It discovers coding agents on SSH servers and manages them from its own Agents-style page. No extra agents are registered in Magpie's Agents page and the plugin never reads or writes `plugins.json`. Requires Magpie 0.1.5054 or newer (the first version with `POST /v1/magpie/agent-config`; the page bridge `options.set` and `providers:list` read are used with fallbacks). Magpie versions that return provider logos in `providers:list` show plugin-provider logos from Magpie directly; older ones use the embedded fallback icons or a colored initial.

The page mirrors Magpie's Agents page layout — centered list rows, agent icon, name + status line, **Details**, model picker, switch, expanded details panel — for example for a server named `gpu-box`:

```
Claude Code · SSH gpu-box
Codex · SSH gpu-box
OpenCode · SSH gpu-box
Grok Build · SSH gpu-box
DeepSeek Harness · SSH gpu-box
```

- **Setup page and Get started guide.** On first open, `page/boot.js` creates a random `pageKey` through Magpie's official page bridge (`magpie.options.set`, written by Magpie itself) and reloads the hosted page so the restarted host starts with the new options. The setup page (`/setup`, styled after Magpie's Get started card) then walks through three numbered steps: request a dedicated gateway key, add and probe an SSH server (with `~/.ssh/config` suggestions and detected agent chips), and confirm the gateway address. It can be skipped; the main Agents page then shows the same Get started steps as a card, and the toolbar keeps the normal Add server / Create key / Edit server controls as the second setup path. Setup state is stored in `ui-state.json`.
- **Explicit dedicated gateway key.** The plugin never copies Magpie's LAN master key (`lanKey`). The setup page (or the main page's explicit create action) calls Magpie's own CLI to create or rotate a named gateway key `SSH Agents` and stores it in `~/.config/magpie/ssh-agents/gateway-key.json` (mode 600). The page shows only whether the key is usable and a **Rotate key** button (double-click to confirm); no key material or masked key text is shown. Rotation rewrites connected remote configs without touching plugin options. If the CLI is unavailable, set `gatewayKey` manually in Magpie Plugins → Installed → SSH Agents → Options (a manual non-empty `gatewayKey` takes precedence).
- **Read-only discovery, confirmed gateway address.** Probing only reads config summaries. Gateway reachability is checked without credentials (any HTTP answer, including 401, counts as reachable); no key is sent during probing and no key appears in a remote `curl` command line. The gateway key is only written for the server's saved `gatewayUrl` (confirmed in the setup page, the main page's Get started step, or the server editor) or the explicit `gatewayUrl` plugin option. The setup flow shows keyless probe candidates and requires the user to click **Use this address** before saving one; an unconfirmed address is never used for connection.
- **Magpie-style page and controls.** Rows follow Magpie's Agents page arrangement: click a row (or **Details**) to open its details panel; click a field pill to open an anchored picker; the model picker and model-list popover are anchored panels that clamp to the viewport and update in place (tabs, provider rail, search, fold, ordering) without recreating the popover. The model list learns Magpie's vendor/maker knowledge: models are recognized by family (`claude`, `gpt`/`o1`/`o3`/`o4`/`codex`, `gemini`/`gemma`, `deepseek`, `grok`, `kimi`/`moonshot`, `glm`, `qwen`/`qwq`, `mistral`/`codestral`/`devstral`/`magistral`, `minimax`, `mimo`/`xiaomi`, `step`), grouped **By maker** in Magpie's maker order with localized names and newest version first, with maker logos on group headers; model rows show the logo and name of the provider the model comes from. **By provider** keeps catalog provider order and every row shows the model's source provider logo (including plugin providers such as UIH AI Gateway). The model picker includes **Favorites** (starred models persisted in the plugin's `ui-state.json`). Provider names and logos come from Magpie's own library through the declared `providers:list` page read (`magpie.read("providers:list")`); the agent and 12 maker logos from Magpie's icon set are embedded inline in `ui/app.js` as an offline fallback, and an unknown provider falls back to a colored initial. Routing groups are not included yet (waiting for an official Magpie API).
- **Full per-agent settings.** Claude Code (effort, ultracode, permission mode, opus/sonnet/haiku/fable tiers, subagent, auto mode classifier, advisor), Codex (18 Codex-native settings), OpenCode (small model, protocol), and Grok (effort) have Magpie-compatible fields. Only changed values are written; defaults are never written. Unknown/user settings and comments stay untouched.
- **Model list picker.** Each agent has a Magpie-style model list popover: provider rail with tri-state checkboxes, All/Shown/Order tabs, search, per-group fold, Only models I pick, Hide all / Show all (double-click confirm), and drag-to-reorder. Changes save through the page API with deferred sync (`deferSync: true`) and the background sync tick applies the final selection in one SSH write, so rapid checkbox clicks do not hammer the server.
- **Page-only exposure.** Every (server, detected agent) pair is kept in `~/.config/magpie/ssh-agents/exposed.json` as desired state (`connected`, `model`, `allowedModels`, `settings`) plus last synced state. No executable plugin packages are generated and no registry entries are added.
- **Safe permissions and restore.** Files that carry the key are written `0600` (existing files are tightened when they hold the key; other existing files keep their mode). Remote writes use a temporary file plus atomic `mv`. Disconnecting removes only values the plugin wrote, compares against a backup, and preserves settings/projects added while connected. A missing backup is reported and keeps the manifest instead of claiming success. `~/.claude.json` is never created or deleted by the plugin. Whitespace/format of JSONC may normalize while connected; disconnect restores the backup if the plugin created it.
- **Safety defaults.** Discovery alone never changes a server. A disconnected agent shows “uses its own settings”; selecting “Use the agent's own config” in the model picker (or switching the row off) disconnects and restores. Choosing a model is always explicit and intentional.

### How it works

```
Magpie window
  └─ Hosted boot page (page/boot.js, page bridge)
        │ options.get / options.set(pageKey) once, then reload hosted page
        ▼
  Setup page (/setup)  ──►  Agents page (/)
        │ page capability t + /api/* on 127.0.0.1:3489 (Host/Origin/token checks, CSP)
        │ model picker / model list popovers update in place; settings save with deferSync
        ▼
   Local service (plugin host)
     ├─ setup status + explicit gateway key request through Magpie CLI
     ├─ probe: SSH + POSIX sh reads config summaries; unauthenticated curl checks reachability
     ├─ sync tick every 1.5 s: desired state in exposed.json → HTTP read + atomic write over SSH (with backoff)
     └─ config generation: local Magpie POST /v1/magpie/agent-config + merge, backups in ~/.magpie-ssh-agents/
   SSH server (system OpenSSH, BatchMode, `--` before host, reuses ~/.ssh/config, keys, ProxyJump)
```

### Install

From the community registry:

```bash
magpie plugin add @magpie-community/page-ssh-agents
```

Or from this folder:

```bash
magpie plugin add .
```

### Use

1. Confirm `ssh <host>` works without a password in a terminal.
2. Open Magpie → **SSH Agents**. The setup page appears and automatically requests the dedicated gateway key; add an SSH server (or pick one from `~/.ssh/config`) and confirm the detected gateway address, then continue to the Agents page. You can skip setup and finish the same steps from the **Get started** card on the Agents page.
3. Click a server's agent row to expand **Details**; click the model field to pick a model and connect/sync, or use **Model list** to choose visible models. Use the switch to connect/disconnect.
4. Within about 2 seconds the background tick syncs the model/settings to the server; restart the remote agent to apply. Codex settings live in the agent's details panel (New sessions + Settings).
5. Disconnect (switch off, or **Disconnect and restore** in Details) to remove only the plugin's changes.

### Options

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `3489` | Local loopback port for the page service |
| `gatewayKey` | `""` (optional fallback) | Manual gateway key override; otherwise the setup page manages the named key |
| `gatewayUrl` | `""` | Optional explicit gateway URL for all servers (e.g. `http://192.168.1.10:3425`); per-server URLs are confirmed in the setup flow or server editor |
| `probeIntervalMin` | `30` | Minutes between automatic probes; `0` disables periodic probes (startup and manual Rediscover still run) |

### What it reads and writes

- **Reads (local):** `gateway.json` (gateway port), `settings.json` (`lan`/`allowIPs` display status), `~/.ssh/config` on import; calls local Magpie `GET /v1/models`, `GET /agent/<kind>/v1/models`, `POST /v1/magpie/agent-config`; uses Magpie's official page bridge for `options.get` / `options.set` (first-run `pageKey`) and `providers:list` icons; runs `magpie gateway-key` commands for the dedicated named key. It never reads or writes `plugins.json`, `providers.json`, or `plugin-providers.json`.
- **Writes (local):** `~/.config/magpie/ssh-agents/` (`servers.json` mode 600, `gateway-key.json` mode 600, `cache.json`, `exposed.json`, `ui-state.json`, `token`). The only plugin option change is the first-run `pageKey`, written by Magpie itself via the page bridge.
- **Reads (over SSH):** agent config summaries and files on servers you added.
- **Writes (over SSH):** agent config files only on connect/setting change/model-list change/disconnect, with backups under `~/.magpie-ssh-agents/`. Automatic syncs use two SSH connections per write (read + atomic write); periodic probes default to every 30 minutes (`probeIntervalMin`, `0` disables them).
- **Network:** only added SSH servers and this computer's local Magpie gateway; no telemetry.

### Local data and remote files

- `~/.config/magpie/ssh-agents/gateway-key.json`: active managed gateway key (mode 600)
- `~/.config/magpie/ssh-agents/servers.json`: server list (mode 600)
- `~/.config/magpie/ssh-agents/cache.json`: last probe results
- `~/.config/magpie/ssh-agents/exposed.json`: page-managed desired state, last synced state, failures/backoff
- `~/.config/magpie/ssh-agents/ui-state.json`: favorites, model-list grouping preference, setup flags (mode 600)
- On the server: `~/.magpie-ssh-agents/state.json` (mode 600), backups under `~/.magpie-ssh-agents/backups/<agent>-…/`

### Security notes

- The host service listens on `127.0.0.1` only; rejects non-loopback `Host`/`Origin` (the sandboxed page's opaque `null` origin is accepted only with the API token) and requires the API token for every `/api/` route.
- The UI HTML (which embeds the API token) is served only to a page capability derived from `pageKey` (or a legacy `gatewayKey` option); an unauthenticated `GET /` or `/setup` gets 401. CSP has no `uiOrigin` widening and sets `frame-ancestors` to Magpie/loopback origins.
- Provider icons come from Magpie's `providers:list` page read; agent/maker icons are embedded inline from Magpie's icon set. No icons are fetched from the network.
- Remote argv never carries the gateway key; key-bearing files are `0600`; atomic remote writes and unmerge-on-disconnect preserve user changes.

### Limitations

- The page does not create entries in Magpie's own Agents page, `magpie ls`, or per-agent visibility settings; all operations are in this page. Per-agent visible model lists are saved in plugin state and passed to Magpie's config generator.
- Favorites are stored in the plugin's `ui-state.json`, not synced with Magpie's own Agents-page favorites (Magpie exposes no page API for those).
- Routing groups are intentionally omitted until Magpie exposes an official API for them.
- DSH refuses to merge an existing `~/.dsh`; OpenCode normalizes JSONC to JSON while connected; Codex catalog-file safety is preserved on disconnect.
- SSH uses `BatchMode=yes`; the server must reach this computer's Magpie gateway over the LAN on a confirmed address.

### Tests

No dependencies; tests use temporary directories and fake remotes/gateways.

```bash
bun test
```

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.

## 中文说明

SSH Agents 是一个本地自用的 [Magpie](https://usemagpie.ai) 页面插件（带 host 本地服务）：自动发现 SSH 服务器上的 coding agent，并在插件自己的仿 Magpie Agents 风格页面中完成管理操作。不再往 Magpie 的 Agents 页面注册额外 agent，插件也不读取、不写入 `plugins.json`。需要 Magpie 0.1.5054 或更新版本（首个提供 `POST /v1/magpie/agent-config` 的版本；页面桥接 `options.set` 与 `providers:list` 读取均带兼容回退）。在 `providers:list` 返回供应商图标的 Magpie 版本上直接显示 Magpie 提供的插件供应商图标，较旧版本使用内联回退图标或彩色首字母。

页面沿用 Magpie Agents 页面的排列——居中列表行、agent 图标、名称 + 状态行、**详情**、模型选择、开关、展开的详情面板——例如添加 `gpu-box` 后：

```
Claude Code · SSH gpu-box
Codex · SSH gpu-box
OpenCode · SSH gpu-box
Grok Build · SSH gpu-box
DeepSeek Harness · SSH gpu-box
```

- **独立 setup 页 + 主页快速上手**：首次打开时，`page/boot.js` 通过 Magpie 官方页面桥接 `magpie.options.set` 生成随机 `pageKey`（由 Magpie 自己写入，插件不碰 `plugins.json`），随后重载宿主页让重启后的宿主带着新选项启动。`/setup` 页仿照 Magpie 首次使用的 Get started 卡片，提供三步：自动申请专用网关密钥、添加并探测 SSH 服务器（支持 `~/.ssh/config` 快速选择并展示发现的 Agent）、确认网关地址。可以跳过；跳过后主页顶部显示同样的快速上手步骤卡片，工具栏的添加服务器 / 创建密钥 / 编辑服务器是第二套入口。初始化状态保存在 `ui-state.json`。
- **显式且可撤销的专用网关密钥**：不复制 Magpie 的 `lanKey` 主密钥。setup 页（或主页的显式创建按钮）调用 Magpie 自己的 CLI 创建/轮换名为 `SSH Agents` 的具名网关密钥，保存在 `~/.config/magpie/ssh-agents/gateway-key.json`（mode 600）。页面只显示密钥是否可用和**轮换密钥**按钮（再次点击确认），不显示密钥内容。CLI 不可用时可在插件 Options 手动填写 `gatewayKey`（手动填写优先）。
- **探测只读，网关地址必须确认**：探测只读配置摘要；网关连通性用不带密钥的 `curl` 检查（401 等 HTTP 响应都算可达），探测阶段不发送密钥，远端命令行中也不会出现密钥。只有服务器已保存的 `gatewayUrl`（在 setup 页、主页快速上手步骤或服务器编辑中确认）或插件选项 `gatewayUrl` 才会用于写入密钥；setup 流程展示探测到的候选地址，必须点击“使用此地址”确认才会保存，未确认的地址不会用于连接。
- **界面排列与交互对齐 Magpie**：列表行按 Magpie Agents 页面排列；点击行或**详情**展开详情面板；点击字段胶囊打开锚定浮层；模型选择与模型列表气泡自动限制在可视区域内并原地更新。模型列表沿用 Magpie 的厂商知识：按模型家族识别厂商（`claude`、`gpt`/`o1`/`o3`/`o4`/`codex`、`gemini`/`gemma`、`deepseek`、`grok`、`kimi`/`moonshot`、`glm`、`qwen`/`qwq`、`mistral`/`codestral`/`devstral`/`magistral`、`minimax`、`mimo`/`xiaomi`、`step`），**按厂商**分组时使用 Magpie 的厂商顺序和本地化名称、组内按版本从新到旧排序、组头显示厂商图标；模型行显示模型来源供应商的图标，**按供应商**分组保留目录顺序（包含 UIH AI Gateway 等插件供应商）。模型选择器包含**收藏**（保存于插件 `ui-state.json`）。供应商名称与图标通过已声明的 `providers:list` 页面读取复用 Magpie 自己的图标库；Agent 图标与 12 个厂商标识内联在 `ui/app.js` 作为离线回退，未知供应商回退彩色首字母。路由组暂不包含，等 Magpie 提供正式 API 后再恢复。
- **完整的各 Agent 设置**：Claude Code、Codex（18 项原生设置）、OpenCode、Grok 均提供与 Magpie 兼容的字段；只写入修改过的非默认值，不覆盖用户其他配置与注释。
- **模型列表选择器**：模仿 Magpie 的“模型列表”气泡：左侧供应商栏与三态复选框、全部/已显示/排序分页、搜索、分组折叠、“只显示我勾选的模型”、全部隐藏/全部显示（二次点击确认）、拖动排序。更改通过页面 API 以 `deferSync: true` 延迟同步，由后台同步 tick 合并为一次 SSH 写入。
- **纯页面管理**：每个（服务器, 发现的 agent）状态保存在 `~/.config/magpie/ssh-agents/exposed.json`，不生成可执行插件包，也不添加插件注册条目。
- **权限与恢复更安全**：含密钥的文件写为 `0600`；远端写使用临时文件 + 原子 `mv`；断开时只撤销插件写入的值，并与备份三方比较，保留连接期间用户添加的内容；缺少备份会报错并保留恢复记录。插件不创建/删除 `~/.claude.json`。
- **默认不走 Magpie 的安全设计**：仅探测不会改动服务器；未连接的 agent 显示“使用自己的配置”；模型选择器里的“使用 Agent 自己的配置”或行开关关闭会断开并恢复；选择 Magpie 模型必须显式操作。

### 安装

在本目录执行：

```bash
magpie plugin add .
```

### 使用

1. 先在终端确认 `ssh <主机>` 能免密登录。
2. 打开 Magpie → **SSH Agents**：进入 setup 页，自动申请专用网关密钥；添加 SSH 服务器（可从 `~/.ssh/config` 选择）并确认检测到的网关地址，然后进入 Agents 页面。也可以跳过后在主页的“快速上手”卡片里完成同样三步。
3. 点击服务器下的 Agent 行展开**详情**；点击模型字段选择模型并连接/同步，或在**模型列表**中勾选可见模型；右侧开关用于连接/断开。
4. 约 2 秒内后台同步将模型/设置写入服务器；重启远端 agent 后生效。Codex 设置在详情面板的“新会话”和“设置”中。
5. 断开（关闭开关或详情里的“断开并恢复原配置”）只移除插件写入的配置。

### 插件选项

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `port` | `3489` | 本地回环服务端口 |
| `gatewayKey` | `""`（可选覆盖） | 手动网关密钥；留空由 setup 页管理具名密钥 |
| `gatewayUrl` | `""` | 可选的全局显式网关地址（如 `http://192.168.1.10:3425`）；单服务器地址在 setup 流程或服务器编辑中确认 |
| `probeIntervalMin` | `30` | 自动探测间隔（分钟）；`0` 关闭周期探测（启动探测和手动「重新发现」仍会执行） |

### 读取与写入范围

- **读取（本机）**：`gateway.json`（网关端口）、`settings.json`（局域网展示状态）、点击导入时读取 `~/.ssh/config`；调用本机 `GET /v1/models`、`GET /agent/<kind>/v1/models`、`POST /v1/magpie/agent-config`；通过官方页面桥接使用 `options.get` / `options.set`（首次生成 `pageKey`）和 `providers:list` 图标；通过 `magpie gateway-key` 命令管理专用具名密钥。不读取也不写入 `plugins.json`、`providers.json`、`plugin-providers.json`。
- **写入（本机）**：`~/.config/magpie/ssh-agents/`（`servers.json` mode 600、`gateway-key.json` mode 600、`cache.json`、`exposed.json`、`ui-state.json`、`token`）。唯一会变更的插件选项是首次生成的 `pageKey`，由 Magpie 自己通过页面桥接写入。
- **读取（经 SSH）**：已添加服务器上的 agent 配置摘要与文件。
- **写入（经 SSH）**：仅在连接 / 修改设置 / 修改模型列表 / 断开时写 agent 配置文件，备份在 `~/.magpie-ssh-agents/`。自动同步每次写入只建立两次 SSH 连接（读 + 原子写）；周期探测默认 30 分钟一次。
- **网络**：只连接添加的 SSH 服务器和本机 Magpie 网关；无遥测。

### 安全说明

- host 服务只监听 `127.0.0.1`；拒绝非回环 `Host`/`Origin`（沙箱页面的不透明 `null` 来源需带 API token），所有 `/api/` 路由都要求 API token。
- 包含 API token 的 UI HTML 只对由 `pageKey`（或旧 `gatewayKey` 选项）派生的页面能力令牌开放；未认证的 `GET /` 与 `/setup` 返回 401。CSP 不允许 `uiOrigin` 扩大范围，并带 `frame-ancestors` 限制。
- 供应商图标来自 Magpie 的 `providers:list` 页面读取；Agent 与厂商标识内联自 Magpie 图标集；不从网络拉取图标。
- 远端命令行中不会出现网关密钥；含密钥文件 `0600`；远端写入原子化，断开时 unmerge 保留用户改动。

### 限制

- 页面不会在 Magpie 自带 Agents 页面、`magpie ls` 或按 Agent 模型可见性设置中创建条目；所有操作都在本页面。每个 Agent 的可见模型列表保存在插件状态中并传给 Magpie 配置生成器。
- 收藏保存在插件自己的 `ui-state.json`，不与 Magpie Agents 页面自带收藏同步（Magpie 没有对应页面 API）。
- 路由组暂不提供，等 Magpie 提供正式 API 后恢复。
- DSH 拒绝合并已有 `~/.dsh`；OpenCode 连接期间会把 JSONC 规范化为 JSON；断开时保留 Codex catalog 引用安全。
- SSH 使用 `BatchMode=yes`；服务器需能直接访问本机 Magpie 网关的已确认地址。

### 测试

不需要安装依赖；测试使用临时目录和模拟的远端/网关。

```bash
bun test
```

第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
