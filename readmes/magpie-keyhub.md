# magpie-keyhub

**Hierarchical Virtual Key Tree (`kh_...`) on top of a single Magpie Root Key — built as a zero-dependency Magpie Page Plugin + CLI.**

[Live Interactive Demo (GitHub Pages)](https://correctroadh.github.io/magpie-keyhub/) · [Interactive Demo Fullscreen](https://correctroadh.github.io/magpie-keyhub/demo/) · [Magpie](https://usemagpie.ai)

---

## Why `magpie-keyhub`?

[Magpie](https://github.com/yetone/magpie) already handles multi-provider AI accounts, routing pools, usage dashboards, and request logs cleanly. The missing piece for teams and multi-project setups is **structured API key management**:

- Creating 20+ flat Magpie Gateway Keys clutters Magpie's UI and has no group hierarchy.
- Magpie's built-in Native Issuer is capped at a 1-level parent-child tree and a 30-day maximum TTL.
- Putting a heavyweight gateway (like LiteLLM) in front of Magpie duplicates providers, databases, and UI.

**`magpie-keyhub` v0.2 takes the cleanest possible architecture**:

```text
Client / Service / Eval (Bearer kh_...)
   │
   ▼  KeyHub loopback proxy (/v1/*, /v1beta/*)
      • Validates Virtual Key Tree (Root → Group → Sub-group → Key)
      • Enforces hierarchical budgets, model allowlists, aliases, TTL & concurrency
      • Swaps auth header to the single upstream Magpie Root Key ("keyhub")
      • Zero-copy streams SSE/JSON without altering messages (preserves KV Cache)
      • Appends immutable billing record to ledger.jsonl
   ▼
Magpie (127.0.0.1:3425)  ← only 1 clean Gateway Key ("keyhub") in Magpie!
```

## Features

- **Single Upstream Magpie Root Key**: Create one dedicated `keyhub` key in Magpie (or bind any existing Magpie Gateway Key as a Root) so Magpie stays completely clean.
- **Arbitrary-Depth Virtual Key Tree**: Organize `Root → Group → Sub-group → Virtual Key (kh_...)` with Magpie-native expandable `.list`/`.row` tree UI — no duplicate Overview, flat Keys, Requests, or Pools tabs that Magpie already has.
- **Hierarchical Policy & Budget Inheritance**: Model allowlists intersect down the tree, aliases override cleanly, concurrency takes the strictest bound, pausing any ancestor group immediately pauses all descendants, and budgets are checked at every level (`key → parent groups → root`).
- **Permanent or TTL Keys + Custom Secret Import**: Issue fresh `kh_...` keys with permanent validity or TTL (`24h`, `7d`, `90d`), rotate in place, or optionally import a custom secret during migration.
- **Immutable Billing Ledger (`ledger.jsonl`)**: Every request stamps `{ keyId, groupIds, rootId, owner, purpose }` at call time, so moving a key between groups never rewrites historical spend.
- **Zero-Copy Streaming Proxy**: Supports OpenAI (`Authorization: Bearer`), Anthropic (`x-api-key`), and Gemini (`x-goog-api-key` / `?key=`) paths under `/v1/*` and `/v1beta/*` with zero payload mutation when no alias rewrite is triggered.
- **Zero Dependencies & Auto Auth Reuse**: Pure Node.js >= 20 / Bun standard library. Automatically reuses Magpie's own Admin Key and Root Key from `<configDir>/caller-keys.json` server-side — no duplicate credentials required.

## Install in Magpie

```sh
magpie plugin add magpie-keyhub
```

Works in both **Magpie Desktop** and **`magpie web`** (including K3s deployments — Magpie automatically reverse-proxies the plugin's UI under its own auth via `window.magpie.service`).

By default, KeyHub binds to `127.0.0.1:3517`. To accept `/v1/*` inference traffic from LAN / K3s pods while keeping the `/api/*` control plane strictly loopback-only, enable `listenLan: true` in the plugin options (or pass `--lan` to `serve`).

## Local Preview (Mock Mode)

Try it locally without a running Magpie instance:

```sh
npx magpie-keyhub serve --mock
# Open http://127.0.0.1:3517/
```

## CLI Usage

```sh
# 1. Check status (auto-discovers Magpie Admin Key from caller-keys.json when run locally)
magpie-keyhub status

# 2. Initialize the dedicated "keyhub" Root Key in Magpie
magpie-keyhub root init --name keyhub

# 3. Create nested groups with shared budgets & model allowlists
magpie-keyhub groups create "Reader" --slug reader --models codex/gpt-6.3-astra --budget 100 --period week
magpie-keyhub groups create "Eval" --slug reader-eval --parent reader --purpose eval --budget 20 --period week

# 4. Create a virtual key (kh_...) and write directly to .env (never prints plaintext secret to stdout)
magpie-keyhub keys create reader-k3s --group reader --purpose prod --write-env ~/Code/reader/.env
magpie-keyhub keys create bench-1 --group reader-eval --ttl 24h --write-env .env

# 5. Rotate, pause, or resume keys & groups
magpie-keyhub keys rotate <key-id>
magpie-keyhub groups off reader-eval
magpie-keyhub groups on reader-eval

# 6. Run standalone proxy + UI (optional --lan exposes /v1/* only; /api/* stays 127.0.0.1-only)
magpie-keyhub serve --port 3517 --lan
```

## Development & Testing

```sh
npm test              # Run unit, Tree/Ledger, streaming proxy, CORS/CSP & CLI tests
npm run start:mock    # Launch local UI with seeded mock tree
npm run build:pages   # Sync static UI to docs/demo/ for GitHub Pages
```

## License

MIT
