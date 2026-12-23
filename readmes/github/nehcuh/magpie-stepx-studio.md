# magpie-stepx-studio · Step Studio 直连

把 [Step Studio](https://studio.stepx.com)（StepX）当成 magpie 里的一个模型提供方来用：**不开浏览器、不装扩展、不需要桥接程序**，
插件自己按网页的方式和 Step Studio 的服务端说话。

> **English** — A magpie provider plugin that calls StepX's Step Studio (studio.stepx.com) the way its own
> web page does: no browser, no extension, no bridge. The credential is the `_uticket` cookie of a signed-in
> browser; each request is one turn of the account's own Studio project. Models: `stepx-studio/step-5`,
> `stepx-studio/deepseek-flash[1m]`, `stepx-studio/auto`. Unofficial: this is not an API StepX provides.

- 提供方 id：`stepx-studio`（magpie 里显示为"Step Studio 直连"）
- 模型：`stepx-studio/step-5`、`stepx-studio/deepseek-flash[1m]`、`stepx-studio/auto`
- 凭据：你自己登录后的 `_uticket` Cookie
- 入口：magpie 网关的 OpenAI 兼容接口 `http://127.0.0.1:3425/v1/chat/completions`
- 零依赖：Node 26 或 magpie 自带的 Bun 1.5，只需要 `fetch` 和 `WebSocket`

协议本身的来龙去脉在 [`research/PROTOCOL.md`](research/PROTOCOL.md)。

## 原理，一句话

Studio 的网页并不直接调用某个 LLM 的 API，而是让服务端的一个"构建智能体"在项目沙箱里跑一轮对话。插件做同样的事：
**每个请求 = 账号自己的一个 Studio 项目里的一轮对话**，这一轮最后的文字回答就是回复。

## 安装与登录

```bash
magpie plugin add github:nehcuh/magpie-stepx-studio
magpie plugin login stepx-studio
```

也可以在 magpie 的插件页里找到它（“非官方 · GitHub”一栏）。要从本地目录装（比如想改代码），把第一行换成
`magpie plugin add /path/to/magpie-stepx-studio`；更新用 `magpie plugin update`。

登录时粘贴 `_uticket` 的值。取法：在已登录的浏览器里打开 `studio.stepx.com` → 开发者工具 → 应用（Application）→ Cookie →
`https://studio.stepx.com` 下的 `_uticket`；或者随便点开一个发往 `studio.stepx.com` 的请求，把整条 Cookie 请求头粘过来也行。
插件会拿它向服务端核对一次账号，核对通过才算登录成功。

```bash
magpie plugin list            # 应该看到 stepx-studio (Step Studio 直连, 3 models) signed in
magpie models                 # 三个模型都在
```

Cookie 大约 30 天过期。过期后请求会得到 401，magpie 会把这个提供方标成需要重新登录：再跑一次 `magpie plugin login stepx-studio` 即可。

## 调用

任何 OpenAI 兼容的客户端，把 `base_url` 指到 magpie 网关就行。本机调用不需要 key（magpie 0.1.6993 上实测）；
如果你的 magpie 配了访问 key，照常加上 `Authorization: Bearer <key>`。

```bash
curl -s http://127.0.0.1:3425/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"stepx-studio/step-5","messages":[{"role":"user","content":"用一句话说明什么是二分查找。"}]}'
```

带客户端函数工具（工具由你的程序执行，Studio 只负责决定"调用什么"）：

```bash
curl -s http://127.0.0.1:3425/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model": "stepx-studio/step-5",
    "messages": [{"role":"user","content":"北京现在几点？"}],
    "tools": [{"type":"function","function":{
      "name":"get_time",
      "description":"Tells the current time in a time zone",
      "parameters":{"type":"object","properties":{"tz":{"type":"string","description":"IANA time zone"}},"required":["tz"]}}}]
  }'
```

回复是 `tool_calls`（例如 `get_time`，参数 `{"tz":"Asia/Shanghai"}`）。你的程序执行后，把 `assistant` 的 `tool_calls` 原样放回
`messages`，再加一条 `{"role":"tool","tool_call_id":"…","content":"结果"}` 发回来，就得到最终回答。

## 选项

在 magpie 的提供方设置里，三个开关。命令行也可以：`magpie plugin options <名字>` 查看，
`magpie plugin options <名字> '{"ephemeral":true}'` 设置（`<名字>` 是 `magpie plugin list` 里这个插件那一行显示的名字或路径）。

| 键名 | 默认 | 作用 |
|---|---|---|
| `localAux` | 开 | 客户端的辅助调用在本机应答：agent 客户端常发的辅助请求——连通性检查（单条 `Reply OK`、`max_tokens: 5`）、对话标题生成、调度判断——由插件直接回答，不占 Studio 的轮数。只认这几种固定格式 |
| `cleanSessions` | 开 | 清理闲置的插件会话：删除插件自己建的、闲置超过一天的会话（标题以 `Magpie·` 开头）。别的会话一律不动 |
| `ephemeral` | 关 | 每次请求单独开会话，用完即删。更慢：新会话是冷启动 |

## 请求支持情况

| 字段 | 支持 |
|---|---|
| `model` | `step-5`、`deepseek-flash[1m]`、`auto`。模型名后面多出的上下文尾巴（如 `step-5[1m]`、`step-5@500k`）会被去掉；网关把 `deepseek-flash[1m]` 问成 `deepseek-flash` 时也认得回来 |
| `messages` | `system` / `developer` / `user` / `assistant` / `tool`；内容只能是文字（字符串或文字片段数组），图片、音频、附件会被拒绝 |
| `stream` | 支持。**回答是整段到达的**：开头一个空片段，之后每 8 秒一个保活片段，最后一次性给出内容 |
| `stream_options.include_usage` | 支持，最后一个片段带 `usage` |
| `tools` / `tool_choice` | 只支持 `function` 工具；`tool_choice` 可取 `auto`、`none`、`required` 或指定函数；`parallel_tool_calls: true` 时可一次给出多个调用 |
| `response_format` | `json_object`、`json_schema`、`text` |
| `usage` | `prompt_tokens` 是这一轮在 Studio 会话计数上的增量（含 Studio 自带的约 3 万 token 提示词），`completion_tokens` 是回答的粗略估计 |
| 其它采样参数 | `temperature`、`top_p`、`max_tokens` 等不传给 Studio（服务端没有这些入口），忽略 |

`tools` 和 `response_format` 不是 Studio 原生支持的：Studio 是一个带着自己工具的智能体，没有函数调用接口，也没有 JSON 模式。
插件的办法是在消息里请它用**一行带本轮随机标记的 JSON** 回答，收到后按你声明的函数和 JSON Schema 校验，通过了才转成
`tool_calls` 或结构化内容；没通过就回 422，不会把校验不过的东西当成工具调用交给你。

## 它在 Studio 里做了什么

- 每个模型对应账号里的一个项目：`Magpie·S5`（step-5）、`Magpie·DS`（deepseek-flash[1m]）、`Magpie·自动`（auto）。
  描述里写着"Magpie 插件 stepx-studio 自动创建"。删掉了也没关系，下次请求会重建。
- 每个对话是项目里的一个会话，标题是 `Magpie·` 加你问题的第一行。项目的"默认会话"插件从不使用。
- **续聊复用会话**：请求的消息历史正好是之前某个对话的延续时，会发到那个会话（几分钟内用过的话只要 2–4 秒），
  但**每次都把完整的提示词重发一遍**，回答不依赖 Studio 记得什么。消息历史对不上、会话已轮换、或插件刚重启过，就新开一个会话（冷启动）。
- 会话用了 12 轮、闲置 6 小时、或累计计数将接近服务端的会话上限（855000 token，插件在 78 万时就换）之后，会换新的。
  每轮都把整条消息重新读一遍，所以贴着上限的长请求大约 4 轮就换新的会话（之后又是冷启动）。
- 插件**只会删除自己建的 `Magpie·` 会话**：闲置一天以上的（开关 `cleanSessions`）、"每次请求单独开会话"打开时用完即删的、
  以及服务端拒绝开局、什么都没说成的空会话。不会动你的任何项目、文件或别的会话。

## 限制

| 限制 | 数值 | 说明 |
|---|---|---|
| 单条消息长度 | 合并后 720000 字节（UTF-8） | 服务端按**字节**审核一条消息，上限约 1 MiB（实测见下表）；插件留了余量，取 72 万字节，大约是 16 万 token 的英文或 17 万 token 的中文。合并 = 前缀 + 可用函数表 + 对话记录；超了直接回 400，不去打扰服务端。网页输入框的"10 万字符"只是页面自己的限制，服务端并没有这个数 |
| 声明的上下文 / 输出 | 160000 / 8192 token | magpie 显示给客户端的数（`/v1/models` 里的 `context_length`），客户端据此决定什么时候压缩历史。实测一条消息读作 19.3 万（英文）到 21 万（中文）token 时都能完成，声明值取在它下面。插件不按这个数拦截，拦的只有上面的字节数。想改成别的数用 magpie 自己的设置：`magpie model context stepx-studio/step-5 200000`（`--reset` 撤销） |
| 每个请求的消耗 | Studio 的一轮对话 | 每轮在会话计数上加约 3 万 token（Studio 自带的提示词）再加整条消息的 token：贴着上限发的请求，一轮就是 19–20 万。额度怎么折算没有文档，以 StepX 为准 |
| 延迟 | 冷启动 10–22 秒（慢的时候 40 秒），续聊 2–4 秒 | 冷启动 = 排队 + 加载技能 + 首次读入约 3 万 token 的提示词。消息越长越慢，新会话里实测：11 万字节约 17 秒，54–89 万字节 25–28 秒，85 万字节的英文 46 秒 |
| 并发 | 2 | 同一提供方同时最多 2 个请求，第 3 个立刻得到 429"通道正忙" |
| 模态 | 仅文字 | 没有图片、音频、文件 |
| 回答方式 | 整段到达 | Studio 不是逐 token 流式输出的 |
| 回答的"性情" | 它是一个构建智能体 | 回答是"AI Builder"的口吻，可能偏向"帮你做个应用"。插件在每条纯文字问题前加了一句"这是纯文字问答，不要创建文件、不调用工具" |

长度上限是 2026-12-21 对着服务端实测出来的（模型 `step-5`，每条消息各开一个新会话，消息末尾带一个随机标记，回答里要原样说出）：

| 消息 | UTF-8 字节 | 结果 | 耗时 | 会话计数 |
|---|---|---|---|---|
| 中文 20 万字 | 541756 | 完成，标记记得 | 28 秒 | 157262 |
| 英文 85 万字符 | 850000 | 完成，标记记得 | 46 秒 | 222832 |
| 中文 33 万字 | 893932 | 完成，标记记得 | 25 秒 | 239897 |
| 英文 1048500 字符 | 1048500 | 这一轮开起来了，14 秒后失败（`CORE_TURN_SDK_FAILED`） | — | — |
| 中文 40 万字 | 1083578 | 还没开轮就被拒：`CORE_CONTENT_REVIEW_TOO_LARGE`（"内容超过审核大小限制"） | 2 秒 | — |

审核卡的是字节数而不是字符数：字符更多的英文开了轮，字节更多的中文反而被拒，门槛在 1048500 与 1083578 字节之间，也就是 1 MiB 上下。
过了审核也不一定跑得完，所以确定能完成的边界是 85–89 万字节。会话计数是 `context.update` 里的累计值，含 Studio 自带的约 3 万 token。
细节和出处见 [`research/PROTOCOL.md` §5](research/PROTOCOL.md)，复测用 `research/tools/lenprobe.mjs`。

## 失败时的表现

| HTTP | 什么时候 | 怎么办 |
|---|---|---|
| 400 | 请求本身的问题：模型名不对、`n ≠ 1`、合并后超过 720000 字节（UTF-8）、带了图片/音频/旧版 `functions`、消息历史不完整（工具调用没有对应结果）、请求体超过 2 MiB | 改请求 |
| 401 | Cookie 失效或账号不可用 | 重新 `magpie plugin login stepx-studio` |
| 422 | 回答校验不过（没有给出可验证的工具请求或结构化回答，不转发）；或服务端认定是请求的问题（内容为空、太长、超过审核大小上限、被审查拦截等） | 换个问法或缩小请求 |
| 429 | 服务端限流或额度用完 | 等一会儿；额度请到 Studio 页面看 |
| 502 | 服务端失败（模型出错、超时、项目在 Studio 里被删了——会自动重建） | 可以重试 |
| 504 | 90 秒没有新的输出 | 到 Studio 的 `Magpie·…` 项目里核对那一轮 |

**同一分钟内、同一条消息**遇到 429 或 401，或者第二次遇到 502/504，插件不会再把它发给 Studio（那只会再失败一轮），
而是直接回同样的错误，并在后面注明"这次没有再发送"。

## magpie 网关的几点行为

试出来的，和这个插件配合时值得知道：

- 网关**一律以流式**向插件要回答，再按客户端的需要汇总。
- 网关会把模型名末尾的 `[…]`（Claude Code 加的）或 `@500k` 去掉再来问（`deepseek-flash[1m]` 变成 `deepseek-flash`）。插件认得回来。
- 对非流式客户端，网关会补上 `max_tokens: 8192`（插件声明的输出上限）并带上用量。
- 模型旁显示的上下文长度（`/v1/models` 的 `context_length`）就是插件声明的 160000。插件宿主重启时（比如更新了插件）这个数跟着插件走，不用重新登录。
- 网关自己会重试：429 重试 8 次（约 37 秒），5xx 重试 7 次（约 33 秒）；400/422 不重试。所以插件把"额度/限流"报成 429、
  "请求自己的错"报成 422、"可能是一时故障"报成 502，避免网关拿同一条消息去反复消耗轮数。
- magpie 会按它自己目录里同名的 `step-5`、`deepseek-flash` 给这两个模型配上价格和推理等级。那只是 magpie 的显示信息：
  插件不按它计费，也不处理推理等级。
- 插件的运行日志在 `~/Library/Logs/magpie/app.log`，一行行以 `plugin: [stepx-studio]` 开头。
- 改动这个目录下的 `index.mjs` 或 `lib/*.js`，magpie 会立刻重启插件宿主，正在进行的请求可能因此中断。

## 不经 magpie 使用

`research/tools/serve.mjs` 把同一个前端单独起成一个 OpenAI 兼容服务：

```bash
STEPX_UTICKET='_uticket=…' node research/tools/serve.mjs --port 18836
# Step Studio on http://127.0.0.1:18836/v1  (Authorization: Bearer <随机生成，或用 --key 指定>)
```

Cookie 也可以放在文件里用 `--cookie-file <path>` 给（`_uticket` 的值、`_uticket=…` 这一对或整条 Cookie 请求头都认）。
`/v1/models` 和 `/v1/chat/completions` 两个入口。三个开关默认值与插件相同，用环境变量切换，例如
`STEPX_OPTION_ephemeral=1`（每次请求单独开会话）、`STEPX_OPTION_cleanSessions=0`。
`STEPX_STUDIO_ORIGIN`、`STEPX_STUDIO_WS` 可以改服务端地址（对着测试用的替身服务跑时用）。
也可以在自己的程序里直接用 `lib/studio.js`（协议客户端）或 `lib/openai.js`（Chat Completions 前端），两者都不依赖 magpie。

## 开发与测试

```bash
npm test                                   # node --test，63 个测试
~/.cache/magpie/bun/<版本>/magpie-bun test test/   # 在 magpie 自带的 Bun 下跑
```

测试全部对着 `test/fake-studio.mjs`（一个照着线上形状写的替身服务，REST + WebSocket）跑，**不消耗 Studio 的轮数**。

| 文件 | 内容 |
|---|---|
| `index.mjs` | 插件入口：提供方、登录方式、三个选项、模型列表 |
| `lib/studio.js` | Step Studio 协议客户端：REST、WebSocket、一轮对话的收帧与去重 |
| `lib/tools.js` | Chat Completions 请求 ↔ Studio 消息的转换，工具调用和结构化回答的校验 |
| `lib/openai.js` | Chat Completions 前端：项目与会话的安排、流式输出、失败归类 |
| `research/PROTOCOL.md` | 协议的逆向记录与证据 |
| `research/tools/` | 抓包、分析、探测用的小工具 |

## 说明

- 这个插件用的是**你自己的登录票据**，能做的事和你在网页上能做的一样，额度、风控、内容审查都由服务端照常把关。
  它不是 StepX 官方提供的接口，服务端改版或条款变化都可能让它失效，请自行确认这样用符合你与 StepX 之间的约定。
- 如果之前用过"Magpie Step Studio"（浏览器扩展加本机桥接的方案，提供方 id 是 `step-studio`）：两者的 id 不同，可以并存。
- magpie 社区里已有的 `stepfun-studio`、`stepcode` 接的是 StepFun 的站点（studio.stepfun.com、StepCode），
  和这里的 studio.stepx.com 不是一个通道，登录方式与调用方式都不同。
- 许可证：[MIT](LICENSE)。
