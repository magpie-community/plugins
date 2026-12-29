# magpie-pirten-guard

> 原仓库名 `magpie-pirten-continuation`。经真实流量反复验证，Pirten 的 **100 轮（及 100 次调用）硬上限无法绕过**，现正式更名为 **`magpie-pirten-guard`（Pirten 防护与缓存）**，聚焦于真正有效且无副作用的四项能力：
> 1. **出站脱敏防护**：自动屏蔽常见密钥/令牌/凭据形态及自定义敏感词与正则；
> 2. **内联媒体本地缓存**：将 `user` 消息内联图片/音视频/文件落盘缓存并替换为路径提示，避免触发 `400 本站只收文本`；
> 3. **模型列表路径透传**：中继原样放行 `GET /v1/models` 与 `GET /v1/models/:id`，兼容 Magpie 获取模型列表；
> 4. **80 轮收尾提醒监控页**：展示脱敏会话轮次进度、渠道拦截样本与本机选项编辑器，达到阈值（默认 `80` 轮）提醒尽快收尾并新开会话。

部分历史折叠与中继轮换代码来源于 `dsh-passthrough-compact@0.3.0`（MIT），现作为兼容/实验选项保留并**默认关闭**。

## 为什么放弃“突破 100 轮”

根据本机真实流量与脱敏诊断日志的实测结论：

- **100 轮 / 100 次调用上限无法绕过**：
  - 无损原文折叠、完整轮换 `session_id` / `thread_id` / `window_id` / `turn-metadata` / `client_metadata` / `prompt_cache_key`、`400` 换新 `alias` 重试，仍会被上游结合历史内容判定并拦截为 `400 当前会话已达 100 轮上限`。
  - 强行裁切历史开新会话（`archive` / `wrapup` 自动交接）会触发 `400 历史上下文引用无效`（`invalid_vault_reference`），且新切段容易变成 `用户 1 轮` 或 `< 15` 轮助手回复导致上游审核判为 `不予采用`；`wrapup` 提示词还可能使无人接管的会话停在第 83 轮。
- **250K 上下文与压缩限制**：
  - 上游对 `compact` 压缩请求会返回 `400 本站不支持上下文压缩`。
  - 实测中 `visionMode: "cache"` 降低媒体体积并配合 **80～90 轮前主动收尾新开会话**（保证每段至少 2 轮真实用户提问与 15 轮助手回复）是最稳妥的做法。
- **内联非文本媒体拦截**：
  - 直接附带在 `user` 消息中的图片/音频/视频/文件会触发 `400 Pirten: 本站只收文本，请去掉图片、音频、文件等非文本内容`，而工具回传的图片可正常通过校验。开启 `visionMode: "cache"` 后，中继会将内联媒体原子缓存到本地并替换为文本路径提示。

## 架构与模块

- [pirten-guard.middleware.js](pirten-guard.middleware.js)（运行于 Magpie 内置 `moejs` 引擎，同步、ES2019、零依赖、无 I/O）：
  - 仅作用于 `providerIds`（默认 `["pirten", "pirten-2"]`）且 `protocol === "responses"` 的请求。
  - **出站脱敏过滤（默认开启 `redactSecrets: true`）**：覆盖 `instructions`、`message.content`、`reasoning.summary`（`summary_text`）、工具调用参数与输出、`local_shell_call.action.command` / `action.env`、`mcp_call`；将疑似密钥与凭据形态（`sk-...` 含下划线前缀、常见平台令牌 `gh[pousr]_` / `github_pat_` / `glpat-` / `hf_` / `npm_` / `AKIA` / `ASIA` / `AIza` / `whsec_` / `ya29.` / `pypi-AgEI` / `dop_v1_` / `sbp_` / `cfut_` / `vcp_` / `xox*-` / TG Bot Token / Slack Webhook、JWT、PEM 私钥、`Bearer` / `Authorization: Basic`、`Cookie` / `Set-Cookie`、`X-API-Key` / `X-Auth-Token` / `X-Access-Token`、`_authToken=`、带密码 URL 含 `redis://:pass@host`，以及保守防误伤的 `API_KEY` / `SECRET` / `PASSWORD` / `TOKEN` 赋值）幂等替换为 `[REDACTED_*]`，不修改 `encrypted_content`、媒体 base64 与 ID 字段。
  - 支持通过 `redactTerms`（不区分大小写字面量）与 `redactPatterns`（自定义正则）屏蔽私有域名或内部工具名，无需在仓库中硬编码个人敏感词。
  - **边界提示**：出站脱敏只处理客户端发往上游的请求，无法拦截上游模型在回复或工具调用中生成的疑似凭据字面量；请在项目规范/提示词中同时禁用伪凭据示例。
  - 历史原文折叠默认关闭（`package.json` 预设 `foldEnabled: false`、`stripContinuationFields: false`、`rotatePromptCacheKey: false`）。
- [service.mjs](service.mjs) + [lib/status-snapshot.mjs](lib/status-snapshot.mjs) + [page/](page/)（Magpie 插件宿主托管中继与监控页）：
  - 启动前先探测 `http://127.0.0.1:18886/health`（兼容复用已有 `magpie-pirten-guard` / 旧版 `magpie-pirten-continuation` 中继，并在原中继退出时自动接管端口）。
  - 监控页「Pirten 防护与缓存」通过原子写入的 `page/data.js` 展示脱敏计数、SHA-256 前 8 位轮次进度、**≥80 轮收尾提醒**、媒体缓存用量与近期拦截样本，兼容 `connect-src 'none'` 沙箱，不含正文、密钥、别名 UUID 或原会话 ID。
  - 侧边页「插件配置（本机保存）」通过 `_magpie/bridge.js` 直接读写本机插件选项（带输入校验、保留未知字段与 `1.1s` 冷却防抖，私有 `redactTerms` / `redactPatterns` 绝不写入 `page/data.js` 或仓库）。
- [lib/relay.mjs](lib/relay.mjs) + [bin/pirten-relay.mjs](bin/pirten-relay.mjs)（本地回环中继，亦可独立运行 Node.js >= 22）：
  - 仅绑定 `127.0.0.1`，拒绝带 `Origin` 的浏览器请求（403）和缺失 `Authorization` 的请求（401），带并发上限（默认 64）与优雅排空关闭（`drainTimeoutMs: 15000`）；稳态计数合并异步落盘、流式转发前释放请求体缓冲以降低常驻内存。
  - **开放路径**：
    - `POST /v1/responses`：会话轮次计数与可选内联媒体预处理。
    - `GET /v1/models` 与 `GET /v1/models/:id`：白名单原样透传上游模型列表（保留 query 与 `Authorization`，拒绝路径遍历，不计入会话轮次也不触发媒体处理）。
    - `GET /health`：返回脱敏运行计数。
  - 默认 `rotateEvery: 0`（关闭主动轮换，仅记录会话计数供 80 轮收尾提醒使用）。
  - 持久化目录：新安装默认使用 `~/.config/magpie/pirten-guard/`；**旧版升级兼容**：若本机已存在 `~/.config/magpie/pirten-continuation/` 且尚无新目录，会自动沿用旧目录中的 `sessions.json`、`runtime.json` 与 `media/`，无需手动迁移。
  - 支持按 `mtime`（每秒最多检查 1 次）热加载同目录 `runtime.json` 覆盖运行期开关。
- [lib/media.mjs](lib/media.mjs)（`user` 消息内联媒体预处理）：
  - 仅改写 `message` 项，保留 `custom_tool_call_output.output` 中的媒体块原样不变（不破坏 `view_image`）。
  - 仅处理内联 base64 载荷（严格 MIME/格式白名单、大小上限、`0700` 目录 / `0600` 文件权限，不抓取远程 URL，不读取本地任意路径）。
  - 模式：`cache`（默认，支持图片/音频/视频/文件，按 SHA-256 落盘并按 LRU 淘汰，默认上限 `64` 项 / `256 MiB`）、`off`、`ocr`（macOS Apple Vision / `tesseract`，仅图片）、`magpie`（调用非 `pirten/*` / `group/*` 的全局视觉模型，仅图片）、`auto`（视觉优先回退 OCR，仅图片）。

## 安装与使用（需手动执行，不会自动改动已有 Magpie 配置）

### 1. 语法检查与单元测试

```bash
cd <repo-dir>
npm run check
npm test
```

### 2. 添加 Magpie 插件

```bash
/Applications/magpie.app/Contents/MacOS/magpie plugin add <repo-dir>
```

> 从旧版 `magpie-pirten-continuation` 升级时：若原本通过本地目录注册，更新代码并重启 Magpie 即可保留原有插件选项与 `~/.config/magpie/pirten-continuation/` 状态；若通过 GitHub 仓库安装，GitHub 会自动重定向旧地址，也可改指向新地址 `XiNian-dada/magpie-pirten-guard`。

推荐配置（或直接在 Magpie 侧边页「Pirten 防护与缓存」中可视化编辑）：

```bash
/Applications/magpie.app/Contents/MacOS/magpie plugin options magpie-pirten-guard '{
  "enabled": true,
  "foldEnabled": false,
  "warnTurns": 80,
  "rotateEvery": 0,
  "stripContinuationFields": false,
  "rotatePromptCacheKey": false,
  "visionMode": "cache",
  "redactSecrets": true,
  "redactTerms": ["git.example.com"],
  "redactPatterns": [{ "pattern": "\\bexample-cli\\b", "flags": "gi", "replacement": "[REDACTED_TERM]" }]
}'
```

### 3. 将 `pirten` 供应商指向本地中继（仅影响 `pirten`）

插件启用后 `service.mjs` 会自动在 `127.0.0.1:18886` 托管本地中继（同时支持 `/v1/responses` 与 `/v1/models`）：

```bash
/Applications/magpie.app/Contents/MacOS/magpie provider set pirten responses=http://127.0.0.1:18886/v1
```

如需独立终端调试中继：

```bash
node <repo-dir>/bin/pirten-relay.mjs start \
  --upstream https://free.pirten.com/v1 \
  --port 18886 \
  --vision cache

node <repo-dir>/bin/pirten-relay.mjs status --port 18886
```

如需回滚：

```bash
/Applications/magpie.app/Contents/MacOS/magpie provider set pirten responses=https://free.pirten.com/v1
```

### 4. （可选）修正 `pirten` 视觉声明与配置识图模型

```bash
# 如实告知客户端 Pirten 不直接接收图片
/Applications/magpie.app/Contents/MacOS/magpie model spec pirten/gpt-6.3-astra --vision off

# 如希望 --vision auto / magpie 使用独立多模态模型描述图片（切勿设为 pirten/*）
/Applications/magpie.app/Contents/MacOS/magpie settings set vision <其他支持视觉的provider/model>
```

## 参数参考

### 插件与中间件选项（`ctx.options`）

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用中间件与托管中继（**关闭会连带停用出站脱敏**） |
| `redactSecrets` | `true` | 是否对出站文本字段（含 `summary_text`、`local_shell_call.action.env`、`mcp_call`）执行内置密钥与凭据脱敏 |
| `redactTerms` | `[]` | 自定义敏感词字面量数组（最多 64 项，不区分大小写，统一替换为 `[REDACTED_TERM]`） |
| `redactPatterns` | `[]` | 自定义正则规则数组（最多 32 项，支持字符串或 `{ pattern, flags, replacement }`；非法正则自动忽略） |
| `providerIds` | `["pirten", "pirten-2"]` | 生效的 Magpie 供应商 ID 列表 |
| `visionMode` | `"cache"` | 内联媒体预处理策略：`cache` / `off` / `ocr` / `magpie` / `auto` |
| `warnTurns` | `80` | 监控页提示“建议收尾”的轮次阈值（范围 `1..99`，对照 Pirten 100 轮硬上限） |
| `port` | `18886` | 本地回环中继监听端口 |
| `upstreamBase` | `"https://free.pirten.com/v1"` | 上游基准地址（用于 `/v1/responses` 与 `/v1/models` 转发） |
| `foldEnabled` | `package.json` 预设 `false` | 兼容选项：是否启用历史原文折叠（建议保持 `false`） |
| `rotateEvery` | `0` | 兼容选项：中继主动轮换阈值（`0` = 关闭主动轮换，范围 `0..99`） |
| `stripContinuationFields` | `false` | 兼容选项：是否在未折叠时也移除 `previous_response_id` / `conversation` |
| `rotatePromptCacheKey` | `false` | 兼容选项：折叠时是否轮换 `prompt_cache_key` |
| `triggerTurns` / `maxRetainedTurns` | `90` / `14` | 兼容选项：仅 `foldEnabled: true` 时生效 |

### `pirten-relay` CLI 选项

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--upstream` | `PIRTEN_UPSTREAM_BASE` | `https://free.pirten.com/v1` |
| `--port` | `PIRTEN_RELAY_PORT` | `18886` |
| `--rotate-every` | `PIRTEN_ROTATE_EVERY` | `0`（`0` 禁用轮换，范围 `0..99`） |
| `--state` | `PIRTEN_STATE_FILE` | `~/.config/magpie/pirten-guard/sessions.json`（存在旧目录时自动沿用 `pirten-continuation`） |
| `--vision` | `PIRTEN_VISION_MODE` | `cache`（可选 `off` / `cache` / `ocr` / `magpie` / `auto`） |
| `--timeout-ms` | — | `300000` |
| `--max-body-bytes` | — | `67108864`（64 MiB） |
| `--max-image-bytes` | — | `16777216`（16 MiB） |
| `--max-media-bytes` | — | `50331648`（48 MiB，音频/视频/文件） |
| `--media-cache-dir` | — | `~/.config/magpie/pirten-guard/media`（旧目录兼容同上） |
| `--magpie-bin` | `PIRTEN_MAGPIE_BIN` | `/Applications/magpie.app/Contents/MacOS/magpie` |
| `--ocr-cache-dir` | — | `~/.config/magpie/pirten-guard/bin`（旧目录兼容同上） |

## 已知边界与风险

- **100 轮 / 100 次上限无法绕过**：请在达到 `warnTurns`（默认 80 轮）时尽快收尾并新开会话；开启兼容折叠或轮换不能突破上限，还可能触发 `400 invalid_vault_reference` 或拆分出不合格短会话。
- **出站脱敏防不住模型自身输出**：中间件只改写请求体，无法拦截上游模型在回复或工具调用中生成的疑似凭据字面量；请在提示词或规则中明确禁用伪凭据示例。
- 中继仅开放白名单路径 `POST /v1/responses`、`GET /v1/models`（含 `/v1/models/:id`）与 `GET /health`，其余路径返回 404。
- 媒体预处理仅转换内联 base64 / `data:` 载荷；远程 URL 与 `file_id` 会原样透传；`ocr` / `magpie` / `auto` 模式仅处理 `input_image`。
- 若客户端携带 `previous_response_id` 或 `conversation` 访问 `/v1/responses`，中继默认返回 409 拒绝静默丢弃。
