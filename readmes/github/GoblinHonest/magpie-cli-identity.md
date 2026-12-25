# magpie-cli-identity

一个 Magpie 社区 **Provider 插件包**（Bun plugin host，OpenCode v1 插件形态），在一个包里注册 **6 个互相独立的 CLI 画像供应商卡片**，把普通中转站/API 请求包装成对应官方 CLI 的请求头与请求体指纹，用来解决部分供应商只放行指定客户端（如 `403 client_not_allowed`、“仅支持最新 Claude Code / Codex / Gemini CLI 客户端使用”）的问题。

参考实现：

- **CLIProxyAPI（CPA）**：Claude Code / Codex 等客户端的请求头、请求体字段、billing `cc_version` 3 位指纹与 `cch` xxHash64 签名算法。
- **Aether**：CLI 版本画像与请求热路径解耦——后台定时从 npm / 官方 stable 通道拉取最新版本，严格校验包名、semver 与同版本平台包后才原子替换内存版本并落盘缓存；校验失败或网络失败保留旧版本，**请求路径从不发版本查询请求、从不阻塞**。

## 为什么用 Provider 插件（`loader().fetch`）而不是纯 moejs 中间件

Magpie 的 JS 网关中间件（moejs）`onRequest` / `onProvider` 只能改请求体，拿不到也改不了发往上游的 HTTP 请求头；而 Magpie 核心只在客户端本来就是 Claude Code 时才透传 `claude-cli/*`、`x-stainless-*` 等头。

Provider 插件的 `auth.loader().fetch` 在 Bun 进程里直接发出上游 HTTP 请求，**请求头、请求体、URL 路径与鉴权方式都能完整重写**，同时覆盖：

- 网关正常转发（Chat / Responses / Anthropic Messages / Gemini 客户端协议会自动翻译到该供应商声明的上游协议）；
- Providers 页面的「Test / 测试」探针与模型测试。

## 六个供应商卡片

| 卡片名称（中文） | Provider ID | 声明 `npm` / 上游协议 | 出站端点（相对于 Base URL） | 默认 Base URL | 版本画像来源 |
| --- | --- | --- | --- | --- | --- |
| Claude Code 画像中转 | `claude-code-relay` | `@ai-sdk/anthropic` → Anthropic Messages | `<root>/v1/messages` | `https://api.anthropic.com/v1` | npm `@anthropic-ai/claude-code`（校验 8 个平台包一致），内置 `2.1.354` |
| Codex CLI 画像中转 | `codex-cli-relay` | `@ai-sdk/openai` → OpenAI Responses | `<base>/responses` | `https://chatgpt.com/backend-api/codex` | npm `@openai/codex`（校验 6 个 npm-alias 平台包一致），内置 `0.180.0` |
| Gemini CLI 画像中转 | `gemini-cli-relay` | `@ai-sdk/google` → Code Assist | `<root>/v1internal:streamGenerateContent?alt=sse` | `https://cloudcode-pa.googleapis.com` | npm `@google/gemini-cli`（纯 JS 包），内置 `0.74.1` |
| Antigravity 画像中转 | `antigravity-cli-relay` | `@ai-sdk/google` → Code Assist | `<root>/v1internal:streamGenerateContent?alt=sse` | `https://cloudcode-pa.googleapis.com` | Antigravity IDE 不走 npm，固定模板 `4.3.0`（可用 `profiles.antigravity.cliVersion` 改） |
| Grok CLI 画像中转 | `grok-cli-relay` | `@ai-sdk/openai` → OpenAI Responses | `<base>/responses` | `https://cli-chat-proxy.grok.com/v1` | `https://x.ai/cli/stable` 优先，回退 npm `@xai-official/grok`（6 平台包校验），内置 `1.0.116` |
| OpenCode CLI 画像中转 | `opencode-cli-relay` | `@ai-sdk/openai-compatible` → Chat Completions | `<base>/chat/completions` | `https://opencode.ai/zen/v1` | `https://opencode.ai/update/api/latest/cli/npm` 优先（最低 `2.4.4`），回退 npm `@opencode/cli`，内置 `2.6.7` |

各画像要点：

- **Claude Code**：`User-Agent: claude-cli/<ver> (external, cli)`、`x-app: cli`、全套 `x-stainless-*`、按模型与请求内容动态排序的 `anthropic-beta`、system 注入 billing block（`cc_version=<ver>.<3hex>; cc_entrypoint=cli; cch=<5hex>`）与 Claude Code 身份块、迁移原 system、`metadata.user_id`、固定首日期的 `currentDate` reminder。默认 `passthrough: true` 与 `deferredTools: true`（可分别用 `passthrough: false` / `deferredTools: false` 关闭）。默认 API Key 只用 `x-api-key` 头发送；`authHeader: "bearer"` 时只发 `Authorization: Bearer`（不会同时残留 `x-api-key`）。普通 API Key **默认不带** `oauth-2025-04-20` beta（对齐 CPA "OAuth credentials only" 规则；确为 OAuth 凭据时可设 `oauthBetas: true`）。非 `count_tokens` 请求默认补 `stream: true`，显式 `stream: false` 的请求保留非流式并配 `accept: application/json`。
- **Codex CLI**：`originator: codex_cli_rs`、`User-Agent: codex_cli_rs/<ver> (Mac OS 26.5.2; arm64) Apple_Terminal/455`、`version`、`session-id` / `thread-id` / `x-client-request-id` / `x-codex-window-id` / `x-codex-routing-hint`；body 设 `store: false`、`stream: true`、去掉 `max_output_tokens`/采样参数、`service_tier: fast→priority`、`prompt_cache_key` 与 `client_metadata.x-codex-installation-id`。**上游必须是支持 Responses 协议且接受 `stream: true` 的中转**（官方 Codex 后端或兼容中转）。
- **Gemini CLI / Antigravity**：请求体包装为 Code Assist 外层信封 `{model, request, ...}`（Gemini CLI 带 `user_prompt_id`、`session_id`；Antigravity 带 `userAgent: vscode/1.X.X (Antigravity/<ver>)`、`requestId` 及 `x-client-name` / `x-client-version` / `x-vscode-sessionid` 头）。上游返回标准 Code Assist SSE（`data: {"response":{...}}`）或裸 Gemini SSE chunk 均可被 magpie 解码。若中转要求 `x-goog-api-key` 头，设 `authHeader: "x-goog-api-key"`。Gemini/Antigravity 官方端点通常要求 OAuth token 或已开通 Code Assist 的中转 key，普通 AI Studio key 不一定适用。
- **Grok CLI**：`User-Agent: xai-grok-workspace/<ver>`、`x-grok-client-version`、`x-xai-token-auth: xai-grok-cli`、`x-grok-client-identifier: grok-shell`，Responses 请求体带 `store:false`、`stream:true`、`prompt_cache_key`。**上游需支持 Responses 协议**。
- **OpenCode CLI**：`User-Agent: opencode/latest/<ver>/cli`、`x-opencode-client: cli`、`x-opencode-project`、`x-opencode-session-id` / `x-session-affinity`、`b3` / `traceparent`；目标 URL 含 `opencode.ai` 时按 OpenCode 2.4.3+ 行为 gzip 压缩请求体（`content-encoding: gzip`），其它自建中转默认不压缩以免不兼容（`gzip` option 只控制总开关）。

## 安装与使用

```bash
# 从 GitHub 安装（推荐）
magpie plugin add github:GoblinHonest/magpie-cli-identity

# 或在 Magpie 窗口 Plugins → Discover → Unofficial, on GitHub 中搜索 CLI Identity 安装
# 本地开发目录安装：
# magpie plugin add C:\Users\asus\magpie-plugins\magpie-cli-identity
```

安装后：

1. 打开 Magpie 窗口 **Providers（供应商）** 页，会出现上面 6 个独立供应商（只会列出你添加过账号的那几个）。
2. 给要用的卡片添加 API Key 账号：除了 API Key 外，按提示填写**上游 Base URL**（支持裸域名自动补 `/v1`（OpenAI 系）或 `/v1`（Claude 系），也可带子路径如 `/backend-api/codex`）。同一卡片可加多个不同 Key/Base URL 的账号；插件通过 `auth.same` 按「Key + 归一化 Base URL」判重，**同一个 Key 配两个不同 Base URL 不会被合并覆盖**。

会话一致性与后台任务：
- 插件通过 `chat.headers` 把 Magpie 的会话 ID 以内部头桥接进 `fetch`，出站前剥掉；Codex 画像据此统一 `session-id` / `thread-id` / `x-codex-window-id` / `prompt_cache_key` / `client_metadata.x-codex-window-id`，多轮对话缓存归属一致。
- Prompt cache：调用方经 Anthropic Messages 传入的 `cache_control`（含 `ttl: "1h"`）以及 Magpie 为 Chat/Responses 翻译补上的缓存断点都会原样保留；请求里已有调用方标记时，插件不再给注入的 Claude Code 身份块追加断点，避免触发 Anthropic 的「最多 4 个 `cache_control`」上限和「`1h` 不能排在 `5m` 之后」顺序校验。只有调用方完全没有缓存标记时，才默认给身份块加 5 分钟标记。
- 版本刷新器按需启动：只有某张卡片真正发生请求（`loader`）或手动刷新模型时，它对应的 `VersionManager` 才会启动后台定时轮询；仅仅安装插件不会同时打 5 家 npm/stable 接口。
- 6 张卡片**没有任何写死的预置模型**：添加账号后插件直接请求中转站的 `/models` 接口（Anthropic 走 `<base>/models`，OpenAI 系走 `<base>/models`），上游返回什么模型 ID 和名称就原样显示什么（包括上游带 `group/…` 或 `<provider>/…` 前缀的 ID，不做重命名或模拟）。拉取请求不带 `anthropic-version` 或 `claude-cli/` UA，避免触发上游 Magpie 网关的「Claude Code 模型发现模式」改写非 Claude 模型 ID。
- **模型能力元数据来自 models.dev 目录**，不依赖中转站 `/models` 是否返回这些字段：上下文长度、最大输出、推理能力、思考强度档位（映射为 Magpie 的 `variants`）、图片/PDF 输入与温度支持，按归一化后的模型 ID（去掉 `provider/`/`group/` 前缀、日期后缀、`[1m]`、Bedrock 前缀、点/横线差异）查询。插件内置一份精简快照，并在后台按周期从 `https://models.dev/api.json` 刷新后原子替换内存与磁盘缓存（默认 7 天，失败保留旧快照）；请求路径只读内存快照，从不等待网络。查不到目录的模型回退到中转站 `/models` 返回的字段，再回退到保守默认值（上下文 200000 / 输出 64000，不默认声明推理或图片能力）。
- 中转站完全不提供 `/models`（404/405/501）且本地没有任何模型记录时，回退到 models.dev 对应官方 provider 的模型列表（Claude → `anthropic`，Codex → `openai`，Gemini/Antigravity → `google`，Grok → `xai`，OpenCode → `opencode`）；临时故障仍按失败兜底处理。
- 上次拉取到的真实列表缓存在 `~/.config/magpie/plugins/cli-identity/<key>-models-*.json`（v2 格式，只保存中转站实际返回的字段），供纯本地查询（`ctx.local`）或上游暂时不可达时兜底（失败兜底带 `magpie.fellBack` 标记，不会覆盖 Magpie 已保存的列表）。用户在卡片里手动「添加模型 ID」依然可用（由 Magpie 核心合并）。
3. 添加账号后自动从中转站 `/models` 拉取真实模型列表，也可以随时点「重新获取模型」刷新；若上游不提供 `/models`（部分纯 Code Assist 上游），会回退到 models.dev 官方列表，也可以在「添加模型 ID…」手动输入。
4. 客户端任选协议（Anthropic Messages / OpenAI Chat / Responses / Gemini）请求对应 `<provider-id>/<model>`，Magpie 会翻译成该卡片声明的上游协议后进入插件 `fetch`，再由插件打上对应 CLI 的出站指纹。

## 配置（Plugin Options）

支持全局字段和按画像覆盖字段 `profiles.<key>`（`key` 为 `claudeCode` / `codex` / `geminiCli` / `antigravity` / `grok` / `openCode`）：

```jsonc
{
  "cliVersion": "",                 // 固定版本 semver；非空时跳过自动刷新（全局或按 profile）
  "refreshIntervalMs": 86400000,    // 版本刷新周期（最小 1 分钟，默认 24h）
  "discoverModels": true,           // 手动刷新模型时是否请求上游 /models
  "catalog": true,                  // 是否用 models.dev 目录补全模型能力；false 时只用中转站字段
  "catalogRefreshMs": 604800000,    // 目录后台刷新周期（最小 1 小时，默认 7 天）
  "catalogList": true,              // 中转站没有 /models 时用 models.dev 官方列表兜底
  "extraHeaders": {},               // 附加自定义头（不允许覆盖 auth / UA / content-type）
  "profiles": {
    "claudeCode": {
      "authHeader": "x-api-key",     // 或 "bearer"
      "packageVersion": "0.128.0",   // x-stainless-package-version
      "runtimeVersion": "v26.12.1",  // x-stainless-runtime-version
      "entrypoint": "cli",
      "cchSigning": true
    },
    "codex": { "dropSampling": true, "chatgptAccountId": "" },
    "geminiCli": { "project": "", "upstreamPath": "/v1internal:streamGenerateContent" },
    "antigravity": { "cliVersion": "4.3.0", "project": "" },
    "openCode": { "gzip": true }
  }
}
```

也可以写 `cliVersions: { codex: "0.180.0" }` 或环境变量 `<KEY大写>_CLI_VERSION`（如 `CODEX_CLI_VERSION`）固定单个 CLI 版本。

版本缓存写在 `~/.config/magpie/plugins/cli-identity/<key>-cli-version.json`（若设置了 `XDG_CONFIG_HOME` 则在其 `magpie/plugins/cli-identity/` 下），重启后先读缓存，未命中用内置基线版本。

models.dev 目录快照缓存写在同目录的 `models-dev-catalog.json`；仓库内置快照为 `src/catalog-data.json`，随包发布以便离线首次使用。目录数据来自 [models.dev](https://models.dev)（MIT License，Copyright (c) 2025 models.dev），归属说明见 `THIRD_PARTY_NOTICES.md`。

## 边界与安全

- **不做 uTLS / TLS 指纹伪装**：出站 TLS 由 Bun `fetch` 的 TLS 栈决定；若供应商严格校验 JA3/JA4，需要在原生代理层（如 CPA 的 uTLS 传输）解决。
- **上游协议要匹配**：Codex / Grok 画像强制向上游发 `stream: true` 的 Responses 请求；Claude Code 画像发 Anthropic Messages；Gemini / Antigravity 画像发 Code Assist `v1internal` 流式信封。把只支持 Chat Completions 的中转填给 Codex 卡片会收到上游 404/400，这是上游协议限制而非指纹问题。
- **凭证安全**：`loader().fetch` 校验目标 origin 必须与该账号 Base URL 的 origin 一致，跨 origin 直接返回 403，绝不把 API Key 发往其它域名；出站前剥掉 `x-magpie-*`、`cookie`、网关自己的 `authorization` / `x-api-key`。
- **模型能力是官方口径**：models.dev 给的是模型目录中的名义能力（例如某些 1M 上下文可能需要凭据或 beta 头支持），中转站实际限制可能更小；`/models` 返回更准确字段时可通过 `catalog: false` 改用中转站字段。
- **失败开放**：版本刷新失败保留上一次有效版本；目录刷新失败保留上一次有效快照；单个供应商加载或请求失败不影响其它卡片。
- 模拟指定客户端可能违反部分上游的服务条款，请仅用于你自己有权使用的中转与账号。

## 开发与测试

Node 22+（测试全离线，不访问外网）：

```bash
npm run check   # node --check 全部源文件 + node --test
```

覆盖内容：
- CPA xxHash64 / `cch` 官方向量、`cc_version` 3 位指纹、beta 门控与顺序、system 幂等；
- 6 家 CLI 的请求头、请求体 / Code Assist 信封、OpenCode gzip 往返；
- 各 CLI 版本校验规则（Claude 8 平台包、Codex npm-alias、Grok stable 文本、OpenCode stable JSON 与 `2.4.4` 下限、Gemini 纯 JS 包）及 `VersionManager` 失败保留旧版本；
- models.dev 目录查找（前缀/日期/`[1m]`/Bedrock/点横线归一化、Claude 上下文与输出、图片模态、思考强度 `variants`）、无 `/models` 时的官方列表兜底、目录刷新校验与失败保留旧快照；
- 本地 `http` 桩服务器端到端验证各卡片 `loader().fetch` 的 URL、UA、API Key 转发与跨 origin 拒绝。

## License

MIT（见 `LICENSE`）。CPA 相关算法移植遵循其 MIT License，原文见 `THIRD_PARTY_NOTICES.md`；归属说明见 `NOTICE`。
