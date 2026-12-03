# @magpie-community/middleware-session-title

Coding agents ask the model for a short session title when a conversation starts
(and Claude Desktop Code also asks for a git branch name). Each client sends a
fixed prompt with the session's opening text and parses a strict output format
back into the sidebar.

This middleware rewrites those automatic title requests to a naming rule of your
own — using built-in presets, a custom format line (`{date}`, `{verb}`,
`{topic}`), verb lists, timezone-aware dates, examples, or a full prompt
template — while keeping every client's output contract intact (`<title>` /
`<branch>` XML, JSON `{"title"}`, or plain text) and sanitizing model replies on
the way back.

It ships with a visual **Session Title** settings page (live preview, one-click
presets, target toggles, bilingual EN/ZH following Magpie's language) and leaves
every non-matching request and SSE stream completely untouched.

```sh
magpie plugin add @magpie-community/middleware-session-title
```

In the app it appears under **Plugins › Discover › Gateway middleware**; once
installed, open its **Session Title** page in the sidebar or click **Options**
in its Installed row.

## Built-in targets

| Target | Default | Client | Protocols | Output contract |
| --- | --- | --- | --- | --- |
| `claude-desktop-code` | on | Claude Desktop Code tab | `anthropic` | `<title>` + optional `<branch>` |
| `claude-code` | on | Claude Code CLI (`generate_session_title`) | `anthropic` | JSON `{"title": "..."}` |
| `codex` | on | OpenAI Codex CLI / Desktop (`thread_title`) | `responses`, `chat` | Plain single-line title (base `developer`/`instructions` untouched) |
| `dsh` | on | DeepSeek Harness (`dsh` first-prompt & all-prompts) | all 4 protocols | Plain single-line title |
| `claude-desktop-chat` | off | Claude Desktop Chat & Cowork tab | `anthropic` | `<title>` only |

Any other client on any of Magpie's four protocols (`anthropic`, `chat`,
`responses`, `gemini`) can be matched with `matchers`. Normal tool-bearing
coding turns are skipped automatically on `claude-code`, `codex`, and `dsh`.

## Built-in presets

| Preset | Format | Example |
| --- | --- | --- |
| `zh-dated` (default) | `{date} \| {verb}丨{topic}` | `12.3 \| 排查丨移动端登录按钮失效` |
| `en-dated` | `{date} \| {verb}: {topic}` | `12.3 \| Debug: Mobile login button` |
| `compact` | `[{verb}] {topic}` | `[Fix] Mobile login button` |
| `clean-zh` | `{topic}` | `移动端登录按钮失效` |
| `clean-en` | `{topic}` | `Mobile login button bug` |

Whenever you override `rule`, `verbs`, `topicLanguage`, or `branchPrefix`
without providing explicit `examples`, the middleware synthesizes matching
examples automatically so the prompt never contradicts your rule.

## Options

All options are optional; the defaults match `zh-dated` and remain backward
compatible with v0.1.0 configs.

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` turns the middleware into a pass-through. |
| `preset` | `zh-dated` | One of `zh-dated`, `en-dated`, `compact`, `clean-zh`, `clean-en`. Sets default `rule`, `verbs`, `topicMaxChars`, `topicLanguage`, `dateFormat`, and `examples`. |
| `targets` | `["claude-desktop-code", "claude-code", "codex", "dsh"]` | Built-in targets to rewrite. Set `[]` to disable built-ins and use only `matchers`. |
| `rule` | preset default | Format line. `{date}`/`{today}`, `{verb}`, and `{topic}` are filled or instructed in the prompt. |
| `verbs` | preset default | Array of allowed `{verb}` strings. |
| `topicMaxChars` | preset default | Maximum length of `{topic}` in characters (1–200). |
| `topicLanguage` | preset default | `zh`, `auto` (match description), `en`, or any language name. |
| `dateFormat` | `M.D` | Tokens: `YYYY`, `YY`, `MM`, `DD`, `M`, `D`. |
| `timezoneOffset` | local | Fixed UTC offset for `{date}`, e.g. `"+08:00"`, `"-05:00"`, `"UTC"`, or `-5`. Useful when Magpie runs in UTC on a server. |
| `today` | empty | Fixed date string instead of computing today (for tests or scripts). |
| `branch` | `true` | Ask for `<branch>` on coding targets that expect one. |
| `branchPrefix` | `claude/` | Prefix for generated git branch names. |
| `sanitizeResponse` | `true` | Clean matched replies in `onResponse`: strip stray outer quotes or markdown code fences, flatten newlines, fix full-width `｜` to `丨` when `rule` uses `丨`, cap title at 200 chars, and normalize `<branch>` slugs to lowercase ASCII kebab-case (max 60 chars). Non-matched responses are passed through untouched. |
| `examples` | preset default | `[{description, title, branch?}]`; `{date}`/`{today}` become the formatted date. `[]` omits examples. |
| `prompt` | empty | Full prompt template replacing the built-in prompt. Single-pass placeholders: `{today}`, `{date}`, `{session_description}`, `{verbs}`, `{topic_max_chars}`, `{date_format}`, `{branch_prefix}`, `{rule}`. Missing description or output contract instructions are appended automatically. |
| `agents` | `[]` (all) | Limit rewriting to specific Magpie `ctx.agent` values (case-insensitive). |
| `models` | `[]` (all) | Limit rewriting to specific model prefixes (matched at the start or after `/`). |
| `protocols` | `["anthropic"]` | Override protocols accepted by built-in targets (`anthropic`, `chat`, `responses`, `gemini`). |
| `matchers` | `[]` | Custom matchers for any client/protocol (see below). |
| `systemIncludes` | `You write short session titles` | System prompt substring for Claude Desktop targets. |
| `promptIncludes` | `git branch name for a coding session` | User prompt substring for `claude-desktop-code`. |
| `maxDescriptionChars` | `4000` | Surrogate-safe cap on extracted session descriptions (100–20000). |

CLI examples:

```sh
# Switch to English dated titles for both Claude Desktop and Claude Code
magpie plugin options session-title '{"preset":"en-dated","timezoneOffset":"+08:00"}'

# Compact tag style across Code, CLI, and Chat
magpie plugin options session-title '{"preset":"compact","targets":["claude-desktop-code","claude-code","claude-desktop-chat"]}'
```

## Custom matchers (any protocol)

Add entries to `matchers` to rewrite title requests from any OpenAI Chat,
OpenAI Responses, Anthropic Messages, or Gemini client:

```json
{
  "preset": "compact",
  "matchers": [
    {
      "protocol": "chat",
      "systemIncludes": "Generate a short conversation title",
      "promptIncludes": "Conversation:",
      "outputFormat": "plain",
      "rewriteSystem": true
    }
  ]
}
```

Each matcher supports:

- `protocol`: `"anthropic"`, `"chat"`, `"responses"`, `"gemini"`, or `"any"` (default `"any"`)
- `systemIncludes` / `promptIncludes`: at least one non-empty substring to match
- `descriptionTag`: optional XML tag name (e.g. `"description"` or `"session"`); if omitted, the entire user message is used as the description
- `outputFormat`: `"xml"`, `"json"`, or `"plain"` (default `"plain"`)
- `branch`: `true` to also request `<branch>` (only when `outputFormat` is `"xml"`)
- `rewriteSystem`: `true` to replace the matching system block so upstream rules do not conflict with your format

## Why `丨` and not `｜`

Claude Desktop syncs automatic titles through its CLI and reads the echo back.
That round trip applies Unicode NFKC, folding full-width `｜` (U+FF5C) into
ASCII `|`. U+4E28 `丨` (a CJK vertical stroke, full-width in CJK fonts) survives
NFKC and keeps the visual spacing intact. With `sanitizeResponse` on, any stray
`｜` returned by a model is also normalized to `丨` when your rule uses `丨`.

## Tests

```sh
HOME=$(mktemp -d) bun test packages/session-title
```

- `cases.json` runs through `scripts/middleware.mjs` (`check()`), covering all four protocols, targets, and `onResponse` sanitization.
- `session-title.test.mjs` covers presets, example synthesis, placeholder injection safety, timezone math, malformed input fuzzing, immutability, and icon sync.
- `page.test.mjs` audits the settings page CSP/sandbox compliance and exercises load, edit, preset, preview, reset, save, and EN/ZH localization flows.
