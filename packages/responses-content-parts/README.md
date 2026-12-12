# Responses Content Parts

A [magpie](https://usemagpie.ai) gateway middleware that wraps a Responses
request's plain-string `content` into `input_text` content parts, for upstreams
whose Responses API requires parts. Opt-in per provider (and optionally per
model). Runs in magpie's gateway on moejs; no server, credentials or model
probes.

Install from **Plugins › Discover**, or:

```shell
magpie plugin add @magpie-community/middleware-responses-content-parts
magpie plugin options responses-content-parts '{"providers":["moss"]}'
```

## Why

Some providers implement OpenAI's Responses API strictly and reject a message
item whose `content` is a plain string, even though magpie and most clients
send that form. MOSS's `moss-vl-1.0` is one: through magpie it returns

```
400 invalid_field_value: MOSS: invalid responses request
```

for `{"input":[{"role":"user","content":"hi"}]}`, while the same request with
`content` as parts is accepted:

```json
{ "model": "moss-vl-1.0",
  "input": [{ "role": "user", "content": [{ "type": "input_text", "text": "hi" }] }] }
```

This middleware makes that conversion at the last hook before the request is
sent, so such providers work without changing magpie or the agent.

## Scope and limits

- It runs in `onProvider`, the last hook before send, where the body is already
  the outgoing Responses request. It only acts when `ctx.protocol === "responses"`.
- It therefore fixes agents that already speak the Responses protocol (e.g.
  Codex-like clients, or `openai-responses` providers). Agents that speak Chat,
  Anthropic Messages or Gemini and are translated to Responses by magpie are
  **not** affected: their outgoing body is built after this hook runs, so the
  middleware cannot reach it. For those agents use a provider that accepts
  plain-string content, or have the agent use Responses directly.
- It is a no-op unless at least one `providers` entry matches, so it is safe to
  leave installed: other providers and protocols pass through unchanged.
- It is idempotent: message items whose `content` is already an array are left
  as they are, so existing text and image parts are preserved.
- Tool-call items (`function_call`, `function_call_output`, reasoning, …) carry
  fields other than `content` and are left alone.

## Options

| Field | Meaning | Default |
| --- | --- | --- |
| `providers` | Provider ids to apply to. Bare (`moss`) or `magpie:moss`. Required; empty means off. | `[]` |
| `models` | Only apply to these tried models (full id or own name, e.g. `moss-vl-1.0`). | `[]` (any model) |
| `partType` | The `type` used for each wrapped part. | `input_text` |
| `roles` | Only wrap these message roles (e.g. `["user"]`). | all message roles |

When a request goes through a routing group, the group is named in the request
but the real member is exposed as the provider, so `providers` and `models`
match that member — e.g. `{"providers":["moss"],"models":["moss-vl-1.0"]}`.

## 中文

一个 magpie 网关中间件：当供应商的 Responses API 严格要求 content 为
content-parts 数组时，把请求里纯字符串的 `content` 包装成 `input_text`
parts。按供应商（可选按模型）开启，默认关闭，其他供应商和协议不受影响。

- 起因：MOSS 的 `moss-vl-1.0` 经 magpie 调用时，`content` 为字符串会返回
  400 `invalid_field_value`；改成 `[{type:"input_text",text:...}]` 即可正常出字。
- 作用点：`onProvider`（发送前最后一个钩子），仅对 `responses` 协议生效。
  因此只修复本来就走 Responses 协议的 Agent；由 magpie 把 Chat/Anthropic/
  Gemini 转成 Responses 的 Agent 不受影响（其请求体在该钩子之后才生成）。
- 幂等：content 已经是数组的不动，图片等已有 parts 保留。
- 选项：`providers`（必填，供应商 id）、`models`（可选模型白名单）、
  `partType`（默认 `input_text`）、`roles`（可选角色白名单）。
- 安装：`magpie plugin add @magpie-community/middleware-responses-content-parts`，
  再 `magpie plugin options responses-content-parts '{"providers":["moss"]}'`。

## License

MIT
