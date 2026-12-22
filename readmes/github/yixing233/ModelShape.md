# ModelShape

[简体中文](README.zh-CN.md) · [Magpie](https://github.com/yetone/magpie) · [Dubias](https://github.com/Ikaleio/dubias) · [ModelPrism HuePrint](https://github.com/SoraStr/ModelPrism)

Magpie LLM identity verification page plugin **ModelShape** v0.2.0 samples a selected model through Magpie. Choose **Dubias numeric fingerprinting** or the built-in **[ModelPrism HuePrint](https://github.com/SoraStr/ModelPrism)** spectral fingerprint method. It presents candidate rankings and verification reports, tracks Dubias reference bank updates and recently added/updated models, displays Magpie vendor icons, saves local history, and exports JSON. Supports OpenAI Responses, OpenAI Chat Completions, Anthropic Messages, and Google Gemini `generateContent` requests. Rankings are investigative evidence, not proof of model identity.

Derived from MIT-licensed [KaranocaVe/magpie-fingerprint](https://github.com/KaranocaVe/magpie-fingerprint). Compatibility keys (`MAGPIE_FINGERPRINT_*` environment variables, the `magpie-fingerprint` default data directory, and the `magpie-fingerprint/v1` export schema) are preserved. Vendored components and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Features

- Dual detection methods with a stable, jump-free layout when switching between **Numeric fingerprint** (3 challenges) and **ModelPrism HuePrint** (Quick: 30 English requests, Standard: 60 English & Chinese requests).
- Unified reference bank status bar: shows offline metadata (model count, build date, downloaded status), explicit **Check updates** (fetching `bundle.json` only), update previews, and recently added/updated models (`reference-update.json`).
- 37 bundled Magpie vendor/model SVGs (`web/vendor/provider-icons/`) matched model-first across results, model picker, reference chips, and history rows.
- Structured About view, simplified top bar, live sample counts, cancellation, route provenance, local history, and JSON export.
- Magpie page bridge for host theme and language changes, keyboard navigation, and narrow-screen layouts.

## Install

Requires Magpie with `page.service` support. Magpie manages the Bun plugin runtime.

- **Plugins › Discover**: Search for **ModelShape** in Magpie and click Install.
- **CLI (GitHub)**:

```sh
magpie plugin add github:yixing233/ModelShape
```

- **Local checkout** (from a folder containing `package.json`, `dist/`, and `page/`):

```powershell
# PowerShell
magpie plugin add (Resolve-Path .).Path
```

```sh
# POSIX
magpie plugin add "$PWD"
```

Open **ModelShape** under **Plugins**, or choose **Check with ModelShape** from a provider's menu (Chinese: **使用 ModelShape 检测**).

Defaults:

- Service: `http://127.0.0.1:4398`
- Data: `<XDG_CONFIG_HOME or ~/.config>/magpie/magpie-fingerprint`
- Magpie gateway: `http://127.0.0.1:3425`

## Development

Run these commands from the repository root with Bun 1.4.2+:

```sh
bun install --frozen-lockfile
bun run check
```

`bun run check` type-checks the source, builds `dist/` (`dist/ui/`, `dist/plugin.js`, `dist/cli.js`), and runs the test suite. Use `bun run dev` for the development server and `bun start` to run the built package.

See [integration.md](integration.md) for options, gateway authentication, `magpie web`, environment variables, and local reference sources.

## Privacy & Limits

Opening or refreshing the page never downloads reference data. Only explicit **Download reference data** or **Check updates** actions contact the Dubias reference source (`https://lm.ikale.io/data/`, fallback `https://cdn.jsdmirror.com/npm/lmfpd-data@latest/`). Those hosts see the client's IP address; requests carry no provider credentials, model IDs, prompts, or replies. HuePrint uses its bundled reference library and makes no external reference requests. Neither report proves provider identity or authenticates a model.

## License

MIT licensed. Third-party notices and upstream attributions are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
