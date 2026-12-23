<div align="center">
<img src="assets/icon.png" width="112" alt="移动云盘灵犀">

# 移动云盘灵犀 for magpie
### 一条 Basic 令牌接进灵犀：流式对话、视觉与文档、文生图、提示词工具调用。

[![version](https://img.shields.io/badge/version-0.1.26-111111)](CHANGELOG.md) [![provider](https://img.shields.io/badge/provider-mcloud-2f81f7)](#通道与请求) [![models](https://img.shields.io/badge/models-catalog-6ea8fe)](#模型目录) [![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

</div>

---

> 非官方插件，与中国移动、移动云盘、灵犀没有隶属或合作关系。

把 [magpie](https://usemagpie.ai) 接到中国移动云盘「灵犀」AI。运行期纯 HTTP、无外部依赖；支持浏览器登录或粘贴令牌、流式/非流式对话、视觉与 PDF/Word、文生图、提示词模拟的工具调用、卡片回答与额度卡片。变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

## 通道与请求

- 登录：浏览器登录打开受控 CDP 窗口（临时 profile 每次新建、结束删除）；无可用 Chromium 浏览器或 `MCLOUD_DISABLE_CDP=1` 时返回登录地址与粘贴步骤（`method:"code"`），不直接失败。粘贴令牌接受整条 Basic 令牌或 `mobile:手机号:令牌`；登录成功先调 `user/getUser` 校验再立即写入账号库。
- 通道：`https://ai.yun.139.com` 灵犀 SSE（`POST /api/outer/assistant/chat/v2/add`）；模型是账号级状态，切换走 `/api/adapter/assistant/agent/config/set`。只提供 `/chat/completions`（流式/非流式）、`/images/generations` 与 `/models`，其它路径 501。
- 附件与流式：data URI/公网图片、PDF、Word 先上传到用户云盘，PNG 校验块结构与 CRC（坏 CRC 无损重算），`complete` 失败明确报错且不写缓存；响应同时写 `reasoning_content` 与 `reasoning`；SSE 支持多行 `data:`，收到 `finishReason:stop` / `isTypeWriteEnd` / `[DONE]` 立即停读并取消 reader；默认首包 60 秒、空闲 120 秒超时，不设 300 秒整请求上限；空流重试 1 次；卡片按 200 文本返回 `【云盘卡片 <code>（<name>）】<文案>`。
- 参数边界：`max_tokens`/`max_completion_tokens` 须为正整数，`temperature` 0–2，`top_p` 0–1，`stop` 为字符串或 1–4 个非空字符串；非法值 400 且不发上游，合法值被忽略并写入响应头 `x-magpie-ignored-params`（JSON 与 SSE）。`response_format` 聊天只接受默认文本，`json_object`/`json_schema` 明确 400（不伪造约束）；图片支持 `b64_json`（默认）与 `url`（不下载），其余值 400；模型 `capabilities.temperature` 为 false。
- 错误与冷却：所有 401 带 `X-Magpie-Sign-In: expired`；403 分 `risk_control`（风控，冷却 10 分钟）、`content_filtered`、`permission_denied` 并附中文提示；429 透传 `Retry-After` 与 `x-ratelimit-*` 并按账号冷却（默认 60 秒、受上限约束，不原地等待超长值），冷却期内返回 429 `account_cooldown` 且不发上游；402 冷却 30 分钟；冷却过期自动解除，短时重复命中按 2 倍递增并封顶；`AbortError` 映射 499 `request_aborted`；错误文案、body 摘要与 CDP 登录失败原因经 `src/redact.mjs` 脱敏。
- 并发与节流：`src/pacing.mjs` 按账号哈希串行占位最小请求间隔与抖动，接入聊天、图片生成与两段式生图，等待可取消并回滚槽位；同模型并发共享在途，切模型先排空在途轮次并排队（冷启动同模型只切一次）；single-flight 对已取消 signal 不启动共享请求，全部等待者取消时中止在途。

## 模型目录

兜底表只用于未登录；登录后优先用账号 `agent/list.modelList` 聊天白名单（缺失、为空或过滤后无有效条目时回退 `config/get.modelList`，两路都取不到或失败才走 last-good 或报错，不回落静态表；显式禁用字段 `enabled`/`enable`/`disabled`/`available`/`unavailable` 大小写与空白稳健，禁用项永不列出且本地拦截；上游 200 但全部模型禁用时不回退 last-good，故障回退保留该次响应明确禁用的集合并从旧目录剔除；图片只保留未禁用的 `Seedream-5.0-flash`，过滤后不回退其它条目）。聊天模型与 1 个可路由图片模型（`Wan2.7-Image` 不可路由，不列）；全表 `capabilities.temperature=false`。公开 id 全部用干净 slug（`api.id`/`apiId` 保留上游 code，旧 id/显示名仅作请求别名，不列在模型表）。满 1M 的上下文统一写 `1000000`（前端显示 1M）；不满 1M 保留真实 `limit.context` 并写模型 tag（`Math.round(context/1000)+"K"`，已有 tag 合并后不超过 16 字且不拆代理对，满 1M 与图片模型已有 tag 也裁剪到 16 字内）。`limit.output` 仅在 context ≥ 32768 时写 32768（九天不写；来源：`docs/protocol.md` 八，DeepSeek-V4.1-Flash 单轮 133346 字符、`finishReason:"stop"` 约 33k token 的基线，非上游字段）。

| 模型 id（显示名） | 上下文 / tag | thinking | toolcall |
|---|---|---:|---|
| `qwen3.8-max` Qwen3.8-Max；`qwen3.8-flash` Qwen3.8-Flash；`qwen3.7-plus` Qwen3.7-Plus；`qwen3.6-plus` Qwen3.6-Plus；`qwen3.5-plus` Qwen3.5-Plus | 800000 / `800K` | 是 | 是 |
| `deepseek-v4.1-flash-1017` DeepSeek V4.1 Flash 1017（上游 `huoshan_deepseek_v4_1_flash`） | 40000 / `40K` | 否 | 是 |
| `deepseek-v4-pro` DeepSeek-V4-Pro；`deepseek-v4-flash` DeepSeek-V4-Flash；`doubao-2.0-lite` 豆包 Doubao-2.0-Lite；`doubao-2.0-mini` 豆包 Doubao-2.0-Mini；`glm-5.2` GLM-5.2 | 40000 / `40K` | 是 | 是 |
| `glm-5.3` GLM-5.3（上游 `huoshan_glm_5_3`） | 40000 / `40K` | 否 | 否 |
| `jiutian` Jiutian 九天大模型 | 9000 / `9K` | 否 | 否 |
| `Seedream-5.0-flash-image` Seedream-5.0-flash Image（上游 `Seedream-5.0-flash`） | 图片模型，无 limit | 否 | 否 |

## 选项与环境变量

插件选项 `exportCredentials`（默认 false）与 `MCLOUD_EXPORT_CREDENTIALS` 等效；环境变量非法值回落默认。

| 变量 / 选项 | 默认 | 说明 |
|---|---|---|
| `MCLOUD_FIRST_PACKET_TIMEOUT_MS` / `MCLOUD_STREAM_IDLE_TIMEOUT_MS` | `60000` / `120000` | 首包与 SSE 空闲超时（毫秒） |
| `MCLOUD_MAX_COOLDOWN_MS` / `MCLOUD_REQUEST_INTERVAL_MS` / `MCLOUD_REQUEST_JITTER_PCT` | `1800000` / `0` / `20` | 冷却上限（1000–86400000）、账号级最小请求间隔（0 关闭，上限 10000）与抖动百分比（0–100） |
| `MCLOUD_EXPORT_CREDENTIALS` | 空 | `1`/`true` 时导出完整凭据；默认只导出脱敏元数据 |
| `MCLOUD_DISABLE_CDP` / `MCLOUD_BROWSER_EXE` | 空 | `1` 时不启动登录窗口，改走粘贴令牌；或指定 Chromium 内核浏览器路径 |
| `MCLOUD_AI_BASE` / `MCLOUD_USER_BASE` / `MCLOUD_BENEFIT_BASE` / `MCLOUD_PERSONAL_BASE` | 官方基址 | 对话、userId、权益额度、个人云盘基址覆盖 |
| `MCLOUD_SOURCE_CHANNEL` / `MCLOUD_H5_VERSION` | `101` / `3.5.2` | 上游请求头字段覆盖 |

- 导出账号默认脱敏：只写元数据（手机号打码、`access`/`refresh`/`authorization` 等字段写 `[REDACTED]`、记录标 `credentialsRedacted:true`），文件名不含 `credentials`，动作确认文案提示已脱敏；完整凭据只在显式 `includeCredentials`、插件选项 `exportCredentials: true` 或 `MCLOUD_EXPORT_CREDENTIALS=1` 时导出，文件名含 `credentials`，写入 Downloads 并校验 0600（POSIX；拒绝可被他人写入的目标目录），Windows 下权限取决于目录 ACL，动作 label/confirm 随模式切换。
- 插件不内置凭据，不监听端口，不向任何上游服务自动上报数据，也不包含签到、奖励、邀请等自动化任务。

## 文件对照

- 入口与核心：`index.mjs` 插件入口（config、auth 登录/额度/冷却检查、loader `/models` `/images/generations` 聊天 SSE、provider.models）；`src/account.mjs` userId/模型目录缓存（哈希键、single-flight、last-good）与账号级模型读写闸门；`src/api.mjs` 上游 HTTP（首包超时、JSON/流式、`UpstreamError`）；`src/chat.mjs` 单轮对话（SSE、工具调用、超长/空流重试、思考内容）；`src/protocol.mjs` SSE frame 解析与 `readSse`；`src/errors.mjs` 错误映射；`src/models.mjs` 模型条目、公开 id 与旧别名、目录 id、可路由生图模型与 model 回显规则；`src/images.mjs` 文生图请求与流解析；`src/usage.mjs` 额度与套餐。
- 其余模块与文档：`src/redact.mjs` 脱敏；`src/cooldown.mjs` 账号冷却；`src/upload.mjs` 附件上传（三步，complete 失败明确报错且不写缓存）；`src/cdp-login.mjs` CDP 登录窗口与候选令牌去重/退避；`src/browser-runtime.mjs` 浏览器运行时；`src/config.mjs`/`src/pacing.mjs`/`src/params.mjs` 环境变量、账号级节流、OpenAI 参数校验；`src/export-accounts.mjs` 导出账号；`src/credential.mjs` 凭据解析；`src/tools.mjs` 工具；`src/prompt.mjs` 提示词与历史切分；`src/icon.mjs` 图标；`docs/protocol.md` 协议证据；`docs/parity.md` 11 维对齐；`docs/reverse/mcloud/` 逆向证据；`tests/` 离线测试；`tools/check.mjs` 交付检查；`CHANGELOG.md` 变更日志。

## 已知限制

- 工具调用为提示词模拟；无视频/语音模型；上游返回卡片或非回答指令时按正文归因，不驱动 App 端卡片操作。
- 生图请求体无模型字段，固定走账号默认生图模型；仅 `Seedream-5.0-flash` 可路由（目录 id `Seedream-5.0-flash-image`）；请求 `Wan2.7-Image` 等其它图片模型返回 501；响应 `model` 统一为请求公开图片模型 id，上游 raw `modelType` 不透传，未带请求且上游未报时省略。兼容保留：目录 id `Seedream-5.0-flash-image` 与显示名 `Seedream-5.0-flash Image` 含上游 raw id `Seedream-5.0-flash` 子串；宿主是否按 rawId 规则标记该显示名取决于宿主实现。
- `model` 回显（非流式与流式同规则）：统一改写为请求的公开模型 id（公开 id / 旧别名 / 上游 code / 显示名 / `mcloud/` 前缀都归一；请求未带 model 时用解析到的模型公开 id；上游帧缺 `modelType` 时也回退请求/解析到的模型公开 id，不锁空串）；流中换模型、未知上游值与工具/思考/usage 帧都保持一致且不泄漏 raw id；缺 content-type 或 text/plain 上游响应按 SSE/JSON/纯文本分类，无尾换行只处理一次，`data:`/`:` 开头普通文本不被误判为 SSE，纯文本不追加 `[DONE]`，usage 不变；SSE 默认首包 60 秒、空闲 120 秒超时，收到 `finishReason:stop` 或 `[DONE]` 即停读取消，不设 300 秒整请求上限。
- 账号级 429/风控/额度冷却会影响该账号后续请求；本地冷却最长受 `MCLOUD_MAX_COOLDOWN_MS`（默认 30 分钟）约束，不原地等待超长 `Retry-After`；模型缓存与目录以账号为键，并发切换按账号排队；更多协议细节与证据见 `docs/protocol.md`、`docs/parity.md` 与 `CHANGELOG.md`。

## 安装与测试

```bash
magpie plugin add github:johorion/magpie-MCloud
node --test && node tools/check.mjs && node --check index.mjs
```

CI 在 `.github/workflows/test.yml` 运行语法检查、`node tools/check.mjs` 与 `node --test`。

## 许可与来源

MIT，见 [LICENSE](./LICENSE)；变更记录见 [CHANGELOG.md](./CHANGELOG.md)。
