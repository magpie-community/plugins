# magpie-upstream-guard

magpie 网关中间件：chat 协议的流式回复在**已有内容流出后**，上游端点返回错误
（200 流中出现 `data: {"error": …}`，如 `connection lost mid-reply (ECONNRESET)`），
把该错误转成一次“被截断的收尾”——合成一个 `finish_reason` 收尾块，并把中断原因
写进回复正文。

## 为什么是 `finish_reason: "length"`

OpenAI chat 协议里能表达“这轮没说完、还有后续”的只有 `length`：OpenCode、Cline/Roo
家族等主流 agent 据此**自动续问**；`stop` 会让它们当成自然结束。因此本中间件默认给
`length`，让对话在中断点继续，而不是悄悄收尾。

这是借用的语义：中断来自上游错误，而非 `max_tokens`。需要回到“干净收尾”的行为时：

```sh
magpie plugin options upstream-guard '{"finish_reason": "stop"}'
```

默认选项（见 `package.json` 的 `magpie.options`）：

- `finish_reason`: `"length"`（默认）或 `"stop"`；
- `notice`: 写进回复正文的提示语，默认
  「[上游输出中断] 上游在回复中途断开，已保留已产出的内容。上游报错：」，具体报错附在其后。

```sh
magpie plugin options upstream-guard '{"finish_reason":"length","notice":"（上游输出中断，请继续。）上游报错："}'
```

自动续问的客户端会把 assistant 的最后一条（含这段提示）带回模型；提示语越短越中性，
模型越不容易围绕“错误”展开。详细原因同时写在 magpie 的日志里。

## 作用范围与边界

- 仅作用于 agent 侧为 **chat 协议（OpenAI 兼容）** 的流式请求；
- 流尚未向客户端放行时，网关自身的 failover 行为不受影响；全部成员都失败时错误照常上报；
- 钩子出错或超时按原样透传（fail-open），不影响正常流；
- 中间件无法自行注入 `data: [DONE]`；上游错误事件后自带的 `[DONE]` 会原样放行，
  客户端认 `finish_reason` 即可；
- Anthropic（Claude Code）与 Responses（Codex）协议不经过这里：要同样的续跑语义，
  需分别映射 `stop_reason: max_tokens` 与 `incomplete_details.reason: max_output_tokens`；
- 「流中途卡死」「流无收尾直接断开」两类形态没有事件可钩，属网关层问题（yetone/magpie#2471）。

## 安装

```sh
magpie plugin add ./upstream-guard.middleware.js
# 或
magpie plugin add github:tastypear/magpie-upstream-guard
```

也可在仓库打上 `magpie-plugin` 主题后，从 magpie 的 插件 → 发现 → 非官方插件 · GitHub 安装。

## 测试

```sh
node --test test/guard.test.mjs
```