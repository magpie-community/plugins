# Ant Digital MaaS for OpenCode and magpie

Ant Digital MaaS (蚂蚁数字科技, maas.antdigital.com) with your own API key, in
[OpenCode](https://opencode.ai) and [magpie](https://usemagpie.ai). The plugin
declares the service's OpenAI-compatible Chat Completions endpoint, so agents
can use its models like any other provider.

**Provider id:** `antdigital`

## Sign-in

Create an API key on the
[API Keys](https://maas.antdigital.com/console/apiKey) page of the Ant Digital
MaaS console. The key is stored as `{ "type": "api", "key": "…" }` in OpenCode's
`auth.json` and magpie's `plugin-auth.json` (permissions `600`). A key the
service refuses is marked for sign-in again.

## Connection

The plugin fills in the official OpenAI-compatible endpoint by default:

```text
https://maas-api.antdigital.com/v1
```

The provider's `api` or `options.baseURL`, when edited by the user, is kept and
used for both Chat Completions requests and model discovery.

## Models

The models an account's key can use are read from `GET /v1/models`. Every
request asks for `limit=100`, the service's maximum, and later pages carry the
previous reply's `last_id` as `after_id` until `has_more` is false. The plugin
reads the whole catalog and refuses a reply that cannot be paged safely.

Each row is exposed as an OpenAI-compatible chat model. The display name comes
from `display_name`, the context and reply limits from `max_input_tokens` and
`max_tokens`, and the release date from `created_at`. A row whose `created_at`
is the service's `1970-01-01` stands for "no release date", so it is left out
instead of being shown as 1970.

Image input is declared only when the reply says it: a capability code such as
`VISUAL_UNDERSTANDING` in `capabilities`, or `image` in an input-modality list.
A model that names no modality stays text-only rather than being guessed at.

## Install

```sh
magpie plugin add @arno-code/opencode-antdigital-auth
magpie plugin login antdigital
magpie provider test antdigital
```

Published from this repository, so magpie installs it from npm when it is
published there and from the repository otherwise. This repository is tagged
`magpie-plugin`, which lists it under Plugins → Discover → Unofficial, on
GitHub.

In OpenCode, add the same package under `plugin` and sign in with
`opencode auth login`.

To install from this checkout instead:

```sh
magpie plugin add C:\Users\Leoz\workspace\projects\opencode-antdigital-auth
```

## Development

```sh
bun test
```

`opencode2.mjs` must stay byte-identical to
[`scripts/opencode2.mjs`](https://github.com/magpie-community/plugins/blob/main/scripts/opencode2.mjs);
after updating it from there, run `bun test` again.

MIT. Not affiliated with Ant Digital Technologies.
