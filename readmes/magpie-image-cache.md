# magpie-image-cache

> 适用于 [Magpie](https://github.com/5iFish/magpie) 网关的智能图片压缩与两级缓存插件：自动压缩多轮会话中的大图片（含历史轮次与工具返回），通过有界内存 + 磁盘缓存实现确定性复用，降低长会话带宽与 32 MiB IPC 回传超限风险，同时兼容上游 Prompt Cache。
>
> **English Summary:** A Magpie gateway plugin that compresses large base64 images across full conversation history (including tool outputs) and stores deterministic results in a bounded two-tier (L1 memory LRU + L2 disk LRU/FIFO) cache—preventing repeated uploads and Bun 32 MiB IPC overflow while staying Prompt Cache friendly.

## 功能特点 / Features

- **多协议全历史支持**：同时支持 `responses`（OpenAI Responses）、`chat`（OpenAI Chat Completions）、`anthropic`（Anthropic Messages）与 `gemini`（Google Gemini）协议，支持扫描历史轮次及工具返回中的图片，自动跳过外部 URL（`http://`/`https://`）和标记错误的返回。
- **确定性缓存 & Prompt Cache 友好**：以规范化图片内容 SHA-256 与编码配方（`sharp`/`vips` 版本 + 压缩参数）组合生成确定性 Key。同一原图在后续轮次直接复用逐字节一致的压缩结果，零重复编码、不破坏上游 Prompt Cache 前缀。
- **有界两级缓存（L1 内存 + L2 磁盘）**：
  - **L1 内存 LRU**：默认 32 MiB 上限，热图微秒级命中。
  - **L2 磁盘缓存**：默认 256 MiB 上限，支持 `lru` / `fifo` 淘汰、原子写入（tmp + rename）、SHA-256 校验自愈以及索引自动重建。
  - **负向缓存**：不可再压缩或收益不足的图片写入负向记录，后续轮次直接跳过。
- **零改写快路径 & Fail-Safe**：未替换任何图片时直接返回 `undefined`，触发 Magpie 宿主 `unchanged` 快路径；单图损坏或编码异常自动跳过，绝不阻塞正常请求，且绝不修改 `tools`、`tool_choice`、`model`、`stream` 等受保护字段。
- **渐进式软超时**：优先快速回填所有已命中缓存的图片，再在 `selfTimeoutMs` 预算内逐张压缩新图；触发软超时时立即返回已完成替换的结果。
- **低配容器友好**：默认 `concurrency: 1` 且 `sharp.concurrency(1)`、`sharp.cache(false)`，适配 2C / 1.6G Linux 容器环境。

## 安装 / Installation

通过 Magpie CLI 安装：

```bash
magpie plugin add magpie-image-cache
```

## 配置项 / Configuration

插件在 `package.json` 的 `magpie.options` 中声明了以下默认配置（其中 `gatewayTimeoutMs: 15000` 会通知 Magpie 宿主分配 15 秒钩子超时）：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关，设为 `false` 时跳过所有请求 |
| `protocols` | `["responses"]` | 生效协议列表（支持 `responses`、`chat`、`anthropic`、`gemini` 或 `*`，兼容逗号分隔字符串） |
| `agents` | `[]` | 限制生效的 `ctx.agent` 列表（大小写不敏感），空数组表示不限 |
| `models` | `[]` | 限制生效的 `body.model` 列表（支持 `*` 通配符如 `gpt-*`），空数组表示不限 |
| `includeHistory` | `true` | `true` 扫描全部历史消息与工具输出；`false` 仅扫描最后一条消息 |
| `skipErrorResults` | `true` | 跳过标记为错误的工具返回（如 `is_error: true`、`status: "failed"`） |
| `minBytes` | `524288` | 触发压缩的最小原图解码字节数（默认 512 KiB），小于此值直接跳过 |
| `minSavingsPercent` | `5` | 最低压缩收益百分比（0-99），未达标时保留原图并可选写入负向缓存 |
| `maxEdge` | `1568` | 最大长边像素（等比缩小、不放大），`0` 表示不缩放 |
| `outputFormat` | `"jpeg"` | 输出格式：`jpeg`、`webp` 或 `auto`（无 alpha 或铺底转 JPEG，未铺底 alpha 转 WebP） |
| `quality` | `82` | 输出编码质量（1-100） |
| `alphaFlatten` | `true` | 转 JPEG 时是否将透明通道铺底 |
| `alphaBg` | `"#ffffff"` | 透明通道铺底背景色 |
| `compressWebp` | `true` | 是否压缩 WebP 输入图片 |
| `compressAnimated` | `false` | 是否压缩多帧动图（APNG / GIF / WebP），默认 `false` 跳过动图 |
| `cacheDir` | `""` | 磁盘缓存目录，留空默认 `$XDG_CACHE_HOME/magpie-image-cache` 或 `~/.cache/magpie-image-cache` |
| `diskCacheMaxBytes` | `268435456` | 磁盘缓存最大总字节数（默认 256 MiB），`0` 表示禁用磁盘缓存 |
| `diskCacheEviction` | `"lru"` | 磁盘缓存淘汰策略：`lru`（最近最少使用）或 `fifo`（先进先出） |
| `diskCacheMaxEntryBytes` | `4194304` | 单条正向记录写盘上限（默认 4 MiB），超过时不写盘但仍可用于当次请求和内存缓存 |
| `memoryCacheMaxBytes` | `33554432` | 一级内存 LRU 缓存上限（默认 32 MiB），`0` 表示禁用内存缓存 |
| `negativeCacheEnabled` | `true` | 是否为无压缩收益的图片写入负向缓存 |
| `gatewayTimeoutMs` | `15000` | 声明给 Magpie 宿主的插件超时时间（毫秒） |
| `selfTimeoutMs` | `12000` | 插件内部渐进式软超时预算（毫秒） |
| `concurrency` | `1` | 单次请求内最大并发压缩数（1-16） |
| `debug` | `false` | 是否输出调试日志到 `stderr` |

## 缓存目录与淘汰机制 / Cache Layout & Eviction

- **默认路径**：`$XDG_CACHE_HOME/magpie-image-cache`（未设置 `XDG_CACHE_HOME` 时回退到 `~/.cache/magpie-image-cache`）。
- **目录结构**：
  - `index.json`：记录所有磁盘缓存条目的元数据（`key`、`kind`、`size`、`mime`、`createdAt`、`lastAccessedAt`）与总大小 `totalBytes`。
  - `entries/<prefix>/<cacheKey>.json`：按前两位哈希分桶存储的缓存记录，内含 `dataSha256` 校验和与完整 `sourceHash` 碰撞校验。
- **可靠性与自愈**：
  - 所有文件写入采用临时文件 + `fs.rename` 原子替换，并通过串行队列避免并发写入竞态。
  - 读取时校验 `dataSha256`；文件损坏或缺失时自动清理并回退为缓存未命中。
  - 若 `index.json` 缺失或损坏，重启后会自动扫描 `entries/` 重建索引并执行容量淘汰。
- **淘汰策略**：
  - 写入新条目后若 `totalBytes > diskCacheMaxBytes`，按 `lru`（优先淘汰 `lastAccessedAt` 最旧条目）或 `fifo`（优先淘汰 `createdAt` 最旧条目）持续清理直至 `totalBytes <= diskCacheMaxBytes`。
  - 磁盘命中会实时更新内存中的 `lastAccessedAt` 并节流刷盘，兼顾 LRU 精度与磁盘 I/O 开销。

## 开发与测试 / Development & Testing

```bash
bun install
bun test
npm pack --dry-run
```

## License

[MIT](./LICENSE)
