# magpie-google-ai-ultra-pi

把 Google AI Ultra 计划的四个 Gemini 模型接进 [magpie](https://github.com/yetone/magpie)（或 OpenCode），**全部经本机真实的 Pi CLI**：登录、令牌续期和每一次模型请求都由 `pi` 自己完成，Google 只看到真实 Pi 的流量。本插件不保存、不读取 Pi 的凭据，也不带任何 OAuth 客户端。

调用方 agent（Claude Code、Codex、OpenCode、Pi……）像用别的提供方一样用 `google-ai-ultra/<模型>`；模型要调工具时，插件把调用经回环 HTTP 转回发起请求的 agent 执行，结果回来后 Pi 的工具循环原生续写（thought signature 留在 Pi 的上下文里）。

## 用法

```sh
magpie plugin add <本目录>
magpie plugin login google-ai-ultra      # 沿用 Pi 已有的登录；没登录时会开一个终端跑 pi auth login
magpie provider test google-ai-ultra
```

- 模型：`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`（上下文 1048576，输出 65536）。思考等级跟随请求的 reasoning effort。
- 登录：`pi auth login google-ai-ultra`（需要交互式终端，Google 每 7 天要求重新登录一次）。在 magpie 里点登录会沿用 Pi 的登录，没登录时弹一个终端跑这条命令并自动检测完成。
- 协议：只提供 Chat Completions（`@ai-sdk/openai-compatible`），流式与非流式都支持；工具调用、并行工具调用、`reasoning_content`、usage 都有。`max_tokens`、`temperature`、`top_p` 会转成 Google 的生成参数；`tool_choice`、`n > 1` 不支持。

## 远端 / 无桌面服务器

登录那一步需要人操作（约 2 分钟，每周一次），其余全自动：服务器上不需要浏览器，也不需要端口转发。

1. SSH 进服务器，执行 `pi auth login google-ai-ultra --no-browser`
2. 把终端打印的链接复制到自己电脑的浏览器打开，用持有 Ultra 的账号授权
3. 浏览器会停在一个打不开的 `127.0.0.1` 页面（正常）：复制地址栏里的完整链接，粘回终端并回车
4. 在 magpie 里点该提供方的「登录」，它检测到 Pi 已登录后自动完成

- 服务器要能访问 Google：国内服务器给 magpie 宿主设 `HTTPS_PROXY`，或 `magpie plugin options google-ai-ultra '{"proxy":"http://127.0.0.1:7890"}'`
- 令牌续期全自动；7 天到期后请求返回 401，重做第 1~4 步
- 第 3 步是读 Pi 源码（pi-ai `callback-server.js` 的手动输入分支）确认的，未在真实远端实测

## 怎么工作

一个会话 = 一个 `pi --mode rpc` 子进程（不加载用户扩展、技能、MCP、上下文文件，不保存会话）。插件给 pi 一份桥接扩展 `pi-bridge-extension.ts`，它用调用方的系统提示词整体替换 Pi 的默认提示词、把调用方的工具原样注册成 Pi 的自定义工具；工具执行时经 `127.0.0.1` 上的回环服务交回调用方。

- 同一对话的后续请求续在同一会话上（按「已喂历史是调用方历史的开头」匹配）；调用方改写了历史、工具范围扩大或换了模型时另起会话，并把历史渲染成文字重新喂入。
- 失败映射：登录失效 → 401 并标记需要重新登录；每分钟限速 → 429（带 `Retry-After`）；额度用尽 → 429；模型不在计划内 → 404；资格不符 → 402。Pi 自己的重试只在调用方还没收到内容时放行。
- 空闲会话 15 分钟后关闭；同时最多 8 个会话（忙时最多 16 个，超出淘汰最久未用的）。

## 选项（`magpie plugin options google-ai-ultra '<json>'`）

| 键 | 默认 | 说明 |
|---|---|---|
| `piDir` | `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`） | Pi 的配置目录，用来找 CLI 与登录 |
| `node` | PATH 里的 `node` | 运行 pi 的 Node 可执行文件 |
| `proxy` | 继承环境变量 | 给 pi 子进程的代理，如 `http://127.0.0.1:7890` |
| `maxSessions` | `8` | 同时保留的会话数上限 |
| `idleMinutes` | `15` | 空闲多久关闭会话 |
| `emitReasoning` | `true` | 是否把思考内容作为 `reasoning_content` 回给调用方 |
| `debug` | `false` | 把桥接日志写到 stderr（magpie 记为 `plugin:` 行） |

## 开发

```sh
node --test          # 或 magpie 自带的 bun test
```

`lib/bridge.mjs` 是主体（会话、工具转发、错误映射），`lib/chat.mjs` 负责 Chat Completions 的归一化与编码，`lib/pi-process.mjs` 负责找到并启动真实 pi，`pi-bridge-extension.ts` 是加载进 pi 的桥接扩展。
