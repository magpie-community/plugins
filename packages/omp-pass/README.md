# @magpie-community/opencode-omp-pass-auth

Signs in to [OMP Pass](https://pass.omp.sh), the subscription of
[oh-my-pi](https://github.com/can1357/oh-my-pi) (omp), served by Stencil
Cloud, and sends its models' requests in [magpie](https://usemagpie.ai)
and [OpenCode](https://opencode.ai). Provider id: `omp-pass`.

Everything follows omp's own client (oh-my-pi 19.8.2): its stencil.so
sign-in, Stencil Cloud's routes and models, the protocol each model is
served on, and its usage gauges. omp doesn't need to be installed.

## Signing in

```sh
magpie plugin add @magpie-community/opencode-omp-pass-auth
magpie plugin login omp-pass
```

Two ways:

- **Stencil account (browser).** omp's OAuth sign-in at `auth.stencil.so`
  (client `omp`, PKCE S256, scopes `openid profile email offline_access`).
  The browser comes back to `http://127.0.0.1:54547/callback`, or another
  free port when that one is taken. When magpie runs on another machine (a
  server, Docker), the page the browser ends on won't load: paste its
  address into magpie, which opens it where the plugin listens. Only this
  sign-in's address is taken, once; any other is turned away and ends
  nothing.
- **API key.** An `sk-omp-…` key (omp's `STENCIL_API_KEY`), verified
  against `GET /v1/models` before it is saved. Stencil may serve a key
  fewer models than a browser sign-in (see below).

In OpenCode, add `"@magpie-community/opencode-omp-pass-auth"` to the
`plugin` array in `opencode.json`, then run `opencode auth login`.

## Renewal

A browser sign-in is renewed five minutes before its access token ends,
with omp's refresh grant. A rotated refresh token is kept at once; when
none comes back the old one is kept. magpie renews through `auth.refresh`
under its per-account lock; OpenCode, which doesn't call that hook, is
renewed before each request and saved through `client.auth.set`. Callers
at once share one renewal. Only `invalid_grant` or `invalid_token` (and
`invalid_client`, `unauthorized_client`) marks the sign-in expired; a
5xx, a 429 or a proxy's page keeps it for a later try.

## Requests

Every model is at `https://cloud.stencil.so/v1`, on the protocol omp
routes its family to:

| Models | Protocol |
| --- | --- |
| `openai/…` | OpenAI Responses (`@ai-sdk/openai`) |
| `anthropic/…` | Anthropic Messages (`@ai-sdk/anthropic`) |
| every other (`google/…`, `deepseek/…`) | Chat Completions (`@ai-sdk/openai-compatible`) |

Each model also declares the other two protocols in `also`, so magpie
relays a client's request on any of the three as it was sent, while the
model's own protocol stays the one in the table.

Each request carries the Bearer token, omp's `X-Stencil-Client:
omp/19.8.2 (<os>-<arch>)`, and the agent's session as `X-Session-ID`
(on Messages also as `X-Claude-Code-Session-Id`), as omp sends them. The
caller's own credentials and magpie's internal headers are removed. The
token goes only to Cloud's inference and model-list routes, and HTTP
redirects are refused. A 401 renews once and sends again. Inference
responses that carry `Stencil-Limit-5h-*` or `Stencil-Limit-7d-*`
headers refresh the cached card's window gauges in place between usage
polls.

Models come from `GET /v1/models`: those Cloud streams and says are
available, with Cloud's context window and list price. Before a sign-in,
omp's own list is shown.

### A model refused to this sign-in

Stencil answers `403 grant_client_restricted` for a model it serves to
another client or sign-in only, as an `sk-omp-` key under the launch
allowance reaching past its included models. That answer is rewritten
as a model refusal ("This model is not available for this sign-in"), so
magpie tries another model or account instead of resting the account.
Any other 403 goes through as Stencil sent it.

## Usage

`GET /v1/usage` (with `If-None-Match`, as omp asks) gives the card: the
plan, the **5 Hour** and **Weekly** windows with when each resets, and
the banked resets with their expiry, and the launch allowance while it
is active. Where magpie supports card actions (`magpie.cardActions`), a
**Use a banked reset** button spends one credit via `POST
/v1/usage/resets/consume` with an idempotency key (`redeemRequestId`),
clearing the 5-hour and weekly windows. When Stencil's answer is lost, the
next press sends the same key, so a second credit isn't spent. An API key
can't spend a reset, so its card has no button. A plan that isn't metered says
so; no plan shows "No plan". Under the launch allowance an `sk-omp-` key
is listed only the models of the included pool.

## Credits

The provider id, the launch allowance and the `grant_client_restricted`
answer come from [CNife/magpie-omp-pass](https://github.com/CNife/magpie-omp-pass).

Requested in [#2736](https://github.com/magpie-community/plugins/issues/2736).
