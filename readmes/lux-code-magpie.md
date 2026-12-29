# lux-code-magpie

[Lux Code](https://github.com/WeeeeeKdY/lux-code) as a [Magpie](https://usemagpie.ai) agent.

Install it from Magpie's Plugins page (it is listed there under "Unofficial, on GitHub"),
or:

```sh
magpie plugin add lux-code-magpie
```

The agent then shows up on Magpie's **Agents** page like the ones Magpie ships with: pick a
model in its row and Magpie writes it into Lux's config; switching the agent off puts the
config back.

## What it writes

| File | Written |
| --- | --- |
| `~/.lux/agent/models.json` | `providers.magpie` — Magpie's gateway URL, the agent's key, and every model Magpie offers, mapped to Lux's model schema (context window, output limit, images, thinking levels, per-million pricing) |
| `~/.lux/agent/settings.json` | `defaultProvider: "magpie"` + `defaultModel` — the model a new `lux` session starts on |

Everything else in those files is left alone, and what was there before is restored when you
switch the agent off (or pick Lux's own model again).

`/model` inside Lux still switches for that session; the Agents row only decides where a
*new* session starts.

## Why `openai-completions`

Magpie serves `/v1/chat/completions`, `/v1/responses` and `/v1/messages`. Lux (a pi fork)
speaks the first directly, so the provider is registered as an OpenAI-compatible endpoint at
Magpie's `/v1` — the same thing `@weeeeekdy/pi-magpie` does inside Lux itself.

## Brand assets

- `lux-logo.svg` — the mark (viewfinder corners + a linear-gradient light beam, with the 4x4 Pi grid inside), vector source
- `lux-social-banner.svg` / `.png` — GitHub social preview (1280×640)
- `icon.png` — 512×512 raster of the mark (white background)

## License

MIT
