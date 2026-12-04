# @magpie-community/middleware-service-tier

Sub2API's **OpenAI Fast/Flex 策略** (its 系统设置 → 网关服务 → OpenAI Fast/Flex policy) as [magpie](https://usemagpie.ai) gateway middleware. One switch decides whether the `service_tier` an agent asks for reaches the provider: passed through, taken out, turned away, or forced to a tier of your own — on every OpenAI Chat and Responses request, whichever provider serves it, Codex's `/backend-api/codex` route included.

Install it from magpie's **Plugins › Discover**, or with `magpie plugin add @magpie-community/middleware-service-tier`. Then set its options under **Plugins › Installed › Options**, or with `magpie plugin options service-tier '<json>'`. The built-in `middleware` plugin has to be on (it is by default).

## Options

```json
{ "policy": "pass" }
```

| `policy` | |
|---|---|
| `pass` | The default: the request goes as it came. magpie itself has already read Codex's `fast` word as `priority` before the middleware runs. |
| `filter` | The `service_tier` field is taken out: every request goes at the usual speed. |
| `block` | A request asking a Fast/Flex tier — `priority` (and `fast`), `flex` or `ultrafast` — is turned away with 403 and a message naming the tier; `message` in the options says your own. A request asking no tier, or a standard one (`default`, `auto`), goes on. |
| `force_default` | The same as `filter`, spelt as a forced tier. |
| `force_priority` | Every request asks for Codex's Fast, `service_tier: "priority"`. |
| `force_flex` | Every request asks for OpenAI's Flex processing, `service_tier: "flex"`. |
| `force_ultrafast` | Every request asks for Ultrafast, `service_tier: "ultrafast"`. |

A policy magpie doesn't know is read as `pass`, so a typo changes nothing.

## Where it sits

`service_tier` is the OpenAI APIs' field, so the middleware acts on Chat and Responses requests alone; Anthropic's `speed` and Gemini's options are other things and are left alone. It runs after magpie's own tier settings (Codex's service tier, a gateway key's), so the policy has the last word on what the client asked for. What it can't reach: a model's Fast pick and a provider's own `extraBody` add their tier later, closer to the provider, and magpie still takes away a tier an upstream refuses — the gaps only a core change can close ([yetone/magpie#8853](https://github.com/yetone/magpie/issues/8853)).

## Recipes

- Serve everything at the usual speed: `{"policy": "filter"}`.
- Refuse Fast/Flex spending on a shared gateway: `{"policy": "block"}`.
- Make every request ask for the cheaper Flex lane: `{"policy": "force_flex"}`.
- Give a team priority processing without letting them choose: `{"policy": "force_priority"}`.

For anything conditional — one policy for one model, one agent, one provider — use [param-override](../param-override) with `{"operations":[{"path":"service_tier","mode":"set","value":"flex"}]}` and its conditions.

中文：Sub2API 的「OpenAI Fast/Flex 策略」作为 magpie 网关中间件：一个开关决定 agent 请求里的 `service_tier` 是透传、删除、拒绝还是强制改写，作用于所有 OpenAI Chat/Responses 请求（含 Codex 的 backend 路由）。
