# FennoAPI for Magpie and OpenCode

**English** · [简体中文](README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/fennoapi-magpie)](https://www.npmjs.com/package/fennoapi-magpie)
[![License](https://img.shields.io/github/license/fennoai/fenno-magpie-plugin)](https://github.com/fennoai/fenno-magpie-plugin/blob/main/LICENSE)
[![Magpie Plugin](https://img.shields.io/badge/Magpie-plugin-111827)](https://usemagpie.ai/docs/plugins#overview)

Use a FennoAPI key in [Magpie](https://usemagpie.ai/) and OpenCode to automatically discover the chat models available to your account, route each model to the matching API protocol, and track your wallet balance, subscription allowance, and key limits in Magpie. The plugin connects to `https://api.fenno.ai` by default. [Create or copy a FennoAPI key](https://api.fenno.ai/keys?utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en).

## 🚀 Fenno AI Coding Plans — ~85% Off Pay-As-You-Go, Up to 93% Off Subscriptions

Running Codex, Claude Code, Cline, or OpenCode every day? Connect frontier coding models with a single Fenno API key, built-in prompt cache optimization, and predictable spend.

- **One key, 17 curated coding models across 3 platforms.** Dedicated pools covering OpenAI GPT-6.3 / 6.2 / 6.1 / 6 / 5.6 + `codex-auto-review`, xAI Grok 4.7 / 4.6 / 4.5, and DeepSeek V4 — with automatic protocol routing in Magpie.
- **Personal plans start at USD 19.99/month, saving up to 93%.** Start with **Mini** (USD 19.99 / 30 days, ~$200 monthly credit, **90% off**), or scale to **Solo** (USD 47.99 / ~$500, **90.4% off**), **Studio** (USD 199.99 / ~$2,800, **92.9% off**), and **Organization** (USD 499.99 / ~$7,300, **93.2% off**). No auto-renewal by default; opt into recurring monthly/quarterly billing to save an extra **5%–10%**. Proportional refunds are supported for unused plan credit.
- **Pay-as-you-go balance (~85% off) that never expires.** Prefer no monthly cycle? Top up at **1 USD = $6.8 in platform credit** (~**85.3% off** the 1:1 nominal baseline). Balance never expires and can be combined alongside a subscription to absorb usage spikes.
- **Referral rewards.** Invite teammates or friends to earn **15%** tier-1 and **5%** tier-2 [referral rebates](https://api.fenno.ai/coding-plan?tab=offers&utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en).

| Platform | Available Models (17) | Channel & Caching Highlights |
| --- | --- | --- |
| **OpenAI (10)** | `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-sol`, `gpt-5.6-sol`, `gpt-5.6-terra`, `codex-auto-review` | `coding-plan` dedicated pool; 30-min prompt cache (cached reads as low as 5%–10% of input rate) |
| **xAI Grok (4)** | `grok-4.7`, `grok-4.7-build-fast`, `grok-4.6`, `grok-4.5` | `coding-plan` dedicated pool; free cache writes |
| **DeepSeek (3)** | `deepseek-v4-pro`, `deepseek-v4-flash`, `deepseek-v4-1-flash` | `deepseek` dedicated pool; free cache writes, cached reads as low as 2%, 1× base rate outside weekday peak hours (CST) |

**[Explore Coding Plans →](https://api.fenno.ai/coding-plan?utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en)**　｜　**[Top Up Balance →](https://api.fenno.ai/register?redirect=%2Fpurchase%3Ftab%3Drecharge&utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en)**　｜　**[Get API Key →](https://api.fenno.ai/keys?utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en)**

<sub>Discounts are calculated against a nominal 1 USD = $1 API credit baseline. DeepSeek weekday peak hours (09:00–12:00 and 14:00–18:00 Asia/Shanghai) bill at 2×. Model availability, pricing, and refund terms are subject to the current console catalog and plan terms.</sub>

[Magpie](#magpie) · [Usage and accounts](#usage-and-accounts) · [Install from GitHub or local](#install-from-github-or-a-local-directory) · [OpenCode](#opencode)

## Magpie

Install the plugin from npm and sign in. Paste your FennoAPI key when prompted.

```sh
magpie plugin add npm:fennoapi-magpie
magpie plugin login fennoapi
```

Refresh the model list to see which models your key can access.

```sh
magpie provider models fennoapi
```

In Magpie’s model picker, select a model under **FennoAPI** and assign it to a client such as Codex or Claude Code.

On macOS, if you installed only the desktop app, replace `magpie` in these commands with `/Applications/magpie.app/Contents/MacOS/magpie`.

If your npm mirror returns a 404 during Magpie’s security advisory check, run `magpie plugin registry https://registry.npmjs.org/` and retry the install. Run `magpie plugin registry default` afterward to restore Magpie’s default registry selection.

### Usage and accounts

- Open **Usage** in Magpie or run `magpie quota fennoapi` to check your wallet balance, subscription usage, or key limits. The details depend on how your key is billed.
- To add another key, run `magpie plugin login fennoapi` again. Magpie saves each account separately, and the plugin loads the models available to each key.
- If sign-in reports that no chat models are available, check your key’s group, subscription status, and model permissions on the [API keys page](https://api.fenno.ai/keys?utm_source=magpie&utm_medium=oss&utm_campaign=fenno_magpie_plugin&utm_content=readme_en).

The plugin displays errors and usage labels in Chinese when Magpie’s language is Chinese and in English for all other languages. Refresh **Usage** after switching languages. Custom plan names appear as configured in FennoAPI.

### Install from GitHub or a local directory

To install from GitHub, use the following command, then sign in and refresh the model list as described above.

```sh
magpie plugin add github:fennoai/fenno-magpie-plugin
```

For a local installation, clone the repository or extract the ZIP archive. Run `magpie plugin add .` in the directory containing `package.json`, then sign in and refresh the model list. Keep the directory in place because Magpie loads the plugin directly from it.

## OpenCode

Clone the plugin repository.

```sh
git clone https://github.com/fennoai/fenno-magpie-plugin.git
```

Add the entry for your version of OpenCode to the `plugin` array in `opencode.json`. Replace the example path with the absolute path to your clone and keep any existing plugins. Error messages follow your system language.

### OpenCode 2.x

Point OpenCode to the plugin directory.

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin"]
}
```

Run the following command and paste your FennoAPI key when prompted. You can also set the `FENNO_API_KEY` environment variable before starting OpenCode.

```sh
opencode auth login fennoapi --method key
```

Run `opencode models` and look for model IDs starting with `fennoapi/`.

### OpenCode 1.x

Point OpenCode to the `index.mjs` entry file.

```json
{
  "plugin": ["file:///absolute/path/fenno-magpie-plugin/index.mjs"]
}
```

Set `FENNO_API_KEY` in the environment where you start OpenCode. Run `opencode models fennoapi` to list available models. Restart OpenCode after changing the key.
