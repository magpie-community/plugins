![AIGO for magpie: one sign-in, your agents connected](ui/banner.svg)

# AIGO for magpie

A [magpie](https://usemagpie.ai) plugin that signs in to AIGO (`https://api.aigo.sh`) and lets every agent
magpie serves (Claude Code, Codex, OpenCode and the rest) use the models your AIGO membership allows. magpie
also shows AIGO's remaining usage, and the plugin's page shows your usage statistics.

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

## What the plugin does

- **Models**: after you sign in, magpie lists the models your AIGO membership allows, with their limits and
  capabilities. The list can differ between members.
- **Effort**: for a reasoning model, magpie offers the effort levels AIGO lists for it in an agent's model
  picker.
- **Speed**: for a model AIGO serves at Fast or Ultrafast, magpie offers that speed. Pick it for the model in
  **Providers → AIGO → Model settings** (**Standard speed**, **Fast**, **Ultrafast**) or with
  `magpie model tier`, or for one agent with `magpie <agent> fast`. A model AIGO serves at neither has no
  speed to pick. A request at Fast or Ultrafast usually costs more than one at the standard speed.
- **Remaining usage**: `magpie quota`, magpie’s Usage page, the menu bar and Quota first routing show AIGO’s
  remaining usage. The figures are AIGO’s overall figures, not your own share, and they are as old as AIGO’s
  last reading. A failed read shows as an error, never as 0% used. On the **AIGO** page, a window marked
  **Does not stop requests** never holds back Quota first routing.
- **Card buttons**: the AIGO card on magpie’s Usage page and in the menu bar panel’s **Allowances** tab has two
  buttons. **Open AIGO console** opens **My limits** in the AIGO console, where **Read now** takes a new
  reading and records who asked. **Reload AIGO's figures** has magpie read AIGO’s figures again at once, not
  the copy the plugin keeps for up to 5 minutes. `magpie quota action aigo` lists and runs them in a terminal.
- **Projects**: the plugin tells AIGO which folder an agent works in and which git repository that folder
  belongs to. Your statistics then count the worktrees and the subfolders of one repository as one project.
- **Subagent cache**: a Claude Code subagent's prompt cache lasts the five minutes Claude Code asks for, or an
  hour when you set `subagentPromptCacheTtl` to `1h` in Claude Code. A five-minute cache costs less to write.
- **Sign-in**: magpie renews the sign-in by itself.

## Settings

**Keep Claude Code's effort** is in the AIGO provider's editor, under its models, and is on by default. While
it is on, a Claude Code conversation keeps the effort Claude Code asked for, so it keeps its prompt cache. A
magpie group's effort (Auto, a member's fixed effort or a rule) then applies only to a Claude Code request
that carries no effort of its own, such as a session title. Turn the switch off to send the group's effort
instead. The change takes effect from the next request.

## What AIGO receives

At sign-in the plugin sends this computer's hostname, operating system name and version, and CPU architecture.
The AIGO console shows them beside the device under **Keys and devices**. Each request carries your access token,
the session ID magpie reports and, for a subagent's request, the IDs of the subagent and of the subagent that
spawned it.

Each request also carries two folder paths in full, not only their last names: the folder the agent works
in and, when that folder is in a git repository on this computer, the repository's folder, which is the same
from every worktree. To find the repository's folder the plugin runs `git rev-parse` in the working folder,
which needs git 2.31 or later. AIGO keeps both paths with your usage records and passes them on to nobody.
Its console shows the working folder and the project name to you and to AIGO's administrators. The plugin
adds nothing else to a request: no project name, no command line, no file name and no branch name.

The request itself goes to AIGO as the agent wrote it, at the speed you picked in magpie, and AIGO's
[privacy policy](https://aigo.sh/legal/privacy) covers what happens to it there. In a subagent's request, a
prompt cache mark that names no lifetime names the five minutes it stands for. The reads of the remaining
usage and of your statistics carry the access token, and the statistics read also carries the period, the
breakdown and your time zone’s name.

## Limits

- magpie keeps one AIGO sign-in.
- magpie’s card cannot say how old a reading is. The **AIGO** page shows the time of AIGO’s last reading.
- AIGO gives no reset time for a window, so magpie takes each window to renew a full window length from now.
- In the statistics, a project or a device that an agent did not report shows as **Not reported**, and a cost
  with a request that has no price shows as **Not priced**.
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
