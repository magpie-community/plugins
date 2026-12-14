# magpie-hindsight-tools

Gives Hindsight's tool turns the `tools` declaration Hindsight doesn't send, so that magpie turns a call the model wrote into its reply's text into a real tool call.

A [magpie](https://usemagpie.ai) gateway middleware: one file, no dependencies. It touches Hindsight's requests and nothing else.

[中文说明](https://github.com/jojojonathan/magpie-hindsight-tools/blob/main/README.zh-CN.md)

## The problem

Hindsight's reflect has the model call tools by describing the functions in the system prompt and asking for a reply shaped as JSON Schema. It never sends `tools`, because native tool calling isn't reliable at every provider it supports.

Asked to call a function, DeepSeek now and then writes the call as DSML markup in plain text:

```
<｜DSML｜ calls>
<｜DSML｜ invoke name="recall">
<｜DSML｜ parameter name="query" string="true">…</｜DSML｜ parameter>
…
```

On the way to the model and back, three pieces each lack one step:

- **The WorkBuddy and Trae subscription plugins** translate a request into the vendor's protocol without `response_format`, so the `json_object` constraint Hindsight sends never reaches the model.
- **magpie** already turns a call written into the text into a real `tool_calls` (`internal/gateway/textcalls.go`), but only for a request that offered `tools`.
- **Hindsight** reads JSON text and real `tool_calls`, not this markup, so it drops the reply and sends the turn again.

This middleware supplies the step in the middle: the `tools` declaration.

## How it works

The middleware acts only on Chat requests from `agent=hindsight`, and only on tool turns. Nothing is built in: it reads everything from the request.

- **What the functions are**: the JSON after `## Functions` at the end of the system prompt. That is Hindsight's own list, with the names, descriptions and parameters it declared.
- **Which of them this turn may call**:

| Turn | Recognised by | Functions offered |
|---|---|---|
| Free (the model picks the next step) | the schema appended to the request, `properties.call.anyOf[].properties.name.enum`, in the prompt text or in `response_format` | the ones the schema names |
| Named (one function is required) | the request's *Call `X` now* | `X` alone |
| Closing (the final answer is wanted) | the request's *Stop retrieving. Call the `done` tool* | `done` alone |
| Any other call (generating queries, consolidating, writing, …) | no function list, or none of the three above | untouched |

When a free turn's schema can't be read, it falls back to the declared functions minus `done`. Hindsight declares every function, `done` included, in the system prompt on every turn, so that the prompt prefix stays cacheable. A retrieval turn doesn't always allow `done`, so the declared list can't be offered as it is.

With `tools` present, the model's reply takes one of two shapes, and Hindsight reads both:

- JSON text, as before;
- real `tool_calls`, which Hindsight's `native_call_reply` is written to read.

When the model still writes the call into the text, magpie turns it into a real one. The middleware sets no `tool_choice`.

## Install

By name, from npm:

```sh
magpie plugin add magpie-hindsight-tools
```

In Docker, `docker exec magpie magpie plugin add magpie-hindsight-tools`. No restart is needed: installed from a path, it was serving requests within a second.

Discover's search box looks for sign-in plugins, so it doesn't list this one; the name is the way in. In the app, the field for a name is at the bottom of Settings → Plugins → Discover ("Have one in mind?"). Where `raw.githubusercontent.com` is reachable, its card is under Discover → "Unofficial, on GitHub".

Where the name can't be reached, the same file installs two other ways. Both were tried on 2026-12-14:

- **From GitHub**: `magpie plugin add github:jojojonathan/magpie-hindsight-tools`, which is what that card does. It needs a magpie image that carries `git` (the official 0.1.5560 image doesn't: bun stops with `error: "git" is not installed`) and a host that reaches the git endpoint of `github.com`.
- **By copying the file**, which works anywhere:

  ```sh
  docker cp hindsight-tools.middleware.js magpie:/config/hindsight-tools.middleware.js
  docker exec magpie magpie plugin add /config/hindsight-tools.middleware.js
  docker exec magpie magpie plugin
  ```

  The last line should list it: `gateway middleware  onRequest`.

  A copied file brings no picture or display name of its own: magpie reads both from the package's `package.json`.

A `.tgz` path is no way in. A middleware-only package (no `main`, no `exports`) is then loaded as an OpenCode plugin and fails with `exports no OpenCode plugin function`.

To manage the plugin, `<spec>` is what it was added with: `magpie-hindsight-tools`, the `github:…` name, or the file's path.

- **Options**: `magpie plugin options <spec> '<json>'`; `off` in place of the JSON clears them.
- **Switch off and on**: `magpie plugin off <spec>`, then `magpie plugin on <spec>`.
- **Remove**: `magpie plugin rm <spec>`.
- **Update**: `magpie plugin update` installs the newest version of each plugin. magpie doesn't update this one by itself (by default only the magpie community's are updated); `magpie plugin autoupdate magpie-hindsight-tools on` lets it. For a copied file, copy the new file over the old one: a changed file is read within about a second.

## Options

Options live in `plugins.json`, under this plugin's `options`. Each one falls back to its default, so nothing has to be set.

| Option | Default | Meaning |
|---|---|---|
| `agents` | `["hindsight"]` | the magpie agents it acts on, by agent id |
| `debug` | `false` | `true` writes one log line per request it changes |
| `markers.free` | `Decide your next step: call exactly ONE of` | the wording of a free turn's request |
| `markers.closing` | *Stop retrieving. Call the `done` tool* | the wording of a closing turn's request |
| `markers.named` | *Call `{name}` now* | the wording of a named turn's request; `{name}` is the function's name |
| `markers.declarations` | `## Functions\n\nYou act by calling these functions:\n\n` | the heading of the function list in the system prompt |

Set them with `magpie plugin options <spec> '<json>'`, or with the plugin's **Options** button under Plugins › Installed. A change takes effect within about a second, as an install does. An option of the wrong shape is its default; it never fails a request.

## Check that it works

1. **It is loaded.** `docker exec magpie magpie plugin` lists it as `gateway middleware  onRequest`, with no load error.
2. **It runs.** Settings → Plugins shows each middleware's calls, time and failures. This needs magpie's built-in **Gateway middleware** plugin to be on, as it is unless it was turned off.
3. **It matches.** With `debug` on for a while, magpie's log gets a line like this for each request the middleware changes, at most 60 lines a minute: `middleware <name> [info]: hindsight-tools: free turn, offering search_mental_models, search_observations, recall`.
4. **It has an effect.** Hindsight's log stops showing parse failures whose content is DSML text. This counts them over the last day:

   ```sh
   docker logs hindsight --since 24h 2>&1 | grep -A3 'JSON parse error' | grep -c DSML
   ```

## What is verified, and what isn't

Verified on 2026-12-14, against Hindsight 1.3.2 and magpie 0.1.5560, in three layers. The first two passed:

- **Unit tests**: 29 on the middleware, with `npm test`. They cover the three turns, the schema in its four places, the agent filter, the options, malformed requests, and the time a 1 MB message takes.
- **A throwaway gateway**: a second container from the same magpie image as the production one, with a fake upstream that answers a fixed "call written into the text":

| Request | Without the middleware | With it |
|---|---|---|
| Free turn, upstream answers DSML text | the text passes through | the upstream got 3 `tools`; the gateway answers `tool_calls: recall` |
| Named turn | — | the upstream got `search_observations` alone; the gateway answers `tool_calls: search_observations` |
| Closing turn, upstream answers text in Hermes' format | the text passes through | the upstream got `done` alone; the gateway answers `tool_calls: done` |
| The same requests from a caller that isn't Hindsight | — | untouched; the text passes through |

- **Hindsight's side**: in the production container, the checksum of `tools_via_schema.py` matches the v1.3.2 source. The three shapes of `tool_calls` the gateway returned, each given to `native_call_reply`, read back as the right `{"call": {"name", "arguments"}}`.
- **Against magpie 0.1.6157's source**: between it and 0.1.5560 nothing touches a call written into the text, the hooks' contract, the log format or the limits on a plugin's picture, name and summary, and both READMEs render the same on its plugin page. Only the hooks' time limit grew.

Not verified:

- **How real upstreams behave once `tools` is there.** Whether the models of WorkBuddy, WorkBuddy AI and Trae CN switch to native tool calls or keep answering in JSON text was not tried. It costs real quota, and is a separate exercise.
- **The repair on plugin-served providers.** The throwaway gateway used magpie's built-in OpenAI-compatible provider. magpie's own `TestPluginTextWrittenCall` covers plugin-served providers, but that test was read, not run.
- **Installing this package by name from npm.** It has been on npm since 2026-12-14. The route was tried with a community middleware, installed from npm in two seconds from the same image; this package's own install by name was not watched when this was written.
- **The copy route on the production host.** In the throwaway gateway the file was mounted read-only at another path. The `docker cp` and `magpie plugin add` sequence has not been walked on the production machine.
- **The picture on a plugin's row**, which was checked against magpie's source and on a mock of the row, not in magpie itself.
- **What it does to how long a reflect takes**, and how it behaves on the production gateway once it is there.

## Limits

- **It depends on Hindsight's wording.** If a Hindsight upgrade changes the wording of a request or the heading of the function list, the middleware stops recognising tool turns and leaves every request as it came. After an upgrade, turn `debug` on and look for a match.
- **Chat API only.** Hindsight sends to `/v1/chat/completions`. Responses, Messages and the rest are not touched.
- **It solves the DSML class alone.** JSON with a tail after it, JSON cut off halfway and control characters in it are not its business.
- **It sets no `tool_choice`.** When a model answers with several calls, Hindsight reads the first.

## For maintainers

```sh
npm test
npm run icon
```

`npm test` is `node --test`: Node 18 or later (run on 24 only). `npm run icon` puts `icon.svg` into `package.json` as `magpie.icon`.

The middleware runs in magpie's own JavaScript engine (moejs), not in Bun or Node:

- standard JavaScript only: no `fetch`, timers or Node APIs;
- it can `import` only files beside it in the plugin, so this one is self-contained;
- a hook has a time limit, 15 s in magpie 0.1.6157 (250 ms up to 0.1.5560); one that runs past it is interrupted, and the request goes on as it came.

`npm test` also checks what magpie shows on the plugin's row against its limits: the picture (`magpie.icon`: a data URI or an `https://` address, at most 1 MB), the name (`magpie.name`: one line, at most 80 bytes) and the summary in each language (`magpie.summary`: one line, at most 300 bytes). It checks too that `README.md` and `README.zh-CN.md` have the same headings and the same code blocks: magpie shows a reader in Chinese the second, and everyone else the first. A README on a plugin's page is text, links, code, tables and lists; it shows no pictures and no HTML.

When Hindsight changes its wording, change `DEFAULTS.markers` and `test/fixtures.mjs`. The source to compare with is in the Hindsight repository:

- `hindsight-api-slim/hindsight_api/engine/reflect/tools_schema.py`: the functions;
- `…/providers/tools_via_schema.py`: the declarations, a free turn's schema, `native_call_reply`;
- `…/engine/reflect/prompts.py`: a closing turn's request (`build_done_request_prompt`).

On magpie's side, see `internal/gateway/textcalls.go` and `docs/subsystems/gateway-middleware.md`.
