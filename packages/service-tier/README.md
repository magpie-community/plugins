# @magpie-community/middleware-service-tier

Sub2API's **OpenAI Fast/Flex 策略** (its 系统设置 → 网关服务 → OpenAI Fast/Flex policy) as [magpie](https://usemagpie.ai) gateway middleware. One switch decides whether the `service_tier` an agent asks for reaches the provider: passed through, taken out, turned away, or forced to a tier of your own — on every OpenAI Chat and Responses request magpie routes, whichever provider serves it.

It ships with a visual **Service Tier** settings page — the seven policies as cards, an optional message for `block`, and a bilingual EN/ZH interface that follows magpie's language — and with a request hook that carries `pass`, `filter` and the force policies to Codex's own ChatGPT sign-in turns, the ones the middleware can't see.

```sh
magpie plugin add @magpie-community/middleware-service-tier
```

In the app it appears under **Plugins › Discover › Gateway middleware**; once installed, open its **Service Tier** page in the sidebar or click **Options** in its Installed row. The built-in `middleware` plugin has to be on (it is by default).

## Settings page

The page shows the policy in effect, the seven choices with what each does (including what the forced tiers cost), and — under `block` — a field for your own refusal message. **Save changes** writes them through magpie's options; a save takes effect on the next request (the middleware reads its options every time), so there is no restart and no need to edit JSON. The page keeps fields it doesn't know, so options written by hand or by an older version survive a save.

The same options are also settable from the terminal, for a script or a headless magpie: `magpie plugin options service-tier '<json>'`.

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
| `force_priority` | Every request asks for Codex's Fast, `service_tier: "priority"`. Billed higher — about 2× OpenAI's standard rate on its prices — and the force covers every provider the gateway serves on those APIs, not only OpenAI's. |
| `force_flex` | Every request asks for OpenAI's Flex processing, `service_tier: "flex"`: the cheaper lane (about half of OpenAI's standard rate), but slower, and it can be refused when capacity is short. Covers every provider on those APIs the same way. |
| `force_ultrafast` | Every request asks for Ultrafast, `service_tier: "ultrafast"`. Billed about 6× OpenAI's standard rate; covers every provider on those APIs. |

`message` is the words `block` turns a request away with; empty or absent is the default wording.

A policy magpie doesn't know is read as `pass`, so a typo changes nothing.

## Codex's own ChatGPT sign-in

A bare `gpt-*` turn relayed on the user's own ChatGPT sign-in — Codex's `/backend-api/codex` route — runs the request hooks, not the middleware. The hook in this package carries the same option there: `pass`, `filter`, `force_default`, `force_priority`, `force_flex` and `force_ultrafast` are applied to those turns too, after magpie's own tier settings, before the relay. A hook may change `service_tier` (only `model`, `stream` and the tools roll back), so that rewrite sticks.

Two of them can't mean the same thing there: `block` is left to the middleware, because a hook cannot refuse a request — a Fast/Flex turn on the sign-in goes on, so `block` is not a spending cap; and `force_flex` is taken out by magpie before the relay (`codexTierTakenOut`), as the ChatGPT backend doesn't take `flex` — the turn runs at the standard tier. `force_priority` and `force_ultrafast` survive.

## Where it sits

`service_tier` is the OpenAI APIs' field, so the middleware acts on Chat and Responses requests alone; Anthropic's `speed` and Gemini's options are other things and are left alone. It runs after magpie's own tier settings (Codex's service tier, a gateway key's), so the policy has the last word on what the client asked for. What still isn't reached: a model's Fast pick and a provider's own `extraBody` add their tier later, closer to the provider, and magpie still takes away a tier an upstream refuses. Closing those needs core ([yetone/magpie#8853](https://github.com/yetone/magpie/issues/8853)).

## Recipes

- Serve everything at the usual speed: `{"policy": "filter"}`.
- Turn away what agents ask for themselves: `{"policy": "block"}`. Not a spending cap — see [Where it sits](#where-it-sits) for what still sends a tier without the middleware.
- Ask for the cheaper, slower Flex lane on everything: `{"policy": "force_flex"}` (about half of OpenAI's standard rate; refused when capacity is short).
- Give a team priority processing without letting them choose: `{"policy": "force_priority"}` (about 2× OpenAI's standard rate, and on every provider the gateway serves on those APIs).

For anything conditional — one policy for one model, one agent, one provider — use [param-override](../param-override) with `{"operations":[{"path":"service_tier","mode":"set","value":"flex"}]}` and its conditions.

中文：Sub2API 的「OpenAI Fast/Flex 策略」作为 magpie 网关中间件：一个开关决定 agent 请求里的 `service_tier` 是透传、删除、拒绝还是强制改写，作用于 magpie 所路由的 OpenAI Chat/Responses 请求。自带可视化设置页（七种策略卡片、block 自定义文案、跟随 magpie 语言的 EN/ZH 界面），保存后下一个请求即生效，无需重启或手改 JSON。不作用于 Codex 自有 ChatGPT 登录的请求，所以 `block` 不是花费上限；`force_priority` 约为 OpenAI 标准价的 2 倍，`force_ultrafast` 约 6 倍。