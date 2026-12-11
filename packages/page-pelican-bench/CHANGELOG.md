# Changelog

## 0.2.2

- Persist each model's latest complete pelican artwork alongside its health record, with authenticated on-demand preview and an 8 MiB total storage bound.
- Preserve the last complete artwork when a later scheduled check fails; raw non-artwork output remains transient.

## 0.2.1

- Add retry for one failed model or all retryable results while preserving successful results.
- Add an opt-in scheduled monitor with independent model selection, persistent summaries, and explicit cost confirmation.
- Classify common upstream failures without echoing raw upstream response details.
- Keep the page service waiting through Magpie plugin-host handover and retry transient startup errors.

## 0.1.1

- First native Magpie page release.
- Add model selection, concurrent generation, and isolated HTML/SVG previews.
