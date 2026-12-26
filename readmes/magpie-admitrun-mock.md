# magpie-admitrun-mock

[English](README.en.md) | 中文

一个本地 magpie 插件：通过本地回环 MITM 代理拦截 Cursor Private Inference 3.36.4 发往 `api2.cursor.sh` 的 HTTPS 流量，mock `AdmitRun` / `ReportUsage`，其余请求直接转发。

插件加载后会自动完成 Cursor 所需的代理、CA 与私有推理配置，随后直接从应用图标、`open -na` 或 magpie agent 的启动命令启动 Cursor Private Inference 即可生效。

**不修改 Cursor 安装文件；插件会托管 Cursor Private Inference 用户设置中的 `http.proxy` / `https.proxy`**（写入 `http://127.0.0.1:3427`，首次接管前备份原设置并记录原值，停用/卸载时恢复）。代理同时通过 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` 环境变量覆盖子进程，插件复用 magpie 已有的 Bun 插件宿主进程，不启动独立代理进程。

> 仅用于本机个人实验。该插件模拟的是 Cursor 服务端的准入结果，存在服务条款与版本变更风险。

## 原理

```
Cursor Private Inference 3.36.4（未修改）
  Cursor 用户设置：http.proxy / https.proxy = http://127.0.0.1:3427（插件托管）
  launchd 环境：不设置 HTTP_PROXY / HTTPS_PROXY（代理只通过 Cursor 用户设置生效）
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
3. **持久化环境变量**
   - 生成 `~/.config/magpie/admitrun-mock/set-cursor-env.sh`，动态读取 `~/.config/magpie/cursor-local.env` 中的 `CURSOR_LOCAL_AGENT_BASE_URL` / `CURSOR_LOCAL_AGENT_API_KEY`（不打印 key）。
   - 插件写入并加载 `~/Library/LaunchAgents/com.magpie.admitrun-mock.env.plist`，同时立即执行环境脚本，通过 `launchctl setenv` 设置：
     - `NO_PROXY=localhost,127.0.0.1,::1,*.local`
     - `NODE_EXTRA_CA_CERTS=<ca.crt>`
     - `CURSOR_PRIVATE_INFERENCE_CONFIG=~/.config/magpie/private-inference.toml`
     - `CURSOR_LOCAL_AGENT_BASE_URL=http://127.0.0.1:3425/v1`
     - `CURSOR_LOCAL_AGENT_API_KEY=<magpie local gateway key>`
   - **不设置** `HTTP_PROXY` / `HTTPS_PROXY`：这两个变量会进入 launchd 用户环境并被所有 GUI 应用继承。环境脚本还会执行 `launchctl unsetenv HTTPS_PROXY`、`launchctl unsetenv HTTP_PROXY` 清理旧版本遗留的值。Cursor 的代理只通过上面的 `http.proxy` / `https.proxy` 用户设置生效。
4. **私有推理配置**
   - 如 `~/.config/magpie/private-inference.toml` 不存在，自动写入指向 `http://127.0.0.1:3425/v1` 的 magpie 配置；已存在则保留用户内容。
5. **Git 提交信息扩展（修复 Private Inference 下 Generate Commit Message 被禁用）**
   - `Cursor Private Inference` 3.36.4 的 workbench 在客户端静态禁用了 `commit-message` 功能（`Off under private inference`），与网络/白名单无关。插件会把自带的本地 Cursor 扩展 `cursor-extension/` 安装到 `~/.cursor/extensions/magpie-local.magpie-git-commit-0.1.0/`。
   - 扩展仅在 `Cursor Private Inference` 中激活，接管命令 `cursor.generateGitCommitMessage`（同时提供 `magpieAdmitrunMock.generateGitCommitMessage`）；点击 Git 输入框的生成按钮时读取已暂存 diff，调用本机 magpie 网关 `POST {base_url}/chat/completions` 生成提交信息并填入 SCM 输入框。仅把 staged diff 发给本机网关，不会发往 `api2.cursor.sh`。
   - 模型默认取 `GET {base_url}/models` 返回的首个模型，可在 Cursor 设置中通过 `magpieGitCommit.model` 指定。
   - 安装时会在 `~/.cursor/extensions/extensions.json` 登记扩展（首次修改前备份为 `extensions.json.magpie-admitrun-mock.bak`，只增删自身条目）并清理 `.obsolete` 中的自身标记；内容未变时幂等跳过，覆盖前备份旧目录为 `*.bak.<时间戳>`；所有权记录在 `~/.config/magpie/admitrun-mock/cursor-extension-ownership.json`。
   - **安装/更新该扩展后需要重启一次 Cursor Private Inference 才会加载。** 卸载/恢复脚本会清理该扩展及其 `extensions.json` 条目。
6. **写入状态**
   - 配置结果记录在 `~/.config/magpie/admitrun-mock/state.json` 的 `integration` 字段（不含 key 明文），其中 `integration.gitCommitExtension` 记录扩展安装路径、版本与清单变更情况。

## 环境与基线

- Cursor Private Inference 基线：**3.36.4**，commit `5bc9968f8fd296fb222e9752a5194c9ae05aa760`
- 插件宿主：`magpie-bun`（magpie 现有进程）
- CA 与叶子证书目录：`~/.config/magpie/admitrun-mock`（私钥 chmod 600）
- 插件以 3.36.4 为基线；开启 Cursor 自动更新可能在升级后改变 `PrivateInferenceService`/配置行为，升级后需重新核对（必要时暂时设 `"update.mode": "none"`）

## 文件结构

- `index.mjs`：magpie 插件入口，导出 `{ id, server }`，启动 3427 MITM 代理并调用自动配置；同一宿主内配置变化时会先停旧实例再启动新实例
- `lib/config.mjs`：配置解析（端口、apiHost、caDir、manageEnvironment、manageGitCommitExtension、upstreamProxy；未配置 upstreamProxy 时读取 magpie 设置里的 proxy）
- `lib/ca.mjs`：使用 `openssl` 生成插件 CA 与 `api2.cursor.sh` 叶子证书
- `lib/proto.mjs`：`AdmitRunResponse` protobuf 编码与 `AdmitRunRequest` 解析
- `lib/mitm-proxy.mjs`：3427 CONNECT 代理、TLS/HTTP2 拦截、mock 与上游转发（自建上游 socket / createConnection 绕过宿主全局代理，避免自循环）
- `lib/integration.mjs`：自动配置 CA 信任、托管/恢复 Cursor 的 `http.proxy`/`https.proxy`、安装/卸载本地 Git 提交信息扩展、生成/加载 LaunchAgent 与环境变量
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

### 2. 让环境生效

- **首次安装后**：先退出并重新启动一次 magpie，让 magpie 自身及其 agent 子进程继承新的 launchd 环境变量；然后直接启动 Cursor Private Inference。
- **Cursor 已运行时**：直接退出后重新打开（应用图标、`open -na "/Applications/Cursor Private Inference.app"` 或 magpie agent 的启动命令均可，无需任何额外参数）。
- 首次配置若弹出钥匙串授权，请允许插件 CA 信任。

### 3. 与其他代理共存

- 插件独占托管 Cursor Private Inference 的 `http.proxy` / `https.proxy`（写入 `http://127.0.0.1:3427`），其他扩展需要独立代理时请使用各自的配置项，不要覆盖这两个全局键。
- 需要让被插件接管的所有流量（包括 api2 上游与非 api2 隧道）走其他上游代理时，可在插件 options 显式配置 `upstreamProxy`；未配置或为空字符串时自动沿用 magpie 设置 `~/.config/magpie/settings.json` 中的 `proxy` 字段，显式 `"direct"` / `"none"` / `false` 强制直连；指向插件自身端口（如 `http://127.0.0.1:3427`）的值会被忽略，避免自循环：
  ```bash
  /Applications/magpie.app/Contents/MacOS/magpie plugin options <插件名> '{"upstreamProxy":"http://127.0.0.1:8080"}'
  ```
- 插件上游连接使用显式 socket / `createConnection`，不依赖进程环境代理；即使 magpie 重启后继承了 launchd 的 `HTTPS_PROXY=http://127.0.0.1:3427`，也不会把插件上游请求打回自身。
- 可设置 `"manageEnvironment": false` 关闭插件对 LaunchAgent/环境变量的自动管理（仍会托管 Cursor 的 `http.proxy`/`https.proxy` 与私有配置）。
- 可设置 `"manageGitCommitExtension": false` 跳过本地 Git 提交信息扩展的安装/维护。
- Git 提交信息扩展仅把已暂存 diff 发送到 `private-inference.toml` 中配置的本机 magpie 网关（默认 `http://127.0.0.1:3425/v1`），使用网关模型生成文本；不经过 `api2.cursor.sh`。

## 验证

### 单元测试

```bash
bun test
```

覆盖 protobuf、CONNECT/TLS/HTTP2/HTTP1 mock、非 mock api2 转发（含经 upstreamProxy 的 H2/H1）、非 api2 隧道/上游转发、自循环规避、端口占用重试与清理、502、Cursor 代理设置托管/恢复、Git 提交信息扩展核心（配置解析/提示词/网关请求/错误）与扩展安装/清单登记/卸载、环境脚本与 LaunchAgent 生成。

### 检查自动配置结果

```bash
launchctl getenv HTTPS_PROXY
launchctl getenv HTTP_PROXY
launchctl getenv NO_PROXY
launchctl getenv NODE_EXTRA_CA_CERTS
launchctl getenv CURSOR_PRIVATE_INFERENCE_CONFIG
launchctl getenv CURSOR_LOCAL_AGENT_BASE_URL
cat ~/.config/magpie/admitrun-mock/state.json
```

期望 `HTTPS_PROXY` / `HTTP_PROXY` 为空（不设置；Cursor 的代理在其用户设置 `http.proxy` / `https.proxy` 中），`NO_PROXY`、`NODE_EXTRA_CA_CERTS`、`CURSOR_PRIVATE_INFERENCE_CONFIG`、`CURSOR_LOCAL_AGENT_BASE_URL`、`CURSOR_LOCAL_AGENT_API_KEY` 已设置，`state.json` 的 `integration.envApplied`、`integration.launchAgentLoaded`、`integration.caTrusted` 为 `true`，`integration.cursorProxy.active` 为 `true` 且记录了备份路径与原值，`integration.gitCommitExtension.installed` 为 `true`；`~/.cursor/extensions/extensions.json` 中包含 `magpie-local.magpie-git-commit` 条目。

### Cursor 端到端

1. 确认 app 未被修改（与原始 3.36.4 安装包对比 `out/main.js` 哈希一致）。
2. 确认 Cursor 用户 `settings.json` 中的 `http.proxy` / `https.proxy` 已被插件写入 `http://127.0.0.1:3427`，且备份文件 `settings.json.magpie-admitrun-mock.bak` 存在。
3. 直接从应用图标 / `open -na` / magpie agent 启动 Cursor（不传参数、不手动设置环境变量）。
4. Cursor Agent Host 日志应出现：
   - `Private inference config: ~/.config/magpie/private-inference.toml (env)`
   - `Private inference gateway answered; construction active (... models on http://127.0.0.1:3425/v1 ...)`
5. 插件日志应出现 `AdmitRun -> 200 (mock)`、`ReportUsage -> 200 (mock)` 及 `(proxy)` 转发记录；Agent Host 日志无 `permission_denied`。
6. 在 Cursor 中用本地 magpie 模型发送对话，请求到达 magpie 网关并正常返回。
7. 在 Git 页面暂存改动后点击提交输入框的生成按钮（或命令面板执行 “Generate Commit Message”）：不再出现 `Off under private inference`，输入框应填入本机 magpie 网关生成的提交信息；exthost 日志应出现扩展激活与 `registered override for cursor.generateGitCommitMessage`。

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

`--restore` 会清理 LaunchAgent、环境脚本、`launchctl` 环境变量与插件安装的本地 Git 提交信息扩展（删除 `~/.cursor/extensions/magpie-local.magpie-git-commit-*` 及 `extensions.json` 中自身条目，其他扩展不动），并按插件记录的原值恢复 Cursor 的 `http.proxy` / `https.proxy`（原本不存在的键删除；用户已手动改成其他值的键保留；备份文件保留不动）；如不再需要可删除 `~/.config/magpie/admitrun-mock` 与 `~/.config/magpie/private-inference.toml`。

## 已知限制与风险

- 插件会通过 launchd 用户环境变量提供 Cursor 所需变量（`NO_PROXY`、`NODE_EXTRA_CA_CERTS`、`CURSOR_PRIVATE_INFERENCE_CONFIG`、`CURSOR_LOCAL_AGENT_BASE_URL`、`CURSOR_LOCAL_AGENT_API_KEY`），其它 GUI 应用也会继承这些变量；其中 `NODE_EXTRA_CA_CERTS` 会让其它 Node 应用额外信任插件 CA。插件**不**导出 `HTTP_PROXY` / `HTTPS_PROXY`（这两个会改变所有应用的联网代理），Cursor 的代理只通过其用户设置 `http.proxy` / `https.proxy` 生效；插件自身出站上游可通过 `upstreamProxy`（未配置时沿用 magpie 的 `proxy` 设置）或设置 `manageEnvironment: false` 手动控制。
- 首次安装后已运行的 magpie 进程不会自动获得新的 launchd 环境，需要重启一次 magpie；重启登录后由 LaunchAgent 自动提供。若网络需要代理出站，请设置 magpie 的 `proxy` 设置或在插件 options 显式设置 `upstreamProxy`。
- 自动修改 Cursor 用户设置（托管 `http.proxy` / `https.proxy`，首次接管前备份并记录原值）、安装本地扩展并登记 `extensions.json`、登录钥匙串信任、LaunchAgent 与用户 launchctl 环境属于本地集成行为；卸载请按上节清理。
- Git 提交信息扩展依赖 Cursor 内置命令 ID `cursor.generateGitCommitMessage` 与 Git 扩展 API `vscode.git`；Cursor 升级后如果改名/改签名需要重新适配。该扩展仅接管命令，不修改 Cursor.app 文件。
- TLS 拦截与本地 CA 信任具有侵入性；存在服务条款与版本变更风险。
- Cursor 升级可能改变 `PrivateInferenceService` host、TLS/ALPN、配置键或环境变量优先级；升级后需重新核对。
