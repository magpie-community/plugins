# magpie-admitrun-mock

[English](README.en.md) | 中文

一个本地 magpie 插件：通过本地回环 MITM 代理拦截 Cursor Private Inference 3.36.4 发往 `api2.cursor.sh` 的 HTTPS 流量，mock `AdmitRun` / `ReportUsage`，其余请求直接转发。

插件加载后会自动完成 Cursor 所需的代理、CA 与私有推理配置，并在 `~/Applications/Grok Build Private Inference (magpie).app` 生成一个启动器 App。**用这个启动器启动 Cursor Private Inference**，插件会只给该进程注入私有推理环境变量（不再写入 launchd 全局环境变量，所以不影响同机的 Grok Build 等其它应用）。

**不修改 Cursor 安装文件；插件会托管 Cursor Private Inference 用户设置中的 `http.proxy` / `https.proxy`**（写入 `http://127.0.0.1:3427`，首次接管前备份原设置并记录原值，停用/卸载时恢复）。插件复用 magpie 已有的 Bun 插件宿主进程，不启动独立代理进程。

> 仅用于本机个人实验。该插件模拟的是 Cursor 服务端的准入结果，存在服务条款与版本变更风险。

## 原理

```
Cursor Private Inference（未修改，经启动器 App 启动）
  Cursor 用户设置：http.proxy / https.proxy = http://127.0.0.1:3427（插件托管）
  启动器 App（~/Applications/Grok Build Private Inference (magpie).app）
    仅给 Cursor Private Inference 进程注入（open --env，不写 launchd 全局环境）：
      NO_PROXY = localhost,127.0.0.1,::1,*.local
      NODE_EXTRA_CA_CERTS = ~/.config/magpie/admitrun-mock/ca.crt
      CURSOR_PRIVATE_INFERENCE_CONFIG = ~/.config/magpie/private-inference.toml
      CURSOR_LOCAL_AGENT_BASE_URL = http://127.0.0.1:3425/v1
      CURSOR_LOCAL_AGENT_API_KEY = <magpie local gateway key>
        │  Cursor 自身 HTTP(S)（Chromium + extension host）走插件代理
        ▼
magpie-admitrun-mock（运行在现有 magpie-bun 插件宿主）
  127.0.0.1:3427  HTTP CONNECT 代理
        ├─ CONNECT api2.cursor.sh:443
        │     → 本地 TLS 终止（插件 CA 签发的 api2.cursor.sh 证书）
        │     → HTTP/2 或 HTTP/1.1
        │         ├─ POST /aiserver.v1.PrivateInferenceService/AdmitRun → mock 200 proto
        │         ├─ POST /aiserver.v1.PrivateInferenceService/ReportUsage → mock 200 空 proto
        │         └─ 其他 api2 路径 → 经上游代理转发到 https://api2.cursor.sh
        └─ CONNECT 其他 host / 其他 HTTP 请求 → 经同一上游代理转发（未配置时直连）
          上游代理：options.upstreamProxy 优先；未配置时自动沿用 magpie 设置里的 proxy

Cursor 本地模型对话仍走
  private-inference.toml → magpie gateway 127.0.0.1:3425（noProxy 排除）
```

- `AdmitRunResponse` 返回 `usage_uuid`（protobuf field 1，length-delimited string，`0a 24 <36 字节 UUID>`）和 `prompt_model_metadata`（field 2）：后者包含 `vendor=unknown`、`prompt_version=latest`、`persona=anonymous`、`self_identity_name=<请求的 model_name>`、`agent_mode_configs` 与 `ask_question_config`；否则 Cursor local loop 会报 `Local loop cannot construct prompts for the resolved model: metadata-unavailable`。
- Cursor 客户端使用 Connect unary + 二进制 protobuf，响应必须为 `Content-Type: application/proto`。
- 插件只监听 `127.0.0.1:3427` 一个本地端口。

## 插件自动配置

插件 `server` hook 启动 3427 代理时会自动、幂等完成以下配置（所有失败只记录日志，不破坏已有文件）：

1. **证书与 CA 信任**
   - 在 `~/.config/magpie/admitrun-mock/` 生成插件 CA 与 `api2.cursor.sh` 叶子证书。
   - 通过 `security verify-cert` 校验信任；未信任时自动执行
     `security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db <ca.crt>`（可能弹出钥匙串授权确认）。
2. **托管 Cursor 的 `http.proxy` / `https.proxy`**
   - 首次接管前备份 `~/Library/Application Support/Cursor Private Inference/User/settings.json` 为 `settings.json.magpie-admitrun-mock.bak`，并在 `~/.config/magpie/admitrun-mock/cursor-proxy-ownership.json` 记录这两个键的原值（原本不存在时记为 absent）；`state.json` 的 `integration.cursorProxy` 也记录摘要。
   - 将 `http.proxy`、`https.proxy` 写入 `http://127.0.0.1:3427`（Cursor 主进程/extension host 优先读取这两个设置而非环境变量）。重复启动幂等，只保留首次接管时记录的原值；用户中途改回其他值时会再次占回插件值。
   - 停用/卸载时，仅当当前值仍是插件写入值时恢复原值（原本不存在的键删除）；如果用户已手动改成其他值则不覆盖并记录跳过。
   - 旧版本插件写入的 `http.noProxy` 会继续清理；用户自定义的代理值/其他设置原样保留。
3. **私有推理环境注入（启动器 App，不使用全局 launchd 环境变量）**
   - 生成 `~/Applications/Grok Build Private Inference (magpie).app`（可用 `launcherAppPath` 改启动器路径、`appPath` 指定目标 App），内含 `Contents/MacOS/launch` 启动脚本与复制自目标 App 的图标；所有权记录在 `~/.config/magpie/admitrun-mock/launcher-ownership.json`。
   - 启动脚本运行期读取 `~/.config/magpie/cursor-local.env` 中的 `CURSOR_LOCAL_AGENT_BASE_URL` / `CURSOR_LOCAL_AGENT_API_KEY`（不打印、不落盘 key），检查 `127.0.0.1:3427` 是否监听，然后用 `open -n --env … <目标 App>` 启动，只给该进程注入：
     - `NO_PROXY=localhost,127.0.0.1,::1,*.local`
     - `NODE_EXTRA_CA_CERTS=<ca.crt>`
     - `CURSOR_PRIVATE_INFERENCE_CONFIG=~/.config/magpie/private-inference.toml`
     - `CURSOR_LOCAL_AGENT_BASE_URL=http://127.0.0.1:3425/v1`
     - `CURSOR_LOCAL_AGENT_API_KEY=<magpie local gateway key>`
   - Cursor Private Inference 3.35.4+ 只从被指向的 `private-inference.toml` 读取端点，magpie 只有在它自己能看到该配置时才会持续设置 `CURSOR_LOCAL_AGENT_*`；本插件只把配置路径注入 Cursor 进程，magpie 看不到 `~/.config/magpie/private-inference.toml`，因此 magpie 可能把 `~/.config/magpie/cursor-local.env` 写成空文件。启动脚本因此在 key 为空时会回退：优先使用 `~/.config/magpie/local-key` 时的 `<local-key>-cursor-local`，否则使用 magpie 回环网关自己的 token `magpie-cursor-local`（网关只监听回环并接受任意 token），始终注入非空的 `CURSOR_LOCAL_AGENT_API_KEY`，避免 Cursor 报 `env_key names CURSOR_LOCAL_AGENT_API_KEY, ANTHROPIC_AUTH_TOKEN but none is set`。
   - 若已有未带私有推理变量（或缺少 `CURSOR_LOCAL_AGENT_API_KEY`）的 Cursor Private Inference 实例在运行，启动脚本会先正常退出它再重新启动；若本机 `open` 不支持 `--env`，则回退为带环境变量直接启动 App 可执行文件。
   - **不设置任何 launchd 全局环境变量**：同机的 Grok Build 等其它 Cursor 系应用不再继承 `CURSOR_PRIVATE_INFERENCE_CONFIG` 等变量（这正是 0.1.1 中 Grok Build 报 "Private inference is configured on this device but is not enabled for your team" 的原因）。从 0.1.1 及更早版本升级时，插件会自动 bootout 并删除旧 LaunchAgent `com.magpie.admitrun-mock.env`、删除 `set-cursor-env.sh`，并用 `launchctl unsetenv` 清理插件写入过的全局变量（只清理值属于插件自己的键）。
   - Cursor 的代理仍只通过上面的 `http.proxy` / `https.proxy` 用户设置生效（不设置 `HTTP_PROXY` / `HTTPS_PROXY`）。
4. **私有推理配置**
   - 如 `~/.config/magpie/private-inference.toml` 不存在，自动写入指向 `http://127.0.0.1:3425/v1` 的 magpie 配置；已存在则保留用户内容。
5. **Git 提交信息扩展（修复 Private Inference 下 Generate Commit Message 被禁用）**
   - `Cursor Private Inference` 3.36.4 的 workbench 在客户端静态禁用了 `commit-message` 功能（`Off under private inference`），与网络/白名单无关。插件会把自带的本地 Cursor 扩展 `cursor-extension/` 安装到 `~/.cursor/extensions/magpie-local.magpie-git-commit-0.1.0/`。
   - 扩展仅在 `Cursor Private Inference` 中激活，接管命令 `cursor.generateGitCommitMessage`（同时提供 `magpieAdmitrunMock.generateGitCommitMessage`）；点击 Git 输入框的生成按钮时读取已暂存 diff，调用本机 magpie 网关 `POST {base_url}/chat/completions` 生成提交信息并填入 SCM 输入框。仅把 staged diff 发给本机网关，不会发往 `api2.cursor.sh`。
   - 模型默认取 `GET {base_url}/models` 返回的首个模型，可在 Cursor 设置中通过 `magpieGitCommit.model` 指定。
   - 安装时会在 `~/.cursor/extensions/extensions.json` 登记扩展（首次修改前备份为 `extensions.json.magpie-admitrun-mock.bak`，只增删自身条目）并清理 `.obsolete` 中的自身标记；内容未变时幂等跳过，覆盖前备份旧目录为 `*.bak.<时间戳>`；所有权记录在 `~/.config/magpie/admitrun-mock/cursor-extension-ownership.json`。
   - **安装/更新该扩展后需要重启一次 Cursor Private Inference 才会加载。** 卸载/恢复脚本会清理该扩展及其 `extensions.json` 条目。
6. **写入状态**
   - 配置结果记录在 `~/.config/magpie/admitrun-mock/state.json` 的 `integration` 字段（不含 key 明文），其中 `integration.gitCommitExtension` 记录扩展安装路径、版本与清单变更情况；`integration.launcher` 记录启动器 App 路径与是否安装，`integration.legacyEnvCleaned` / `legacyEnvUnset` 记录旧版全局环境变量的清理结果。

## 环境与基线

- Cursor Private Inference 基线：**3.36.4**，commit `5bc9968f8fd296fb222e9752a5194c9ae05aa760`
- 插件宿主：`magpie-bun`（magpie 现有进程）
- CA 与叶子证书目录：`~/.config/magpie/admitrun-mock`（私钥 chmod 600）
- 插件以 3.36.4 为基线；开启 Cursor 自动更新可能在升级后改变 `PrivateInferenceService`/配置行为，升级后需重新核对（必要时暂时设 `"update.mode": "none"`）

## 文件结构

- `index.mjs`：magpie 插件入口，导出 `{ id, server }`，启动 3427 MITM 代理并调用自动配置；同一宿主内配置变化时会先停旧实例再启动新实例
- `lib/config.mjs`：配置解析（端口、apiHost、caDir、manageLauncher / 兼容旧 manageEnvironment、launcherAppPath、appPath、manageGitCommitExtension、upstreamProxy；未配置 upstreamProxy 时读取 magpie 设置里的 proxy）
- `lib/ca.mjs`：使用 `openssl` 生成插件 CA 与 `api2.cursor.sh` 叶子证书
- `lib/proto.mjs`：`AdmitRunResponse` protobuf 编码与 `AdmitRunRequest` 解析
- `lib/mitm-proxy.mjs`：3427 CONNECT 代理、TLS/HTTP2 拦截、mock 与上游转发（自建上游 socket / createConnection 绕过宿主全局代理，避免自循环）
- `lib/integration.mjs`：自动配置 CA 信任、托管/恢复 Cursor 的 `http.proxy`/`https.proxy`、安装/卸载本地 Git 提交信息扩展、生成启动器 App、清理旧版 launchd 全局环境变量
- `cursor-extension/`：随插件安装的本地 Cursor 扩展（`package.json`、`extension.js`、`lib/commit-message.cjs`），修复 Private Inference 下 Generate Commit Message 被客户端门禁禁用的问题
- `page/index.html`：magpie 插件说明页
- `config/private-inference.toml`：指向 magpie 的私有推理配置模板
- `scripts/init-ca.sh`、`scripts/install-ca.sh`、`scripts/launch-cursor.sh`：可选调试/应急脚本（主流程不依赖）
- `test/`：`bun test` 单元测试

## 安装与启动

### 1. 安装并启用插件

```bash
/Applications/magpie.app/Contents/MacOS/magpie plugin add "$(pwd)"
```

确认插件已启用（magpie 的 Plugins 页面或 `magpie plugin list`）。插件启动后自动完成上述配置并监听 `127.0.0.1:3427`，同时安装/更新本地 Git 提交信息扩展（安装或更新后需重启一次 Cursor Private Inference 才会加载该扩展）。

### 2. 启动方式

- 用生成的启动器 App 启动 Cursor Private Inference：`open -na "$HOME/Applications/Grok Build Private Inference (magpie).app"`（也可从 Finder / Spotlight 点击该启动器，或拖到 Dock）。
- 之前已经打开的 Cursor Private Inference 需退出一次；之后都用启动器启动。**直接点 `/Applications/Cursor Private Inference.app` 原图标不会注入 magpie 的私有推理配置**（这是为不影响同机 Grok Build 而做的取舍）。
- 首次配置若弹出钥匙串授权，请允许插件 CA 信任。
- 从 0.1.1 及更早版本升级：插件启动时会自动清理旧的 launchd 全局环境变量与 LaunchAgent，无需手动操作；升级后退出并重新打开 Grok Build（让旧进程不再带着旧变量）即可。

### 3. 与其他代理共存

- 插件独占托管 Cursor Private Inference 的 `http.proxy` / `https.proxy`（写入 `http://127.0.0.1:3427`），其他扩展需要独立代理时请使用各自的配置项，不要覆盖这两个全局键。
- 需要让被插件接管的所有流量（包括 api2 上游与非 api2 隧道）走其他上游代理时，可在插件 options 显式配置 `upstreamProxy`；未配置或为空字符串时自动沿用 magpie 设置 `~/.config/magpie/settings.json` 中的 `proxy` 字段，显式 `"direct"` / `"none"` / `false` 强制直连；指向插件自身端口（如 `http://127.0.0.1:3427`）的值会被忽略，避免自循环：
  ```bash
  /Applications/magpie.app/Contents/MacOS/magpie plugin options <插件名> '{"upstreamProxy":"http://127.0.0.1:8080"}'
  ```
- 插件上游连接使用显式 socket / `createConnection`，不依赖进程环境代理；即使 magpie 重启后继承了 launchd 的 `HTTPS_PROXY=http://127.0.0.1:3427`，也不会把插件上游请求打回自身。
- 可设置 `"manageLauncher": false`（或旧选项 `"manageEnvironment": false`）关闭启动器 App 的生成与维护（仍会托管 Cursor 的 `http.proxy`/`https.proxy` 与私有配置）；`"launcherAppPath"` 可改启动器 App 路径（默认 `~/Applications/Grok Build Private Inference (magpie).app`），`"appPath"` 可指定目标 App（默认 `/Applications/Cursor Private Inference.app`）。
- 可设置 `"manageGitCommitExtension": false` 跳过本地 Git 提交信息扩展的安装/维护。
- Git 提交信息扩展仅把已暂存 diff 发送到 `private-inference.toml` 中配置的本机 magpie 网关（默认 `http://127.0.0.1:3425/v1`），使用网关模型生成文本；不经过 `api2.cursor.sh`。

## 验证

### 单元测试

```bash
bun test
```

覆盖 protobuf、CONNECT/TLS/HTTP2/HTTP1 mock、非 mock api2 转发（含经 upstreamProxy 的 H2/H1）、非 api2 隧道/上游转发、自循环规避、端口占用重试与清理、502、Cursor 代理设置托管/恢复、Git 提交信息扩展核心（配置解析/提示词/网关请求/错误）与扩展安装/清单登记/卸载、启动器 App 生成、旧版 launchd 全局环境清理。

### 检查自动配置结果

```bash
launchctl getenv HTTPS_PROXY
launchctl getenv HTTP_PROXY
launchctl getenv NO_PROXY
launchctl getenv NODE_EXTRA_CA_CERTS
launchctl getenv CURSOR_PRIVATE_INFERENCE_CONFIG
launchctl getenv CURSOR_LOCAL_AGENT_BASE_URL
ls -l "$HOME/Applications/Grok Build Private Inference (magpie).app/Contents/MacOS/launch"
cat ~/.config/magpie/admitrun-mock/launcher-ownership.json
cat ~/.config/magpie/admitrun-mock/state.json
```

期望 `launchctl getenv` 的上述变量全部为空（0.1.2 不再写 launchd 全局环境变量；旧 0.1.1 的 `set-cursor-env.sh` 与 LaunchAgent `com.magpie.admitrun-mock.env.plist` 已删除），`state.json` 的 `integration.launcher.installed`、`integration.caTrusted` 为 `true`，`integration.cursorProxy.active` 为 `true` 且记录了备份路径与原值，`integration.gitCommitExtension.installed` 为 `true`（从 0.1.1 升级时 `integration.legacyEnvCleaned` 为 `true` 并列出被清理的键）；`~/.cursor/extensions/extensions.json` 中包含 `magpie-local.magpie-git-commit` 条目。

### Cursor 端到端

1. 确认 app 未被修改（与原始 3.36.4 安装包对比 `out/main.js` 哈希一致）。
2. 确认 Cursor 用户 `settings.json` 中的 `http.proxy` / `https.proxy` 已被插件写入 `http://127.0.0.1:3427`，且备份文件 `settings.json.magpie-admitrun-mock.bak` 存在。
3. 用启动器 App 启动 Cursor Private Inference：`open -na "$HOME/Applications/Grok Build Private Inference (magpie).app"`。
4. 确认变量只在该进程：`ps eww -p $(pgrep -x "Cursor Private Inference" | head -1)` 含 `CURSOR_PRIVATE_INFERENCE_CONFIG=…`、`NODE_EXTRA_CA_CERTS=…`、`CURSOR_LOCAL_AGENT_BASE_URL=…`；同时 `launchctl getenv CURSOR_PRIVATE_INFERENCE_CONFIG` 为空；正常启动 Grok Build（`open -na "/Applications/Grok Build.app"`）后其进程（`grok-agents` daemon）不含这些变量，`~/.grok/agent-host-daemon/daemon.log` 不出现 `Private inference config:` 与 `private-inference-disabled-for-team`。
5. Cursor Agent Host 日志应出现：
   - `Private inference config: ~/.config/magpie/private-inference.toml (env)`
   - `Private inference gateway answered; construction active (... models on http://127.0.0.1:3425/v1 ...)`
6. 插件日志应出现 `AdmitRun -> 200 (mock)`、`ReportUsage -> 200 (mock)` 及 `(proxy)` 转发记录；Agent Host 日志无 `permission_denied`。
7. 在 Cursor 中用本地 magpie 模型发送对话，请求到达 magpie 网关并正常返回。
8. 在 Git 页面暂存改动后点击提交输入框的生成按钮（或命令面板执行 “Generate Commit Message”）：不再出现 `Off under private inference`，输入框应填入本机 magpie 网关生成的提交信息；exthost 日志应出现扩展激活与 `registered override for cursor.generateGitCommitMessage`。

### 单独调试（可选）

```bash
# 仅启动代理（不运行 magpie 插件宿主）
PROXY_PORT=3427 bun scripts/standalone.mjs

# 调试用一次性启动器（设置临时环境，不改任何持久配置）
./scripts/launch-cursor.sh
```

## 卸载与回退

停用 magpie 插件后执行：

```bash
./scripts/launch-cursor.sh --restore
./scripts/install-ca.sh --uninstall
```

`--restore` 会清理 LaunchAgent、环境脚本、`launchctl` 环境变量、插件生成的启动器 App（`~/Applications/Grok Build Private Inference (magpie).app`）与插件安装的本地 Git 提交信息扩展（删除 `~/.cursor/extensions/magpie-local.magpie-git-commit-*` 及 `extensions.json` 中自身条目，其他扩展不动），并按插件记录的原值恢复 Cursor 的 `http.proxy` / `https.proxy`（原本不存在的键删除；用户已手动改成其他值的键保留；备份文件保留不动）；如不再需要可删除 `~/.config/magpie/admitrun-mock` 与 `~/.config/magpie/private-inference.toml`。

## 已知限制与风险

- 私有推理环境变量（`NO_PROXY`、`NODE_EXTRA_CA_CERTS`、`CURSOR_PRIVATE_INFERENCE_CONFIG`、`CURSOR_LOCAL_AGENT_BASE_URL`、`CURSOR_LOCAL_AGENT_API_KEY`）只通过启动器 App 在启动时注入到 Cursor Private Inference 进程（`open --env`），不写入 launchd 用户环境；因此必须用启动器启动 Cursor Private Inference（直接点原 `/Applications/Cursor Private Inference.app` 图标不会带这些变量）。同机的 Grok Build 等其它应用不受影响。插件不导出 `HTTP_PROXY` / `HTTPS_PROXY`，Cursor 的代理只通过其用户设置 `http.proxy` / `https.proxy` 生效；插件自身出站上游可通过 `upstreamProxy`（未配置时沿用 magpie 的 `proxy` 设置）控制。
- 从 0.1.1 及更早版本升级时，插件会自动清理旧的 LaunchAgent 与 launchd 全局变量（仅清理属于插件的值）；已在运行的 Grok Build / Cursor Private Inference 进程需要退出重开才能摆脱旧进程环境。若网络需要代理出站，请设置 magpie 的 `proxy` 设置或在插件 options 显式设置 `upstreamProxy`。
- 自动修改 Cursor 用户设置（托管 `http.proxy` / `https.proxy`，首次接管前备份并记录原值）、安装本地扩展并登记 `extensions.json`、登录钥匙串信任、生成启动器 App 属于本地集成行为；卸载请按上节清理。
- Git 提交信息扩展依赖 Cursor 内置命令 ID `cursor.generateGitCommitMessage` 与 Git 扩展 API `vscode.git`；Cursor 升级后如果改名/改签名需要重新适配。该扩展仅接管命令，不修改 Cursor.app 文件。
- TLS 拦截与本地 CA 信任具有侵入性；存在服务条款与版本变更风险。
- Cursor 升级可能改变 `PrivateInferenceService` host、TLS/ALPN、配置键或环境变量优先级；升级后需重新核对。
