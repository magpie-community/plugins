# magpie-flowith

Flowith（<https://flowith.io>）的 magpie 供应商插件：用你自己的 flowith.io 登录会话接入它的模型目录，在 magpie / OpenCode 里以 OpenAI 兼容的 `/chat/completions` 对话，支持流式输出与工具调用。

- 不用买 API Key：复用网页端的 Supabase 会话（`sb-server-auth-token`）
- 三种登录方式：新开独立浏览器注册/登录、一键读取已登录浏览器、手动粘贴会话
- 实时模型目录（`GET /models`）+ 内置 21 个文本模型快照
- 工具调用：把 `tools` 注入 system 协议，自动把 `<tool_call>` 翻成 OpenAI `tool_calls`
- 画布积分不足（402）时自动回落 Flowith Cloud Agents，消耗 `claude_code` 积分券继续出答案

## 安装

```bash
# 从 GitHub
magpie plugin add github:Johorion/magpie-flowith

# 或本地目录
magpie plugin add ./magpie-flowith
```

装好后在 magpie → 插件 → Flowith 里登录（见下）。

## 登录

### 方式一：新开独立浏览器登录（推荐，带邀请码 ZKSJT）

magpie → 插件 → Flowith →「新开独立浏览器登录（临时配置 + 邀请码 ZKSJT）」。

- 插件用 `--user-data-dir=<临时目录>` 拉起一个全新的 Chrome / Edge / Brave 实例：没有旧 cookie、没有旧登录，和你平时的浏览器完全隔离（等同无痕效果）
- 窗口打开 `https://flowith.io/?inv=ZKSJT`，新用户直接注册就带上邀请码，老用户右上角 Sign in
- 插件只扫这个临时配置目录的 `Local Storage`，一拿到会话就自动保存、关闭窗口、删掉临时目录，最多等 5 分钟
- `FLOWITH_BROWSER` 指定浏览器可执行文件；`FLOWITH_BROWSER_DIR` 指定临时目录位置（默认 `D:\DevCache\temp\flowith-login-*`，没有 D 盘缓存目录时用系统 temp）

### 方式二：自动读取浏览器登录状态

已经用 Chrome / Edge / Brave 登录过 flowith.io 的话，点「自动读取浏览器登录状态」即可，不用开 DevTools。

支持 Chrome（含 Beta / Dev / SxS）、Edge、Brave、Chromium、CentBrowser、360Chrome 的 `Local Storage/leveldb`：
`.log` 写前日志按 LevelDB 批次解析，`.ldb` 表按 footer → index → data block 解析（snappy 自动解压），只取 key 带 `flowith.io` 且 JWT 的 `ref` 是 `aibdxsebwhalbnugsqel` 的条目，按过期时间取最新。

### 方式三：手动粘贴

1. 浏览器打开 <https://flowith.io> 并登录
2. F12 → Console 执行 `localStorage.getItem("sb-server-auth-token")`
3. 复制整段值（含 `access_token` / `refresh_token` 的 JSON）
4. magpie → 插件 → Flowith →「粘贴 Flowith 会话」

带 `refresh_token` 会自动续期；只贴 `access_token`（JWT）也能用，过期后重贴。

## 使用

1. magpie 供应商列表里选 Flowith，勾选要用的模型（默认列出 21 个文本模型，如 `claude-sonnet-5-5`、`gpt-6.3-astra`、`deepseek-v4-flash`）
2. 在对话 / Agent 里选中该模型即可
3. 工具调用开箱即用：客户端发来的 `tools` / `tool_choice` / `role: "tool"` 会被转换（见下）

### 工具调用怎么实现

上游 `/completion` 没有 `tools` 字段，插件做协议模拟：

1. 把 `tools` 的函数名、说明、JSON Schema 注入 system 消息，约定模型只输出
   `<tool_call>{"name":"工具名","arguments":{...}}</tool_call>`
2. 收到回复后解析这些块（也兼容裸 JSON），从正文里剥掉，换成 OpenAI `tool_calls` 增量
3. `tool` 角色的结果会按 `[工具结果 工具名]` 拼回上游消息，多轮循环继续

流式与非流式都支持；`tool_choice: "none"` 时不注入。

### 额度

- 插件从 `GET /user/credits` 汇总「Flowith 积分」窗口，`display_total` 作分母
- 只有 `claude_code` 专用券时，窗口显示「Flowith 积分（不可用于画布对话）· 仅限 Claude Code」，且不参与路由

## 402 自动回落：Flowith Cloud Agents

`/completion` 返回 402 `insufficient credits` 时（典型场景：账号只有 `claude_code` 积分券），插件自动改走 Cloud Agents：

1. supabase 建一条临时 `conversation` 和一张 `mode: claude_code` 的 code card（`flow_node`，`type:"2"`）
2. `POST /cloud-agents/runs`，agent 按模型归属：`claude-*` → `claudeCode`、`gpt-*` → `codex`、`minimax*` / `deepseek*` / `grok*` 对应同名 agent；先在 `/cloud-agents/models` 精确匹配，匹配不到落该 agent 默认模型
3. 轮询 `GET /cloud-agents/cards/{nodeId}?convId=` 直到 `stage: "delivered"`，取 `run.summary` 作为回复
4. 回复照常走 OpenAI SSE 与工具调用解析；结束后删掉临时节点与会话；超时会 `POST /cloud-agents/runs/stop`

注意：

- Cloud Agents 按次扣积分：`claude-sonnet-5-5` 实测简单回复约 50 分，`claude-fable-5-2` 起价 1256 分，`claude-opus-5-6` 约 683 分起
- 一次运行 20–60 秒，且不是原生流式（SSE 只有一个 content 块）
- 券只覆盖 `claude_code` 时，只有 Claude 模型能跑通

## 常见问题

**402 · Flowith 上游：insufficient credits**  
账号在 `text_completion` 通道的有效积分为 0（只看 `claude_code` 券不算）。插件会自动尝试 Cloud Agents；如果模型没有可用 agent（比如 gemini）仍会 402。充值 / 换有画布积分的账号即可，或用 claude 模型走回落。

**Flowith Cloud Agents：[object Object] (HTTP 400)**  
0.4.1 已修。上游 zod 校验要求 `task ≤ 20000`、`prompt ≤ 40000` 字符；现在发送前会裁剪并保留最近内容，错误体也会展开成可读文本。

**找不到 flowith 会话**  
确认是在 Chrome / Edge / Brave 里登录的 flowith.io（Firefox 扫不到）；或改用「新开独立浏览器登录」/「粘贴 Flowith 会话」。

**Cloud Agents 超时**  
`GET /cloud-agents/cards` 轮询最长 5 分钟，超时后会自动 stop 并清理临时会话；可以重试或用更便宜更快的 `claude-sonnet-5-5`。

## 安全说明

- 只读本机 Chromium 系浏览器里 `flowith.io` 源的 `sb-server-auth-token`，不碰其它站点数据
- 会话只发往 `edge.flowith.io` 与 `aibdxsebwhalbnugsqel.supabase.co`（Flowith 官方域名）
- 独立浏览器用一次性临时目录，结束后删除；不读取你系统浏览器的登录态
- 不包含任何遥测、第三方域名或外发脚本

## 开发

```bash
node --test             # 30 个单测（假上游 + 假浏览器，零外网）
node scripts/check.mjs  # 形状自查（图标/模型表/错误码/文件）
```

目录：`index.mjs` 装配钩子；`src/` 下按职责分 `context / models / auth / browser / browserlaunch / messages / tools / relay / cloudagent / usage / errors`。

## 限制

- 工具调用是协议模拟，不是上游原生 function calling
- 上游不公开上下文窗口：`limit.context` 声明 200000，`output` 取模型的 `maxOutputTokens`
- 只实现 `/chat/completions`，`/responses`、`/embeddings` 等回 501
- 走 Cloud Agents 时非流式，等 run 完成后一次性返回

## 许可

MIT
