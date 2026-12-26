# magpie-freecode

把 [freecode.sh](https://freecode.sh) 的模型作为一个非官方供应商接入
[Magpie](https://usemagpie.ai)。插件使用你在浏览器里已经登录的 freecode
会话，不需要 API Key。

当前暴露两个模型：

- `freecode/free` — DeepSeek 4.1 Flash 12-14
- `freecode/muse-ember` — Muse Ember 1.1

## 安装

从 GitHub 安装：

```powershell
magpie plugin add github:lhr0820/magpie-freecode
magpie plugin on freecode
magpie plugin login freecode
```

从 npm 安装：

```powershell
magpie plugin add npm:magpie-freecode
magpie plugin on freecode
magpie plugin login freecode
```

本地开发时也可以直接安装当前目录：

```powershell
magpie plugin add .
magpie plugin on freecode
magpie plugin login freecode
```

## 登录

1. 在普通浏览器里打开 <https://freecode.sh> 并完成登录。
2. 按 F12 打开开发者工具，进入 **Network（网络）**。
3. 任选一个发往 `auth.freecode.sh` 的请求。
4. 复制该请求的 `Cookie` 请求头整行，粘贴到 `magpie plugin login freecode`。
5. 也可以只粘贴 `__Secure-freecode.session_token` 的值。

插件会把这条 Cookie 保存在 Magpie 自己的插件登录配置中，仅用于向
`https://auth.freecode.sh` 发起请求。Cookie 不会写入仓库。会话过期后，重新执行
`magpie plugin login freecode` 即可。

## 验证

```powershell
magpie plugin list
magpie providers
magpie provider show freecode
magpie provider test freecode free
magpie provider test freecode muse-ember
magpie provider test freecode free muse-ember
```

模型批量测试可能并发调用 freecode 的 workspace 级单任务接口。插件会在内部自动
串行化，并对跨进程的 `409 workspace_turn_busy` 等待后重试。

## 行为与限制

- **项目与会话复用**：每个账号只在首次使用时创建一个名为 `magpie-freecode chat`
  的基础项目，之后不再逐请求新建项目，避免触发 freecode 的每日项目创建上限。
  每个 Magpie 会话（`x-magpie-session`）映射到基础项目内部的独立 chat；同一会话
  的后续请求只发送新增消息，跨新会话仍保持上下文隔离。没有会话 ID 的探测请求会
  创建临时 chat。
- **本地状态**：账号与 chat 映射保存在
  `~/.cache/magpie/plugin-store-freecode.json`，只含账号哈希、项目/会话 ID 和消息
  摘要，不保存 Cookie、真实 session ID 或消息正文。写入使用独占锁和原子替换，
  供 Magpie 重启后继续复用。删除该文件会让插件重新创建一个基础项目，因此不要在
  每日项目额度已用完时清理它。
- **并发控制**：同一 freecode 账号的请求在插件内串行执行；跨进程冲突会识别
  `workspace_turn_busy` 并退避重试。只有本插件发起且已被接受、随后被取消或超时的
  chat 会收到 `/cancel`；不会自动停止用户或其他项目的任务。
- **上下文限制**：freecode 网页接口要求单次 prompt 少于 16,000 字符。插件在
  15,900 字符处自动压缩，保留 system 首尾、最新一轮和最近对话，并写入可见的截断
  标记；如果最新一轮本身超限，会返回 `prompt_too_long`。
- **窗口声明**：由于这个桥接层无法转发完整长上下文，模型向 Magpie 声明
  `4096` tokens，而不是网页端显示的 200,000。
- **响应模式**：把 freecode 的 `202 Accepted` + chat 轮询结果包装为 OpenAI
  Chat Completions。流式请求会先收齐结果，再输出标准 SSE chunks，因此不是逐 token
  实时传输。
- **工具调用**：当前桥接层只返回文本，不把 freecode 的内部工具调用映射成 OpenAI
  `tool_calls`。模型能力标记为不支持客户端工具调用。
- **额度**：供应商卡片读取 `/api/workspace/usage?view=today`，展示今日使用比例和
  token 汇总。
- **登录失效**：返回 HTTP `401` 并带 `X-Magpie-Sign-In: expired`，Magpie 会提示
  重新登录。

## 常见问题

### Magpie 供应商列表里没有 freecode

Magpie 只显示已经登录的插件供应商。先执行：

```powershell
magpie plugin list
magpie plugin login freecode
magpie providers
```

### 提示 `401` 或会话失效

Cookie 已过期。重新从浏览器复制 `auth.freecode.sh` 的 Cookie 并登录。

### 提示 `workspace_turn_busy` 超时

账号里另一个 freecode 任务持续占用了 workspace。等待该任务完成，或到
<https://freecode.sh> 停止该任务后重试。插件不会替你停止其他任务。

### 提示 `workspace_creation_rate_limited`

freecode 限制同一网络每天可新建的项目数。首次使用插件时会创建一个基础项目；
若这一步已耗尽额度，请等到 daily reset 后再试。已有本地状态文件时不会重复创建。

### 最新消息太长

插件会自动裁剪较早上下文，但不会静默截断最新一轮。把当前消息精简到 15,900
字符以内后重试。

## 开发与测试

需要 Bun 1.x；运行测试需要 Node 20+ 或 Bun 1.x。

```powershell
bun run test
bun run build
bun run pack:check
```

测试使用本地 mock，不读取真实 Cookie，也不会消耗 freecode 额度。真实联调通过
Magpie 命令完成：

```powershell
magpie plugin add .
magpie plugin on freecode
magpie plugin login freecode
magpie provider test freecode free
magpie provider test freecode muse-ember
magpie provider test freecode free muse-ember
```

## 隐私

插件没有遥测或外部统计，也不包含任何账号凭据。唯一的数据接收方是
`https://auth.freecode.sh`。请不要在 issue、日志或截图中公开 Cookie。

## 声明

这是非官方社区插件，与 freecode.sh 官方没有隶属关系。上游网页接口变化可能导致
插件暂时不可用。

## License

[MIT](./LICENSE)
