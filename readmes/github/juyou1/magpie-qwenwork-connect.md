# magpie-qwenwork-connect

把**千问办公（QwenWork）国内版与国际版**的订阅模型接入 [magpie](https://usemagpie.ai) / OpenCode 的供应商插件。
由 [AlaIchhe/dsh-qwenwork-connect](https://github.com/AlaIchhe/dsh-qwenwork-connect) v2.0.0（DSH 插件）移植而来，
完整复用其经过安全审计的协议层（官方 OAuth 设备码 / PAT 登录、T1→T2 MaaS 令牌体系、chat-modes-v2 动态目录、账户积分 API）。

| 供应商 id | 站点 | 网关 |
| --- | --- | --- |
| `qwenwork` | 国内版 `.cn` | `gateway.qwenwork.cn` |
| `qwenwork-intl` | 国际版 `.ai`（QwenWork Global） | `gateway.qwenwork.ai` |

## 安装

```sh
# 本地文件夹就地加载（推荐，无需构建——Bun 直接跑 TypeScript）
magpie plugin add /path/to/magpie-qwenwork-connect

# 登录（二选一：浏览器设备码授权，或 PAT）
magpie plugin login qwenwork          # 国内版
magpie plugin login qwenwork-intl     # 国际版

# 验证
magpie plugin                         # 应显示 signed in
magpie provider test qwenwork-intl
magpie quota                          # 套餐 / 积分窗口
```

之后 agent 用 `qwenwork/<model>` 或 `qwenwork-intl/<model>` 访问模型（如 `qwenwork-intl/qwen4-max`）。
应用内：插件 → 添加插件 → 填本文件夹路径 → 在供应商行登录。

PAT 获取：千问办公客户端「设置 → 个人访问令牌」。登录方式选 “Personal Access Token (PAT)”。

第三种方式：**导入 Access / Refresh Token**——已有登录态（如从客户端或其他工具导出的
T1 令牌对）可直接粘贴 access token（必填）与 refresh token（可选）。插件会先校验令牌
（过期且带 refresh 时立即续期），再调官方账户接口确认有效性并补全身份信息后入库。

## 架构（DSH → magpie 对照）

| 原 DSH 插件 | 本插件 |
| --- | --- |
| cordis 树注册（`cordis.patch.yml`） | `config` 钩子注册 `cfg.provider[providerId]` |
| DSH `LlmAdapter` + 四协议 driver | AI SDK 按模型原生协议直连：`@ai-sdk/anthropic` / `@ai-sdk/openai-compatible` / `@ai-sdk/openai`（模型级 `provider.npm`） |
| `startDeviceLogin` / CLI 登录 | `auth.methods`：OAuth device flow（PKCE，`method: "auto"` 自动轮询）+ PAT（password prompt） |
| `FileCredentialStore`（`~/.dsh/*.json`） | magpie `plugin-auth.json`（600 权限，账号作用域） |
| `MaasSessionBroker`（T1→T2，ttl/2 续签） | 原样复用，每账号一个实例，在 `auth.loader` 闭包内 |
| token-refresh（T1 续期） | `auth.refresh` 钩子（`refreshLead` 5 分钟）+ fetch 内过期兜底 |
| chat-modes-v2 目录 | `provider.models` 钩子，映射 `rate`/`rateWas`/`tag`/`variants` 等 magpie 扩展字段 |
| 账户积分看板 | `auth.usage` → `magpie quota` / 账号卡片 |
| DSH 会话投影 | `chat.headers` 钩子：`sessionID` → 稳定 UUID → `x-session-id`（同会话共享 MaaS session 与提示词缓存） |

请求路径：AI SDK 生成 `{baseURL}/chat/completions` 等 → loader 的 `fetch` 把路径规范化到 `/v1/*`、
重写 origin 到签发的 MaaS base、注入 T2 Bearer 与 `x-mm-*` 归因头；401 时按凭据指纹精确失效并单次重试。

## 与原版的差异 / 限制

- **Gemini 原生格式模型不暴露**：网关的 `/v1/contents` 路由与 `@ai-sdk/google` 的路径不匹配；
  目录中 `format: gemini` 的条目会被跳过（其余三种协议正常）。
- **不支持 VPC 自定义 CA / insecureTls**：原 `runtime/transport.ts` 的 undici 定制未移植；
  网关来源白名单仍允许 `*.vpc.qwenwork.cn/.ai`（标准 TLS）。
- 无设置面板 / 换肤等 DSH UI；配置走 magpie 插件选项与供应商设置。
- **插件零磁盘写入**：machine-id 每次登录随机生成并随 auth 记录持久化（magpie 宿主可能拦截
  对 `~/.dsh` 等目录的写入）；凭据统一存 magpie `plugin-auth.json`。
- 安全加固：网关来源加了**白名单**（仅官方网关与 VPC 域），修复了原版审计中
  “凭据文件/JWT iss 可把 token 重定向到任意 https 主机” 的低风险点。
- 凭据、日志均不出本机；插件不记录对话内容。

## 开发

```sh
bun test        # 离线单元测试（tests/lib.test.ts，纯函数，无网络）
```

协议层源码在 `src/protocol` 与 `src/shared`，与上游 v2.0.0 逐字节一致（未改动）；
magpie 适配层为根目录 `index.ts`（钩子接线）与 `lib.ts`（纯函数）。

## 致谢与许可

- 协议层：[AlaIchhe/dsh-qwenwork-connect](https://github.com/AlaIchhe/dsh-qwenwork-connect)（MIT）
- 本插件：MIT（见 LICENSE）

仅限本人持有的账号在本机使用；不要公开部署网关或共享登录凭据。