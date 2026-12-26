# magpie-m365-copilot

Microsoft 365 Copilot for the magpie gateway. This provider plugin exposes the
consumer `copilot.com` account as an OpenAI-compatible provider with text and
image input.

The plugin speaks the same HTTP and WebSocket protocol as the `copilot.com` web
client. It needs no browser at request time.

- Provider id: `m365-copilot`
- Display name: Microsoft 365 Copilot
- Models: `m365-copilot/auto`, `m365-copilot/quick`, `m365-copilot/thinking`
- Input: text and images
- Output: text, including streaming

## Requirements

- A magpie gateway that supports provider plugins.
- A Microsoft consumer account with access to Microsoft 365 Copilot.
- Network access to `login.microsoftonline.com` and `substrate.office.com`.
- No npm dependencies. The plugin runs in magpie's Bun runtime.

## Install

Install straight from GitHub:

```sh
magpie plugin add github:anton1615/magpie-m365-copilot
magpie plugin autoupdate github:anton1615/magpie-m365-copilot on
```

Or point magpie at a local checkout:

```sh
magpie plugin add /path/to/magpie-m365-copilot
```

Confirm that magpie loads the provider and its models:

```sh
magpie plugin list
magpie provider show m365-copilot
magpie provider test m365-copilot
```

## Sign-in bundle

The plugin signs in with a Microsoft account refresh token. The sign-in bundle
is one JSON object:

```json
{
  "refresh_token": "refresh-token-from-sign-in",
  "email": "user@example.com",
  "object_id": "00000000-0000-0000-0000-000000000000",
  "tenant_id": "84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa"
}
```

`refresh_token` is a Microsoft consumer account token for the `copilot.com`
client. `email` and `object_id` identify the account. `object_id` is the
substrate account id used in the ChatHub path. `tenant_id` is optional and
defaults to the consumer substrate tenant shown above.

Import the bundle through the `m365-copilot` sign-in method. magpie stores the
exchange result as an OAuth record and renews it before expiry:

```json
{
  "m365-copilot": {
    "type": "oauth",
    "access": "substrate-access-token",
    "refresh": "refresh-token-from-sign-in",
    "expires": 1767139200000,
    "key": "{\"refresh_token\":\"refresh-token-from-sign-in\",\"email\":\"user@example.com\",\"object_id\":\"00000000-0000-0000-0000-000000000000\",\"tenant_id\":\"84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa\"}",
    "accountId": "00000000-0000-0000-0000-000000000000",
    "metadata": {
      "email": "user@example.com",
      "oid": "00000000-0000-0000-0000-000000000000",
      "tenant": "84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa"
    }
  }
}
```

During sign-in, the plugin exchanges the refresh token and checks
`UsageStatus`. Microsoft rotates the refresh token on each exchange. The plugin
declares `auth.refresh`, `auth.refreshLead` (10 minutes) and `auth.rotating`.
magpie calls `auth.refresh` before the access token expires, from its background
keep-alive or before a request, models or usage read, and saves the returned
`access`, `refresh`, `expires`, `key` and `metadata` atomically. The loader uses
the saved `access` token and never exchanges the refresh token itself, so a
rotating token is spent once. A legacy `type: "api"` record has no `access`
field and asks for a fresh sign-in.

## Models

| Model id | Upstream `tone` | Web UI label |
| --- | --- | --- |
| `m365-copilot/auto` | `Magic` | Auto |
| `m365-copilot/quick` | `Chat` | Quick response |
| `m365-copilot/thinking` | `Reasoning` | Think deeper |

The three ids mirror the consumer web client's routing modes. The plugin sends
the same `tone` values as the web client. The service accepts all three modes
and answers, but there is no measured evidence that they route to different
backend models. Quota usage and response metadata did not differ across modes.
Treat the ids as UI routing modes, not as distinct model versions.

## Usage

List models through the gateway:

```sh
curl -s "$MAGPIE_URL/v1/models" \
  -H "Authorization: Bearer $MAGPIE_KEY"
```

Send a chat request:

```sh
curl -s "$MAGPIE_URL/v1/chat/completions" \
  -H "Authorization: Bearer $MAGPIE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "m365-copilot/auto",
    "messages": [
      { "role": "user", "content": "Reply with exactly: OK" }
    ]
  }'
```

Streaming uses the standard OpenAI SSE format:

```sh
curl -N -s "$MAGPIE_URL/v1/chat/completions" \
  -H "Authorization: Bearer $MAGPIE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "m365-copilot/quick",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Count from 1 to 5." }
    ]
  }'
```

### Image input

Send an OpenAI content array with an `image_url` part. The part can be a
`data:` URL, or an HTTP(S) URL that the plugin fetches and converts to a data
URL.

```sh
curl -s "$MAGPIE_URL/v1/chat/completions" \
  -H "Authorization: Bearer $MAGPIE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "m365-copilot/auto",
    "messages": [
      {
        "role": "user",
        "content": [
          { "type": "text", "text": "Name the colors." },
          { "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }
        ]
      }
    ]
  }'
```

Each image is uploaded with `POST /m365Copilot/UploadFile`. The returned
`docId` is attached to the chat message as `imageUrl` and an `ImageFile`
annotation. Multiple images in one user message are supported. Images from
earlier turns are not resent. The prompt shows `[image N omitted]` in their
place.

## Behaviour and limits

- **Stateless transcript.** Every OpenAI request is flattened into one
  `System:` / `User:` / `Assistant:` transcript and sent in a fresh Copilot
  conversation. A single user message is sent verbatim. An image-only user
  message gets the text `Describe the image.`.
- **Images.** `data:` URLs pass through. HTTP(S) images are fetched with a
  15 MiB limit and must have an image MIME type.
- **Quota.** A free consumer account has a `CostQuota` budget of 50 per day,
  reset at midnight UTC. The usage hook reports `CostQuota` and
  `TotalTurnUsage` from `GET /m365Copilot/UsageStatus`. Each chat turn spends
  quota.
- **Concurrency.** The plugin uses `maxConcurrency: 1` per account.
- **Errors.** Upstream `InvalidRequest`, `InvalidSession`,
  `UnauthorizedRequest`, `OutOfCredits`, `MeteringOutOfCredits`, and throttling
  responses map to HTTP 400, 401, 403, 429, and 429. Quota exhaustion returns
  429 so magpie can rotate to another account. A `ChallengeProofRequired`
  response, which is the browser Turnstile gate, maps to HTTP 403.
- **Turn timeouts.** A turn may keep streaming for up to 10 minutes. Three
  minutes without a progress frame fails it as `turn_timeout`; SignalR pings do
  not count as progress.
- **Cancellation.** Aborting an in-flight request sends a `stop` invocation to
  the hub and closes the WebSocket.

## Multiple accounts

Add extra accounts as `m365-copilot#<slot>` entries in `plugin-auth.json`, each
as an OAuth record. magpie runs each request in the selected account scope and
serializes renewal per account under its `plugin-auth.json.renew-*` lock, so
concurrent requests cannot spend the same rotating refresh token twice.

Distribute requests by remaining quota:

```sh
magpie provider set m365-copilot routing=usage
```

Pin a request to one account:

```sh
-H "X-Magpie-Account: <object_id>"
```

Check which account served a request with `magpie usage --csv` or
`GET /v1/magpie/quotas`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `M365_COPILOT_CONTEXT` | `200000` | Conservative context window reported in model metadata (black-box probe processed a 1M-char prompt) |
| `M365_COPILOT_OUTPUT` | `8192` | Conservative output token limit reported in model metadata (black-box probe completed 5,000 numbered items; 5,500 refused) |

## Development

```sh
bun test
```

The suite has 29 offline tests. They use a fake `fetch` and WebSocket and cover
credential parsing, prompt flattening, image resolution, request and URL
building, the streaming answer accumulator, error mapping, model metadata and
tone mapping, OAuth-refresh renewal, a stale 401 left for magpie to renew, SSE
streaming, and usage windows.

### Files

| Path | Purpose |
| --- | --- |
| `index.mjs` | Magpie plugin hooks: config, provider models, auth, OpenAI response shaping |
| `src/api.mjs` | Token exchange, `UploadFile`, SignalR chat, usage |
| `src/creds.mjs` | Auth bundle parsing and formatting |
| `src/prompt.mjs` | OpenAI messages to Copilot prompt and image attachments |
| `src/models.mjs` | Model rows and tone mapping |
| `tests/plugin.test.mjs` | Offline tests |
| `GLOSSARY.md` | Protocol and plugin terms |
| `docs/adr/0001-stateless-transcript-and-image-upload.md` | Transcript and image pipeline decisions |
| `docs/adr/0002-magpie-managed-oauth-renewal.md` | Host-managed OAuth renewal decision |

## License

MIT. See `LICENSE`.
