# Qwen Token Plan Plus (magpie plugin)

Adds the **Qwen Token Plan Plus** provider to [magpie](https://usemagpie.ai): a
console sign-in taken from a browser, usage per Alibaba account, proactive
routing over accounts linked to their API keys, and image generation.

## Install

```bash
magpie plugin add magpie-qwencloud        # from the registry, once published
magpie plugin add github:DaSh-More/magpie-qwencloud
magpie plugin add ~/projects/magpie-qwencloud   # from a checkout
```

## Sign in

```bash
magpie plugin login qwencloud-token-plan
```

A Chromium window opens on `home.qwencloud.com`. Log in as usual; the plugin
takes the session (cookie + `secToken` + account id) and keeps the account's
browser profile, so the next sign-in of that account is a cookie refresh.

Choose **➕ New account** to add another account, and paste its API key
(`sk-…`) to link inference to that account — the routing then knows each
account's plan remainder and switches before a request is refused.

## What it adds to the provider

- 15 chat models (`/v1/chat/completions`, `/v1/messages`).
- 3 image models (`/v1/images/generations`), generated through the Model
  Studio endpoint (`multimodal-generation/generation`).
- New chat models appear on their own: the vendor's `/models` list is merged
  into the declared catalog, non-chat ids filtered out.
- Usage window (Month, used %, reset time) per account, in magpie's UI and
  `magpie accounts`.

## Routing

```bash
magpie provider set qwencloud-token-plan-plugin routing=usage   # most left first
```

`usage`, `drain` and `pace` use each account's plan remainder, because an
account carries both its API key (inference) and its console session (usage).

## Not included

Video: `wan3.0-video` works on the vendor's native endpoint (task → SUCCEEDED),
but magpie routes `/v1/videos` to Grok/xAI only.

## Tests

```bash
bun test
```
