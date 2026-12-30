# ImageFlow for Magpie

[![CI](https://github.com/ArvinChen9539/magpie-imageflow/actions/workflows/ci.yml/badge.svg)](https://github.com/ArvinChen9539/magpie-imageflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ArvinChen9539/magpie-imageflow)](https://github.com/ArvinChen9539/magpie-imageflow/releases/latest)

**English** · [简体中文](README.zh-CN.md)

A screenshot can travel with every follow-up request in a long conversation. ImageFlow shows how often that happens, how much data the images add, and what you could save by dropping older images or compressing them. It runs inside the [Magpie](https://github.com/yetone/magpie) gateway and **leaves requests unchanged by default**.

![ImageFlow dashboard with image counts, payload size before and after processing, traffic trends and image sources](docs/screenshots/overview-en.png)

ImageFlow follows Magpie’s language as you switch. Chinese locales use Simplified Chinese; all other languages use English. Screenshots use synthetic data, not production traffic or benchmark results.

## Installation

Use a version of Magpie with gateway hooks and plugin pages. Install this third-party plugin from GitHub:

```sh
magpie plugin add github:ArvinChen9539/magpie-imageflow
```

For a specific release, download the **magpie-imageflow-X.Y.Z.zip** asset from [Releases](https://github.com/ArvinChen9539/magpie-imageflow/releases), extract it and run `magpie plugin add /absolute/path/to/magpie-imageflow`. Keep that directory in place. Choose **one** installation method. No npm dependencies, API key or external analytics service are required.

1. Open **ImageFlow** in the sidebar. Reopen the Magpie window if needed.
2. Send an image through the gateway, then click **Refresh**. The dashboard starts with new requests; it does not scan old conversations.
3. Filter by date, agent, provider or model. Open **Simulation** to compare options before changing a request.

## Compare policies

![Policy simulation comparing retained images, Base64 traffic and savings from omission versus compression](docs/screenshots/simulation-en.png)

| Option | What changes |
| --- | --- |
| Observe (Observe) | Measures traffic without rewriting requests. Simulations are estimates, not actual savings. |
| Batch omission | Removes the oldest eligible history images first. The coding preset allows 6 images and 3 MiB of Base64 data, dropping 3 at a time when either limit is exceeded. |
| Compression | Off by default. Re-encodes eligible retained images from their first send, not after a turn threshold. It reduces bytes, not image count. |

The **Compress images** switch applies to all presets. The **UI design** preset, including provider overrides, also requires **Also compress images for UI design**. The overview includes earlier compression within the selected period. The **Compression only** simulation is shown even when compression is off.

**Omit without compressing:** select **Optimize**, leave **Compress images** unchecked and select **Custom**. For example, set the batch to 5, the history limit to 10 and the size limit to 0 to omit the oldest five when the 11th eligible image arrives. Zero disables that limit; setting both limits to zero disables omission. First-turn user images and current-turn images are protected from **omission**, not necessarily compression.

To start with one provider, open **Settings**, set the default to **No changes**, add a provider override, select **Optimize** and save. Rules match the requested model prefix, not the final route. Use **Observe** to stop rewriting, or disable the plugin under Magpie’s installed plugins.

Compression requires Python 3 with Pillow available to Magpie. Check with `python3 -I -c "import PIL"` (use `python` on Windows). PNG, JPEG and WebP are supported. Failed, timed-out or larger encodings keep the original. For fine text or pixel comparisons, use the lossless document or original comparison preset. Changing policies mid-conversation may affect prompt caching.

## Reading the numbers

![Prompt cache analysis with cached input tokens, hit rates and comparisons across consecutive requests](docs/screenshots/impact-en.png)

- **Counts** are occurrences. The same image in three requests counts three times. Image size refers to decoded bytes; traffic measures only the Base64 payload before and after this plugin. Magpie can still apply its own model limits afterwards. This is not a wire-byte or cost estimate.
- **Prompt cache** figures use successful responses with explicit cache usage. Missing fields are not zero hits. The hit rate is total cached input tokens divided by total input tokens. A drop alongside an image change does not establish causation.
- **Coverage** includes common inline images and tool results in Responses, Chat Completions, Anthropic Messages and Gemini requests marked `local` or `magpie-key`. Requests that bypass gateway hooks are invisible. Remote images are not fetched.

## Local data

The hooks inspect request content and response usage in memory. ImageFlow does not upload analytics or store image files, message text, session IDs or image fingerprints on disk. It keeps up to 128 short-lived comparison entries in memory and does not compare requests more than five minutes apart.

The most recent 2,000 image-bearing request summaries within 30 days are kept in `~/.cache/magpie-visionflow/visionflow.sqlite`. The dashboard reads a generated `page/metrics.js`. People with access to the Magpie management page may see statistics, including agent and model names. **Clear statistics** clears statistics on the next local request.

## Development and releases

Use Node.js 22.13+ and Bun. Tests use synthetic fixtures and temporary directories. Run from the repository root in a Python 3.13 environment:

```sh
python -m pip install Pillow==12.2.0
npm test
bun test tests
python scripts/package.py
```

Pull requests and pushes to `main` run both test suites on Linux and Windows and load the packaged hooks. To publish, bump `version` in `package.json` to a new stable `X.Y.Z` and push to `main`. After checks pass, GitHub Actions creates the tag, release ZIP and SHA-256 checksum. Existing tags are never overwritten. This project is not published to npm.
