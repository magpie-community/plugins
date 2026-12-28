# @magpie-community/middleware-service-tier

Sub2API's **OpenAI Fast/Flex 策略** (its 系统设置 → 网关服务 → OpenAI Fast/Flex policy) as [magpie](https://usemagpie.ai) gateway middleware. One switch decides whether the `service_tier` an agent asks for reaches the provider: passed through, taken out, turned away, or forced to a tier of your own — on the OpenAI Chat and Responses requests that match your scope.

It ships with a visual **Service Tier** settings page: the seven policies as cards, scope fields for the requested model and routed provider, an optional message for `block`, and a bilingual EN/ZH interface that follows magpie's language.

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
| `filter` | The `service_tier` field is taken out: matching requests go at the usual speed. |
| `block` | A request asking a Fast/Flex tier — `priority` (and `fast`), `flex` or `ultrafast` — is turned away with 403 and a message naming the tier; `message` in the options says your own. A request asking no tier, or a standard one (`default`, `auto`), goes on. |
| `force_default` | The same as `filter`, spelt as a forced tier. |
| `force_priority` | Each matching request asks for Codex's Fast, `service_tier: "priority"`. Billed higher — about 2× OpenAI's standard rate on its prices — and the force can apply to other providers too. |
| `force_flex` | Each matching request asks for OpenAI's Flex processing, `service_tier: "flex"`: the cheaper lane (about half of OpenAI's standard rate), but slower, and it can be refused when capacity is short. Covers every provider on those APIs the same way. |
| `force_ultrafast` | Each matching request asks for Ultrafast, `service_tier: "ultrafast"`. Billed about 6× OpenAI's standard rate; covers every provider on those APIs. |

`message` is the words `block` turns a request away with; empty or absent is the default wording.

A policy magpie doesn't know is read as `pass`, so a typo changes nothing.

## Where it sits

`service_tier` is the OpenAI APIs' field, so the middleware acts on Chat and Responses requests alone; Anthropic's `speed` and Gemini's options are other things and are left alone. It runs after magpie's own tier settings (Codex's service tier, a gateway key's), so the policy has the last word on what the client asked for. What it can't reach: a model's Fast pick and a provider's own `extraBody` add their tier later, closer to the provider; a turn on the user's own ChatGPT sign-in, on Codex's `/backend-api/codex` route, runs the request hooks and never reaches the middleware at all — so `block` is not a spending cap. magpie also still takes away a tier an upstream refuses. Closing these needs core ([yetone/magpie#8853](https://github.com/yetone/magpie/issues/8853)).

## Recipes

- Serve everything at the usual speed: `{"policy": "filter"}`.
- Turn away what agents ask for themselves: `{"policy": "block"}`. Not a spending cap — see [Where it sits](#where-it-sits) for what still sends a tier without the middleware.
- Ask for the cheaper, slower Flex lane on everything: `{"policy": "force_flex"}` (about half of OpenAI's standard rate; refused when capacity is short).
- Give a team priority processing without letting them choose: `{"policy": "force_priority"}` (about 2× OpenAI's standard rate, and on every provider the gateway serves on those APIs).

## Scope by model or provider

Set either field or both on the settings page. For example, this asks for Fast only when the request names `group/coding` and magpie tries the provider with ID `team-codex`:

```json
{ "policy": "force_priority", "model": "group/coding", "provider": "team-codex" }
```

- **Requested model** matches the incoming model identifier exactly, including a group or alias if the client sent one.
- **Routed provider ID** matches the actual provider for each attempt. A fallback to a different provider is evaluated separately.
- Leaving a field blank matches any value. Existing configurations without either field keep their global scope.
- `block` can reject globally or by requested model. Leave the provider field blank: the provider is chosen after the gateway's middleware rejection point.

中文：Sub2API 的「OpenAI Fast/Flex 策略」作为 magpie 网关中间件：一个开关决定 agent 请求里的 `service_tier` 是透传、删除、拒绝还是强制改写，作用于 magpie 所路由的 OpenAI Chat/Responses 请求。可视化设置页支持按请求模型、实际供应商 ID 或两者同时精确匹配，拒绝策略仅支持全局或按请求模型，保存后下一个请求即生效，无需重启或手改 JSON。不作用于 Codex 自有 ChatGPT 登录的请求，所以 `block` 不是花费上限；`force_priority` 约为 OpenAI 标准价的 2 倍，`force_ultrafast` 约 6 倍。
