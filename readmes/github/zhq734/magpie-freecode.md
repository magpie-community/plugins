# magpie-freecode — Agent2API 的 freecode.sh 脚本插件

![version](https://img.shields.io/badge/version-0.2.9-blue) [![license](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

仓库：<https://github.com/zhq734/magpie-freecode>（打有 `magpie-plugin` topic，可在 Agent2API / Magpie 插件市场第三方区发现）

把 [freecode.sh](https://freecode.sh) 的网页端 / CLI 能力接入 Agent2API（magpie）：
浏览器设备码登录 → 自动保存与刷新令牌 → 拉取模型列表 → 收发消息并返回思考内容。

## 功能

- **浏览器登录**：添加账号时选择「浏览器登录 FreeCode（设备码）」，自动打开 `freecode.sh/activate` 页面，
  用 Google / GitHub 登录并批准 “Connect this computer?” 后自动完成（无需手工粘贴任何 code）。
  设备码请求带 scope `openid profile email offline_access freecode:inference` 与 RFC 8707 `resource=https://api.freecode.sh`：
  `offline_access` 才会发放 `refresh_token`，`resource` 决定令牌 audience（未绑定的令牌调 workspace 一律 401）。
- **凭据保存与自动刷新**：访问/刷新令牌均为 **DPoP（RFC 9449）绑定**，插件用同一把 P-256 密钥签名每次请求；
  `refresh_token` 一次性轮转，刷新由插件内单飞锁串行执行并写回宿主账号，避免重放吊销令牌族。
  登录后还会用 `GET /api/auth/oauth2/userinfo`（失败再试 `bootstrap`）补全账号的 uid / 昵称 / 邮箱。
- **模型列表**：`GET https://api.freecode.sh/api/workspace/funded-models?launches=1` 动态获取上游当前账号「已资助」的模型；
  接口失败或未登录时回退静态 5 模型（free / muse-ember / gpt-astra / ergo / gemini-neon）。
  注意：当前免费账号的 funded 列表只有 `free`（DeepSeek 4.1 Flash 12-14）；A2P 对新发现模型默认停用，
  需在「模型管理」里启用（或打开自动启用）后才可调用。
- **收发消息**：每次对话在 freecode 创建/复用项目（`POST /projects` + `POST /projects/:id/prompt`），
  订阅项目事件流 `wss://api.freecode.sh/api/workspace/projects/:id/events?history=page&v=2`，
  把 `delta` / `messages` / `status` 事件转成 OpenAI `chat.completion.chunk` SSE；WS 不可用时回退 1.5s 轮询。
- **思考信息**：`delta(part=reasoning)`、`messages.reasoningDelta`（liveReasoning）与消息 `content[type=reasoning]`
  三条来源按先到者输出，剥掉 `[freecode:neon-summary]` 前缀后走 `delta.reasoning_content`。
  （上游 usage 的 `reasoning` 计数常为 0，属于上游统计口径，不影响思考文本返回。）
- **工具调用（文本模拟）**：freecode prompt 接口没有 OpenAI `tools` 字段，插件把客户端 `tools` / `functions` 定义渲染进提示词
  （要求模型只输出 ```` ```tool_call ```` JSON 块），再把模型输出流里的 ```` ```tool_call ```` / `<tool_call>` 块解析成标准
  OpenAI 响应：流式按规范分片（首帧带 `index`/`id`/`type`/`function.name`，arguments 为空字符串；随后只带
  `index` + `function.arguments` 增量；并行调用 `index` 递增），结束帧 `finish_reason: "tool_calls"`。
  Chat Completions 与 Responses（`function_call` / `function_call_output` 回传、流式与非流式）均按 OpenAI 标准输出。
  支持 `tool_choice`（`none` / `required` / 指定函数）与 `parallel_tool_calls: false` 约束；
  多轮请求里 `role: "tool"` 的结果会以 `[工具结果 ...]` 文本发给模型。
  提示词明确说明「工具由客户端真实执行、输出 tool_call 块即可」，默认每轮在末尾附加工具调用提醒
  （没有 system 消息的 Agent 环境也能生效）并附上本轮客户端工具名清单（复用会话时模型也能看到）；
  检测到 `search_tools` 等工具检索/加载器时，会把它排在工具清单最前，附上调用格式示例，并指示模型先检索再调用
  （不要直接回答「查不到 / 无法调用」）。
  若模型走 freecode 原生工具通道（assistant content 中 `type: "tool"` 的 part）调用**客户端工具**，
  插件会把该原生调用转成标准 OpenAI `tool_calls` 下发（并抑制平台的错误回执与后续推托正文），
  避免模型因平台报 `No tool named ...` 而误认为客户端工具不可用；freecode 自带原生工具（web_search / web_read 等）不拦截。
  模型未输出 tool_call 块、上游发来非正文 part 或 assistant 消息含非文本类型时，插件会在日志打一行诊断信息。
- **图片识别输入**：兼容 OpenAI `image_url`（data URL 或 http(s) 链接，忽略 `detail`）、Responses `input_image` 与 `image` part
  （Chat Completions / Responses，流式/非流式均可）；图片以 prompt 的 `files` 字段提交，
  仅 `png / jpeg / webp / gif`，单张解码后 ≤ 2,000,000 字节、总长 ≤ 2,800,000 字符，单次最多 4 张
  （超出保留最近 4 张，并在文本里说明省略数量）。

## 安装（Agent2API 面板）

- **GitHub 仓库**：面板 → 插件 → 脚本插件 → 安装，来源填 `github:zhq734/magpie-freecode`（或 `https://github.com/zhq734/magpie-freecode`）；
  仓库带 `magpie-plugin` topic，插件市场第三方区也会显示为 **FreeCode**。
- **本地包**：把本目录打包为 `.tgz`（包内顶层目录为 `package/`）或直接指向本目录的绝对路径；
  来源填 `file:<路径>.tgz`（或 `file:<目录绝对路径>`）。

## 使用

1. 面板 → 账号 → 添加账号 → 选择 **FreeCode** →「浏览器登录 FreeCode（设备码）」；
2. 浏览器打开自动弹出的 freecode 授权页，登录并批准设备码；
3. 登录成功后账号出现在列表（显示昵称与邮箱），模型刷新后可见 funded 模型（当前为 `free`）；
4. 在「模型管理」启用新发现的模型（A2P 默认停用新模型），然后选择该模型发起对话，
   流式正文与思考（`reasoning_content`）会一起返回。

> 旧版本插件登录的账号（令牌未绑定 `resource=https://api.freecode.sh`）调 workspace 会 401，需要删除后重新登录一次。

## 限制与注意事项（请阅读）

- **非官方接口**：基于 freecode.sh 前端 / 官方 CLI（`client_id=freecode-cli`）的公开协议实现，
  上游随时可能调整字段，行为与额度以 freecode.sh 为准（项目数量、每日额度、以及 `freecode` 等模型自身的限制）。
- **workspace API 域名**：资源服务器是 `https://api.freecode.sh/api/workspace`；`auth.freecode.sh` 上的同路径只认浏览器会话 cookie，
  携带 DPoP 令牌也返回 401。
- **刷新偶发 TLS 抖动**：经系统代理出口时 `oauth2/token` 偶发 `tls handshake eof`（实测重试一次即成功），
  宿主会在下次调用/过期前重试；连续失败才会标记需要重新登录。
- **令牌一次性轮转**：同一账号若同时在官方 CLI / 浏览器与其他地方登录使用，可能相互把 refresh_token 作废；
  建议一个账号只在一处使用。
- **工具调用为文本模拟**：依赖模型遵守提示词格式，并非上游原生 function calling；模型可能偶尔在正文里夹杂说明文字，
  或试图调用 freecode 内置工具（提示词已禁止）。会话内工具定义变化时会在下一轮增量里重发定义。
- **单次提示词 16,000 字符上限**：freecode `/prompt` 超过 16,000 字符会返回 400（`Enter a request under 16,000 characters.`）。
  插件提交前自动压缩：先换紧凑工具定义（去噪 schema、截断描述），仍超限则保留头尾截断正文/历史；工具定义本身过大时截断工具块；
  系统提示等固定内容本身超限时优先裁剪 system 提示（保留头 30% 与尾 70%，至少给正文与工具定义留出最小空间），不再直接报 400。
- **会话映射只在提交成功后写入**：避免提交失败留下空项目映射，下次请求会重新建项目。
- **图片限制**：单张解码后 ≤ 2MB，超出直接返回 400（插件不做压缩）；远程 http(s) 图片由插件下载（10 秒超时）。
- **会话复用**：按 `system + 首条 user` 的哈希把会话映射到 freecode 项目（存 `sessions.json`）：新建项目时发送
  system + 工具定义 + 全量对话历史，复用项目时只发最后一条 assistant 之后的新消息（用户输入或工具结果）；
  命中 `session_not_fresh` 时会自动重建项目并发送全量历史重试一次。
- **项目数上限（20-project limit）自动回收**：freecode 每个账号最多保留 20 个项目，插件为每个新会话新建一个项目。
  新建项目遇到 `20-project limit` 时，插件会按 `sessions.json` 的最近使用时间自动 `DELETE` 最久未用的旧会话项目（单次请求最多回收 3 个、不回收当前会话），
  清理映射后重试新建；删除被限流（`project_delete_rate_limited`）时按上游 `retryAfterMs` 等待（默认 5 秒、最多 6 秒）重试一次。
  没有可回收项目或回收失败时，错误信息直接透出上游原文并返回 **400**（不再用 429，避免宿主把整条 freecode 路由冷却 10 分钟），
  此时请到 freecode.sh 网页端删除不再使用的项目后重试。
- **取消**：客户端中断时尝试调用 `/cancel`（宿主 fetch 绑定已中止的请求信号时该调用会失败，不影响后续请求）。

## 开发 / 测试

```bash
cd freecode-a2p-plugin
bun test
```

代码结构：`index.mjs`（工厂与 hooks）、`src/dpop.mjs`（DPoP JWT）、`src/oauth.mjs`（设备码与刷新）、
`src/api.mjs`（workspace REST + 401 单飞刷新）、`src/chat.mjs`（项目/事件流/SSE 桥）、
`src/tools.mjs`（工具定义渲染与 tool_call 流解析）、`src/images.mjs`（图片校验与下载）、`src/constants.mjs`。

## 安全说明

- 凭据（access / refresh / DPoP 私钥）只经由宿主账号存储保存（`ctx.client.auth.set`）；
- 插件不会读取浏览器 Cookie / 凭据库，也不打印任何令牌、设备码明文；
- 日志与错误信息只包含 HTTP 状态、错误码与上游 message。

## 许可证

[MIT](./LICENSE)
