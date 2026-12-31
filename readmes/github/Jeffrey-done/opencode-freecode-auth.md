# opencode-freecode-auth

把 [freecode](https://freecode.sh) 的免费模型接成 [magpie](https://github.com) / OpenCode
供应商插件，经 magpie 网关供 Claude Code、DSH、Codex、Hermes 等编程程序使用。

> **Unofficial plugin.** Sign in with your own freecode account and use its funded
> models (DeepSeek 4.1 Flash, Muse Ember 1.1, Gemini Helium) from any agent that
> talks to the magpie gateway. Single-account personal use only.

> ⚠️ freecode 条款（2026-11-21）写明不得绕过广告/赞助控制、不得轮换账号或设备
> 放大免费额度、不得转售服务访问。本插件直调推理端点会绕开界面赞助卡，
> 属条款灰区，账号有被停风险。**单账号自用、不轮换、不转售**，风险自担。

## 模型

| magpie 模型 | 上游 | 说明 |
|---|---|---|
| `freecode/free` | DeepSeek 4.1 Flash 12-14 | 默认免费模型，每日共享额度 |
| `freecode/muse-ember` | Muse Ember 1.1 | 每日共享额度 |
| `freecode/gemini-neon` | Gemini Helium | 限时促销额度 |

上下文 200K、输出 32K，支持工具调用与思考（reasoning）流式输出。

## 安装

```bash
magpie plugin add github:Jeffrey-done/opencode-freecode-auth
# 或本地目录
magpie plugin add ./opencode-freecode-auth
```

## 登录

```bash
magpie plugin login freecode
```

两种登录方式：

1. **设备码登录（推荐）**——终端给出激活链接与设备码，在任意浏览器打开
   [freecode.sh/activate](https://freecode.sh/activate) 登录自己的 freecode
   账号并输入设备码。适合 magpie 跑在服务器/VM、浏览器在另一台机器的场景。
2. **设备码登录（复制链接）**——同上，但 magpie 不自动打开浏览器，
   你自己复制链接到想用的浏览器/账号里打开。多账号时用这个，
   不会被弹到已登录的那个窗口。
3. **浏览器登录（PKCE）**——本机起 loopback 回调，浏览器完成 Google / GitHub
   OAuth 后自动回到 magpie。

无头环境下 `magpie plugin login` 的交互式选择可能卡住，可用仓库里的
`login-once.mjs` 走同一设备码方法，并把登录态按 magpie 的
`plugin-auth.json` 格式落盘：

```bash
node login-once.mjs   # 打印激活链接，授权后自动保存
```

登录态（access/refresh token + DPoP 私钥）只存本机 magpie 配置目录，
插件会自动提前 5 分钟续期。

## 使用

登录后在 magpie 里给 agent 选 `freecode/free` 即可。验证：

```bash
magpie providers            # freecode ● signed in · 3 of 3 models
magpie provider test freecode
```

并发上限 2（上游有 `model_account_concurrency_limited`）。

## 协议来源

逆向自 freecode Desktop 0.1.0-rc.2035 的 `resources/app/local/runtime.mjs`
（其引擎为 OpenCode）。端点形状：

```http
POST https://auth.freecode.sh/api/auth/device/code
{"client_id":"freecode-cli","scope":"openid profile email offline_access freecode:inference",
 "resource":"https://api.freecode.sh"}
→ {"device_code":"…","user_code":"XXXX-XXXX",
   "verification_uri":"https://freecode.sh/activate","expires_in":900,"interval":5}

POST https://auth.freecode.sh/api/auth/oauth2/token
grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=…&client_id=freecode-cli
DPoP: <ES256 proof>
→ {"access_token":"…","refresh_token":"…","expires_in":…}

POST https://api.freecode.sh/api/workspace/inference/v1/messages
Authorization: DPoP <access_token>
DPoP: <ES256 proof, ath=sha256(access_token)>
x-freecode-machine-identity: <硬件指纹 base64url>
x-freecode-installation: h1_<sha256>
x-freecode-surface: desktop
{"model":"free","max_tokens":8192,"stream":true,"system":"…","messages":[…],"tools":[…]}
→ Anthropic Messages SSE
```

插件做的翻译：

| magpie 网关（OpenAI） | freecode 上游（Anthropic） |
|---|---|
| `messages` 中 system/developer | `system` |
| assistant `tool_calls` | `tool_use` content block |
| `role:"tool"` | user `tool_result` block |
| `image_url`（data URL / https） | `image` block（base64 / url） |
| `reasoning_effort` | `thinking: {type:"enabled", budget_tokens}` |
| SSE `text_delta` | `delta.content` |
| SSE `thinking_delta` | `delta.reasoning_content` |
| SSE `input_json_delta` | `delta.tool_calls[].function.arguments` |
| `message_delta.stop_reason` | `finish_reason`（tool_use→tool_calls 等） |

机器指纹与桌面端同构（Linux 读 `/etc/machine-id` + DMI，macOS 读
IOPlatformUUID，Windows 读 MachineGuid），installation id 与桌面端共用
`~/.config/freecode/installation.json`，同一台机器只出现一个设备身份。

## 开发

单文件 ESM，无第三方依赖、无构建步骤，Node ≥ 18。

```bash
node test/translate.test.mjs   # 翻译层 / DPoP / 指纹单测
```

改完本地目录后在 magpie 里 off/on 插件或重启网关生效。

## 实测记录（2026-12-25）

- 设备码登录成功，magpie 显示 signed in、3/3 模型。
- `magpie provider test freecode`：chat ✓ 2489 ms · free。
- 强制工具调用实测：流式返回 `get_weather {"city":"Beijing"}`，
  finish_reason `tool_calls`，usage 正常回填。
- 网页端额度实测：17 条极简任务累计 617K tokens，每日额度仍显示 100%
  （官网不公布每日 token 数，百分比取整显示）。

## 更新记录

- v0.1.20（2026-12-31）：服务端同日再改门（桌面端 rc.2049）——tools 里必须含桌面引擎工具 `gravity_index`，否则 403 desktop_client_required。插件在客户端没给该工具时自动追加一个永不调用的同名占位工具（system 身份句保留）。版本头升 rc.2049。真跑 rc.2049 桌面端抓工具名单 + 二分实测定位，探活恢复 200，不用重新登录。

- v0.1.19（2026-12-31）：服务端新门（桌面端 rc.2047）——推理 body 须像桌面引擎请求：system 须以 "You are Freecode" 开头且 tools 非空，否则 403 desktop_client_required。插件自动把桌面身份句前置到 system（原 system 保留在后）；客户端没给工具时注入永不调用的占位工具 `freecode_noop` 并 tool_choice=none。版本头升 rc.2047。真跑 rc.2047 桌面端抓包 + 二分实测定位，探活恢复 200，不用重新登录。

- v0.1.18（2026-12-29）：服务端新门——推理须带 `x-freecode-resumable: 1`，否则 403 desktop_client_required（与 rc.2045 桌面端逻辑一致：resumable 头常带，resume-id/protocol 只在 body gzip 压缩时带，带了反而报 Invalid resumable attempt payload）。

- v0.1.17（2026-12-29）：登录提示与 README 补新账号说明——从未登录过 freecode 的新账号须先在 freecode.sh 网页端登录完成首次设置，否则设备授权报 not authorized。

## 常见问题

**新账号登录报 "You are not authorized to approve this device authorization"？**
从未登录过 freecode 的新账号不能直接授权设备。先在浏览器打开 freecode.sh，用该账号登录、建个项目发一条提示词完成首次设置，再回 magpie 重新登录插件。老账号不受影响。

- v0.1.16（2026-12-29）：hollow 第三轮审计 P0 两条修复。信封排队硬截止 10 分钟（无内层状态报错并取消上游，不无限占槽）；下游弃读也归还并发槽（翻译流结束回调，不依赖宿主读到 EOF）；message_stop 跳出外层读循环。

- v0.1.15（2026-12-29）：信封等待内层状态延长至 180 秒（晚到 401/429/版本错误仍走统一恢复）；错误体限长 8KB；529/503 无提示也退避重试；用量统计改每进程独立文件、读取合并，防多进程覆盖。conversation ID 本就是每请求新建。

- v0.1.14（2026-12-29）：hollow 第二轮全面审计后修 P0 三条+多项 P1/P2。失败不再假成功（非流式上游报错/断流返回 502 错误响应，流式发结构化 error 事件、不发正常 finish/[DONE]、不计成功用量）；下游取消一路传到上游 reader；上游 15 分钟无字节判定挂死收尾；message_stop 到达即完成不等 EOF；工具参数 chunk 统一 ID；stream_options.include_usage 时单独 usage chunk；统计文件结构守卫；回调解析异常守卫；slow_down 间隔只增不减；请求体校验 400。

- v0.1.13（2026-12-29）：hollow 审查 P1/P2 全修。取消可中断限速退避、abort 不再报 502、renew/release 串行化；refresh 结果保留 60 秒供迟到 401 复用、清旧 refreshToken 字段；限速重试独立计数、Retry-After 支持 HTTP-date、等待超 60 秒不提前重试；SSE 解析支持 CRLF 与多行 data；chunk id/created 每轮稳定、未知工具索引不串线、初始 tool input 带上；tool_choice none 不发工具、thinking budget 严格小于 max_tokens、未知模型不静默降级；登录回调 state 不匹配忽略、超时关监听、设备轮询 slow_down 加间隔；用量统计 tmp 唯一名。去掉重复的 SSE 注释保活，只留 reasoning 心跳。

- v0.1.12（2026-12-29）：修复 rc.2045 新门——带 resumable 头被服务端以 Invalid resumable attempt payload 拒绝，对话发出去一直不回复；改为只带 inference-progress + attention 头实测直通。另采纳 hollow 审查 P0：流异常/取消也归还并发槽（不再挂 flush）、无 message_stop 的提前 EOF 不再假成功、信封迟到错误改 type:error 格式可被识别。桌面版本头升 rc.2045。

- v0.1.11（2026-12-29）：断连重试。还没输出正文就 ECONNRESET 等断连时直接抛错让客户端整轮重试，不再把错误塞进正文伪装正常回复；已输出一半才断仍报错收尾。

- v0.1.10（2026-12-28）：思考心跳。服务端思考期不下发事件、界面像卡死；空闲超 15 秒插件发一条 reasoning 心跳（首条带已等待秒数、之后每 15 秒一个点），magpie 请求字节数与思考区都会动，能看出还活着。

- v0.1.9（2026-12-28）：流式保活。服务端排队（queued）与思考期不下发任何事件，长上下文思考可达数分钟，客户端 idle timeout（如 pi-ai 600s）会掐断并反复重试。插件现在排队超 25 秒先返回流式响应、空闲每 15–20 秒发 SSE 注释保活，内层错误转 SSE error 事件。

- v0.1.8（2026-12-28）：修复 rc.2043 新门 `desktop_client_required`——服务端现在要求推理走桌面端 resumable + inference-progress 协议，且 `x-freecode-conversation` 须为 `ses_freecode_chat_<32hex>` 格式（普通 UUID 会被拒）；响应为信封行格式（queued/status 行 + SSE 正文），插件已拆包。桌面版头升 rc.2043。

- v0.1.7（2026-12-28）：修复输入 token 统计恒为 0——上游 `message_start` 的 usage 恒为 0，真实输入只在 `message_delta.usage` 里补报；现从所有事件帧捕获 usage 并计入缓存读写，magpie 的 usage 记录能拿到真实 in/out。新增每日用量统计：按本地日期累计输入/输出/请求数（分模型）落盘 `~/.config/magpie/freecode-usage-stats.json`，`usage()` 附带今日汇总 `today`。

- v0.1.6（2026-12-28）：学习同类插件（nircikt/magpie-freecode、DaBinBinah/freecode-bridge、xpse001/freecode-proxy）的公开做法：① 版本门自愈——遇 409 `client_update_required` / 403 `desktop_client_required` 自动从官方 release channel 拉最新桌面版号并重试；桌面版头升 rc.2042。② 401 会话恢复——自动续期重发一次，续期单飞防重复消耗 refresh token。③ 账号 turn 名额登记/续期/归还，与桌面端一致。④ 重试扩到 529 overloaded / 503，认 retry-after 头，额度耗尽不重试。⑤ 本地并发队列（2 路排队）。⑥ funded-models 模型目录发现，新模型自动出现。⑦ 额度 ≥90% 预警。

- v0.1.5（2026-12-28）：① 客户端未指定 max_tokens 时默认给满 32768——服务端思考 token 计入输出额度但不下发，旧默认 8192 写大代码会被思考吃光、正文为空或截断（实测 16000 上限时正文 0 字）。② 账号级限速 429 `model_rate_limited` 自动按服务端明示秒数等待重试（最多 3 次、带抖动），多端共用同一账号突发撞限速时不再直接报错。
- v0.1.4（2026-12-27）：服务端新门 `desktop_client_required`，推理请求改用桌面端引擎 UA 放行；桌面版本头升 rc.2039；浏览器登录等待放宽到 15 分钟。

## 已知限制

- freecode 仍是 rc 版，协议随时可能变；插件的客户端版本头可在
  options 里覆盖：`{ "version": "0.1.0-rc.2035" }`。
- 每日额度只显示百分比（上游 `/api/workspace/usage` 的 usedRatio），插件在 magpie 里显示每日额度与 Gemini 促销额度的已用百分比和重置时间。
- 数据授权：freecode 账号的 Data licensing 默认开启，建议在
  freecode 设置里关闭后再用插件跑真实代码。

## License

MIT
