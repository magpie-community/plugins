# Insights for magpie

English | [简体中文](README.zh-CN.md)

<p align="center"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/hero-en.webp" alt="Insights for magpie: the Overview, an AI change waiting for confirmation, and the phone layout" width="100%"></p>

Insights is a page plugin for [magpie](https://usemagpie.ai), the local gateway that pools model subscriptions and accounts for coding agents such as Claude Code and Codex. It shows where your requests, tokens and money go, which accounts are close to their limits, and what is failing and why. Its AI assistant answers questions about all of it. The page sits under Plugins in magpie's sidebar, in the desktop window and in `magpie web`.

## Install

Requires magpie 0.1.2836 or later.

**[Open Insights in magpie](https://usemagpie.ai/p/magpie-insights)** and press Install, or run:

```sh
magpie plugin add magpie-insights
```

If the plugin is off, turn it on in magpie's Plugins page.

## What you get

- **Overview**: what needs you now and what happened since you last looked, followed on one page by today's usage, where the cost went and why it changed, sessions, accounts and failures. It also tells when another model answered than the one you asked for. **Your report card** turns your records into a set of pictures to share, like a music app's yearly recap: a title you earned, the project and the session you kept going back to, your latest night, your top models, a calendar, a wall of achievements. Point at a bar or a day for its figures, and let it play with music. It can be of one gateway key too, for a friend or a teammate. Pick the background, bring your own or have AI paint one; the words come from your computer or from AI, in a style you pick. No account is on it, and project names, session titles and costs can each be left out.
- **Usage**: requests, tokens, cost and failures for any range up to 366 days, compared with the previous period and with what is usual for those hours or days, and this month's spend projected to its end. Split by session or subagent, it shows each by name, a subagent with the session it was started in. It also works out what was paid again for context a cache had held, by cause, with what to do and the sessions that lost the most.
- **Analysis**: a pivot table of any two dimensions, such as gateway key, model, provider, account, agent, project folder, day or hour. Its rows open to further dimensions, such as provider › account › model, and without columns to split by it shows several figures side by side, such as cost, failure rate and cache hits. A line above it says what made the figure rise or fall against the previous period, such as one model in one project folder; click that slice to look into it the same way.
- **Requests & sessions**: every session with its conversation and what each question and each subagent cost, those that never went through the gateway included; each request of a session with what it added to the conversation what the model answered and why it went to its account, for debugging an agent; everything you asked Claude Code and Codex in any session, ranked by cost; single requests; and live traffic with each routing decision.
- **Accounts & limits**: every account's quota windows, resets and cooldowns, with a forecast of when it runs out, and for each provider whether its accounts are enough or one too many.
- **Failures & retries**: failures grouped by cause, each one saying whether you need to act.
- **Automatic review** (off by default): the AI judges new errors and events by itself. Overview says whether each is a problem, what happened and what to do; what you mark resolved goes away until it happens again.
- **AI assistant**: ask in plain words. It reads usage, logs, sessions and configuration, runs any `magpie` command that only reads, and, once you allow it in Settings (`webTools`), searches the web. It can also do for you whatever `magpie` can, such as creating a gateway key, adding a provider or signing in to an account: each change shows up as a card and runs only after you confirm it, and the model never sees a key. On any data view, Cmd+K (Ctrl+K) opens it in a floating window that sees what the view shows.

Right-clicking a provider or an agent in magpie opens Insights filtered to it. The interface follows magpie's language, English or Simplified Chinese.

## Screenshots

<table>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/overview-en.webp" alt="Overview"><br><b>Overview</b></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/usage-en.webp" alt="Usage"><br><b>Usage</b></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/analysis-en.webp" alt="Analysis"><br><b>Analysis</b></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/requests-en.webp" alt="Requests &amp; sessions"><br><b>Requests &amp; sessions</b></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/accounts-en.webp" alt="Accounts &amp; limits"><br><b>Accounts &amp; limits</b></td><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/ai-en.webp" alt="AI assistant"><br><b>AI assistant</b></td></tr>
<tr><td width="50%" valign="top"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/overview-dark-en.webp" alt="Dark theme"><br><b>Dark theme</b></td><td width="50%" valign="top" align="center"><img src="https://raw.githubusercontent.com/vika2603/magpie-insights/main/docs/screenshots/phone-en.webp" width="200" alt="On a phone"><br><b>On a phone</b></td></tr>
</table>

## Settings

Use the Settings button at the top right of the page, or the plugin's options in magpie (Plugins › Installed › Insights › Options).

| Option             | Default | Meaning                                                                                              |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `key`              | empty   | A magpie admin gateway key. It is needed for gateway-key limits and account groups.                  |
| `url`              | empty   | The address of a magpie on another computer. Empty means the local magpie.                           |
| `aiModel`          | empty   | The AI assistant's default model. Empty means Insights picks one.                                    |
| `showConversation` | `true`  | Whether you and the assistant can read a session's conversation; `false` leaves only its requests.   |
| `autoCompact`      | `true`  | Whether a long AI chat is summarised as it nears the model's window; `false` drops its oldest turns. |
| `webTools`         | `false` | Whether the AI assistant may search the web and read web pages.                                      |
| `review`           | `false` | Whether the AI judges new errors and events by itself and says on Overview what to do.               |
| `reviewModel`      |         | The model it asks; empty for the assistant's.                                                        |
| `port`             | `4311`  | The port of the plugin's local service (plugin options only).                                        |

To create an admin key for the local magpie (magpie prints the key once):

```sh
magpie gateway-key add "insights"
magpie gateway-key admin <id> local
magpie gateway-key models <id> none
```

Without an admin key, the assistant makes its changes through the local `magpie` command. For a magpie on another computer, the key needs admin scope `any` and no model, account or budget limits.

## Privacy

- Insights keeps a copy of magpie's request records, up to 366 days, on this computer: in `~/Library/Caches/magpie-insights/` on macOS and `~/.cache/magpie-insights/` elsewhere.
- It reads a session's conversation only when you or the assistant open that session or search what was said. For the list of questions, and only when you or the assistant ask for it, it reads from the agents' own files when each question was asked and its first words. That list is kept in memory only. To show sessions and subagents by name, it reads magpie's titles, the few words Claude Code noted of what each subagent was started to do and, where magpie records the gateway's conversations, the title or first message recorded there. The names are kept in memory only. Nothing of this is read from a magpie on another computer. With `showConversation` off, Insights reads no conversation at all.
- When you open a request, Insights reads what it added and what came back from the agent's own file of the session, or from magpie's recording of it, and looks for the whole request in magpie's request archive, if you turned that on in magpie.
- The AI assistant runs only when you send it a message, decide on one of its cards, continue a reply or compact a chat. It sends the conversation, a text snapshot of the view it was opened on and the data its tools read to the model you choose, through magpie's gateway. For magpie's release notes and commits it reads `usemagpie.ai` and `api.github.com`.
- Each magpie address (`url`) has its own records and AI chats. A reply still running when you change the address is stopped, so no chat goes on through another magpie.
- Web search and reading web pages are off until you turn them on in Settings (`webTools`). When on, the search words and addresses the assistant writes leave this computer. A guard refuses ones that hold a key, an account's email or a long passage copied from a session, but it does not stop other data, such as folder, key or account names, figures, or session text that is short or reworded.
- Nothing in magpie changes until you confirm a change, which then goes through magpie's own API or `magpie` command. Insights writes no magpie file itself; its own settings are in `~/.config/magpie/magpie-insights/config.json`.

## Troubleshooting

- **The page says the service is not responding**: another program may hold port 4311 (`lsof -nP -iTCP:4311 -sTCP:LISTEN`). Set another `port` in the plugin options, or turn the plugin off and on.
- **Gateway key limits ask for a key**: create an admin key as shown above and enter it in Settings.
- **"Failed to read usage from magpie"**: check that magpie is running and that `url`, if set, is reachable.

How the service reads and counts magpie's records, its security, every option, and more fixes are in the [reference](docs/reference.md).

## Development

Needs Node.js 26 or later and pnpm.

```sh
pnpm install
pnpm run build        # dist/, which magpie loads
pnpm run check        # lint, typecheck, build and unit tests
pnpm run test:e2e     # browser tests in a local headless Chrome
pnpm run screenshots  # the pictures in docs/screenshots, from demo data
```

To install a checkout, run `magpie plugin add ./magpie-insights` after building it. The layout, translations, CI and releases are described in the [reference](docs/reference.md#development).

## License

MIT. See [LICENSE](LICENSE). The report card's music is a part of [First Light Particles](https://opengameart.org/content/first-light-particles-%E2%80%93-cc0-atmospheric-pianoambient-track) by Yoiyami, CC0 1.0.
