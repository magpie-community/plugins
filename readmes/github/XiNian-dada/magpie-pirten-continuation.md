# magpie-pirten-continuation

针对 Magpie 自定义供应商 `pirten`（Responses API）的网关中间件与本地回环中继，改编自 `dsh-passthrough-compact@0.3.0` 的原文折叠与伪会话中继设计（MIT）。

## 背景与根因

根据本机 `~/.config/magpie/usage.jsonl` 中的真实报错，`pirten` 存在两个独立限制：

1. **会话累计调用 100 次上限**
   - 报错：`Pirten: 本会话累计调用已达 100 次上限，请新开会话继续（前面已合格记录不受影响）`（HTTP 400）。
   - 单靠中间件折叠请求历史轮数**无法重置**上游按会话标识累计的请求计数。需要配合独立本地中继 `pirten-relay`，在到达 100 次前轮换上游会话标识（`session_id` / `x-session-id` 等会话头与 `prompt_cache_key`），并携带完整历史继续请求。
2. **直接附带在 `user` 消息尾部的图片被拦截，而工具回传的图片可通过请求校验**
   - `pirten/gpt-6.3-astra` 列表声明 `modalities.input: ["text", "image", "audio"]`（`vision: on`）。
   - `01a2ab81` 中用户直接发图（`role: "user"` 位于请求尾部）时，上游报错：`Pirten: 本站只收文本，请去掉图片、音频、文件等非文本内容`（HTTP 400，`up_parts.images = 407124`）。
   - 同会话随后用户只发 `"继续"`（图片仍在历史里，`up_parts.images = 407321`）返回 HTTP 200，但模型回复出现了幻觉描述（无法确认 `user` 消息中的图片是否被上游忽略）。
   - `01a2ab8a` 中 `view_image` / `node_repl` 通过 `custom_tool_call_output.output[]` 回传的多张 `data:image/*;base64,...`（`up_parts.images` 最高达 `1,746,570` 字节）连续返回 HTTP 200，未再触发“本站只收文本”。
   - **尚未实测确认**：`custom_tool_call_output` 中的像素是否被上游模型真正解析（而非仅通过了网关校验）；本次未在未授权下发起付费实时探测。

## 架构与分层

- [pirten-continuation.middleware.js](pirten-continuation.middleware.js)（运行于 Magpie 内置 `moejs` 引擎，同步、ES2019、零依赖、无 I/O）：
  - 仅作用于 `providerIds`（默认 `["pirten", "pirten-2"]`）且 `protocol === "responses"` 的请求。
  - 当可见模型输出段（`assistant` 与连续 `reasoning` / 工具调用等）达到 `triggerTurns`（默认 `90`）时，将较早历史无损序列化为单条 `user` checkpoint，保留最近 `maxRetainedTurns`（默认 `14`）段完整上下文、工具调用配对及尾部 `reasoning`（含 `encrypted_content`）。
  - 同时从 `message.content` 与 `function_call_output` / `custom_tool_call_output` / `local_shell_call_output` 的数组 `output` 中提取 `input_image` / `input_file` 至 checkpoint 附件区，避免把数 MB 图片的 base64 文本直接序列化进 checkpoint 文本造成 token 爆炸。
  - 所有 `system` / `developer` 消息与最新 `compaction` / 严格匹配完整头部与尾部的既有 checkpoint 作为硬屏障不被跨越（用户粘贴代码片段含标签名不会误触发屏障）；未知结构或孤立工具输出保守跳过（返回 `undefined`）。
  - 默认启用出站脱敏过滤（`redactSecrets: true`），仅在请求体文本字段（`instructions`、`message.content`、`reasoning.summary`、工具调用参数与文本输出、`local_shell_call.action.command`）中将疑似密钥（如 `sk-...`、`gh[pousr]_...`、`github_pat_...`、`glpat-...`、`AKIA`/`ASIA`、`AIza...`、`xox*-...`、JWT、PEM 私钥、长 `Bearer` token）替换为 JSON 安全占位符（如 `[REDACTED_KEY]`），不修改 `encrypted_content`、图片/文件/音视频 base64 与 ID 字段；并支持通过 `redactTerms`（不区分大小写字面量）与 `redactPatterns`（自定义正则）过滤私有域名或敏感词（避免在公开配置中硬编码个人域名）。
  - 默认仅在真正发生折叠时移除 `previous_response_id` / `conversation`；配合中继时建议开启 `stripContinuationFields: true`（仅适用于始终重发完整 `input` 的客户端）。
  - **注意**：配合 `pirten-relay` 使用时请保持 `rotatePromptCacheKey: false`，避免无会话头时中继将其误判为新会话、或在有会话头时被中继直接覆盖为 `alias`。
- [service.mjs](service.mjs) + [lib/status-snapshot.mjs](lib/status-snapshot.mjs) + [page/](page/)（Magpie 插件宿主托管中继与监控页）：
  - 由 Magpie 的 Bun 插件宿主加载 `service.mjs`，启动前先探测 `http://127.0.0.1:18886/health`（命中则复用，避免终端 `magpie plugin list` 等临时宿主冲突）。
  - 监控页通过定期原子写入的 `page/data.js` 展示状态（兼容 `connect-src 'none'` 沙箱，不发起 `fetch`），仅展示脱敏计数、SHA-256 前 8 位、图片缓存用量与耗时，不含正文、密钥、别名 UUID 或原会话 ID。
- [lib/relay.mjs](lib/relay.mjs) + [bin/pirten-relay.mjs](bin/pirten-relay.mjs)（亦可独立运行 Node.js >= 22 进程）：
  - Magpie 中间件无法监听端口或发起网络请求，因此伪会话轮换与图片预处理运行在独立中继中。
  - 仅绑定 `127.0.0.1`，仅开放 `POST /v1/responses` 与 `GET /health`（仅返回脱敏计数，无正文、凭据或原始会话 ID），并带并发上限（默认 32）。
  - 拒绝带 `Origin` 的浏览器来源请求（403）和缺失 `Authorization` 的请求（401）；遇到非空 `previous_response_id` / `conversation` 默认返回 409（拒绝静默丢弃）。
  - 持久化文件 `~/.config/magpie/pirten-continuation/sessions.json`（目录 `0700` / 文件 `0600`，原子写 + 带 `O_EXCL` 互斥保护的 PID 死锁回收，会话条目上限 `1024`），仅保存原会话标识的 SHA-256、随机 UUID `alias` 与计数；损坏 JSON 启动失败且不覆盖原文件。
  - 默认每 `90` 次请求前轮换 `alias`；同步轮换 `session_id` / `session-id` / `x-session-id` / `x-session-affinity`、`thread_id` / `thread-id` / `x-thread-id`、`conversation_id` / `conversation-id` / `x-conversation-id`、`x-codex-window-id`（保留 `:suffix`）、`x-codex-turn-metadata` 与 `body.client_metadata` 中的会话/线程/窗口/轮次标识（保留 `installation_id`）、`body.metadata` 中与原会话一致的标识、`prompt_cache_key`，以及与原会话 ID 相同的 `x-client-request-id`（独立请求 ID 保持原样）。
  - 仅当 HTTP 400 的 JSON `error.message`（或非 JSON 原文）匹配精准中文会话上限（`本会话累计调用已达 100 次上限`、`当前会话已达 100 轮上限`、`当前会话上下文已接近 250K 上限`）且尚未向客户端发送响应头时，换新 `alias` 重试一次（并发同批请求共用已轮换的新 `alias`，避免双倍轮换）。其他 400 / 403 / 429 一律原样透传不重试。若上游按单次请求体本身强校验 250K 上限而非会话状态锁定，则仅靠轮换别名无法通过，需另行精简或新开会话。
- [lib/media.mjs](lib/media.mjs)（供 `pirten-relay` 可选调用的 `message` 媒体预处理）：
  - **仅改写 `message` 项**（`user` 与 checkpoint 附件），**保留 `custom_tool_call_output.output` 中的媒体块原样不变**，避免破坏模型主动调用 `view_image` 读图。
  - 仅处理内联 base64 载荷（严格 MIME/格式白名单 + 解码大小上限 + `0600` 文件权限，不走命令行参数传递 base64，不抓取远程 URL，不读取任意本地路径；`input_file.filename` 仅经清洗后用于提示文本，落盘路径固定为 `<sha256>.<ext>`）。
  - 原位替换为 `input_text`，保持 `<pirten-continuation-checkpoint>` 中 `archived_attachment_index` 的下标对齐。
  - 支持五种模式：
    - `cache`（默认）：同时支持 `input_image`、`input_audio`、`input_video`、`input_file`（含 `data:` URL 与白名单扩展名/格式的原始 base64）。按内容 SHA-256 原子写入 `~/.config/magpie/pirten-continuation/media/<sha256>.<ext>`（目录强制 `0700` / 文件 `0600`，单请求结束统一按 LRU 淘汰，默认上限 `64` 项 / `256 MiB`），原位替换为绝对路径提示：图片引导调用 `view_image` / OCR；视频引导 `ffmpeg` 抽帧配合 `view_image` 及音轨转写；音频引导本地语音转写；文件引导本地解析工具。
    - `auto`：仅处理 `input_image`；每次请求实时读取 Magpie `vision` 配置（无 TTL 缓存），若已配置非 `pirten/*` 且非 `group/*` 的视觉模型则优先调用 `magpie tool analyze_image`，否则回退本地 OCR。
    - `ocr`：仅处理 `input_image`；使用本地 OCR（macOS 优先编译缓存 Apple Vision `VNRecognizeTextRequest`，含 EXIF 方向校正，共享单次超时预算，回退 `tesseract`）。
    - `magpie`：仅处理 `input_image`；调用 Magpie `vision` 工具（实时拒绝对 `pirten/*` 与 `group/*` 的递归调用）。
    - `off`：不做媒体预处理（`createRelay()` 编程调用默认 `off`）。
  - 任一媒体处理失败时保留原块并记录失败计数，不静默丢弃；远程 URL 与 `file_id` 原样保留。

## 配置与使用（需手动执行，项目不会自动修改现有 Magpie 配置）

### 1. 运行测试与语法检查

```bash
cd <repo-dir>
npm run check
npm test
```

### 2. 添加 Magpie 中间件

```bash
/Applications/magpie.app/Contents/MacOS/magpie plugin add <repo-dir>
```

可选参数（示例，若客户端始终重发完整 `input` 建议开启 `stripContinuationFields`）：

```bash
/Applications/magpie.app/Contents/MacOS/magpie plugin options magpie-pirten-continuation '{
  "enabled": true,
  "triggerTurns": 90,
  "maxRetainedTurns": 14,
  "rotatePromptCacheKey": false,
  "stripContinuationFields": true,
  "redactSecrets": true,
  "redactTerms": ["git.example.com"],
  "redactPatterns": [{ "pattern": "\\bexample-cli\\b", "flags": "gi", "replacement": "[REDACTED_TERM]" }]
}'
```

### 3. 启动本地中继

```bash
node <repo-dir>/bin/pirten-relay.mjs start \
  --upstream https://free.pirten.com/v1 \
  --port 18886 \
  --rotate-every 90 \
  --vision cache
```

检查健康状态：

```bash
node <repo-dir>/bin/pirten-relay.mjs status --port 18886
```

### 4. 将 `pirten` 供应商地址指向本地中继（仅影响 `pirten`）

```bash
/Applications/magpie.app/Contents/MacOS/magpie provider set pirten responses=http://127.0.0.1:18886/v1
```

如需回滚：

```bash
/Applications/magpie.app/Contents/MacOS/magpie provider set pirten responses=https://free.pirten.com/v1
```

### 5. （可选）修正 `pirten` 视觉能力声明与配置全局识图模型

```bash
# 如实告知客户端 Pirten 不直接接收图片
/Applications/magpie.app/Contents/MacOS/magpie model spec pirten/gpt-6.3-astra --vision off

# 如希望 --vision auto / magpie 使用独立多模态模型描述图片（切勿设为 pirten/*）
/Applications/magpie.app/Contents/MacOS/magpie settings set vision <其他支持视觉的provider/model>
```

## 参数参考

### 中间件选项（`ctx.options`）

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用中间件 |
| `providerIds` | `["pirten", "pirten-2"]` | 生效的 Magpie 供应商 ID 列表 |
| `triggerTurns` | `90` | 触发原文折叠的可见模型输出段阈值（范围 `2..99`） |
| `maxRetainedTurns` | `14` | 折叠后保留的近期模型输出段数（范围 `1..triggerTurns-1`） |
| `rotatePromptCacheKey` | `false` | 是否在每次折叠时按递增 epoch 生成新的 `prompt_cache_key` |
| `stripContinuationFields` | `false` | 是否在未达折叠阈值时也移除 `previous_response_id` 与 `conversation` |
| `redactSecrets` | `true` | 是否在出站文本字段中脱敏常见密钥/令牌模式（如 `sk-...`、PAT、JWT、私钥、长 `Bearer`），跳过 `encrypted_content` 与媒体数据 |
| `redactTerms` | `[]` | 自定义敏感词字面量数组（最多 64 项，不区分大小写，统一替换为 `[REDACTED_TERM]`），适合过滤私有域名/内部工具名 |
| `redactPatterns` | `[]` | 自定义正则规则数组（最多 32 项，支持字符串或 `{ pattern, flags, replacement }`；非法正则自动忽略不阻塞请求） |

### `pirten-relay` CLI 选项

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--upstream` | `PIRTEN_UPSTREAM_BASE` | `https://free.pirten.com/v1` |
| `--port` | `PIRTEN_RELAY_PORT` | `18886` |
| `--rotate-every` | `PIRTEN_ROTATE_EVERY` | `90` |
| `--state` | `PIRTEN_STATE_FILE` | `~/.config/magpie/pirten-continuation/sessions.json` |
| `--vision` | `PIRTEN_VISION_MODE` | `cache`（可选 `off` / `cache` / `ocr` / `magpie` / `auto`） |
| `--timeout-ms` | — | `300000` |
| `--max-body-bytes` | — | `67108864`（64 MiB） |
| `--max-image-bytes` | — | `16777216`（16 MiB） |
| `--max-media-bytes` | — | `50331648`（48 MiB，音频/视频/文件） |
| `--media-cache-dir` | — | `~/.config/magpie/pirten-continuation/media` |
| `--magpie-bin` | `PIRTEN_MAGPIE_BIN` | `/Applications/magpie.app/Contents/MacOS/magpie` |
| `--ocr-cache-dir` | — | `~/.config/magpie/pirten-continuation/bin` |

## 已知边界与风险

- 会话轮换会影响上游基于会话标识的 prompt cache 命中率与亲和性。
- 中继依赖客户端重发完整 `input`；若上游请求仍携带 `previous_response_id` 或 `conversation`，中继会返回 409。
- `ocr` 模式只能提取图像中的文字，无法替代真正的视觉理解；需要理解图表/布局/物体时应配置非 `pirten/*` 的 Magpie `vision` 模型。
- `input_file` 与 `input_audio` 不会被转写；`http(s)` 图片 URL 与 `file_id` 不会由中继代为拉取。
- 启用插件后 `service.mjs` 由 Magpie Bun 插件宿主自动托管中继与监控页（`Pirten 接续`）；终端独立调试可运行 `bin/pirten-relay.mjs start`。
- 涉及 Pirten 账号限额/风控规则变化（例如按账号或 IP 而非会话计数、403 无订阅）时，中继与折叠均无法替代上游权限恢复。
- 若使用 `--vision off` 且发生历史折叠，工具回传的 `input_image` 会被提取至 checkpoint `user` 消息附件区，可能触发上游对 `user` 图片的拦截或忽略。
