# magpie-codex-alpha-search

English | [繁體中文](README.zh.md)

Turns Codex's `alpha/search` direct search (non-hosted: no model picks the queries or writes the answer, billed per request) into a proper web search API inside magpie, so any agent connected through magpie (Claude Code, Codex, OpenCode, …) can search with an alpha-compatible relay station's key (e.g. any alpha-compatible relay) and hand the raw results to its model.

> Status: MVP implemented (`index.mjs` + `src/alpha.mjs`, zero dependencies). Unit tests pass (`bun test`); the plugin call path has been verified against a local fake station and once against a real station. See [`docs/feasibility.md`](docs/feasibility.md), [`docs/requirements.md`](docs/requirements.md) and [`docs/design.md`](docs/design.md) (Chinese).

## Install

Pick one:

- **GUI**: on magpie's Plugins page, add a plugin with the install string `github:Moranjianghe/magpie-codex-alpha-search` (or a local folder path while developing).
- **CLI**:

  ```sh
  magpie plugin add github:Moranjianghe/magpie-codex-alpha-search
  ```

The plugin is on by default after install. If a search entry shows no "Test" button, turn the plugin off and on once on the Plugins page so the host reloads.

## Configuration

### 1. Bind a model name (optional, preset provided)

Every alpha request must carry a `model` field (the station uses it for routing and billing; no inference runs). The plugin presets `gpt-6.1-terra`, which works out of the box on the station used for verification here. For other stations, override it from the CLI (model options have no GUI yet):

```sh
# Single station: global model
magpie plugin options magpie-codex-alpha-search '{"model":"gpt-6.1-terra"}'

# Multiple stations: one codex-alpha-<name> entry per station, each bound to its own model (optional userAgent)
magpie plugin options magpie-codex-alpha-search '{"sites":{"main":{"model":"gpt-6.1-terra"},"other":{"model":"some-model","userAgent":"custom-ua"}}}'
```

After changing options, toggle the plugin off and on to reload the host. If adding a site entry on the CLI right after setting `sites` says the search API is unknown, run `magpie plugin list` first to reload, then retry.

### 2. Add a search entry

**GUI**: Settings › Models › Web search → in the Search APIs picker choose "Codex Alpha 直搜" (or the matching `codex-alpha-<name>` for multi-station) → enter that station's API key and address (e.g. `https://your-station.example/v1`; the address is required) → Add. One entry maps to exactly one station address; to change an existing entry, pick its vendor in the form, edit key/address, and Add again (leaving the key blank keeps the saved keys).

**CLI equivalent**:

```sh
magpie search add magpie-codex-alpha-search:codex-alpha <key> url=https://your-station.example/v1
```

Prerequisites: the station serves `POST {base}/alpha/search`, the key's group is allowed to use it, and the bound model name is available in that group. Use a freshly issued key — never one pasted anywhere public.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | `gpt-6.1-terra` (preset) | Model name bound to the default entry; unset falls back to the per-host preset, then the built-in preset |
| `sites` | none | Multi-station map: key = station name (the id suffix), value = `{model, userAgent?}` |
| `userAgent` | `magpie-codex-alpha-search/0.1.0` | Global UA; override per station if Cloudflare blocks the default (see Troubleshooting) |
| `responseLength` | `short` | `short` / `medium` / `long` |
| `maxOutputTokens` | `4096` | Alpha request cap; stations may ignore it |

## Usage

1. **Connectivity test**: press **Test** on the entry row. It runs one real search (query `magpie`, count 1) and shows the latency or an error line — this is a billed call (e.g. $0.002 per query on the verified station), and "Test all" bills once per enabled entry. Success reads "Answered in …".
2. **Real searches**: order this API in the search list (or set Search APIs first under "Search first with"), then let any agent trigger a web search through magpie; results arrive with titles, URLs and snippets for the model to read.
3. **Check billing**: in the station console, confirm each test/search charged exactly one per-request fee with no large model input tokens.
4. **Multiple keys**: add, reorder and toggle keys per entry in the GUI key list, or with `magpie search add … k1,k2 pick=turns|order` on the CLI. magpie rests a refused key and moves to the next one automatically.

Offline check for developers (no network, no cost): run `bun test` in the repo — 20+ contract tests, all through an injected fake `fetch`.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `no model configured for this entry` | Old plugin code, or options changed without reloading the host | Update to this version and toggle the plugin off/on; or set the options in step 1 explicitly |
| `reply is not JSON (HTTP 200, content-type …)` | Truncated reply (an old bug, fixed) or the address points at a non-alpha service | Confirm the host reloaded the latest code; verify the address is the station's API base (e.g. `https://your-station.example/v1`) |
| `no answer in time` (fails after ~30 s) | Slow station or stalled network | Retry once; check proxy/network; confirm in the station console whether that attempt was actually billed |
| `HTTP 401` | Wrong, revoked, or unauthorized key | Use a fresh key; confirm its group may use alpha search |
| `HTTP 404` (model unavailable / endpoint missing) | Bound model not in the key's group, or the station has no alpha endpoint | Bind a model the group serves (per-station via `sites`); check whether the error is about the model or the endpoint |
| `HTTP 403 … WAF/UA` | Edge block (Cloudflare-style HTML page) based on UA/fingerprint | Set `userAgent` for that station (global or `sites.<name>.userAgent`), reload, retry. This kind of 403 does **not** rest your key |
| `TLS connect error` / `ECONNRESET` | Flaky proxy or station edge (first attempts often reset) | Simply retry; if it keeps happening, switch proxy egress or go direct |
| Test button busy (`Testing…`) for a long time | Waiting on the station (normally ~5–20 s; the check times out around 30 s) | Wait for the error line; don't spam clicks — each completed attempt may be billed |
| No "Test" button on the entry | Plugin is off or not loaded | Turn the plugin on (toggle off/on on the Plugins page to reload) |
| CLI add fails with `no search API …codex-alpha-<name>` | `sites` options changed but the host has not reloaded, so the new id is not registered yet | Run `magpie plugin list` (or toggle the plugin) to reload, then add again |
| Empty results, test fails | Station legitimately returned an empty result array | Verify with a different query through an agent; cross-check with another station if it persists |

## Scope and safety

- Search adapter only: it registers no model provider and does not implement gateway passthrough (Codex's own `web.run` through the magpie gateway is already handled by magpie itself).
- Not every relay station qualifies: the station must serve `POST {base}/alpha/search` and accept a Bearer key.
- The key is sent only to that entry's address (required per entry; no global fallback address). The plugin never logs queries or keys, and redacts the key if an upstream error echoes it.
- Alpha search is an experimental protocol; if a station changes shape, the error says so and magpie falls through to the next search API.

## Docs

- [Feasibility (Chinese)](docs/feasibility.md)
- [Requirements (Chinese)](docs/requirements.md)
- [Outline design (Chinese)](docs/design.md)

## License

MIT — see [`LICENSE`](LICENSE).
