# @magpie-community/middleware-session-title

Coding agents ask the model for a short session title when a conversation starts
(and Claude Desktop Code also asks for a git branch name). Each client sends a
fixed prompt with the session's opening text and parses a strict output format
back into the sidebar.

This middleware rewrites those automatic title requests to a naming rule of your
own — using built-in presets, a custom format line (`{date}`, `{verb}`,
`{topic}`), verb lists, timezone-aware dates, examples, or a full prompt
template — while keeping every client's output contract intact (`<title>` /
`<branch>` XML, JSON `{"title"}`, or plain text).

By default, only **Claude Desktop · Code** title requests are rewritten (same
default as `0.1.0`). Additional targets (`claude-code`, `codex`, `dsh`,
`claude-desktop-chat`) and non-streamed reply sanitization (`sanitizeResponse`)
are opt-in.

It ships with a visual **Session Title** settings page (live preview, one-click
presets, target toggles, bilingual EN/ZH following Magpie's language) and leaves
every non-matching request and SSE stream untouched.

```sh
magpie plugin add @magpie-community/middleware-session-title
```

In the app it appears under **Plugins › Discover › Gateway middleware**; once
installed, open its **Session Title** page in the sidebar or click **Options**
in its Installed row.

## Built-in targets

| Target | Default | Client | Protocols | Output contract |
| --- | --- | --- | --- | --- |
| `claude-desktop-code` | **on** | Claude Desktop Code tab | `anthropic` | `<title>` + optional `<branch>` |
| `claude-code` | off (opt-in) | Claude Code CLI (`generate_session_title`) | `anthropic` | JSON `{"title": "..."}` (replaces only the title system block; billing & identity blocks stay byte-identical) |
| `codex` | off (opt-in) | OpenAI Codex CLI / Desktop (`thread_title`) | `responses`, `chat` | JSON `{"title": "..."}` (leaves `instructions` and `text.format` schema untouched) |
| `dsh` | off (opt-in) | DeepSeek Harness (`dsh` first-prompt & all-prompts) | `anthropic`, `chat` | Plain single-line title |
| `claude-desktop-chat` | off (opt-in) | Claude Desktop Chat & Cowork tab | `anthropic` | `<title>` only |

Any other client on any of Magpie's four protocols (`anthropic`, `chat`,
`responses`, `gemini`) can be matched with `matchers`. Normal tool-bearing
coding turns are skipped automatically on `claude-code`, `codex`, and `dsh`.
The Responses `instructions` field is never rewritten (including by custom
matchers).

> Note on `claude-code`: enabling `claude-code` rewrites its title-generation
> system block (preserving the billing header and Claude Code identity blocks).
> Newer Claude Desktop builds (`18.35363+`) also route Code tab auto-titling
> through this CLI request whenever routed via a custom gateway or when
> `UserPromptSubmit` hooks are configured. Because altering Claude Code requests
> is a user choice, `claude-code` is off by default.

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

All options are optional; defaults match `0.1.0`.

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | `false` turns the middleware into a pass-through. |
| `preset` | `zh-dated` | One of `zh-dated`, `en-dated`, `compact`, `clean-zh`, `clean-en`. Sets default `rule`, `verbs`, `topicMaxChars`, `topicLanguage`, `dateFormat`, and `examples`. |
| `targets` | `["claude-desktop-code"]` | Built-in targets to rewrite (`claude-desktop-code`, `claude-code`, `codex`, `dsh`, `claude-desktop-chat`). Set `[]` to disable built-ins and use only `matchers`. |
| `rule` | preset default | Format line. `{date}`/`{today}`, `{verb}`, and `{topic}` are filled or instructed in the prompt. |
| `verbs` | preset default | Array of allowed `{verb}` strings. |
| `topicMaxChars` | preset default | Maximum length of `{topic}` in characters (1–200). |
| `topicLanguage` | preset default | `zh`, `auto` (match description), `en`, or any language name. |
| `dateFormat` | `M.D` | Tokens: `YYYY`, `YY`, `MM`, `DD`, `M`, `D`. |
| `timezoneOffset` | local | Fixed UTC offset for `{date}`, e.g. `"+08:00"`, `"-05:00"`, `"UTC"`, or `-5`. Useful when Magpie runs in UTC on a server. |
| `today` | empty | Fixed date string instead of computing today (for tests or scripts). |
| `branch` | `true` | Ask for `<branch>` on coding targets that expect one. |
| `branchPrefix` | `claude/` | Prefix for generated git branch names. |
| `sanitizeResponse` | `false` (opt-in) | Clean matched **non-streamed (buffered JSON)** replies in `onResponse`: strip stray outer quotes or markdown code fences, flatten newlines, fix full-width `｜` to `丨` when `rule` uses `丨`, cap title at 200 chars, and normalize `<branch>` slugs to lowercase ASCII kebab-case (max 60 chars). **Streamed SSE replies (such as Codex and `dsh` with `stream: true`) are not cleaned**, because Magpie only invokes `onResponse` for non-streamed responses. |
| `shortPromptFallback` | `false` (opt-in) | Claude Code CLI skips automatic title generation when the opening message is shorter than 10 characters (e.g. `"hi"` / `"你好"`), so no title request reaches Magpie. When enabled, if an Anthropic conversation's opening user message has trimmed human text shorter than `shortPromptThreshold` and `shortPromptTool` is available (directly in `tools` or listed as a deferred tool via `ToolSearch`), appends a `<system-reminder>` to `messages[0]` instructing the model to call `shortPromptTool` once using your naming rule. Keyed strictly on the opening message (and frozen session date when present in context, never wall-clock time) so `messages[0]`, `system`, and `tools` stay byte-identical across every turn without invalidating the prompt cache. |
| `shortPromptThreshold` | `10` | Minimum opening message length (1–200 chars); prompts strictly shorter than this trigger `shortPromptFallback`. Matches Claude Code CLI's 10-character minimum. |
| `shortPromptTool` | `mcp__ccd_session_mgmt__set_session_title` | Tool name checked and referenced by `shortPromptFallback`. |
| `examples` | preset default | `[{description, title, branch?}]`; `{date}`/`{today}` become the formatted date. `[]` omits examples. |
| `prompt` | empty | Full prompt template replacing the built-in prompt. Single-pass placeholders: `{today}`, `{date}`, `{session_description}`, `{verbs}`, `{topic_max_chars}`, `{date_format}`, `{branch_prefix}`, `{rule}`. Missing description or output contract instructions are appended automatically. |
| `agents` | `[]` (all) | Limit rewriting to specific Magpie `ctx.agent` values (case-insensitive). |
| `models` | `[]` (all) | Limit rewriting to specific model prefixes (matched at the start or after `/`). |
| `protocols` | target default | Override protocols accepted by built-in targets (`anthropic`, `chat`, `responses`, `gemini`). |
| `matchers` | `[]` | Custom matchers for any client/protocol (see below). |
| `systemIncludes` | `You write short session titles` | System prompt substring for Claude Desktop targets. |
| `promptIncludes` | `git branch name for a coding session` | User prompt substring for `claude-desktop-code`. |
| `maxDescriptionChars` | `0` (unlimited) | Optional surrogate-safe cap on extracted session descriptions (`0` = no cap; positive integer `100`–`20000` truncates safely). |

CLI examples:

```sh
# Opt in to Claude Code, Codex, and dsh with English dated titles
magpie plugin options session-title '{"preset":"en-dated","targets":["claude-desktop-code","claude-code","codex","dsh"],"timezoneOffset":"+08:00"}'

# Enable non-streamed reply sanitization for Claude Desktop
magpie plugin options session-title '{"sanitizeResponse":true}'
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
- `rewriteSystem`: `true` to replace the system block matching `systemIncludes` (requires a non-empty `systemIncludes`; ignored when `systemIncludes` is empty. On Responses, only matching `system`/`developer` items in `input` are rewritten; `instructions` is never modified)

## Changes from 0.1.0

For a `0.1.0` user who keeps the default options, behavior on Claude Desktop
Code requests is unchanged (same default target, same prompt wording, no reply
rewriting, and no description cap). If you already customized `verbs`, `rule`,
`topicLanguage`, or `branchPrefix` without passing explicit `examples`:

- Built-in examples are now synthesized to match your custom `rule`/`verbs`/
  `topicLanguage`/`branchPrefix` instead of repeating the default Chinese
  examples. Pass `examples` explicitly (or `[]`) to pin them.
- When `verbs` contains entries whose length is not 2 characters (for example
  English verbs), the prompt now says `these verbs:` instead of
  `these two-character verbs:`.

## Why `丨` and not `｜`

Claude Desktop syncs automatic titles through its CLI and reads the echo back.
That round trip applies Unicode NFKC, folding full-width `｜` (U+FF5C) into
ASCII `|`. U+4E28 `丨` (a CJK vertical stroke, full-width in CJK fonts) survives
NFKC and keeps the visual spacing intact. With `sanitizeResponse: true`, any
stray `｜` in a non-streamed reply is also normalized to `丨` when your rule
uses `丨`.

## Tests

```sh
HOME=$(mktemp -d) bun test packages/session-title
```

- `cases.json` runs through `scripts/middleware.mjs` (`check()`), covering real client request shapes across all four protocols, targets, and opt-in `onResponse` sanitization.
- `session-title.test.mjs` covers 0.1.0 default preservation, opt-in target defaults, presets, example synthesis, placeholder injection safety, timezone math, malformed input fuzzing, immutability, and icon sync.
- `page.test.mjs` audits the settings page CSP/sandbox compliance and exercises load, edit, preset, preview, reset, save, and EN/ZH localization flows.
