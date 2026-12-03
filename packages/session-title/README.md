# @magpie-community/middleware-session-title

Claude Desktop asks the model for a session title when a Code session starts
(it also asks for a git branch name). The request carries a fixed prompt and
the session's first message; the app then shows the returned title in the
sidebar.

This middleware rewrites that request to a naming rule of your own: a format
line with `{date}`, `{verb}` and `{topic}`, the list of verbs, the topic's
length, examples, or a whole prompt. The `<title>` / `<branch>` contract the
app parses is kept, so a title still lands in the sidebar (and a branch name is
still offered when one is made).

It matches only the coding title request: the system prompt asks for
`You write short session titles` and the user message is the
`git branch name for a coding session` template. Chat/cowork title prompts
(`agent chat session`) and every other request pass through unchanged.

```sh
magpie plugin add @magpie-community/middleware-session-title
```

In the app it's under **Plugins › Discover › Gateway middleware**; its
**Options** button edits the rule in its row.

## Options

All of them are optional; the defaults are the rule below.

| Option | Default | |
| --- | --- | --- |
| `rule` | `{date} \| {verb}丨{topic}` | The title format line. `{date}`, `{verb}` and `{topic}` are replaced as described to the model. |
| `verbs` | 30 two-character Chinese verbs | The verbs `{verb}` may be; the prompt lists them. |
| `topicMaxChars` | `12` | The longest `{topic}`, in characters. |
| `topicLanguage` | `zh` | `zh`, `auto` (the description's language), or any language name. |
| `dateFormat` | `M.D` | `YYYY`, `MM`, `DD`, `M` and `D` tokens. |
| `branch` | `true` | Ask for a `<branch>` too. `false` leaves the app's own fallback. |
| `branchPrefix` | `claude/` | The branch name's prefix. |
| `examples` | two Chinese examples | `[{description, title, branch?}]`; `{date}`/`{today}` in a title become the date. `[]` removes them. |
| `prompt` | empty | A full prompt template. When set it replaces the built-in prompt. Placeholders: `{today}`, `{session_description}`, `{verbs}`, `{topic_max_chars}`, `{date_format}`, `{branch_prefix}`, `{rule}`. A template without the description gets it appended; one without `<title>`/`<branch>` gets those instructions appended. |
| `systemIncludes` | `You write short session titles` | The text the request's system prompt must contain. |
| `promptIncludes` | `git branch name for a coding session` | The text the user message must contain. |
| `today` | empty | A fixed date for the rule instead of the machine's today (tests, or a script that knows the session's day). |
| `enabled` | `true` | Off turns the middleware into a pass-through. |

Options are set in the app, or:

```sh
magpie plugin options session-title '{"rule":"[{date}] {verb}: {topic}","verbs":["Research","Build","Fix"],"topicMaxChars":20,"topicLanguage":"auto","examples":[],"branch":false}'
```

## The default rule

```
12.3 | 调研丨网上开源agent项目
```

`{date}` is the machine's day as `month.day`; `{verb}` is one of the listed
two-character verbs; `{topic}` is a short noun phrase without punctuation.

### Why `丨` and not `｜`

Claude Desktop syncs an automatic title to its CLI and reads the CLI's echo
back. That round trip applies NFKC, which folds the full-width bar `｜`
(U+FF5C) into ASCII `|` — a thinner glyph with tighter spacing. U+4E28 `丨`
(a CJK vertical stroke, full-width in CJK fonts) survives NFKC and keeps the
look. Put `丨` in your rule if the sidebar matters; a full-width `｜` still
works, it just comes back half-width after the app's normalization.

The same title request also names Code tab chapters, so chapter names follow
the rule too. A full `prompt` can't tell the two apart, and neither can the
gateway.

## A full prompt

```json
{
  "prompt": "Name this coding session.\nToday is {today}.\nFirst message:\n<description>{session_description}</description>\nAnswer with <title>a short title</title> and <branch>claude/a-branch</branch>."
}
```

Anything a template leaves out (the description, the title tags, the branch
contract) is appended, so the app's parser keeps working.

## Tests

`cases.json` runs with `scripts/middleware.mjs` (`check()`), the same way
magpie's gateway calls the hook; `session-title.test.mjs` adds the built
prompt, option validation and the branch/title contracts.

```sh
bun test packages/session-title
```
