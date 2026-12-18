# Monoize provider for Magpie

[简体中文](README.zh.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

Monoize is an AI API gateway written in Rust.
It converts protocols among OpenAI Responses, Chat Completions, Anthropic Messages, and Gemini GenerateContent.
It routes a logical model to multiple upstream Channels and provides an administration console in the same process.

This third-party adapter connects one or more Monoize instances to [Magpie](https://usemagpie.ai/).
Each account uses a Monoize address and an API key.
Magpie uses the OpenCode v1 provider format and its password prompt.
The package also includes an adapter for OpenCode 2.

## Install and sign in

Until the community package is distributed, add the absolute path of this plugin directory:

```bash
magpie plugin add /absolute/path/to/plugin-directory
```

After the community package is accepted and distributed, install it by name or search for `Monoize` on Magpie's plugin page:

```bash
magpie plugin add @magpie-community/opencode-monoize-auth
```

Sign in and refresh the provider:

```bash
magpie plugin login monoize
magpie provider refresh monoize
```

Keep a locally installed directory in place: Magpie loads it directly.
Enter the Monoize address and a Monoize API key when prompted.
For example, use `http://localhost:8080` or `https://monoize.example.com/v1`.
The address can include a deployment path.
The plugin checks the key with `GET /v1/models` before it saves the account.
Magpie stores the key in its plugin authentication store.
After signing in through the app, select **Fetch models** for the Monoize provider.
OpenCode 2 saves the key before model discovery; it does not validate the key during sign-in.
Its terminal interface can show the key while you type.

Repeat the sign-in to add another key or instance.
Refresh the provider's models after you add an account.
Accounts share a model pool under the `monoize` provider.
Magpie routes a model to accounts that list its ID.
Make sure that identical model IDs on different instances refer to interchangeable models.
Select the models on each account in Magpie when they do not.

## Models and requests

The plugin lists the models that each key can access.
It also reads input and output limits from `GET /v1beta/models` when available.
It selects Messages for `claude-*` and Responses for GPT-5, GPT-6, `o` models, and Codex.
Other model IDs use Chat Completions by default.
The model ID also determines the initial reasoning settings, so custom aliases may need adjustment in Magpie.

The plugin declares Chat Completions, Responses, and Messages to Magpie.
Magpie converts Gemini client requests to a declared protocol before forwarding them.
Magpie can pass supported client requests on the declared protocols through.
Monoize still applies the configured routing, conversions, and model restrictions.
The model list can include models that do not support chat.
Select only the models that suit the client and task.

## Balance and limits

Magpie can display the wallet balance through `magpie quota` and its account view.
The balance belongs to the API key's sub-account when enabled; otherwise it belongs to the key's owner.
An unlimited balance is shown as `Unlimited`.
The balance is informational and does not disable an account when it reaches zero.
An active plan or a free model may still allow requests.
The API key balance endpoint does not expose plan usage, so the plugin does not display plan windows.
Use Monoize's dashboard for plan usage and authoritative charges.
