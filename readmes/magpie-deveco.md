# magpie-deveco

magpie 供应商插件：华为 DevEco Code 的内置模型，用华为账号按 DevEco Code 的方式登录，列出账号自己的模型、对话补全与积分。

- 供应商 id：`deveco-code`
- 对外模型：`GLM-5.1-DevEco`、`GLM-5.3-DevEco`（+ 内部视觉回落模型，默认隐藏）
- API：`@ai-sdk/openai-compatible` → Chat Completions
- 直连上游，无需安装或运行任何本地代理；magpie 本身就是网关

## 功能

- **双登录方式（支持多账号）**：华为账号浏览器 OAuth；或直接粘贴 JWT Token（无头 / 远程环境）。
- **自动续期**：保存长效 JWT，access token 到期前自动刷新；遇到 401 也会刷新并重试一次。
- **动态模型清单**：拉取账号实际可用模型、上下文窗口与多模态能力。
- **协议兼容修正**：`developer→system`、对象 `tool_choice→required`、`max_completion_tokens→max_tokens`（按渠道上限钳制）、`enable_thinking`、非流式自动切 `/no-stream/chat/completions`、每轮结束释放上游队列槽。
- **视觉自动路由**：纯文本模型收到图片时自动降级到视觉模型；历史消息里的旧图替换为 `[图片]` 占位。
- **上下文溢出修错**：把上游的溢出报错重写为标准的 `context_length_exceeded`，让 Agent 自动压缩上下文而非直接报错（流式与非流式都覆盖）。
- **用量显示**：优先展示积分余额，未开通积分的账号回退展示时 / 周 / 月额度。
- **地区合规**：仅支持中国大陆实名账号；欧洲时区请求返回 451。

## 安装

```bash
magpie plugin add magpie-deveco     # 从 npm 安装（或 magpie plugin add <本地文件夹>）
magpie plugin login deveco-code          # 完成华为账号登录
magpie provider test deveco-code         # 期望：✓ chat …ms
```

装好后把任意 agent 的模型设为 `deveco-code/GLM-5.3-DevEco` 即可使用。

## 配置项（环境变量）

| 变量 | 作用 | 默认 |
|---|---|---|
| `DEVECO_USE_ENV_FETCH` | `1` = 用 undici `envFetch`（尊重 HTTP(S)_PROXY）；否则用宿主 fetch | 宿主 fetch |
| `DEVECO_MAX_CONCURRENCY` | 上游并发 | 1 |
| `DEVECO_VISION_MODEL` | 图文降级目标视觉模型 | `Qwen3_5_397B_A17B_w8a8_single` |
| `DEVECO_TEXT_ONLY_MODELS` | 视为纯文本的模型（逗号分隔，覆盖云端判定） | GLM-5.1, GLM-5.3 |
| `DEVECO_LOG_LEVEL` | debug / info / warn / error | info |

## 凭据存放

- magpie 账号凭据：`plugin-auth.json`（与 OpenCode `auth.json` 同格式，可互相迁移）
- 长效 jwtToken：`<config>/opencode-deveco/jwt.json`（权限 0600，用于静默刷新 access token）

## 排错

- **模型不在选择器里**：确认已 `magpie plugin login deveco-code` 登录，再 `magpie provider test deveco-code` 检查连通性。
- **登录报「仅支持中国区账号」**：需要中国大陆华为账号且已完成实名认证。
- **请求 401 / 授权过期**：重新执行 `magpie plugin login deveco-code`。
- **欧洲时区 451**：DevEco 仅面向中国大陆，不支持欧洲时区发起请求。
