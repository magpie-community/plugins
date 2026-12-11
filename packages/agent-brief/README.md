# @magpie-community/middleware-agent-brief

A different supplementary system prompt per agent (or per model), as
[magpie](https://usemagpie.ai) gateway middleware. Agents ship very
different built-in prompts — Claude Code and Codex carry pages of work
discipline, a thin harness carries almost none — so one shared brief
either repeats what the strong agents already have or underserves the
weak ones. agent-brief holds a list of rules; each request gets the
briefs of the rules it matches, in each API's own place for one:

| API | Where the brief goes |
|---|---|
| Anthropic | `system` |
| Chat | the first `system` or `developer` message |
| Responses | `instructions` |
| Gemini | `systemInstruction` |

Install it from magpie's **Plugins › Discover**, or with
`magpie plugin add @magpie-community/middleware-agent-brief`. Set its
options under **Plugins › Installed › Options**, or with
`magpie plugin options agent-brief '<json>'`.

## Options

```json
{ "rules": [
  { "agents": ["claude", "claude-desktop", "codex"],
    "system_prompt": "Reply in the language the user writes in.",
    "override": true, "position": "append" },
  { "agents": ["dsh"],
    "system_prompt": "Reply in the language the user writes in. Report tool results and errors verbatim; never polish a failure into a success.",
    "override": true, "position": "append" } ] }
```

Each rule is a system-prompt rule of its own:

- **`system_prompt`.** The brief: work discipline, standing
  instructions. A rule needs this, a `persona`, or both.
- **`persona`.** Who the agent is and how it speaks, kept apart from
  the brief so either can change without touching the other. It rides
  after the brief under a `Persona:` heading; a rule with only a
  persona is a persona-only rule, handy for giving each agent its own
  character on top of a shared discipline rule.
- **`agents`.** When given, the rule applies only to these agents, by
  magpie's agent ids: `claude`, `claude-desktop`, `codex`, `copilot`,
  `dsh`, and so on. Left out, it applies to every agent.
- **`models`.** When given, the rule applies only to models whose name
  begins with one of these prefixes — the whole id magpie gives the
  model (`google/gemini-3.8-flash`) or the part after any provider
  segment (`gemini-3.8-flash`), case aside. A routing group's request
  is matched again on each provider try, so only tries on a named
  model get the brief.
- **`override`.** A request with no system prompt is given the brief.
  One that has its own keeps it unchanged, unless `override` is true.
  Then the brief is added as well, placed by `position`.
- **`position`.** `"append"` (the default) puts the brief after the
  agent's own prompt, which keeps the prompt cache on it. `"prepend"`
  puts it before, and makes the provider read the whole prompt again
  on every turn.

Every matching rule applies, in list order: put a common rule first
and an agent's own rule after it and they layer in that order. Layering
past the first brief needs `override: true` on the later rules, since
by then the request has a system prompt. Rules that match nothing,
name no brief or persona, or are not objects are skipped, and a request no rule
matches goes through untouched.

中文：按智能体（或模型）分别下发不同的补充系统提示词，作为 magpie
网关中间件。强智能体自带纪律提示词，只补它缺的；弱智能体给全套。
默认把简报加在智能体自己的提示词之后，这样不会破坏提示缓存。
