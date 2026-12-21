# @magpie-community/opencode-loomy-auth

[OpenCode](https://opencode.ai) / [magpie](https://usemagpie.ai) provider 插件：**Loomy（讯飞，`loomyad.xunfei.cn`）**——登录、模型清单、聊天转发、双积分钱包与每日签到（网页会话）。

请求形态移植自 [aimod-cc/agent2api](https://github.com/aimod-cc/agent2api)（MIT）的 `providers/loomy`，按 magpie 插件 API 重写。

## 安装

```
magpie plugin add @magpie-community/opencode-loomy-auth
magpie plugin login loomy     # 选「微信扫码登录」「短信验证码登录」或「手动粘贴 session」；要签到就同时填网页会话 loomy_web_session
```

## 能力

- **登录与导入**：`微信扫码登录`（本地页面展示微信开放平台二维码；已绑定手机号的微信直接换 session，未绑定的按页面提示用短信绑定手机号；session **14 天**）、`短信验证码登录`（发码 → 输入 6 位码完成，session **14 天**）、`手动粘贴 session 或 JSON`（支持直接粘贴单个账号 JSON）、`从文件导入账号…`（批量导入 Loomy 桌面端 `auth-session.json`、`dsh-connect-loomy` 导出的账号 JSON、单个/数组 `{session/access/material/token}` 或 `plugin-auth.json`，导入前向 `/api/v1/models` 校验有效性），以及已有账号在 `⋯ › 重新登录` 下 `只更新网页会话`。
- **无续期接口**：session 过期（业务码 `020002`/`100002`）需重新登录（短信或粘贴）。网关对失效的 session 回 HTTP 200 加业务码（对话、画图也一样），插件把它报成 401 并告诉 magpie 登录已失效；其它业务码报成 502，带上厂商的原话。HTTP 401/403 只有带着这两个业务码才算登录失效；不带的（代理、防火墙拦下的请求）报成 502 并保留登录，magpie 换下一个账号，不会要求重新登录。登录失效的提示会写上这次登录的日期。
- **聊天**：`POST {modelBase}/chat/completions`，OpenAI 形态基本透传，两处适配（参照实现 `reasoning_patch` / `images.rs`）：思考档折进 low/medium/high（超档删除）、旧版 DeepSeek（deepseek-v4-flash-0731）的 data-URI 图片转 `<image_base64>` 标记（只有 deepseek-v4-flash / -0731；DeepSeek-V4.1-Flash 和 deepseek-v4-flash-1017 收 OpenAI `image_url`，不转，#811、#1139）；SSE；请求头必须带 `charset=utf-8`（上游对无 charset 的 body 按 GBK 解码）。聊天和画图都带上 Loomy 2.0 客户端自报的身份头：`X-Loomy-Client: loomy-desktop/2.0.0`（聊天另带 `X-Loomy-Kernel: pi/1.4.0`）、`traceparent`、`TurnId` 和 `X-Loomy-Device-ID`（本机装了 Loomy 客户端时就用它自己的 `~/.loomy/device-id`，否则每个账号固定一个，#1970、#2779）；聊天另带 `chatid`（同一个对话每轮相同，由 magpie 给的对话 id 和账号一起算哈希得来）和每次新生成的 `msgid`（#2779）。`X-Loomy-Device-Token` 和 `X-Loomy-Risk-Authorized` 不发：设备凭证是客户端在浏览器窗口里跑风控 SDK 得来的，插件没有，也不能冒称已经通过。请求超过 Loomy 的大小上限时网关回 400「请求有误，请重试；若多次出现请更新应用版本」，这话既不匹配 magpie 的 `tooLongRe`（对话太长）也不匹配 `bodyCapWords`（请求体字节超限），整轮就停在那里，组里的其他成员也不会被问；插件把这样的 400 按它本来的意思报成 413（`request_too_large`，带上请求的字节数和厂商原话），magpie 于是学着这个上限、把后续请求裁到上限内（丢掉历史里最老的图片），并去问能接住这个请求的其他成员（#2083）。上限计的是**送给模型的全部内容**（2026-12-11/12 实测）：消息内容（含 system）和工具的 schema 都算（3,000,000 字内容单独能过，同一份内容再带约 1.9 MB 工具定义就被拒），`tool_calls` 的 arguments 也算；一条消息 3,145,476 字节内容能过、3,145,477 被拒。不是字符数（同样 1M 中文字符是 3 倍字节，会被拒），也不是包在外面的那层 JSON（同样的 body 用美化过的 JSON 发、内容更短，就能过）。插件量的是自己发出去的整个 body，比网关数的多几百字节，所以上限取 3 MiB 减一点余量。
- **画图**：`POST {modelBase}/images/generations`（doubao-seedream-5-lite / qwen-image-3.0-pro / Hy-Image-3.5-preview），body 按 magpie 写的原样透传，`Accept: application/json`（不是 SSE），回答是普通 JSON（`data[].url`、`points_consumed`）。401/403 同对话：带登录失效业务码才算失效。`/images/edits`（改图）暂不转发：magpie 发给插件的改图是 multipart，Loomy 网关收不收这种改图没有实测过（#609）。
- **视频**：Seedance 2.0 / 2.0 Fast / 2.5 等视频模型，按 Loomy 2.0 客户端自己的视频接口走同一网关：`POST {modelBase}/videos` 创建任务（`{model, prompt, size, seconds, generate_audio, frame_images}`，带 `Idempotency-Key`），`GET {modelBase}/videos/{id}` 查进度，`GET {modelBase}/videos/{id}/content` 取 mp4（跳转到下载地址时不带登录态，只跟随公网 https 地址）。magpie 发来的 OpenAI 形态请求在插件里改写：尺寸只有 720p（1280x720，默认）和 1080p（1920x1080），Fast/Mini/Flash 模型只有 720p；时长 4–15 秒；默认带音频；只收一张首帧图（不收尾帧和参考图）；请求体上限 3 MiB。超出这些的请求在插件里直接拒绝，不发给 Loomy。任务状态 `acceptance_unknown` 当作进行中，`cancelled`/`expired` 当作失败并说明原因。
- **模型**：登录前给静态表（2026-10-16 实抓 `/api/v1/models` 的 chat 模型：DeepSeek-V4.1-Flash / deepseek-v4-flash-0731 / MiniMax-M3 / Kimi-k2.6 / qwen-3.8-max / GLM-5.3-Flash / qwen3.8-flash / spark-x / mimo-v2.5 / auto），登录后以 `GET /api/v1/models` 的实时目录为准（能力位读 `capabilities`，模型能输入/输出什么读 `capabilities.input_modalities`/`output_modalities`，和 Loomy 2.0 客户端一样；2026-11 起目录行是扁平的 `{id, type, input_modalities, context_length, max_output_tokens}`，`type: "video"`/`"image"` 即视频/图片模型，扁平的 `input_modalities` 只补不减（它把能读图的 qwen-3.8-max 标成纯文本），`max_output_tokens` 作输出上限；视频模型因此出现在 magpie 的视频模型列表里；展示名尾部倍率 `(x3.0)` 拆为 rate 字段）。静态表里实时目录没列的 id 登录后不再给出：Loomy 对已下线的 id 不报错，而是悄悄用 spark-x2.6-low 回答（plugins#2273）。`auto` 与自己加的模型保留；目录读不到或为空时保留原表。
- **余额（usage）**：`GET /api/v2/points/records?...` → 永久积分 + 每日赠送积分两个窗口；每日窗口用厂商自己的 `dailyLimitPoints`/`dailyRemainingPoints` 报「已用/剩余/上限」，厂商未带这一对时按无上限的余额展示（不编造上限）。响应缺余额字段时报 error（"未知"不冒充 0）。路由读的是两者合计的「积分合计」窗口（已用 = 每日已用，上限 = 已用 + 每日剩余 + 永久积分），两个钱包作为 aside 并列展示：每日积分用完、永久积分还有时账号仍可路由；每日剩余积分在北京时间零点失效，用 `runsOutAt`/`runsOut` 报出，让路由先花掉它们。
- **每日签到（checkin）**：`POST https://loomy.xunfei.cn/api/workspace/points/daily-check-in`，带网页会话 Cookie `loomy_web_session`，body `{"businessDate":"YYYY-MM-DD"}`（北京时间的日期，和机器所在时区无关）。这是网页上真正让当日赠送积分入账的签到（plugins#2489）。以前用的网关 `POST /api/v1/points/first-login` 每次都回成功却不发当日积分，插件据此显示「已签到」是假的，现在不再调用它。
  - **要网页会话**：客户端登录拿到的网关 session 不能当 `loomy_web_session` 用，也没有接口能换（#2489 实测 401/404）。在 loomy.xunfei.cn 网页登录后，从浏览器 Cookie 复制 `loomy_web_session` 的值，登录（短信或粘贴）时填进可选的「网页会话」一栏。已登录的账号不用再收短信：在 magpie 这个账号那一行的 ⋯ › 重新登录 里选「只更新网页会话」，只填网页会话，账号和登录都不变（#2764，要 magpie 把账号的登录交给插件，旧版 magpie 会提示先更新）。没填的账号照常对话，签到报失败并说明缺什么，不发任何请求。
  - **判定**：回答 `success: true` 且 `data.dailyCheckIn` 是 `status: "claimed"`、`businessDate` 等于今天，才算今天已签到，记为 `done`（消息里带厂商给的积分数）。这个接口幂等，重复调用回答一模一样，分不出这一次是不是新领的，所以从不报 `claimed`，也不报 `credit`。其它回答（400 `INVALID_REQUEST`、日期不对、`success` 不是 true）都是失败并带上厂商原话；401 或跳转说明网页会话多半过期，不影响账号的登录状态。

## 账号域签名说明

登录两步（`POST https://account.xfinfr.com/login/phone/{sendMsgCode,checkCode}`）带 HMAC-SHA1 签名头（9 段待签串，AK/SK 为客户端内置常量），插件按参照实现同款实现（见 `index.mjs` 的 `signHeaders`）。

## 环境变量（测试 / 镜像用，与 agent2api 同名）

| 变量 | 默认 |
|---|---|
| `LOOMY_XFYUN_BASE_URL` | `https://account.xfinfr.com`（登录域，HMAC 签名；来自客户端安装包 `app.asar` 内解密的 `.env.prod` 的 `VITE_XFYUN_BASE_URL`，是讯飞账号域 CAccount 自己的 host） |
| `LOOMY_POINTS_BASE_URL` | `https://loomyad.xunfei.cn`（积分/模型网关） |
| `LOOMY_WEB_BASE_URL` | `https://loomy.xunfei.cn`（网页，每日签到） |
| `LOOMY_WECHAT_OPEN_BASE_URL` | `https://open.weixin.qq.com`（微信开放平台授权页与二维码，扫码登录） |
| `LOOMY_WECHAT_LONG_POLL_BASE_URL` | `https://long.open.weixin.qq.com`（微信扫码状态长轮询） |
| `LOOMY_WECHAT_APP_ID` | `wx18d60be432287cf8`（Loomy 官方客户端的微信开放平台 appid） |
| `LOOMY_WECHAT_REDIRECT_URI` | `https://loomy.xunfei.cn/oauth/wechat/callback`（只用于取二维码 uuid，回调页不参与） |

## 测试

```
bun test packages/loomy
```

测试打到本地假上游（`fake.mjs`），不触网、不使用真实 token。

## 许可

MIT。请求逻辑移植自 aimod-cc/agent2api（MIT）。
