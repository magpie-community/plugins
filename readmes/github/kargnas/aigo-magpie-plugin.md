![AIGO for magpie: one sign-in, your agents connected](ui/banner.svg)

# AIGO for magpie

A [magpie](https://usemagpie.ai) plugin that signs in to AIGO (`https://api.aigo.sh`), a team gateway for coding
agents, and lets every agent magpie serves (Claude Code, Codex, OpenCode and the rest) use the models your AIGO
membership allows.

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

No terminal commands or API-key copying are needed. The **AIGO** sidebar page and **Settings → Plugins**
panel keep the steps in the app, with a link to the AIGO console. Right-click a provider or agent and choose
**AIGO setup guide** to open the relevant step. The plugin follows magpie’s light/dark theme and language.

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
[privacy policy](https://aigo.sh/legal/privacy) covers what happens to it there.

## Limits

- magpie sends a plugin's requests with its own User-Agent and without the agent's own headers, such as
  Claude Code's `X-App`.
- magpie keeps one AIGO sign-in. AIGO's tokens name no member, so magpie could not tell two sign-ins apart.
- AIGO has no usage API for a device sign-in. So `magpie quota`, magpie's usage views, Quota first routing and
  the menu bar's allowances have no AIGO figures. The AIGO console shows your requests, usage and remaining
  limits.
- A request that AIGO refuses with `consent_required` needs the current service notice accepted in the AIGO
  console first.

## Development

```sh
npm ci
npm run build:ui
npm test
npm run test:ui
```

The sidebar page and the settings panel are static and share one script. Authentication stays in magpie’s
native sign-in dialog. Translations live in `locales/` and use i18next; magpie also reads the translated card
summaries and sign-in labels. `ui/icon.svg` is the icon source. `npm run build:ui` embeds it in the manifest, draws it into
`ui/banner.svg`, generates the native labels and browser translation bundle, and copies i18next with its license
into `ui/vendor/`. Commit those generated assets so installation directly from GitHub works without a build.
`npm test` rejects stale generated files, incomplete translations and strings no screen shows.
`npm run test:ui` checks the page and the panel in both Chromium and WebKit. Install those test browsers with
`npx playwright install chromium webkit` if needed.

## License

GPL-3.0
