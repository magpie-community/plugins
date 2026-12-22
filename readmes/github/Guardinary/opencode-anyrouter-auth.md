# AnyRouter

面向 **Magpie** 的 AnyRouter（`https://anyrouter.top`）供应商插件。本分支只保留 **PAT 登录**：一个 PAT 入口，可选择填写或导入已有模型 API Key，支持余额、北京时间今日消耗、可选站外用量同步、签到，以及 Claude / GPT / Gemini 模型分派。

**当前主分支为 PAT-only 实现；0.3.0 起为 PAT-only 发布版。** OAuth/密码登录的完整实现保留在本地归档分支 `archive/oauth-login`，供未来上游行为变化时参考；本分支不再包含浏览器登录、密码登录或 RT 续期。

## 安装

### 从 GitHub 安装（发布版）

```sh
magpie plugin add github:Guardinary/opencode-anyrouter-auth#v0.4.0
magpie plugin login anyrouter
magpie quota anyrouter --json
```

### 本地源码

```sh
pnpm install --frozen-lockfile --ignore-scripts
magpie plugin add /absolute/path/to/opencode-anyrouter-auth
magpie plugin login anyrouter
magpie quota anyrouter --json
```

安装命令可能下载依赖；`--ignore-scripts` 禁用依赖生命周期脚本。插件不执行远端 JavaScript，不启动代理或保活服务，不建立账号池，不创建或轮换站点 Key，也不在推理请求内自动重试。

供应商 ID 为 `anyrouter`。运行时依赖 `tough-cookie` 6；[锁文件](<pnpm-lock.yaml>) 固定实际依赖。

## 登录

只有一个入口：**PAT 连接**。

- 必填：AnyRouter 控制台的 `nap_` 开头的个人访问令牌（PAT）。
- 可选：已有完整模型 API Key；或让插件按唯一候选导入已有 Key，或填写目标 Key ID 后读取。
- 不要求 UID；插件会用 PAT 访问官方 `/api/user/self`，以站点返回的 UID 校验身份。
- 不保存浏览器 Cookie、密码、OAuth 会话或 RT。

模型 Key 与站点 PAT 分离：PAT 只用于站点接口，模型请求只使用模型 Key。只配置 PAT 未配置模型 Key 时，账号可查余额、签到和同步用量，但不能测试模型或对话。

### PAT 权限

按 [New API 官方契约](<https://github.com/QuantumNous/new-api/blob/main/docs/authentication.md>) 和 [rc.52 路由 scope](<https://github.com/QuantumNous/new-api/blob/v1.0.0-rc.52/middleware/access_token_routes.go>)：

| 操作 | scope |
| --- | --- |
| 余额、累计消耗 | `profile:read` |
| 今日消耗、站外用量 | `usage:read` |
| 签到状态 / 签到提交 | `wallet:read` / `wallet:write` |
| 读取已有模型 Key | `api_key:read` + `api_key:reveal` |

只查余额时可以只授予 `profile:read`；签到必须额外授予两个 wallet scope。PAT 过期时间由创建时决定，到期后重新创建并重新连接。插件不会把 PAT 当作模型 Key，也不会把模型 Key 发往站点接口。

## 余额、用量与签到

- 余额和累计消耗来自 `GET /api/user/self`，新鲜缓存为 15 秒；限流时最多展示 5 分钟内标明采样时间的历史数据，不作为当前余额使用。
- 今日消耗默认开启，使用有界 `GET /api/log/self` 消费日志汇总；关闭 `site-pat-today-spend` 后只显示余额和累计消耗。
- 站外用量同步默认关闭。仅支持无模型 Key 的 PAT 账号；启用前会提示来源字段不可靠、可能重复计账的风险。
- 签到由 Magpie 调度，不因登录、查余额或同步自动发生。先读 `GET /api/user/checkin`，只有站点明确开放且今日未签到时才提交一次 `POST /api/user/checkin`；缺少 `wallet:read` 或 `wallet:write` 会明确报错，不提交部分签到。
- 限流时所有站点请求共享冷却；模型推理不受影响。验证码/WAF 对相同凭据与接口退避 10 分钟，更换 PAT 或重新连接立即隔离；日志验证码不阻断其他接口。冷却期间只展示 5 分钟内标注采样时间的历史余额，绝不作为当前路由余额。PAT 不绕过验证码，可在官网查看实时余额。
- 验证码和限流错误同时识别 `message_key` 与 `message`；已知 edge Cookie 仅在单次站点操作内使用，不落盘、不进入模型请求。

## 模型与协议

- 模型 Key 不进入站点请求；PAT 不进入模型请求。
- Responses 使用 `@ai-sdk/openai`，Messages 使用 `@ai-sdk/anthropic`，Gemini 使用 `@ai-sdk/google`。原生 Gemini 默认添加 Antigravity CLI 请求头（受独立的 `send-antigravity-headers` 开关控制），`cc-format` 默认走 Messages，不添加 Antigravity 身份。
- Gemini 只归一化已知工具/结构化输出 Schema 中的数值字符串，不遍历 `contents`、签名或数据字段；沿用 4 MiB / 2 秒检查上限。Responses 增加完整自定义工具内联与 `/responses/compact` 兼容；纯 `{id}` 服务端引用阻止内联，非 strict 工具只清理闭合属性表中无效的 `required` 项。未注册的 `/responses/input_tokens` 仍拒绝。
- 支持 `send-codex-headers`（Responses）、`send-antigravity-headers`（原生 Gemini）、`claude-code-compat`、`portable-responses`、`text-filter`、`codex-session-repair` 和 `request-diagnostics` 开关。
- 调用方只能指定官方 `https://anyrouter.top` 的已识别路径。插件拒绝外域、URL 凭据和未知路径，不跟随重定向。可选的[推理反向代理](#按-uid-启用推理反向代理)只在发送前替换目标和认证。
- 明确的 `401 unauthorized client detected` 转为保留登录的客户端配置错误，不把 Key 误判过期。已确认的瞬态错误若包含易被宿主误判为 413 的字节上限词组，脱敏后移至 `x-anyrouter-upstream-error` 头（URL 编码、最多 256 字符），保留真实状态与等待提示；不自动重试。

## 旧账号

本分支只接受 PAT 账号记录。旧 OAuth/密码、旧 `session`/`legacy-session` 记录会本地提示重新连接，不联网、不静默转成空账号。模型 Key-only 原生记录仍可用于推理，但没有站点能力。

OAuth/密码实现及迁移历史见归档分支 `archive/oauth-login`。

## 选项

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `site-pat-today-spend` | 开 | 用 PAT 查询北京时间今日消耗；需要 `usage:read` |
| `site-external-usage` | 关 | 无模型 Key 账号的站外用量同步 |
| `send-codex-headers` | 开 | 仅 Responses（Codex）客户端头 |
| `send-antigravity-headers` | 开 | 仅原生 Gemini 的 Antigravity 客户端头 |
| `claude-code-compat` | 开 | Messages Claude Code 兼容头 |
| `portable-responses` | 开 | 内联完整 Responses 历史 |
| `text-filter` | 开 | 本地词表替换 |
| `codex-session-repair` | 关 | 有损清理旧资源绑定 |
| `request-diagnostics` | 开 | 保守错误诊断，不重试 |
| `inference-relay` | 关 | 仅将匹配 UID 的模型生成 POST 发到本地指定的 HTTPS 代理 |

### 按 UID 启用推理反向代理

**只启用你信任的代理。** 代理运营方能读取专用模型 Key、提示词、工具结果、会话标识和回复。不要把 PAT、现有账号 Key 或其他账号的 Key 填进配置。

1. 在运行插件的用户主目录创建 `~/.config/anyrouter/relays.json`。这是明文密钥文件，Linux 建议目录 `0700`、文件 `0600`，Windows 只给该用户访问权。
2. 用站点 UID、受信任的 HTTPS origin 和单独签发的模型 Key 替换示例值。origin 必须是规范形式，不含用户信息、路径、尾斜杠、查询或片段。代理须支持原协议和路径，不要修改供应商 Base URL。
3. 在 Magpie 插件选项中打开「启用推理反向代理」并确认。**关闭即可恢复直连**，不再读取配置，无需重新登录。

```json
{
  "12345": {
    "origin": "https://relay.example.invalid",
    "key": "REPLACE_WITH_DEDICATED_MODEL_KEY"
  }
}
```

同一 UID 的 PAT 账号共用一条规则，仍须已有推理权限。有效配置中未列出的 UID 和无 UID 的原生 API Key 账号继续直连。文件不可读、JSON 损坏、命中项无效或含额外字段（如 `reuseModelKey`）时，生成请求在本地返回 `400 anyrouter_relay_config`，不会悄悄改用直连。

只代理 Responses、Chat Completions、Messages 和原生 Gemini 的生成操作。登录、签到、余额、用量、Key 导入、模型目录与详情、压缩和计数仍走官方接口。每次插件调用最多发送一次，不重试、不自动切回官方；Magpie 自身的故障转移另行配置。详见[安全边界](<SECURITY.md>)。

## 安全与验证

站点 origin 固定为 `https://anyrouter.top`，只读站点路由、PAT scope 和模型路径均有白名单；不持久化站点 Cookie，不执行远端 JavaScript。真实模型测试、真实签到和真实 PAT 使用由用户自行授权；离线测试只使用合成凭据和本地夹具。

维护中的契约见 [docs/specs/runtime-contracts.md](<docs/specs/runtime-contracts.md>)；PAT 与 OAuth 的能力对照见 [docs/validation/pat-checkin.md](<docs/validation/pat-checkin.md>)。
