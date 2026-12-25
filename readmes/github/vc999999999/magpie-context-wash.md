# magpie-context-wash

[中文文档](README.zh-CN.md)

A zero-dependency Magpie gateway middleware that deterministically strips refusal-contaminated turns from conversation history before routing, preventing refusal inertia across manual retries and model switches.

## What it does

- **Zero-touch passthrough**: Returns `undefined` when no refusal turns exist in history.
- **Refusal cleanup**: Strips short Chinese/English refusal replies as well as explicit OpenAI `refusal` fields and `{ type: "refusal" }` content blocks. Replies containing fenced code blocks, missing-info / local-access explanations, multi-paragraph answers, or long replies (CJK-aware threshold: > 300 chars when CJK-heavy, otherwise > 500 chars) are left untouched to avoid false positives.
- **Gemini thought filtering**: Ignores `thought: true` parts when checking whether a model turn is a refusal.
- **OpenAI Responses / Codex safety**: Drops contiguous `{ type: "reasoning" }` items immediately preceding a dropped assistant refusal so no dangling encrypted reasoning items remain across provider switches.
- **Level 2 (default) meta-talk & trailing retry collapse**: Strips short retry meta-discussion turns (e.g. "why did you refuse", "switch to another model") **only when adjacent to a dropped refusal** (never creating consecutive assistant/model turns), and collapses a trailing bare retry (`continue`, `retry`, `try again`, `继续`) when a real non-wrapper user turn already precedes it after decontamination.
- **Gap-only consecutive `user` folding**: Merges adjacent `user` turns **only across gaps where contaminated turns were dropped** (including Anthropic `tool_result` + follow-up text), leaving originally adjacent prefix messages (e.g. Codex environment context) untouched for prompt cache stability.
- **Tool, multimodal & final-turn protection**: Never drops assistant/model turns containing tool calls (`tool_calls`, `tool_use`, `*_tool_use`, `functionCall`, `*_call`) or multimodal outputs (`image`, `audio`, `inlineData`, `fileData`), and never emits an empty conversation array.
- **Opt-in single-turn `retryModel`**: When set to a fallback `provider/model` or `group/<id>`, reroutes `body.model` **only** when the immediately preceding assistant/model turn was a refusal. Once a normal reply occurs, subsequent turns automatically revert to the client's chosen model.
- **Local & privacy-safe**: Single ES module compatible with Magpie's embedded `moejs` engine — no imports, no `fetch`, no prompt rewriting, and logs only the removed count (plus `retryModel` id when triggered).

## Install

```sh
magpie plugin add ./magpie-context-wash
# Or from GitHub:
magpie plugin add github:vc999999999/magpie-context-wash
```

One-click Magpie share link: https://usemagpie.ai/p/github/vc999999999/magpie-context-wash

Add the `magpie-plugin` topic to your GitHub repository so Magpie lists it under **Discover → Unofficial, on GitHub**.

## Options

Configure via **Plugins → Installed → Options** or CLI:

```sh
magpie plugin options magpie-context-wash '{"level": 2, "foldConsecutiveUser": true, "retryModel": ""}'
```

| Option | Default | Description |
| --- | --- | --- |
| `level` | `2` | `1` removes refusal turns only; `2` also removes retry meta-talk and collapses trailing bare retry turns. |
| `foldConsecutiveUser` | `true` | Merges consecutive `user` turns only across gaps created by removed turns. |
| `retryModel` | `""` | Disabled when empty. When set (`provider/model` or `group/<id>`), overrides `body.model` for a single turn only when the immediately preceding assistant/model turn refused. |

> To disable the middleware with zero overhead, use Magpie's built-in plugin toggle. `"enabled": false` is also honored for backward compatibility.

## Boundaries

- Built for coding over-refusals (false positives) and authorized security evaluations, restoring context equivalent to a clean retry.
- Does not buffer streaming responses to auto-retry (avoids harming TTFT and hidden double billing).
- Does not rewrite user prompt wording, inject adversarial prompts, or bypass policies shared across providers.

## Test

```sh
bun test        # Runs cases.json via scripts/middleware.mjs + unit tests
node test.mjs   # Runs the same cases.json suite under Node.js
```
