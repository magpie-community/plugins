# magpie-groq

Magpie 网关中间件插件：在发往 Groq 的请求里删除消息对象上的 `reasoning_content` 字段。

一些客户端（例如 OpenCode 的多模型会话）会把上一轮推理模型的 assistant 消息原样带回，里面的 `reasoning_content` 会被 Groq 拒绝，返回 400：

```
messages.N: for 'role:assistant' ... property 'reasoning_content' is unsupported
```

## 为什么用 `onProvider` 而不是参数覆写

走路由组（`group/...`）的请求，在 `onRequest` 阶段 `body.model` 还是分组名，不是 `groq/...`，所以按 `model` 前缀写的参数覆写规则匹配不到路由组里的 Groq 成员。`onProvider` 在每次供应商尝试时调用，`ctx.provider` 会给出这次尝试的供应商（`id`、`name`、`account`、`model`、`origin`），本插件只改 `ctx.provider.id === "groq"` 或 `ctx.provider.origin` 主机名为 `api.groq.com` 的那次尝试，路由组里其他成员的请求体不受影响。

## 安装

需要带网关中间件 `onProvider` 与 `ctx.provider` 的 Magpie（在 Magpie 0.1.7829 上验证过）。

```sh
magpie plugin add github:sterraMind/magpie-groq#main
```

固定版本安装：

```sh
magpie plugin add github:sterraMind/magpie-groq#v0.1.0
```

写 `#main` 是因为在 Bun 1.5.0 下不带 ref 的 `github:owner/repo` 会去请求 `https://codeload.github.com/.../legacy.tar.gz/` 然后拿到 404；带上 `#main` 或 tag 就能正常解析。

安装后在 Magpie 的 Plugins 页面里可以开启、关闭和移除。

## 行为

- 匹配：`ctx.provider.id === "groq"`，或者 `ctx.provider.origin` 的主机名是 `api.groq.com`。
- 处理：遍历 `body.messages`（以及 `body.input`，如果请求是这个形状），删除每个对象上名为 `reasoning_content` 的自有属性。
- 其他供应商的尝试完全不修改请求体。
- 没有字段要删除时不返回任何值，请求体保持原样。

## 开发

```sh
npm test
```

测试用 Node 自带的 `node:test`，不需要安装依赖。

## 许可

[MIT](./LICENSE)
