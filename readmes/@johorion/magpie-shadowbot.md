# 影刀 ShadowBot

影刀 ShadowBot 云端那 6 个模型，magpie 可以直接调用：对话请求发往 `https://api.winrobot360.com`，桌面端装不装都行。真正会碰本机文件的只有「从本机导入」—— 它读 `127.0.0.1:42500` 上的桌面端账号接口，以及 ShadowBot 的数据目录。

## 工作方式

- 基址 `https://api.winrobot360.com`。
- 四个中转模型按 id 选路径：`gpt-` 前缀走 `POST /api/rpa-ai/v1/chat/responses`，其余走 `POST /api/rpa-ai/v1/chat/completions`。
- 两个 native 模型走 `POST /api/v1/ai/chat`，请求体是 `{"user": "...", "recordList": [], "roleCode": "copilot" | "magic-block"}`。所有消息会被压平成一段 `user` 文本。
- 中转模型请求体：`{"roleCode": "copilot", "model": "<模型 id>", "stream": false, "messages": [...]}`。客户端发来的 `temperature`（字符串会转成数字）、`tools`、`tool_choice`（仅在带 `tools` 时发送）、`max_tokens`（也接受 `max_completion_tokens`、`max_output_tokens` 别名）与 `reasoning_effort`（也接受 `reasoningEffort` 与 `reasoning.effort`）会透传给云端，其余字段不发送。
- `gpt-` 中转模型的 `tools` 会从 OpenAI chat 形状转成 responses 形状（`{type:"function", name, description, parameters}`），返回的 `function_call` 会转成 `tool_calls`。
- 请求头带 `Authorization: Bearer <token>`、`Content-Type: application/json`、`Accept: application/json`。
- 不发送 `chatId`、`sessionId`、`appId`。
- `gpt-` 模型的响应从 `output` 数组里取 `type: "message"` 或 `role: "assistant"` 的项，再取 `content` 里 `type: "output_text"` 的 `text`；`type: "function_call"` 的项转成 `tool_calls`。
- 其余模型的响应取 `choices[0].message.content`、`message.reasoning_content` 与 `message.tool_calls`。
- 用量优先取标准 `usage`。`responses` 的 `usage` 是 `input_tokens` / `output_tokens` / `total_tokens`。没有 `usage` 时返回 0。
- 云端在 HTTP 200 里用 `success: false` 表示业务失败；`code` 401/403 按登录失效处理，429 保留限流，其余按上游错误处理。
- 客户端请求 `stream: true` 时，插件先取一次云端非流式结果，再合成 SSE；真实 `model`、`usage`、正文与 `tool_calls` 都保留在返回里，正文与工具调用同时出现时两者都保留。
- 所有云端请求默认 120 秒超时；账号资料与次数查询 15 秒超时。

ShadowBot 云端在服务端保留固定系统提示词。插件无法删除或修改这段提示词。

## 账号

登录成功后，插件用同一个 token 调 `GET /api/v1/user/info/rich` 读取账号资料。magpie 账号卡片显示 `data.name`（例如 `Johorion`）；`data.name` 为空时依次回退 `phone`、`uuid`。

- `data.gradeName` 是套餐名。`Startup Edition` 显示为「创业版」，其它值原样显示。
- `data.expiredTime` 是套餐到期时间。
- `data.remainDays` 是剩余天数。
- 账号资料接口读不到时，浏览器登录仍然成功，账号名回退成 `ShadowBot`；接口明确返回 401 时登录失败。
- 账号资料接口返回业务 `code: 401` 也会被识别成登录失效。

额度卡片由 `auth.usage` 提供。`plan`、`user`、`until` 来自账号资料接口；`POST /api/v1/ai/chat/config/query` 分别用 `{"roleCode":"copilot"}` 和 `{"roleCode":"magic-block"}` 查询两套次数，显示为「AI对话次数」与「影刀指令次数」。剩余次数由 `chatLimitTimes - usedChatTimes` 计算并夹到 `[0, limit]`，窗口带下一次刷新时间。账号资料接口返回 401/403 时 `signIn` 为 `expired`；只有次数接口返回 401/403 时保持 `kept`，因为账号资料能读到就说明 token 有效，两套次数都读不到时才给提示。网络错误时保持 `kept` 并给出可行动提示。

## 登录

插件提供两条入口，全部是 oauth 类型。

### 浏览器登录

点「浏览器登录」后，插件用本机 Chromium 内核浏览器打开 ShadowBot 客户端登录页 `https://rpa-client.yingdao.com/login`。你在窗口里手动登录，插件轮询页面 `localStorage` 的 `ACCESS_TOKEN`、`accessToken`、`access_token`、`token` 四个键，逐个校验，不会只取第一个非空值；四个键都读不到时再读同源 cookie 里的 `token`、`ACCESS_TOKEN`、`accessToken`、`access_token`。读到 token 后用 `GET /api/v1/user/info/rich` 校验，不消耗聊天次数；网络或云端暂时失败会重试，不会把 token 永久判为无效。

### 没有账号时怎么注册

影刀客户端登录页本身不带注册入口，官方注册页是 `https://www.yingdao.com/register`。插件在登录页加载后自己把入口补上去：

- 注入位置是登录卡片标题栏右侧的 `.xybot-sso-login-logon` 容器，也就是官方留白的那个位置；补出来的「还没账号？注册」用的是官方同一套 `.logon` 类名，颜色、字号与页面其他链接一致，不用手写样式值。
- 点「注册」在同一个浏览器窗口里新开 `https://www.yingdao.com/register?url_name=<登录页地址>`，注册成功后会按 `url_name` 回到登录页，直接登录即可，插件继续轮询 token。
- 注册页只需要昵称、Email、登录密码、手机号与短信验证码，注册完成会自动登录并写入 `token` cookie；插件用 cookie 兜底也能读到。
- 页面本来就有注册入口时不重复插，重复执行也只会插一次。
- 补出入口这件事实会在登录结果的 `warnings` 里带出来，不静默修改页面。

- 支持的浏览器：Chrome、Edge、Chromium、Brave、Vivaldi、Opera，以及 360 极速/安全、QQ、搜狗、2345、猎豹、UC、夸克等 Windows 常见 Chromium 内核浏览器；macOS 与 Linux 走各自的常见安装路径。
- 找不到浏览器时，用环境变量 `SHADOWBOT_BROWSER` 指向浏览器可执行文件。
- 启动参数带 `--disable-blink-features=AutomationControlled`，避免 `navigator.webdriver` 暴露自动化特征；不带 `--enable-automation`。
- 每次登录都在系统临时目录里新建一个 profile，不复用你日常浏览器的登录态；登录结束、取消或启动失败时关闭浏览器进程并删除这个临时 profile。删除失败会在结果里带 `warnings` 与路径，不静默。
- Windows 注册表回退查询是异步的，只查四个常见可执行文件，结果缓存 10 分钟，不会阻塞事件循环。
- 每次都是新 profile，控制台可能要求手动过一次滑块；按页面提示完成即可。
- 登录窗口关闭、超时（默认 5 分钟）或 token 被 401 拒绝时返回明确错误，不伪造成功。

### 从本机导入

本机装过 ShadowBot 桌面端并登录过，就可以一键导入。这只是可选的 token 来源，聊天不使用桌面端。

1. 先读桌面端账号接口 `GET http://127.0.0.1:42500/api/v1/account/current`，要求 `Data.loggedIn === true`。账号标签取 `DisplayName` / `displayName` / `Name` / `userName` / `email` / `phone` / `uuid`，都取不到时回退「ShadowBot 桌面端当前账号」；token 取 `AccessToken` / `accessToken` / `access_token` / `token` / `accessKey`。
2. 桌面端没开或没有 token 时，读 CEF 缓存 `%LOCALAPPDATA%\ShadowBot\cef_main\cache\Local Storage\leveldb` 里的 `ACCESS_TOKEN`、`XBOT_ACCESS_TOKEN`、`access_token`、`accessToken`、`token`。
3. 再读桌面端日志 `%LOCALAPPDATA%\ShadowBot\log\*.log` 里的 `current token:[...]`。

多个来源出现不同的 token 时全部尝试；每个 token 都查一次账号资料，只有能取到账号名的 token 才导入。桌面端没开、没有任何有效 token 时，提示本机登录态已过期或网络不可用，并建议改用浏览器登录。

本机导入只读文件与本地账号接口，不修改 ShadowBot 的安装、数据或网络设置。对宿主暴露的登录结果不包含桌面端原始响应，也不包含 token 列表。

## 多账号

`auth.import` 导入本机找到的所有有效 token，按 token 去重，每条都查账号资料接口取账号名；查不到账号资料的 token 会被过滤。登录回调只返回当前账号的 `access`，不会额外返回原始 token 数组。

没有可用凭据时，对话请求返回 `401 sign_in_required`，不发网络请求。`SHADOWBOT_ACCESS_TOKEN` 仍可作为 loader 的兜底凭据，但不再是界面上的登录方式。

## 环境要求

- Node 22.19.x（不含 23）或 24 及以上；`package.json` 的 `engines` 写的是 `^22.19.0 || >=24.0.0`（浏览器登录需要内置 `WebSocket`）。
- 浏览器登录需要一个 Chromium 内核浏览器；其余入口不需要。
- 聊天不需要 ShadowBot 桌面端。

## 模型

| 模型 id | 显示名 | 云端路径 |
|---|---|---|
| `deepseek-v4.1-flash` | DeepSeek V4.1 Flash | `/api/rpa-ai/v1/chat/completions` |
| `glm-5.3-flash` | GLM 5.3 Flash | `/api/rpa-ai/v1/chat/completions` |
| `gpt-6-luna` | GPT6 Luna | `/api/rpa-ai/v1/chat/responses` |
| `gpt-6.1-sol` | GPT6.1 Sol | `/api/rpa-ai/v1/chat/responses` |
| `deepseek-v4.1-flash-1017` | DeepSeek V4.1 Flash 1017（经典） | `/api/v1/ai/chat`，`roleCode: "copilot"` |
| `deepseek-v4.1-flash-1017-magic` | 影刀指令助手（100 次额度） | `/api/v1/ai/chat`，`roleCode: "magic-block"` |

四个中转模型支持 `temperature`、工具调用与 `reasoning_effort` 档位；`gpt-6-luna` 支持关闭思考（`none`）。图片输入实测只有 `deepseek-v4.1-flash` 与 `glm-5.3-flash` 可用；两个 `gpt-` 模型经 `/api/rpa-ai` 中转不接受图片与 PDF 输入，能力位写成 `false`。两个 native 模型没有这些参数，能力位如实降级为 `temperature: false`、`toolcall: false`，也没有思考档位。

### 请求里的 `model` 可以是 id、显示名或带 `provider/` 前缀

云端只认真正的模型 id，但界面、`/v1/models` 与历史配置里出现的是显示名，例如 `DeepSeek V4.1 Flash 1017（经典）` 与 `影刀指令助手（100 次额度）`。这些名字带中文与全角括号，直接发给云端会 404。插件在 `loader` 里先把它们归一成 id 再发请求：

- 直接用 id：`deepseek-v4.1-flash-1017`
- 用显示名：`DeepSeek V4.1 Flash 1017（经典）`、`影刀指令助手（100 次额度）`
- 用带前缀的显示名：`shadowbot/影刀指令助手（100 次额度）`
- 括号写半角、空格缺省也认：`影刀指令助手(100次额度)`

解析规则是去掉 `provider/` 前缀、全角/半角括号内容、空白与标点后比对，因此不会把未知模型错配给别人：真的不认识时仍然返回 `404 model_not_found`，并把可用的 6 个 id 一起列出来。`/v1/models` 只返回 id，不再返回显示名，避免调用方拿显示名当模型用。

## 安装

```bash
magpie plugin add github:Johorion/magpie-ShadowBot
```

本地调试用仓库路径：

```bash
magpie plugin add <仓库路径>
```

## 自检

在仓库根目录运行：

```bash
node --test
node tools/check.mjs
```

`tools/check.mjs` 只在仓库内运行，不随 npm 包发布。

## 设计边界

- 不安装或运行 mitmproxy，不改系统代理，不安装证书，不改 hosts，不抓包。
- 不保存账号密码，不实现账号密码登录，不提供粘贴 token 登录。
- 不伪造登录成功，不伪造模型回答。
- 聊天只走云端；本机回环地址只出现在「从本机导入」的凭据读取与浏览器登录的调试端口。
- 不改 ShadowBot 安装、数据与网络设置。
- 仓库与测试里不出现真实 token。

## 已知限制

1. 云端 `stream: true` 未使用：插件始终先取完整结果，再合成 SSE。
2. 账号资料接口的其它套餐名映射：目前只确认 `Startup Edition` 对应「创业版」，其它值原样显示。
3. macOS / Linux 的浏览器登录路径已实现，但只在 Windows 真机验证过；测试使用假 runtime，不启动 GUI 浏览器。
4. `glm-5.3-flash` 的 `video` 能力沿用平台模型目录，未单独实测；图片能力已实测。
5. `SHADOWBOT_ACCESS_TOKEN` 是进程级兜底；同一进程跑多账号时，没有 auth 的实例会共用这个 token。多账号请用登录入口，不要依赖环境变量。
6. `auth.maxConcurrency: 5` 由宿主执行；插件自身不另设信号量。

## License

MIT
