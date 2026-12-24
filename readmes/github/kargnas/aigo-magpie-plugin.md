![AIGO for magpie: one sign-in, your agents connected](ui/banner.svg)

# AIGO for magpie

A [magpie](https://usemagpie.ai) plugin that signs in to AIGO (`https://api.aigo.sh`), a team gateway for coding
agents, and lets every agent magpie serves (Claude Code, Codex, OpenCode and the rest) use the models your AIGO
membership allows. magpie also shows AIGO's remaining usage, and the plugin's page shows your usage statistics.

## Connect in the app

1. Open **Plugins → Discover** in [magpie](https://usemagpie.ai). Search for **AIGO** and click **Install**.
   If the listing has not appeared yet, enter `github:kargnas/aigo-magpie-plugin` in the
   **Have one in mind?** field at the bottom and click **Install**.
2. Open **Plugins → Installed → AIGO → Sign in**. You can also use
   **Providers → Add provider → From plugins → AIGO**.
3. In the browser, sign in to the AIGO console. The **Sign in a device** page shows the code magpie shows.
   Check that they match and click **Approve**. Return to magpie after approval. Only members an AIGO
   administrator has activated can connect.
4. Open **Agents**, choose your agent, and select a model under **AIGO**. Follow magpie’s connection
   prompt and restart the agent if requested.
5. Optional: open **Settings → Allowances**, click the button beside **Allowances in the menu bar** and
   tick **AIGO** to show AIGO’s remaining usage beside magpie’s icon. **Menu bar windows** picks which
   windows show.

No terminal commands or API-key copying are needed. The **AIGO** sidebar page and **Settings → Plugins**
panel keep the steps in the app, with a link to the AIGO console. Right-click a provider or agent and choose
**AIGO setup guide** to open the relevant step. The plugin follows magpie’s light/dark theme and language.

Open **AIGO** in the sidebar. Before sign-in you see the connection guide. After sign-in, **Usage** shows two
things. **Remaining usage** lists each provider’s windows as AIGO last read them, with the time of that
reading. **Usage stats** shows your own requests, tokens and cost over 24 hours, 7 days or 30 days, as a chart
over time and a table by model, project, tool or device. These cover your usage on every device, not only
this computer. **Connection guide** stays available. After you sign out, the page clears the figures the next time it is
shown or used.

If you already installed the plugin, use **Plugins → Installed → AIGO → Update** to get the current
version.

## Connect from a terminal

```sh
magpie plugin add github:kargnas/aigo-magpie-plugin
magpie plugin login aigo
```

The sign-in shows on the AIGO console under **Keys and devices** as a `magpie` device. Sign it out there to
revoke it. It is a device of its own: signing in here never signs out another AIGO client on the same
computer. Signing in here again updates the same device and takes the place of the account in magpie.

## How it works

- **Models**: read from AIGO's `/v1/models` once you are signed in. The list holds the models and routing
  groups your membership may call, so it can differ between members. Display names are separate from request
  IDs. Context and output limits, input/output modalities, reasoning and tools support come from the list;
  unknown values remain unspecified.
- **Effort**: a reasoning model carries the effort levels AIGO lists for it, and magpie offers exactly them in
  an agent's model picker. A reasoning model without listed levels gets the levels magpie's own catalogs list
  for its ID, if any. Models not marked as reasoning get none.
- **Claude Code's effort**: a magpie group's effort (Auto, a member's fixed effort or a rule) changes only the effort
  at the top of a Claude Code request. Claude Code also writes its effort into the conversation at each turn where it
  changed, and a top that no longer matches costs the conversation its prompt cache. So the plugin sends a Claude Code
  request at the effort Claude Code last asked for, and a group's effort does not apply to Claude Code requests. A
  request without that note in the conversation (a session title, or a model that refuses the notes) goes as magpie
  sent it, and so do requests on other APIs. Turn off **Keep Claude Code's effort** in the AIGO provider's editor,
  under its models, to send the group's effort instead. The switch is on by default and takes effect from the next request.
- **Claude Code's tool search**: Claude Code loads some tools only when it searches for them, and marks them as
  deferred. The plugin tells magpie that AIGO takes them that way, so magpie sends them as Claude Code wrote them.
  When magpie converts a request itself (for example, when it runs the advisor tool itself), it writes each loaded
  tool as a line of text and drops the deferred mark, also on the tools Claude Code had loaded before it compacted
  the conversation. The plugin puts those requests back as Claude Code wrote them.
- **Quota**: `magpie quota`, magpie’s Usage page, the menu bar and Quota first routing read AIGO’s remaining
  usage. The figures are the gateway’s, not your own share: for each provider, the mean share used of each
  window over AIGO’s accounts. AIGO asks the providers only when a member presses **Read now** in the AIGO
  console, and the plugin reads what that reading stored, so a read by magpie never reaches a provider and the
  figures are as old as that reading. A provider’s window counts every model of that provider that your
  membership lists. A window that magpie names after a model, such as `7 days · <model>`, counts only the
  models named so. A model that only some of AIGO’s accounts serve has windows of its own, over those accounts.
  A window that stops no account, such as a provider’s extra credits, and a window that names no model you can
  use are shown but never hold back routing. AIGO tells no reset time, because its accounts renew at their own
  times, so magpie takes each window to renew a full span from now. A window no account measured is left out,
  and a failed read shows as an error, never as 0% used. While the app or `magpie serve` runs, the plugin asks
  AIGO at most once in 5 minutes, and a failed read is not kept.
- **Card buttons**: the AIGO card on magpie’s Usage page and in the menu bar panel’s **Allowances** tab has two
  buttons. **Open AIGO console** opens **My limits** in the AIGO console, where **Read now** has AIGO ask the
  providers and records who asked. **Reload AIGO's figures** has magpie read AIGO’s stored figures again at
  once, not the copy the plugin keeps for up to 5 minutes. It asks no provider. `magpie quota action aigo`
  lists and runs them in a terminal.
- **Requests**: AIGO serves every model on Chat Completions, Messages and Responses, so magpie relays each
  agent's request in the protocol the agent sent it in. The plugin adds the current access token.
- **Sessions and subagents**: the plugin names the session magpie reports in `x-session-id`, so AIGO keeps a
  conversation's requests together. For a subagent's request it also names the subagent, and the subagent that
  spawned it, in the headers Claude Code uses for them. AIGO's request log then tells a subagent's turns from
  the conversation's own, also for agents other than Claude Code.
- **Tokens**: the access token is short-lived. magpie renews it before it runs out with the refresh token,
  which AIGO replaces on every renewal.

## What AIGO receives

At sign-in the plugin sends this computer's hostname, operating system name and version, and CPU architecture.
The AIGO console shows them beside the device under **Keys and devices**. Each request carries your access token,
the session ID magpie reports and, for a subagent's request, the IDs of the subagent and of the subagent that
spawned it. The plugin adds nothing else to a request: no working directory, no project name and no command
line. The request itself goes to AIGO as the agent wrote it, and AIGO's
[privacy policy](https://aigo.sh/legal/privacy) covers what happens to it there. The reads of the remaining
usage and of your statistics carry the access token, and the statistics read also carries the period, the
breakdown and your time zone’s name.

## Limits

- magpie sends a plugin's requests with its own User-Agent and without the agent's own headers, such as
  Claude Code's `X-App`.
- magpie keeps one AIGO sign-in. AIGO's tokens name no member, so magpie could not tell two sign-ins apart.
- magpie’s card cannot say how old a reading is. The **AIGO** page shows the time of AIGO’s last reading.
- AIGO does not say how long a window runs. The plugin reads the span from a window name such as `5 hours` or
  `7 days`, and magpie takes a window with another name for a long one.
- The statistics need AIGO’s request log to know a value. A project or a device that an agent did not report
  shows as **Not reported**, and a cost with a request that has no price shows as **Not priced**.
- A request that AIGO refuses with `consent_required` needs the current service notice accepted in the AIGO
  console first.

## Development

```sh
npm ci
npm run build:ui
npm test
npm run test:ui
```

The sidebar entry opens the plugin’s loopback service through magpie’s page-service support, because a page in
magpie’s sandbox may fetch nothing. The service reads AIGO’s entry from `plugin-auth.json` inside the config
directory supplied by magpie; magpie owns token renewal and writes. It binds only to `127.0.0.1`, checks Host
and Origin, and requires a random page token for its read-only APIs. It serves the page’s own files from `ui/`
and forwards only two reads to AIGO: the remaining usage, and your usage statistics by one of the page’s four
breakdowns. No token is sent to the
page or placed in a URL. The service’s default port is declared by `scripts/build-ui.mjs`. When the port is
taken, AIGO still signs in and serves requests, and the page waits for the port: magpie keeps a plugin host it
replaced (after a plugin update) until that host’s replies end, and the old host holds the port until then. A
port another program keeps needs the plugin’s `port` option. The settings panel stays static and shares the
guide’s script with the page. Authentication stays in magpie’s native sign-in dialog. Translations live in `locales/` and use i18next; magpie also reads the translated card
summaries and sign-in labels. `ui/icon.svg` is the icon source. `npm run build:ui` embeds it in the manifest, draws it into
`ui/banner.svg`, generates the native labels and browser translation bundle, and copies i18next with its license
into `ui/vendor/`. Commit those generated assets so installation directly from GitHub works without a build.
`npm test` rejects stale generated files, incomplete translations and strings no screen shows.
`npm run test:ui` checks the page, with a fixture sign-in and fixture answers, and the panel in both Chromium and WebKit. Install those test browsers with
`npx playwright install chromium webkit` if needed.

## License

GPL-3.0
