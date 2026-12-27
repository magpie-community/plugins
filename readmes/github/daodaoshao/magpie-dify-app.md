# magpie-dify-app

把 **Dify 应用 Service API** 原生接入 [Magpie](https://usemagpie.ai)，让 Claude Code、Codex、OpenCode 等 Agent 把 Dify 应用当作 Magpie 里的一个模型使用。

**没有额外网关、守护进程或监听端口。** 适配代码运行在 Magpie 自己的插件宿主中：Magpie 先把不同 Agent 的请求统一成 Chat Completions，插件 `fetch` 再把它转换为 Dify `POST /v1/chat-messages`，并把回答转换回 Chat Completions。

> 这是独立的社区插件，不是 Dify 或 Magpie 官方产品。当前版本 `0.1.0`，已在 Magpie `0.1.7406` 的隔离环境中完成真实调用验证。

## 为什么需要它

Dify 的普通应用 Service API 使用：

```text
POST /v1/chat-messages
Authorization: Bearer app-…
{"inputs":{},"query":"…","response_mode":"blocking","user":"…"}
```

而 Magpie 的“自定义供应商 / OpenAI兼容”发送 Chat Completions 请求：

```text
POST /v1/chat/completions
Authorization: Bearer app-…
{"model":"…","messages":[…],"stream":true}
```

两者**不是同一协议**。直接把 Dify 的 Base URL 和 `app-…` Key 填进 Magpie 自定义供应商会得到 `404`，因为 Dify 没有 OpenAI `/chat/completions` 路由。本插件在 Magpie 进程内完成这层协议适配，不需要像 `Dify2OpenAI` 那样另起服务。

## 安装

从 GitHub 安装当前版本：

```bash
magpie plugin add github:daodaoshao/magpie-dify-app
```

也可以使用 npm 包名（发布后）：

```bash
magpie plugin add magpie-dify-app
```

重启插件宿主或重新打开 Magpie 后，在 **我的模型 → 供应商** 找到 **Dify App**。

## 登录

在 Magpie 中给 **Dify App** 添加 API Key。登录依次询问：

| 字段 | 填什么 |
|---|---|
| `Dify API Base URL` | 自建 Dify 通常填 `https://你的域名/v1`；只填域名会自动补 `/v1`。留空使用 Dify Cloud 的 `https://api.dify.ai/v1` |
| `在Magpie里显示的模型ID` | 给这个 Dify 应用起一个本地的模型别名，例如 `deepseek-flash`；留空为 `default`。它只是 Magpie 的模型标识，不是向 Dify 请求任意模型 |
| `Dify应用 API Key` | Dify 应用「访问 API」页面生成的 `app-…` Key |

命令行也可以登录（按提示依次输入）：

```bash
magpie plugin login dify-app
```

登录成功后，模型显示为：

```text
dify-app/<你设置的模型ID>
```

例如：

```text
dify-app/deepseek-flash
```

模型标题会从 Dify `GET /v1/info` 读取真实应用名和模式。例如应用名是“客服助手”、模式是`chat`，Magpie 中显示为 `客服助手 · chat`。

也可以通过 `magpie plugin options` 配置默认值，让登录提示留空时使用：

```json
{
  "baseURL": "https://你的域名/v1",
  "modelId": "deepseek-flash"
}
```

但**不要把 API Key 放进 options**，Key 应只保存在 Magpie 的登录凭据中。

## 使用

在 Magpie 的 Agent 或路由组里选择该模型：

```text
dify-app/deepseek-flash
```

也可以通过 Magpie 网关调用：

```bash
curl http://127.0.0.1:3425/v1/chat/completions \
  -H "Authorization: Bearer <你的Magpie网关Key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "dify-app/deepseek-flash",
    "messages": [{"role":"user","content":"你好"}],
    "stream": true
  }'
```

## 能力与边界

| 能力 | 状态 |
|---|---|
| Dify Chat 类应用的文本对话 | ✅ |
| 非流式响应 | ✅ |
| OpenAI SSE 格式响应 | ✅ 兼容输出；详见下方说明 |
| Dify 内联 `<think>…</think>` → `reasoning_content` | ✅ |
| token 用量透传 | ✅ 使用 Dify 返回的 `metadata.usage` |
| 请求取消信号 | ✅ 透传给上游 `fetch` |
| Magpie 多轮历史 | ✅ 每轮由 Magpie 传完整 messages，插件按角色压平为 Dify `query` |
| OpenAI 原生函数/工具调用 | ❌ 模型声明 `tool_call: false`，不冒充支持 |
| 图片、音频、文件输入 | ❌ 模型声明仅文本；不会悄悄丢弃附件 |
| Dify Workflow / Completion 专用 API | ❌ 本插件面向 `/chat-messages`；不是 Workflow `/workflows/run` 的替代 |
| 多个 Dify 模型动态列出 | ❌ 一个 Key 对应一个应用；每个账号可设置自己的别名 |

### 关于流式

插件对 Magpie/Agent 返回合法的 OpenAI `chat.completion.chunk` SSE 序列（role、content、reasoning_content、finish_reason、usage、`[DONE]`）。为了简化跨版本兼容，当前上游Dify请求使用`response_mode:"blocking"`，拿到完整回答后再向客户端输出SSE分片，**不是上游逐token转发**。因此客户端能看到流式协议，但首字延迟等于Dify整段完成时间。后续版本可使用Dify上游流式事件做增量转换，不改变插件对外接口。

### 多轮、提示词与角色

Dify应用API不接受OpenAI的`messages`数组，也不能用普通应用Service API覆盖其系统提示词。插件把Magpie每轮提供的完整历史按角色标记压平到一次`query`，由Dify应用自身的模型、提示词、知识库、应用编排处理。这样不依赖Dify服务端会话记忆，也不会把不同Magpie会话混到同一个Dify `conversation_id`。对于严格依赖原生`system`角色的高级Agent场景，行为可能与应用内直接使用模型有差异。

### 思考内容

Dify可能返回：

```text
<think>推理内容</think>最终回答
```

插件将推理内容放入`reasoning_content`，最终正文放入`content`。如果回答只有思考块没有正文，则原样作为正文返回，避免吞掉回复。

## 故障排查

| 现象 | 原因与处理 |
|---|---|
| `model_not_found`或模型列表只有`default` | 确认安装后重启/重新加载插件，并在供应商账号里重新登录设置模型别名 |
| 401 / `invalid_api_key` | 检查是否为该Dify应用的`app-…` Key、是否存在多余空格、Key是否被撤销 |
| 404 | Base URL应是Dify API根地址（通常以`/v1`结尾），不是Magpie或Dify网页地址；本插件自己访问`/chat-messages` |
| 422 / 400 | Dify应用输入表单可能要求额外变量，当前v0.1.0只发送`inputs:{}`，适合无必填变量的Chat应用 |
| `Dify response did not contain a final text answer` | 应用不是Chat类、被停用、或返回了不支持的事件/空内容 |
| 文本正常但工具不工作 | 这是纯文本适配；Magpie会收到`tool_call:false`，不会伪装原生函数调用 |

隔离验证命令：

```bash
magpie plugin list --json
magpie provider test dify-app
magpie models | grep dify-app
```

## 隐私与安全

- API Key 通过 Magpie 登录流程保存，插件不另存、不打印、不写进响应。
- 请求只发送到该账号登录时配置的 Dify API Base URL。
- 插件不包含遥测、分析服务、远程配置或作者服务器。
- 远程实例建议使用HTTPS。为支持本地自建实例，插件允许`http://127.0.0.1`或内网HTTP；远程明文HTTP会暴露Key和内容。
- 这是文本适配器，不执行模型输出中的指令或工具调用。

详见 [SECURITY.md](./SECURITY.md)。

## 开发与测试

要求 Bun（Magpie 插件宿主本身也使用 Bun），无第三方运行时依赖。

```bash
bun test
```

测试使用模拟Dify上游，不发送真实模型请求、不读取真实Key。覆盖：

- API Base URL/模型别名校验；
- 多轮消息、数组文本、拒绝图片附件的处理；
- 非流式JSON和流式SSE结构、reasoning_content、usage；
- 401/502/非JSON/取消信号映射；
- Magpie `config`、`auth.loader.fetch`、`provider.models` 钩子。

真实宿主验证应使用隔离的 `HOME` / `XDG_CONFIG_HOME`，不要把测试Key写进仓库或发布产物。

## 与其它方案的关系

- [`magpie-hduchat-auth`](https://github.com/DarkSoldierDuck/magpie-hduchat-auth)：面向杭电校园门户的定制浏览器会话插件，不是通用Dify应用API适配器。
- [`anton1615/magpie-dify`](https://github.com/anton1615/magpie-dify)：使用Dify Cloud Console调试接口和试用额度的原型；本插件使用公开稳定的Dify应用Service API，可用于自建Dify。
- [`Dify2OpenAI`](https://github.com/onenov/Dify2OpenAI)：成熟的外部网关方案；若你需要部署独立HTTP网关并支持更多Dify应用类型，可以考虑它。本插件的目标是把简单文本聊天无额外服务地留在Magpie进程内。

## 许可

[MIT](./LICENSE)

## 社区发布

这是第三方独立插件。Magpie 官方社区仓库不接收外部新插件；按 Magpie 插件文档，独立插件发布到自己的 GitHub 仓库并添加 `magpie-plugin` topic，或发布到 npm 后即可在插件发现页展示。
