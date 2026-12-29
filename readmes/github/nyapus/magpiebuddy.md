# opencode-codebuddy-auth

把 `iJetLi/deepseek-harness-codearts` 的 **CodeBuddy 渠道**（腾讯 CodeBuddy IDE 订阅）移植成的 magpie / OpenCode 供应商插件。插件结构参考了 `magpie-community/opencode-workbuddy-auth`。

- 插件提供方（provider）：`codebuddy`
- 上游地址：`https://copilot.tencent.com`
- 接口协议：OpenAI Chat Completions（`@ai-sdk/openai-compatible`）
- 无运行时依赖，单文件 `index.mjs`

## 支持的能力

| 能力 | 说明 |
| --- | --- |
| 浏览器登录 | `external-link-v2` 轮询登录：`POST /v2/plugin/auth/state` → 打开 `authUrl` → 轮询 `/v2/plugin/auth/token` 与 `/v2/plugin/login/account`，自动识别企业/团队账号 |
| 登录续期 | `POST /v2/plugin/auth/token/refresh`，请求头带 `X-Refresh-Token`、`X-Auth-Refresh-Source: ide-main`；`rotating: true`，提前 5 分钟续期；401 时自动续期并重试一次 |
| 模型发现 | `/console/enterprises/<enterpriseId 或 personal>/models` + `/v3/config` 合并，过滤 `auto`、内部/补全/画图/短输出模型，解析上下文、图片、推理档位、积分倍率与限时促销 |
| 对话转发 | `POST /v2/chat/completions`，补齐 `X-Domain`、`X-Product: CodeBuddy`、`X-Product-Code: codebuddy`、`X-Agent-Purpose: conversation`、`X-IDE-Name/Type/Version`、`X-Conversation-*`、企业头 |
| 请求体兼容 | 首条不是 `system` 时补占位 system（`You are a helpful assistant.`）；按腾讯内容指纹窄改写 system/assistant 文本；assistant 自动补 `reasoning_content`、空消息丢弃或 `content: null`；DeepSeek 系注入 `thinking: {type:"enabled"}` 与合法默认 `reasoning_effort`；补 `prompt_cache_key` 与模型输出的 `max_tokens` |
| 模型展示 | 模型名附带积分倍率（`x0.29` 或促销 `x0.50→x0.17`），同名模型按 id 公共前缀自动加变体后缀消歧（如 `Hy3` 与 `Hy3 · X`） |
| 工具 schema 清洗 | 发送前递归修复腾讯严格校验会拒绝的 JSON Schema：根级 `$schema`/`$id`、裸属性表、`type:"object"` 缺 `properties`、数组缺 `items`、`pattern` 中的 `\0` → `\x00`，覆盖 `properties`/`$defs`/`anyOf`/`items` 等嵌套容器 |
| 超时与传输重试 | 响应头超时默认 240s；SSE 首 token 超时默认 120s、chunk 间隔超时默认 120s；传输错误与超时同账号重试默认 2 次（线性退避），耗尽返回可读的 `504 timeout` / `502 transport_error`；SSE 流内中断包装为 transport error |
| 错误分类与重试 | 识别模型繁忙 `429 + 14003`（同账号退避重试最多 2 次，2s/4s）、普通 429 限流、`11140` 账号安全策略拦截、`11128` 渠道校验、`11128` 内容指纹拦截；`11115`/`prompt is too long: N tokens > M maximum`（含 `\u003e` 转义）归为 `context_length_exceeded`；`100000` 图片预算且剩余图片 > 32 张归为 `IMAGE_OFFLOAD_REQUIRED`；`11133 Invalid request parameters` 检测工具调用/结果孤儿并给出新建会话提示；5xx 短暂重试 1 次 |
| 会话关联头 | `deepseek-v4.1-flash` 且存在 sessionId/账号时，`X-Conversation-ID` 按 `[provider, uid, uid, sessionId]` 做 HMAC-SHA256 生成稳定 UUID；`X-Conversation-Request-ID` / `Message-ID` 每次请求随机 32 位 hex；其他模型 `X-Conversation-ID` 等于请求 ID |
| 积分余额 | `POST /v2/billing/meter/get-user-resource`，汇总有效资源包的 `CycleCapacityRemainPrecise` |
| 每日签到 | `POST /v2/billing/meter/checkin-activity-status` + `/daily-checkin`；区分 `claimed / done / inactive / failed`，不会把「已签到记录写入失败」误判成已领取 |
| 企业账号 | 支持 `enterpriseId` 请求头、企业模型 scope，以及 `<企业>.sso.copilot.tencent.com` 等云端企业域名切换 |
| 默认模型 | 内置 16 个兜底模型（Hy4 preview、Hy3、DeepSeek-V4、GLM-5.x、Kimi、MiniMax 等），拉取失败时仍可用 |

## 安装

### 本地文件夹（开发调试）

```sh
magpie plugin add ./magpie-codebuddy-plugin
magpie plugin
magpie plugin login codebuddy
magpie provider test codebuddy
```

login 会打印 `https://copilot.tencent.com/login?platform=ide&state=…`，在浏览器里登录 CodeBuddy 后自动完成。

### 从 GitHub / npm

```sh
magpie plugin add github:<owner>/<repo>
# 或发布到 npm 后
magpie plugin add npm:opencode-codebuddy-auth
```

## 在 magpie 里的使用

登录成功后，模型列表会出现 `codebuddy/<model>`，例如 `codebuddy/deepseek-v4.1-flash`：

```sh
magpie ls
magpie opencode codebuddy/deepseek-v4.1-flash
```

CodeBuddy 拥有独立额度：在 magpie 的供应商设置里可看到「积分」余额窗口和每日签到按钮。

## 超时与重试配置

默认值适合日常使用，也可以用环境变量覆盖：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MAGPIE_CODEBUDDY_HEADER_TIMEOUT_MS` | `240000` | 等待响应头的超时；失败会按传输重试次数重试 |
| `MAGPIE_CODEBUDDY_FIRST_TOKEN_TIMEOUT_MS` | `120000` | SSE 首个数据块等待超时 |
| `MAGPIE_CODEBUDDY_CHUNK_TIMEOUT_MS` | `120000` | SSE 两个数据块之间的最大空闲时间 |
| `MAGPIE_CODEBUDDY_TRANSPORT_RETRIES` | `2` | 响应头超时或传输错误时同账号额外重试次数 |
| `MAGPIE_CODEBUDDY_TRANSPORT_RETRY_DELAY_MS` | `300` | 传输重试基准延迟，按第 n 次乘以 n |

同时兼容对应的 `DSH_BUDDY_*` 环境变量名（`DSH_BUDDY_HEADER_TIMEOUT_MS`、`DSH_BUDDY_SSE_FIRST_TOKEN_TIMEOUT_MS`、`DSH_BUDDY_SSE_CHUNK_TIMEOUT_MS`）。

> 说明：图片预算超限目前只返回 `IMAGE_OFFLOAD_REQUIRED` 和需折叠张数，不会自动裁剪历史图片（magpie 插件没有图片折叠钩子）；`11133` 历史工具配对检测也只在本地提供诊断和文案。

## 目录结构

```
magpie-codebuddy-plugin/
├── package.json      # 插件元数据（magpie.name/summary、keywords 含 magpie-plugin）
├── index.mjs         # 插件实现（config / auth / provider / chat.headers）
├── index.test.mjs    # 52 个 bun test 用例
└── README.md
```

## 测试

```sh
cd magpie-codebuddy-plugin
bun test
```

当前 52 个用例全部通过，覆盖：配置声明、token/账号解析、模型过滤与合并、促销时段、登录轮询、续期、401 重试、企业域名改写、请求体兼容（system 占位、指纹改写、assistant 序列化、reasoning_effort）、工具 schema 清洗、11115/图片预算/工具配对检测、响应头与 SSE 超时、传输重试、模型展示名、错误分类与重试、稳定会话头、余额汇总、签到状态分类。

真实 magpie v0.1.7984 沙箱验证：

```
✓ added ./magpie-codebuddy-plugin
loaded:  provides ["codebuddy"], files: [".../index.mjs"]
magpie plugin login codebuddy --no-open
→ 打印真实登录链接 https://copilot.tencent.com/login?platform=ide&state=…
```

## 来源与差异说明

- 登录、刷新、请求头、模型解析、积分与签到逻辑来自 `deepseek-harness-codearts` 的 `src/buddy-oauth.ts`、`src/buddy-adapter.ts`、`src/buddy.ts`、`src/credits.ts`、`src/product.ts`。
- 插件外壳、401 续期重试、模型展示字段（`rate`/`rateWas`/`free`/`variants`）、`same` 账号判重参考 `magpie-community/opencode-workbuddy-auth`。

未移植的部分（如需可继续加）：

1. 桌面端凭据导入、API Key 登录方式（deepseek-harness 的 CodeBuddy 渠道只做浏览器登录）。
2. 多模态图片预算的自动裁剪/折叠、原生搜索（`/agenttool/v1/search`）、语音（TTS/ASR）等适配逻辑。
3. 企业自定义模型端点 `/console/enterprises/<id>/config/models` 的合并（目前用企业 scope 的 `/models` + `/v3/config`）。
4. 长期签到任务、旅行/盲盒等成长活动接口（`buddy-growth.ts` 中的活动接口）。