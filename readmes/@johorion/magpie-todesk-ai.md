# ToDesk AI · magpie 插件

把 ToDesk AI 桌面端里的模型接进 magpie，**对话可用**（流式 + 整段）。

## 模型

DeepSeek-V4.1-Flash · GLM-5.3-Flash · Qwen-3.8-Flash · Step-5-Preview ·
GLM-5V-Turbo 32+ · Kimi-K2.7-Code · Kimi-K3.1-Pro

## 登录

ToDesk AI 是 WebView2 桌面应用，真正的凭证**不在 Cookie 里**（Cookie 只有
`_ga` / `Hm_*` 这类统计项），而是 localStorage 里的两个 JWT：

```
ToDesk-Token-AI      访问令牌，约 7 天
Refresh-Token-AI     续期令牌
写入 origin: https://ai.todeskai.com
落盘位置: %LOCALAPPDATA%\com.todesk.ai\EBWebView\Default\Local Storage\leveldb
```

三种登录方式：

1. **自动登录** — 先读桌面端登录态（0.3 秒内完成），读不到再开浏览器。
2. **自动读取桌面端登录态** — 需先**完全退出 ToDesk AI**（含托盘）。
3. **粘贴回调（cURL / Cookie）** — F12 → Network → 任意 `ai.todeskai.com`
   请求 → Copy as cURL (bash)，整段粘回来。

> leveldb 是**独占打开**的：应用运行时 `Copy-Item`、SQLite `mode=ro&immutable=1`、
> `FileStream` 共享读三种方式都会失败，所以走方式 2 必须先退出应用。
> 另外同一份 leveldb 里会残留十几枚历史令牌，只有部分能过鉴权，
> 插件逐个打一次接口验证后才采用。

## 接口

```
模型清单   GET  /aiApi/models/available
账号/余额  GET  /aiApi/user/get            data.balance.remaining
任务列表   GET  /aiApi/user/tasks
任务记账   POST /aiApi/user/tasks/{id}/complete
上传       POST /aiApi/upload              multipart 字段名 file
技能       GET  /aiApi/skills · POST /aiApi/skills/{id}/install
定时任务   POST /aiApi/openclaw/cron/jobs
对话       wss://ai.todeskai.com/api/openclaw
```

**对话不是 HTTP 接口。** `/aiApi/chat/completions` 一类路径全部 404 —— 实测
45 个 `/aiApi` 端点里没有任何 chat。对话走 WebSocket 上的 MessagePack RPC：

```
服务端 connect.challenge → 客户端 connect 帧（auth.token = ToDesk-Token-AI）
→ hello-ok（113 个方法）→ sessions.create → chat.send
← agent 事件逐帧 delta → messageEnd / chat final
```

三条硬约束（都是被服务端拒绝后才测出来的）：

- 客户端请求 id 必须**奇数且非零**，否则 `client streamId must be odd & non-zero`
- 帧头的长度字段是**小端**，且只有部分帧类型携带
- 同一 `sessionKey` 上并发 run 会互相串台，所以插件按 **runId 过滤 + 串行 + 专用会话**

## 插件选项

| 开关 | 默认 | 说明 |
|---|---|---|
| 自动任务 | 关闭 | 额度刷新时在后台完成新手任务并领取签到/积分奖励。其中三项会各发起一次真实对话，消耗少量每日积分。每个自然日最多一轮，单飞不重入，不阻塞额度返回。 |

也可以手动跑：

```
bun claim-tasks.mjs            # 执行
bun claim-tasks.mjs --dry-run  # 只看状态
```

需要第二台设备或第三方聊天工具的任务（多设备登录、跨设备文件、绑定聊天工具、
从聊天工具发消息）插件不会代做，只在结果里标记 `needs_human`。

## 安装

```
magpie plugin add github:Johorion/magpie-todesk-ai
```

装完在插件列表里点登录，选第一种。改过代码后需要在 GUI 里把插件**关掉再打开**
才会加载新代码。
