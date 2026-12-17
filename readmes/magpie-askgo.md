# magpie-askgo

给 [magpie](https://usemagpie.ai) 用的 **AskGo（https://askgo.co）** 供应商插件：用你的 AskGo 账号登录，把它账号里的文字对话模型接入 magpie 的网关，给 Claude Code / Codex / OpenCode 等 Agent 当 OpenAI 兼容模型用。

- 供应商 id：`askgo`
- 模型 id：AskGo 网站里的 `mode_type` 数字（例如 `askgo/57`），模型列表每次登录后从 AskGo 的 `/app/chat/model_list_v2` 动态拉取，所以站点上新模型不用改插件。
- 支持流式 / 非流式、推理模型的 `reasoning_content`、积分用量展示、每日自动签到（`auth.checkin`）。

## 安装

从 GitHub 仓库添加：

```powershell
magpie plugin add github:dou820/magpie-askgo
```

本地开发时也可以就地加载本目录 `D:\test\magpie-askgo`：

```powershell
magpie plugin add D:\test\magpie-askgo
```

也可以在 magpie 应用里：设置 → 插件 → 添加本地插件路径，或在「插件 → 发现 → 非官方插件 · GitHub」里找到 AskGo。装好后 `magpie plugin list` 应能看到对应来源。

## 登录（任选一种）

在终端执行 `magpie plugin login askgo`，或在 magpie 界面的 AskGo 供应商里点登录，会看到 4 个方式：

1. **AskGo 账号密码登录** —— 邮箱或手机号 + 密码（对应站点 `login_type=3`）。
2. **AskGo 邮箱验证码登录** —— 一个按钮走完：填邮箱点下一步 → 插件当场调用 `/app/captcha/get/email_code` 发验证码 → 输入验证码 → 直接登录（`login_type=2`）。
3. **AskGo 短信验证码登录** —— 中国大陆手机号，同样是一个按钮：填手机号 → 当场发短信 → 填验证码 → 直接登录。
4. **粘贴 AskGo 登录 Token** —— 最稳妥的兜底：浏览器登录 askgo.co 后按 F12 → Application（应用）→ Session Storage → 找到 `token`，复制它的值粘进来。

> 验证码流程用的是 magpie 的 `ask(inputs)` 顺序提问钩子（不是静态 `prompts` 列表），所以“下一步发码、填码即登录”都在同一次登录里完成；邮箱/手机号格式不对会直接提示，60 秒内重试不会重复发码。`prompts` 字段只是给不支持 `ask` 的客户端留的静态兜底，同时让 magpie 知道不用再额外弹 API key 输入框。

登录成功后 token 存在 magpie 的 `plugin-auth.json` 里，设备指纹（`murmur`）、`open_id`、用户 id 等存在账号 metadata 里，不需要手动填。

## 使用

```powershell
magpie models              # 找到 askgo/57、askgo/88 ... 之类的模型
magpie codex askgo/57      # 以 Codex 为例切过去（claude / opencode 等同理）
```

或在 magpie 界面里选 AskGo 的模型。magpie 网关会把请求转给本插件，本插件再调 AskGo 网站自己的接口，所以任何走 magpie 网关的客户端都能用。

积分/余额会在 magpie 的用量页展示（来自 `/app/user/integral` 的每日 / 每月 / 会员 / 免费积分）。

### 自动签到

AskGo 网页端**没有**手动签到按钮或签到接口，它的每日 50 积分是系统每天自动发放的（登录框写着“每日获得 50 积分”，用量接口的 `points_day` 每天刷新）。插件为此实现了 magpie 的 `auth.checkin` 钩子：

- magpie 每个北京日会为已登录的 AskGo 账号自动调用一次（前提是 magpie 设置里给 AskGo 开着自动签到）；
- 钩子请求 `/app/user/integral` 确认/触发当天每日积分：
  - 每日积分 > 0 → `claimed`，记本次到账 `credit = points_day`，并显示总积分；
  - 每日积分 = 0（今天已用完）→ `done`，显示当前总积分；
  - 登录过期 → `failed` 并标记 `signIn: "expired"`，提醒重新登录。

结果会出现在 magpie 的账号用量卡片和 `~/.config/magpie/plugin-checkin.json` 里，不需要也不会有任何“领取”请求。

## 它怎么工作

插件完全复刻 AskGo 网页端的调用链：

| 步骤 | AskGo 接口 |
| --- | --- |
| 登录 | `POST /app/account/login/askgo_login_v2`（或 `/app/account/login/sms_code`） |
| 用户资料 | `POST /app/user/get`（`open` = 设备指纹，`open_id` = RSA 加密后的指纹） |
| 模型列表 | `POST /app/chat/model_list_v2` |
| 新建会话 | `POST /app/session/create` |
| 对话（SSE） | `POST /app/chat/model_responses` |
| 积分 | `POST /app/user/integral` |

- **请求签名**：`sign = RSA_PKCS1_v1_5(JSON.stringify({ id: 用户id, time: 服务器时间, str: "qsmw" }))`，公钥来自站点前端；`/app/user/get_server_time` 取时间。
- **请求头**：`Authorization: <token>`（原样，不加 Bearer）、`X-Request-UUID`、`Origin/Referer: https://askgo.co`。
- **流式转换**：AskGo 的 SSE 事件（`answer` 正文、`think` 思考、`usage` 用量、`[DONE]`）逐块翻译成 OpenAI 的 `chat.completion.chunk`；非流式则聚合成 `chat.completion` JSON 返回。思考内容放在 `reasoning_content` 字段。
- **多轮上下文**：OpenAI 请求是无状态的，而 AskGo 是“一个 session 一段对话”。插件用（模型 + 系统提示词 + 第一条用户消息）做锚点，在 magpie 配置目录的 `askgo-sessions.json` 里记录 AskGo 的 `session_id` 以及上一轮结束时的消息前缀哈希：
  - 正常追加一轮 → 复用原 `session_id`，只把最后一条用户消息作为 `question` 发给 AskGo；
  - 历史被改写/分叉/映射丢失 → 新建 AskGo 会话，并把整段对话按 `【系统设定】/【用户】/【助手】` 铺平后一次性发过去当上下文。

## 限制

- 只支持 AskGo 的**文字对话模型**（`type=chat`，`model_level` 为 1 或 2）；画图、视频、音乐、文档、联网搜索、MCP 工具都不走这个插件。
- 不支持函数调用（`tool_call: false`）、图片/文件输入；客户端如果硬塞 `tools`，会被忽略。
- AskGo 网页端对单次提问有字数限制，插件新建会话时会把整段历史铺平成一条 `question`，很长的历史可能被站点截断或拒绝。
- AskGo 的模型 id 是数字 `mode_type`，在 Agent 的模型列表里显示为 `askgo/57` 这种形式，名称来自站点返回的 `BaseModel.name`。
- AskGo 无独立签到接口，自动签到通过读取每日积分接口实现（详见上文“自动签到”），不会额外发放积分。

## 开发与测试

```powershell
cd D:\test\magpie-askgo
node --test
```

`test/plugin.test.mjs` 用模拟的 AskGo 响应覆盖了：RSA 签名、密码/验证码/token 登录、模型列表过滤、SSE→OpenAI 流式转换、非流式聚合、多轮 session 复用与分叉回退、401 过期标记、429/403 错误映射、积分用量、自动签到（claimed / done / 登录过期 / 网络错误）。

`_internal` 导出仅供测试使用，不包含任何函数，magpie 不会把它当成插件入口。