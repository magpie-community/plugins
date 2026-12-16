# REME for magpie

A [magpie](https://usemagpie.ai) plugin that gives every agent magpie connects (Claude Code, Codex, OpenCode
and the rest) your [REME](https://reme.day) meetings: search recordings, read summaries and timestamped
transcripts with speaker names, and review the to-dos REME found. You sign in to REME once in magpie.

## Connect in the app

1. Open **Plugins → Discover** in magpie. REME is under **Unofficial**; click **Install**. You can also
   enter `github:kargnas/reme-magpie-plugin` in the **Have one in mind?** field and click **Install**.
2. Open **Plugins → Installed → REME → Sign in**. Your browser opens REME's consent screen.
3. Sign in to REME and choose what agents may do:
   - **Read only**: search, list and read recordings, transcripts, to-dos, projects and fact-checks.
   - **Read and write**: also edit a recording's details, move it between projects, reassign transcript
     lines to another speaker, update to-dos and fact-checks, write a new summary version, or transcribe a
     recording again. New summaries and transcriptions start AI jobs billed to your REME account.

   REME warns that the app registered itself. That is this plugin: it registers with REME the first time
   you sign in. The browser must run on the same computer as magpie.
4. Open **Library → MCP servers** and switch **reme** on for the agents that should have it. With magpie's
   MCP router on, the agents given the router have it at once. Start a new agent session to use the tools.

You can change the access or disconnect magpie later in REME under **Settings → API & MCP**.

## Connect from a terminal

```sh
magpie plugin add github:kargnas/reme-magpie-plugin
magpie plugin login reme
magpie tools | grep reme_          # the tools agents see
magpie tool reme_list_recordings   # one call through the running magpie
```

## Tools

The tools are REME's own MCP tools, named `reme_<tool>` in magpie (`reme_search_recordings`,
`reme_get_recording`, …). Their names, descriptions and arguments are in [tools.json](tools.json), copied
from REME's `tools/list`. Every call goes to REME's MCP server (`https://reme.day/api/mcp`) with your
sign-in, so REME checks your access on each call:

- A read-only sign-in lists every tool, but a write tool answers with an error that asks for read and write
  access.
- REME's errors (a recording that does not exist, a wrong argument) reach the agent as tool errors.

## Sign-in and privacy

- magpie keeps the sign-in in `plugin-auth.json` in its config folder, like any plugin's. The plugin keeps
  the client it registered with REME in `reme-oauth-client.json` beside it, so a new sign-in reuses it.
- REME's access token lasts 15 minutes. The plugin renews it before a call, under magpie's renewal lock,
  because REME replaces the refresh token on every renewal. If REME ends the sign-in, a tool call says so
  and asks you to sign in again.
- Requests go only to your REME server. The plugin sends no telemetry.

## Self-hosted REME

Point the plugin at your own REME with its `url` option, then sign in:

```sh
magpie plugin options reme '{"url": "https://reme.example.com"}'
```

The address must be `https://`, or `http://` on this computer.

## Development

```sh
npm test                      # sign-in, renewal and tool calls against a stand-in REME
npm run sync-tools [url]      # rewrite tools.json from REME's tools/list
```

`sync-tools` signs in through your browser; choose **Read and write** so REME lists every tool. Run it
when REME adds, removes or renames an MCP tool, raise the version in `package.json`, and push to `main`.
magpie offers the new commit as an update.

Try the plugin in a sandbox, so your own magpie and its sign-ins are left alone:

```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./ </dev/null
m plugin login reme
```

## License

GPL-3.0
