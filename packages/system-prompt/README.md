# @magpie-community/middleware-system-prompt

New API's **系统提示词** (a channel's `system_prompt` and its override switch) as [magpie](https://usemagpie.ai) gateway middleware. It gives the requests agents send a system prompt of yours, in each API's own place for one:

| API | Where the prompt goes |
| --- | --- |
| Anthropic | `system` |
| Chat | the first `system` or `developer` message |
| Responses | `instructions` |
| Gemini | `systemInstruction` |

Install it from magpie's **Plugins › Discover**, or with `magpie plugin add @magpie-community/middleware-system-prompt`. Set its options under **Plugins › Installed › Options**, or with `magpie plugin options system-prompt '<json>'`.

## Options

```json
{ "system_prompt": "Reply in the language the user writes in.",
  "override": true, "position": "append",
  "agents": ["claude"], "models": ["deepseek"] }
```

- **No system prompt yet.** A request without one gets yours.
- **`override`.** A request that has its own prompt keeps it unchanged, unless `override` is `true`. Then yours goes in as well, placed by `position`:
  - `"append"` (the default) puts yours after it. Agents cache their own prompt, so adding after it keeps that cache.
  - `"prepend"` puts yours before it, as New API does. This makes the provider read the whole prompt again on every turn.
- **`agents`.** When given, the prompt applies only to these agents, by magpie's agent ids: `claude`, `codex`, `opencode`, and so on.
- **`models`.** When given, the prompt applies only to models whose names begin with one of these prefixes, case aside. A prefix may begin magpie's whole model id (`google/gemini`) or the model's own name after its provider (`gemini-3.8-flash` matches `google/gemini-3.8-flash` and `openrouter/google/gemini-3.8-flash`). In a routing group the prompt goes only to the tries on a model in `models`: to give Gemini 3.8 Flash a prompt and no other model, whether it is asked directly or through a group, use (`override`, since most agents send a prompt of their own)

  ```json
  { "system_prompt": "Answer in Chinese.", "override": true, "models": ["gemini-3.8-flash"] }
  ```

## Several prompts: `rules`

Instead of one prompt, the options may hold a `rules` list. Each rule
takes the fields above, so one agent gets one text and another agent
another — a short supplement for an agent whose own prompt is already
thorough, the full text for a thin one:

```json
{ "rules": [
  { "agents": ["claude", "codex"], "override": true,
    "system_prompt": "Only what theirs lacks." },
  { "agents": ["dsh"], "override": true,
    "system_prompt": "The full brief.",
    "persona": "Speak plainly and directly." } ] }
```

Every matching rule applies, in list order, so a common rule can come
first and the agent's own after it. A rule that follows one that
already added its text needs `override` to add its own — unless the
request came with no system prompt at all, when every matching rule
applies. In a routing group the list is applied once the member model
is known, still in list order. A rule may also carry a `persona`: who
the agent is and how it speaks, appended after its prompt under a
`Persona:` heading, or standing alone as a persona-only rule. When `rules` is present it replaces the single-prompt form: a
top-level `system_prompt` beside it is not applied. Without `rules`,
the single-prompt form above keeps working as one rule.

Codex sends its own model instructions, and changing them can change how its models behave. Use `agents` to leave Codex out if you don't want that.

中文：New API 的「系统提示词」，作为 magpie 网关中间件。默认把你的提示词加在 agent 自己的提示词之后，这样不会破坏提示缓存。`models` 按模型名前缀匹配（不分大小写），可以写完整 id（如 `google/gemini`），也可以只写模型名（如 `gemini-3.8-flash`，会匹配 `google/gemini-3.8-flash`、`openrouter/google/gemini-3.8-flash`）；路由组里只有发往这些模型的请求会加上提示词。例如只给 gemini-3.8-flash 加提示词：`{"system_prompt": "用中文回答。", "override": true, "models": ["gemini-3.8-flash"]}`。也可以用 `rules` 列表给不同 agent 不同的提示词：每条规则带自己的 `system_prompt`、`agents`、`models`、`override`、`position`，按列表顺序叠加；规则还可以带 `persona`（人格），跟在提示词后以 `Persona:` 标题出现，也可以只有 persona。写了 `rules` 就以它为准，顶层的 `system_prompt` 不再生效；不写 `rules` 时原来的单条写法照常可用，等同于一条规则。
