# Pollinations for magpie and OpenCode

[Pollinations](https://pollinations.ai) as a provider plugin for magpie and OpenCode. The plugin signs in with a Pollinations secret key or a device code, discovers the live OpenAI-compatible text models, shows the Pollen wallet balance, and lists usage.

Provider id: `pollinations`.

[![npm version](https://img.shields.io/npm/v/%40sterra-mind/magpie-pollinations)](https://www.npmjs.com/package/@sterra-mind/magpie-pollinations)

## Install

```sh
# From npm
magpie plugin add @sterra-mind/magpie-pollinations

# From GitHub
magpie plugin add github:sterraMind/magpie-pollinations
```

After adding the plugin, sign in from the provider page in magpie. The model list loads automatically once signed in.

## Sign in

1. In magpie, add this plugin and open the provider's sign-in page.
2. Choose **Device code (recommended)** and confirm the short code in the browser page that opens, or choose **Secret key** and paste an `sk_` key from https://enter.pollinations.ai/keys.
3. Models appear automatically after sign-in.

The device flow uses Pollinations' own publishable client id; no client secret is embedded.

For the balance panel to fill in, the key needs the read-only `account:usage` permission. Keys created through the device flow ask for the `profile usage` scope; a pasted key must already carry that permission. A key with only a pollen budget still works for generation, but the plugin then shows only the budget balance.

## What it does

- **Two ways to sign in.** Paste a secret key (`sk_...`), or use the device code flow. No client secret is embedded.
- **Live models.** Reads `GET /models` and keeps every text model that serves `/v1/chat/completions`. Model ids keep their full `publisher/model` form, so models from different publishers never collide. Cost and context limits come from the vendor's own catalog.
- **Wallet balance.** Publishes total Pollen plus separate Quest and paid buckets when the key has the `account:usage` permission. The figure is a prepaid-wallet balance, so magpie's router can prefer accounts with more credit left.
- **Usage.** Reads account usage and reports each call to magpie, with token counts and the cost Pollinations assigned.
- **Free badge means zero price, not "quest-spendable".** A model is only marked free when its input, output and cache prices are all zero — that is, when a call costs nothing. A model that bills in Pollen carries no free badge, whatever wallet pays it.

## Pricing

Pollinations prices models in Pollen per token. The plugin converts the vendor's per-token figure to magpie's per-million-token cost. `1 Pollen ≈ 1 USD`; see the [Pollen FAQ](https://github.com/pollinations/pollinations/blob/main/enter.pollinations.ai/POLLEN_FAQ.md).

## Quests and check-in

Quest completion happens on the server as the account uses models. Claiming a reward is dashboard-only: https://enter.pollinations.ai/quests. Pollinations publishes no API for claiming, so this plugin does not implement a daily check-in and never shows a check-in control in magpie.

## Repository layout

The plugin package sits at the repository root, which is what `magpie plugin add github:sterraMind/magpie-pollinations` needs. `docs/` holds the API contract, auth flow, architecture, publishing record, test report, and the registry entry draft.

## Development

```sh
bun run test
```

The test script names the four test files explicitly. A bare `bun test` from the repository root would also collect the test files that live under `.drafts/` — local research material that git ignores but bun does not — so the repository's own suite runs through the explicit script.

Tests use a mock `fetch` and never touch the network.

## License

MIT