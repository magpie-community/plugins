# tokenplus

[TokenPlus](https://www.tokenplus.cn) in [OpenCode](https://opencode.ai) and
[magpie](https://usemagpie.ai). A project API key signs in; the plugin reads the
project's text models from TokenPlus's `/v1/models` and keeps the full model ids
it returns. Requests go out signed, in the API the agent speaks: OpenAI Chat
Completions, OpenAI Responses, or Anthropic Messages.

**Provider id:** `tokenplus`

## Sign-in

One entry, two steps:

1. **Project API key.** Create one at
   <https://www.tokenplus.cn/workspace/keys> (Add, name it anything — `magpie`
   is a good default) and paste it.
2. **Balance (optional).** Choose **Open a browser to show the balance** to sign
   in to the TokenPlus site in a private Chrome, Edge or Chromium window; the
   plugin keeps that website session only to read the account's fund endpoint.
   Choose **Skip, no balance** to keep just the project key — models and chat
   work all the same, and signing in again later adds the balance.

The project key and the website session are stored apart: the models and chat
keep working when the website session expires, and signing in again restores the
balance.

## Balance

With the browser sign-in, the usage card shows:

- **Credit**: effective credit over total credit, with the percentage left.
  Effective credit is cash plus unused vouchers; total credit is the account's
  recharges plus the vouchers' face value (voided and refunded vouchers left
  out), so a fresh recharge with its gift voucher reads 100%.
- **Cash** and **Vouchers** on their own lines, to check what the credit is made
  of.

## Models

`provider.models` lists what the key can call, page by page, with each model's
context length, input modalities and tool-calling support. An empty or refused
list stays empty; the plugin never fills in ids TokenPlus did not return.

## Tests

```sh
bun test
```

The tests use mocked responses and need no TokenPlus account.
