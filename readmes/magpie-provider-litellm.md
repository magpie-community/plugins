# magpie-provider-litellm

English | [繁體中文](docs/README.zh-TW.md) | [简体中文](docs/README.zh-CN.md)

A native [LiteLLM](https://docs.litellm.ai/) proxy provider plugin for [Magpie](https://usemagpie.ai/).

Connect coding agents (Claude Code, Codex, OpenCode) to a self-hosted or managed LiteLLM proxy without hand-maintaining model lists, protocol overrides, or auth headers. The plugin discovers models from your proxy, routes each family to its native wire protocol, reports multi-layer budgets in Magpie Quota, and prevents healthy accounts from being signed out on model-level 401 errors.

## Quick start (30 seconds)

```bash
# 1. Install from npm
magpie plugin add magpie-provider-litellm

# 2. Save the proxy URL (default http://127.0.0.1:4000, with or without /v1) and a key
magpie plugin login litellm

# 3. Discover models and test one
magpie models && magpie provider test litellm <model_name>
```

A wrong key is refused at sign-in. A fresh account starts with no models until discovery succeeds.

## What is supported

| Area | Behavior | Reference |
| --- | --- | --- |
| Native protocol routing | Claude to `/v1/messages`, OpenAI Responses models to `/v1/responses`, other chat models to `/v1/chat/completions` | [Models](docs/en/models.md) |
| Dynamic discovery | `/model/info` first, `/v1/models` as fallback; non-chat models dropped, load-balanced deployments merged, missing limits from `models.dev` | [Models](docs/en/models.md) |
| Decision models | LiteLLM decision/evaluation models offered to Magpie routing classifiers through `/v1/systemone` | [Models](docs/en/models.md) |
| Multi-layer quota | Key, user, team and team-member budgets, per-model caps and TPM on the usage card | [Quota](docs/en/quota.md) |
| 401 and 429 | `X-Magpie-Sign-In: expired` only on a proven dead key; 429 messages gain the limiter and the server's wait, with no auto-retry | [Errors](docs/en/errors.md) |
| Interface language | Quota text follows the user's language: English, Traditional Chinese, Simplified Chinese | [Quota](docs/en/quota.md) |

## Limitations

- **Bun only.** `src/limits.ts` uses `Bun.file` and `Bun.write`; Magpie supplies Bun itself.
- **OpenAI Responses is not selectable from the Magpie CLI.** The loader serves `/v1/responses`, but `magpie model api … responses` cannot pick it; set it up under More endpoints in the editor.
- **OpenCode and Codex are not tested end to end.** Magpie CLI and the Claude Code route were.
- **Decision models need `/v1/systemone`** on the proxy, with a LiteLLM version that serves it.

## Documentation

Full rules and edge cases live in [`docs/`](docs/en/INDEX.md):

- [Configuration](docs/en/configuration.md) — install sources, Base URL order, compound key, request headers, agents
- [Models and routing](docs/en/models.md) — discovery order, protocol rules, limits and the `models.dev` cache, decision models
- [Quota and budgets](docs/en/quota.md) — the four budget layers, `aside` and `span`, balance, interface language
- [Errors and headers](docs/en/errors.md) — the 401 order, 429 hints, bounded body reads, session header
- [Releasing](docs/en/releasing.md) — CI, the tag release, OIDC trusted publishing, verifying signatures
- [Verification](docs/en/verification.md) — what was tested, what was not, Bun differences

## Local development

```bash
bun install --frozen-lockfile
bun check && bun run lint && bun fmt --check src tests && bun test
```
