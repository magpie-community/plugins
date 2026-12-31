[简体中文](README.md) | [English](README.en.md)

# NyaTerm · Magpie Agent

让 NyaTerm 的内置 AI 助手（Ask / Agent / Native）直接使用 [Magpie](https://github.com/yetone/magpie) 网关里的模型。装上插件后，Magpie 的 **Agents** 页会出现 **NyaTerm**；选一个模型，插件会把 Magpie 的 provider 和模型列表写进 NyaTerm 的 AI 配置；断开连接会还原成写入前的默认模型。

参考实现：[`zonsunny/magpie-agent-dbx`](https://github.com/zonsunny/magpie-agent-dbx)。
目标版本：**NyaTerm 2.x**（GPUI 桌面端，`redb 4.3.0`，Windows / macOS / Linux）。

---

## 特性

- **写 NyaTerm 真正读取的库**：同步目标是 `nyaterm.redb` 中 `settings` 表的 `settings/default` 文档里的 `ai` 字段（`AiSettings`），不改 NyaTerm 源码。
- **密钥密文落盘，与 NyaTerm 完全兼容**：`api_key` 用 NyaTerm `CredentialCrypto` 同款算法加密（AES-256-GCM + wrapping key，兼容旧 `dragonfly-key-wrap-v1:` 前缀和用户主密码 `security.master_password`），绝不写明文密钥。
- **只动 Magpie 自己的项**：固定使用 `id = "magpie"` 的 `openai_compatible` provider 和 `credential_id = "magpie"` 的模型；你自己的 provider、模型、密钥和设置全部原样保留。
- **断开即还原**：记下首次连接前的 `default_model_id`（以及你原本若有的 `magpie` 同名项），断开时移除 Magpie 项并还原；若你在连接期间已主动切回别的默认模型，则尊重你的新选择。
- **不抢 Codex 的流量归属**：不把 `codex-tui` 放进 `ua`（NyaTerm 默认请求 UA 是 `codex-tui/...`），靠 Magpie 分配的专属网关 key（`magpie-nyaterm`）识别流量。
- **尊重云同步日志**：写库事务里同步调用与 NyaTerm `record_write` / `track_edit` / `bound_edits` 等价的日志逻辑（更新 `sync_v4/generation` 与 `sync_v4_field_edits`），云同步场景不会漏标记本地修改。
- **绝不强写运行中的库**：NyaTerm 运行期间对 `nyaterm.redb` 持有独占锁（连读取字节段都会被系统拒绝），本插件**绝不绕过锁硬写**，而是等 NyaTerm 退出后自动落盘。

---

## 和 DBX 最大的区别（为什么要关闭一次 NyaTerm）

| 项 | DBX (`magpie-agent-dbx`) | NyaTerm (`magpie-agent-nyaterm`) |
| :--- | :--- | :--- |
| 存储引擎 | SQLite（`dbx.db`） | **redb**（`nyaterm.redb` 嵌入式 KV） |
| 运行时文件锁 | SQLite 支持多进程读写 | **独占文件锁**，NyaTerm 开着时外部进程无法读也无法写 |
| 密钥存储 | 明文存 JSON（留空规避迁移） | **AES-256-GCM 密文**，密钥派生依赖 `home_dir`（或 `portable.key` + 主密码） |
| 写入方式 | Bun 宿主直接用 `bun:sqlite` 写 | Bun 宿主调用随包附带的小型 Rust 桥接器 `bin/nyaterm-redb-*` 写 redb |
| 生效时机 | 写库后需重启 DBX | **关闭 NyaTerm 的瞬间自动写入**（轮询 2s 检测锁释放），重新打开 NyaTerm 即可用 |

---

## 安装

仓库地址：https://github.com/ccyylhj/magpie-agent-nyaterm

```bash
magpie plugin add --yes github:ccyylhj/magpie-agent-nyaterm
```

也可以在 Magpie → **Plugins** 里添加：

```text
github:ccyylhj/magpie-agent-nyaterm
```

或用一键脚本：

```powershell
# Windows
powershell -c "irm https://raw.githubusercontent.com/ccyylhj/magpie-agent-nyaterm/main/install.ps1 | iex"
```

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/ccyylhj/magpie-agent-nyaterm/main/install.sh | sh
```

### 本地路径安装（开发调试用）

```powershell
# Windows
& "$env:LOCALAPPDATA\Programs\magpie\magpie.exe" plugin add --yes D:\opencode\defaultproject\magpie-agent-nyaterm
```

> **为什么需要 `--yes`？** Magpie 的插件检查会提示包内包含 `bin/nyaterm-redb-win32-x64.exe`（原生可执行文件）。所有 JS 代码均无告警；这个 `.exe` 就是从本仓库 `bridge/src/main.rs`（仅依赖 `redb 4.3.0` + `serde`）编译来的，完全开源可审计，也可以自己重新编译（见下文「跨平台与自行编译桥接器」）。

---

## 快速上手

### 前置条件

- 本机已安装 **Magpie** 并在运行（默认网关 `http://127.0.0.1:3425/v1`），且已添加可用模型。
- 本机已安装 **NyaTerm**，并至少打开过一次（生成 `nyaterm.redb`）。
- 数据目录自动识别（优先级与 NyaTerm `open_startup` 一致）：
  1. 环境变量 `NYATERM_DATA_DIR`（若其中存在 `nyaterm.redb`）
  2. `~/.nyaterm/location.json`（或 `~/.nyaterm-preview/location.json`）里的 `data_dir`
  3. 默认 `~/.nyaterm`（或 `~/.nyaterm-preview`）

插件加载时会自动建立链接 `~/.config/magpie/nyaterm-home` → NyaTerm 数据目录，Magpie 靠它检测到 NyaTerm。

### 步骤

1. **体检**（可选）：`node tools/doctor.mjs`（或 `npm run doctor`）。NyaTerm 开着时会显示 `LOCKED`，这是正常的。
2. **安装插件**（见上一节），确认 `magpie ls` 里出现 `NyaTerm`。
3. **在 Magpie 里选模型**：
   - GUI：Magpie → **Agents** 页 → **NyaTerm** → 选一个模型。
   - CLI：`magpie nyaterm workbuddy/kimi-k3.2-flash`（`magpie models nyaterm` 查看全部模型）。
4. **关闭 NyaTerm，再重新打开 NyaTerm**：
   - 若选模型时 NyaTerm 正开着，插件会在 **NyaTerm 退出后 2 秒内**自动把配置写进 `nyaterm.redb`。
   - 重新打开 NyaTerm 后，**AI 助手面板**的模型选择器已经默认选中 Magpie 模型，**设置 → AI** 里也能看到名为 **Magpie** 的 OpenAI Compatible provider，直接聊天即可。
5. **断开**：`magpie nyaterm default`（或 `magpie nyaterm disconnect`）。同样关闭一次 NyaTerm 让还原落盘，再打开就回到之前的默认模型。

---

## 常用命令

| 操作 | 命令 |
| :--- | :--- |
| **安装前体检** | `node tools/doctor.mjs`（加 `--json` 输出 JSON；加 `--build` 自动编译缺失的桥接器） |
| **安装插件（GitHub）** | `magpie plugin add --yes github:ccyylhj/magpie-agent-nyaterm` |
| **查看已检测到的 agent** | `magpie ls` |
| **查看 NyaTerm 模型列表** | `magpie models nyaterm` |
| **查看 / 切换 NyaTerm 模型** | `magpie nyaterm` / `magpie nyaterm <provider/model>` |
| **断开并还原** | `magpie nyaterm default` 或 `magpie nyaterm disconnect` |
| **重新编译 Rust 桥接器** | `npm run build:bridge`（需要本机装有 Rust / cargo） |
| **运行测试** | `npm test`（需要 Node ≥ 22.5；集成测试会自动用真实 `redb` 测加锁与还原） |

---

## 架构

与 `magpie-agent-dbx` 一样拆成两段，解决 Magpie 沙箱限制和 NyaTerm redb 独占锁 + 密钥加密问题：

```text
index.mjs 加载时（Magpie Bun 插件宿主）
    │  解析 NyaTerm 数据目录（NYATERM_DATA_DIR / location.json / ~/.nyaterm）
    ▼
~/.config/magpie/nyaterm-home  →  真实数据目录（junction/symlink，给 Magpie 做检测）

Magpie Agents 页选中模型
    │
    ▼
nyaterm.agent.mjs（Magpie moejs 沙箱，纯 JS 无 Node API）
    │  connect() 返回 gateway.url / gateway.key / models，Magpie 写入 model
    ▼
~/.config/magpie/nyaterm-agent.json（只写这一个 JSON 桥接文件）
    │
    ▼
index.mjs（Bun 插件宿主，约 2s 轮询一次，busy 防重入）
    │  1. 调用 bin/nyaterm-redb-*（Rust redb 4.3.0 小程序）
    │  2. 尝试非阻塞打开 nyaterm.redb：
    │     ├─ 被 NyaTerm 锁住 → 延后（sync-deferred），NyaTerm 退出后自动补写
    │     └─ 空闲 → 读取 settings/default、master key token
    │  3. 用 NyaTerm CredentialCrypto 算法 AES-256-GCM 加密 gateway.key
    │  4. 写入 ai.provider_credentials(id=magpie)、ai.models(credential_id=magpie)、ai.default_model_id
    │     同一事务内写入 master key token（若库中尚无）与 sync_v4 云同步日志
    ▼
重新打开 NyaTerm 后从 nyaterm.redb 加载
    ▼
本地 Magpie 网关  http://127.0.0.1:3425/v1/chat/completions
```

### 写入 NyaTerm 的配置形状

- `provider_credentials` 中 `id = "magpie"`：
  - `provider_kind: "openai_compatible"`，`api_protocol: "openai_compatible"`，`api_format: "chat_completions"`
  - `base_url`: Magpie 的 `/v1`（如 `http://127.0.0.1:3425/v1`，NyaTerm 会拼成 `.../v1/chat/completions`）
  - `api_key`: **加密后的** `gateway.key`（Magpie 为 NyaTerm 分配的 key）
  - `enabled: true`
- `models` 中 `credential_id = "magpie"` 的模型：
  - `id: "magpie:<模型id>"`（与 NyaTerm `ai_model_id_for_credential` 一致），`name: "<模型id>"`（线上请求的 model 名）
  - `backend: "genai"`，`source: "manual"`，`provider_kind: "openai_compatible"`，`enabled: true`
  - `supported_reasoning_efforts`: 过滤为 NyaTerm 支持的 `none/minimal/low/medium/high/xhigh/max/ultra`
- `default_model_id`: 设为 `"magpie:<选中的模型id>"`（NyaTerm `normalize_ai_settings` 校验它存在且启用，因此启动时不会覆盖）。

### 断开时

删除 `id = "magpie"` 的 provider 和 `credential_id = "magpie"` 的模型，把首次连接前的 `default_model_id` 还原回去（若你连接期间手动改成了非 Magpie 的模型则保留你的新选择），并删除状态文件 `~/.config/magpie/.magpie-nyaterm-state.json`。已在 `nyaterm.redb` 里创建过的 master key token 会保留（它本身也是其他连接密码共用的主密钥）。

---

## 跨平台与自行编译桥接器

仓库已内置 Windows x64 预编译桥接器 `bin/nyaterm-redb-win32-x64.exe`（约 1 MB，release 已 strip + LTO）。

- **macOS / Linux 用户**：
  1. 本机装有 Rust（cargo）时，插件首次需要写库会**自动执行 `cargo build --release`** 并把二进制放到 `~/.config/magpie/nyaterm-bin/`（也可手动 `npm run build:bridge` 放到包内 `bin/`）。
  2. 或者直接用本仓库附带的 GitHub Actions（`.github/workflows/build-binaries.yml`）一键构建四个平台的预编译二进制（Windows x64、macOS arm64、macOS x64、Linux x64）并发到 Release。
  3. 也可设置环境变量 `NYATERM_BRIDGE_BIN=/path/to/nyaterm-redb` 指定外部桥接器路径。
- **数据目录识别细节**：已支持 NyaTerm 自定义数据目录（`location.json` 指针、`NYATERM_DATA_DIR`）和便携版密钥文件（`<dataDir>/config/portable.key`）。若使用便携版（exe 旁有 `nyaterm-portable` 标记），建议给 Magpie 进程设置 `NYATERM_DATA_DIR` 指向便携版的 `data` 目录。

---

## 故障排查

- **`magpie ls` 没有 NyaTerm**：先跑 `node tools/doctor.mjs`；确认 `nyaterm.redb` 存在；让 Magpie 插件宿主跑起来（打开 Magpie 窗口或 `magpie tui`）以创建 `~/.config/magpie/nyaterm-home` 链接。
- **Magpie 里选了模型但 NyaTerm 里没生效**：确认你**关闭并重新打开**了 NyaTerm。NyaTerm 开着时数据库被独占锁死，插件是等它退出后写入的；NyaTerm 重新启动时才从 `nyaterm.redb` 读取 AI 配置。
- **NyaTerm 开着改了半天 AI 设置**：NyaTerm 运行期间在设置页保存配置会直接覆盖它内存里的 `ai` 到库中，所以建议先选 Magpie 模型、关闭 NyaTerm 让桥接器写入、再打开 NyaTerm 使用。
- **断开请用**：`magpie nyaterm default` 或 `magpie nyaterm disconnect`，并关闭一次 NyaTerm。不要手动强删或强写运行中的 `nyaterm.redb`（可能损坏数据库）。

---

## 许可

MIT。桥接器只依赖 crates.io 上的 `redb`（MIT）与 `serde` / `serde_json`（MIT/Apache-2.0），未内嵌或修改 NyaTerm 源码。
