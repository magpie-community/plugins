# @magpie-community/gateway-notify

A push to your phone or team chat when an agent's turn is done — Claude Code, Codex, Gemini CLI or any agent behind [magpie](https://usemagpie.ai) — so a long task can run while you're away from the screen.

```sh
magpie plugin add @magpie-community/gateway-notify
TOPIC="magpie-$(openssl rand -hex 12)"; echo "$TOPIC"
magpie plugin options notify "{\"channels\":[{\"type\":\"ntfy\",\"topic\":\"$TOPIC\"}]}"
```

The topic is the only thing keeping your pushes private on ntfy.sh — anyone who knows it can read them — so use a random one like this, never a word or a name. The options the plugin ships with leave the topic empty, and nothing is sent until you fill it in.

Then subscribe to the same topic in the ntfy app (iOS, Android, or the web), and you'll hear about every turn that ran 3 minutes or more:

```
✅ Claude Code done · my-project
took 12 min
Model: anthropic/claude-opus-4-7
```

## When it sends

A *turn* starts when your own words reach the model, and ends when the model answers without asking for another tool. magpie sees both, whatever the agent: the hook marks the start in `onRequest` and reads the finished reply in `onResponse`.

- It sends when a turn ends and ran at least `minMinutes`.
- A request that fails (`errors`, on by default) ends the turn too, with ❌ instead of ✅.
- Requests that offer the model no tools — the titles, summaries and probes agents make on the side — are left out: they neither start nor end a turn.
- A new message from you while a turn runs starts it over.
- Subagents are left out. Subagents share their parent's session, so a conversation is the session plus its first user message (for Codex, its thread id, or else its first user message that isn't one of Codex's own `<environment_context>`-style blocks). Codex marks the subagents it starts (`client_metadata`: `x-openai-subagent`, `parent_thread_id`), so those are always nested, except `/review`, which you start and wait for. For Claude Code, a conversation that first shows up while another conversation in the same session is mid-request or running a tool is a subagent, and its end sends nothing and doesn't touch the main turn. A conversation unseen for 15 minutes no longer counts, and agents magpie gives no session id are never treated as nested.
- Compaction doesn't end a turn. Claude Code's summary request (its instructions follow a "CRITICAL: Respond with TEXT ONLY" preamble, often in the same message as the last tool result) and Codex's compaction neither open nor close one. The conversation that goes on from the summary is matched to the conversation that asked for it, and keeps its turn and start time; a subagent that compacts stays a subagent. Codex's local compaction offers no tools, so it's otherwise left out like any side call; the summary it then sends as a user message, and its `<subagent_notification>`, aren't your words and don't start a turn.
- A subagent's progress label doesn't end anything. Claude Code 2.1.318 and newer asks the model about every 30 seconds for a 3-5 word label of what each running subagent is doing: the subagent's own conversation, tools and all, with "Describe your most recent action in 3-5 words…" as the newest user text, answered with plain text. That request is left out like a side call, so it neither ends the subagent's turn nor makes the subagent's next request look like a conversation of its own once the parent has been quiet a while (which pushed "done" from the middle of a long agent's work). From 2.1.330, when the small fast model may write the label (a first-party API key) or on Bedrock, Vertex, Foundry or a gateway, Claude Code sends short notes about the subagent instead: one user message, its own system prompt, no tools. A request with no tools never opens or ends a turn, so that one needs nothing more. `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES=1` turns the requests off in Claude Code itself.
- Claude Code's background agents belong to the turn that launched them. When the Agent tool answers "Async agent launched successfully", the main conversation may stop and say it's waiting: that sends nothing. When the agent finishes, Claude Code resumes the main conversation with a notification (`[SYSTEM NOTIFICATION - NOT USER INPUT]`); that isn't your words (even with other `<system-reminder>` blocks beside it), so it doesn't start a new turn, and the push comes when the main conversation ends with no agent still out, timed from your message. Agents are tracked by their tool-use id and agent id, so a retried request or an agent that notifies twice is counted once. A notification that names a tool-use id ends that call only; one that names only the agent ends every call it is out under. A notification whose `<note>` says the agent will notify again — it stopped with background work of its own still running ("the result below may be interim"), or messages sent to it came too late and it is being resumed with them — doesn't count as its end: the turn waits for the next one, which may carry only the agent's id. Only the `<note>` is read for this, never the agent's own `<result>`, which may quote the same words. `SendMessage` to an agent that has finished resumes it in the background (its result has `resumedAgentId`), and holds the turn the same way until the agent notifies again, under the `SendMessage` call's id: the agent's earlier calls are done, so a late notification of an earlier run doesn't end the resumed one; a message queued for an agent still at work launches nothing new. An agent that keeps background work of its own running for good (a dev server) holds the turn that launched it until it stops, or until your next message: you've seen its interim report, so once you write again it holds nothing and later turns push as usual (its final notification, if it ever comes, is then harmless). Requests from an agent that starts after its parent stopped are still a subagent's (for up to 2 hours). The same holds for a notification that arrives with a tool result while the main conversation is still working, and for the Workflow tool, which always runs in the background. Background Bash commands (`run_in_background`) notify the same way but don't hold the turn, since a dev server never stops: a main conversation that stops while one runs ends its turn.
- A failure push waits `failureHoldSeconds` (60 by default) and is dropped if the conversation goes on, since agents retry 429s and 5xx on their own and Esc reaches magpie as a failure too.
- One push per conversation per `cooldownSeconds`.
- Only requests magpie marks as `local` by default: an agent on this computer that uses no gateway key. Requests with a named gateway key (`gateway-key`, which may be a friend's, and includes magpie's sharing key) and requests from another device (`remote`) are left out unless `allOrigins` is on.

## Accounts to sign in again

When a subscription account in use stops working until you sign in again — a Codex sign-in revoked or refused on refresh, a Claude or Copilot sign-in lapsed, a plugin account whose sign-in expired — magpie tells its hooks once (`onSignIn`, Magpie 0.1.3443 or newer), and this plugin pushes:

```
⚠️ Codex account me@example.com signed out
Sign in again in magpie.
```

A Claude sign-in that ends within days is pushed the same way ("sign-in ends in 3 days"). It's on by default (`accounts`), to the same channels, in `lang`; the same account and state is pushed at most once per `accountCooldownMinutes`. The push carries the provider and the account's name as magpie shows it, nothing else: no token, no reason text from the vendor.

The hook changes nothing in a request, and sending never holds one up: it returns at once and posts in the background, with a 10-second limit per channel.

## The page

The plugin has a page in magpie's sidebar (Plugins group): add, edit and pause channels, set when it sends, and turn every push on or off, without editing a file. The switch at the top is the `enabled` option; the rest of the page edits the options below and saves them whole, so a field it has no box for (a webhook's `headers`, a Gotify channel's `extras`) is kept. Pushes are never sent from the page itself.

## Options

```jsonc
{
  "enabled": true,                 // false: nothing is sent, channels stay
  "channels": [                    // one or more; each sends the same push
    { "type": "ntfy", "topic": "…", "server": "https://ntfy.sh", "token": "…", "priority": 3 },
    { "type": "bark", "key": "…", "server": "https://api.day.app", "group": "magpie", "sound": "…" },
    { "type": "gotify", "server": "https://push.example.com", "token": "…", "extras": { "client::display": { "contentType": "text/markdown" } } },
    { "type": "serverchan", "key": "SCT… or sctp…" },
    { "type": "feishu", "webhook": "https://open.feishu.cn/open-apis/bot/v2/hook/…", "secret": "…" },
    { "type": "dingtalk", "webhook": "https://oapi.dingtalk.com/robot/send?access_token=…", "secret": "SEC…" },
    { "type": "wecom", "webhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
    { "type": "telegram", "token": "123:abc", "chatId": 42 },
    { "type": "webhook", "url": "https://…", "headers": { "authorization": "…" } },
    { "type": "pushplus", "token": "…", "topic": "…" },
    { "type": "slack", "url": "https://hooks.slack.com/services/…" },
    { "type": "discord", "url": "https://discord.com/api/webhooks/…" },
    { "type": "wxpusher", "appToken": "AT_…", "uid": "UID_…", "topicIds": "12,34" },
    { "type": "pushdeer", "pushKey": "…", "server": "https://api2.pushdeer.com" },
    { "type": "qmsg", "key": "…", "qq": "…" },
    { "type": "meow", "nickname": "…", "server": "https://api.chuckfang.com" },
    { "type": "kook", "token": "…", "targetId": "…" },
    { "type": "onebot", "server": "http://127.0.0.1:5700", "target": "12345", "messageType": "private" },
    { "type": "matrix", "server": "https://matrix.example.com", "roomId": "!abc:example.com", "token": "…" },
    { "type": "pushover", "token": "…", "user": "…" },
    { "type": "smtp", "host": "smtp.example.com", "port": 465, "secure": "ssl", "from": "bot@example.com", "to": "me@example.com, other@example.com", "user": "…", "pass": "…" }
  ],
  "minMinutes": 3,                 // shorter turns send nothing; 0 sends every one
  "cooldownSeconds": 30,
  "errors": true,                  // push a turn that ends in a failed request
  "failureHoldSeconds": 60,        // wait this long before a failure push; a retry cancels it
  "agents": [],                    // empty: every agent; else only these ids ("claude", "codex", …)
  "allOrigins": false,             // also gateway-key and remote requests
  "includeText": false,            // add the start of the model's last answer
  "maxTextLength": 200,
  "accounts": true,                // push an account that needs signing in again
  "accountCooldownMinutes": 60,
  "lang": "en"                     // "en" or "zh"
}
```

Optional fields are shown with their defaults where they have one. A channel missing what it needs (a topic, a key, a webhook) is skipped; `"off": true` turns one off without deleting it. Feishu's and DingTalk's `secret` is the robot's signing secret (签名校验 / 加签), used when the robot asks for it. Gotify's `priority` falls back to the application's default when omitted; its `extras` accepts an object of `namespace::action` keys (e.g. `{"client::display": {"contentType": "text/markdown"}}`). `webhook` posts `{title, body, event}` where `event` is `{kind, agent, model, project, seconds}`, or for an account `{kind: "signed-out" | "ending", provider, account, endsAt}`. `smtp` sends a plain base64 MIME mail over `ssl` (465, TLS from the start), `starttls` (587, upgrades to TLS after EHLO) or `none` (plaintext, no TLS); set both `user` and `pass` for `AUTH LOGIN` (or neither), and `secure` must be one of those three. `secure: "none"` never authenticates: Base64 is not encryption, so a username or password with `none` is refused before any connection is made — use `ssl` or `starttls` to send credentials. `from` and `to` accept `Display Name <address>` with several recipients separated by commas or semicolons — a display name that contains a comma is quoted (`"Foo, Bar" <a@b.com>`) — and reject control characters that could inject headers or envelope commands. `onebot` sets `auto_escape: true` so model text can't turn into a CQ code; `messageType` is `private` or `group`, and `target` is a decimal QQ/group id (safe integers go as JSON numbers; longer digit strings stay strings so no digits are lost; floats, exponent notation and junk are refused). `wxpusher` sends to `uids` and/or numeric `topicIds` (broadcast).

## Channels

21 kinds in total: `ntfy`, `bark`, `gotify`, `serverchan`, `feishu`, `dingtalk`, `wecom`, `telegram`, `webhook`, `pushplus`, `slack`, `discord`, `wxpusher`, `pushdeer`, `qmsg`, `meow`, `kook`, `onebot`, `matrix`, `pushover`, `smtp`. Each is one outbound request (or one SMTP session) to the service you configured, with a 10-second limit; a failing channel never affects the request or the other channels. Endpoints that carry credentials (webhook URLs, self-hosted server URLs, tokens, keys) stay in the server-side plugin options.

## Privacy

By default a push carries the agent, the project folder's name, the model and how long the turn took — no prompt, no reply, no file contents. `includeText` adds the first `maxTextLength` characters of the model's last answer; leave it off when a channel isn't yours alone. A push goes only to the channels you list. Pick an ntfy topic nobody can guess, or use your own ntfy server with a token: anyone who knows a topic on ntfy.sh can read it.

## How it runs

One of magpie's asynchronous gateway hooks (`magpie.hooks`, Magpie 0.1.1273 or newer), in magpie's Bun host. Open turns are kept in memory, by magpie's conversation id (else the agent and its folder); a magpie restart forgets them, so a turn running across one sends nothing. The reply is read in the agent's own API — Anthropic Messages, Responses, Chat completions or Gemini. Nothing is imported from npm.

## Test

```sh
bun test packages/notify
```

The tests run the hooks as the gateway calls them, with every channel faked: no network and no account. Compaction and background agents are tested on request bodies recorded from the real `claude` 2.1.316 (`fixtures/claude-2.1.316`, long system reminders and tool schemas cut short, block order and shape as sent): `claude -p` (and the interactive TUI, which sends the same) with a sandbox `HOME` / `CLAUDE_CONFIG_DIR` and `ANTHROPIC_BASE_URL` at a local recording endpoint that scripts the replies, no API key needed. Codex compaction and subagents are tested the same way on bodies from the real `codex` 0.166.0 (`fixtures/codex-0.166.0`, developer instructions and tool schemas cut): `codex exec` with a custom provider (local compaction) and with `openai_base_url` (remote compaction), and the TUI for a subagent that outlives its parent's turn. The `agent-busy`, `agent-two`, `workflow`, `bash-background`, `agent-foreground`, `agent-interim`, `sendmessage` and `late-message` fixtures are whole runs, every request in the order sent (the last three from the TUI, so Claude Code stays up for the agent's second notification). The same rigs re-recorded them against `claude` 2.1.325 (`fixtures/claude-2.1.325`: a background agent with its progress-summary requests, from the TUI, which turns them on; an interim agent; `SendMessage` to a finished and to a running agent; `/compact` twice in a row and `/compact` again after a message, from the TUI; auto-compaction with `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) and `codex` 0.169.0 (`fixtures/codex-0.169.0`, with the request headers that mark subagents: a plain turn, a subagent waited for and one that outlives its parent's turn and rides in with your next message, local and remote compaction, a message queued with Tab and one steered into a running turn). `fixtures/claude-2.1.330` holds a background agent's run from the TUI twice: once with the transcript-forked summaries, once with the notes-based ones (an `sk-ant-api…` shaped key, so the small fast model writes them).
