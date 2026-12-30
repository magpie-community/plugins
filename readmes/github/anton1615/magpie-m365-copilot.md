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
- Output: text, including streaming and OpenAI tool calls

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
  "tenant_id": "84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa",
  "cookies": {
    "ESTSAUTH": { "value": "…", "domain": ".live.com", "path": "/" }
  }
}
```

`refresh_token` is a Microsoft consumer account token for the `copilot.com`
client. `email` and `object_id` identify the account. `object_id` is the
substrate account id used in the ChatHub path. `tenant_id` is optional and
defaults to the consumer substrate tenant shown above. `cookies` is optional:
a jar of long-lived login cookies (`name: {value, domain, path}`; an array of
`{name, value, domain, path}` is also accepted) captured from the browser
sign-in. When Microsoft rejects the refresh token with an expired-grant error
(`AADSTS70000`), the plugin retries sign-in silently with those cookies and
mints new tokens without an OTP code; the cookies are preserved in the returned
`key` bundle.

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
rotating token is spent once. If a refresh token is already expired and the
bundle carries `cookies`, `auth.refresh` (and sign-in verification) falls back
to the cookie-based silent SSO before reporting the sign-in expired. A legacy
`type: "api"` record has no `access` field and asks for a fresh sign-in.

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

### Tool calling

The plugin accepts OpenAI `tools` and `tool_choice` fields. ChatHub does not
have a native tool-call frame, so the plugin injects the function schemas and a
strict JSON reply protocol into the prompt. The model replies with one JSON
object: `{"name":"<tool>","arguments":{...}}` to call a tool, an array of those
for multiple calls, or `{"name":null,"content":"<answer>"}` when no tool is
needed. Tool calls become OpenAI `tool_calls` with `finish_reason:
"tool_calls"`; content envelopes are unwrapped back to normal assistant text.
Streaming requests emit `delta.tool_calls` chunks for calls and one content
chunk for text. Assistant `tool_calls` and `role: "tool"` results are included
in the next request's transcript as `[tool_call ...]` and `Tool
(call_id=...): ...`.

`tool_choice: "none"` omits the tool prompt. `"required"` and a named function
choice are stated in the prompt. Tool replies are buffered before translation,
so a tool-enabled request streams its answer only after the full upstream turn
completes. If the model emits malformed JSON or names a tool outside the
allowed set, the text is returned as ordinary assistant text with
`finish_reason: "stop"`.

The tool rules are placed both before and after the flattened conversation.
The closing reminder restates the JSON contract and requires tool calls for
reporting/advise tools, since long advisor transcripts bury leading rules.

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
- **Tool calls.** Schema injection is prompt-based, not upstream-native. The
  plugin accepts one JSON object or a JSON array of tool calls; malformed or
  unknown-tool JSON is treated as plain text.
- **Cancellation.** Aborting an in-flight request sends a `stop` invocation to
  the hub and closes the WebSocket.

## Upstream capability evidence and limits

This table separates observed behavior from flags that only suggest upstream
features. Evidence comes from this plugin's Chathub request path and free
consumer MSA accounts; it is not an exhaustive audit of Microsoft's backend,
and availability can vary by account, rollout, locale, and request shape.

| Evidence level | Capability | Notes |
|---|---|---|
| Verified working | Text chat and streaming | Through this plugin |
| Verified working | Image input | `UploadFile` + `ImageFile` annotations; single and multiple images |
| Verified working | Prompt-injected tool calls | `src/tools.mjs` translates model JSON to OpenAI `tool_calls`; not a native Chathub frame |
| Verified working | 10-minute turn cap | `deepleo_networking_timeout_10minutes_canmore` |
| Observed | Code interpreter / sandbox | An 8000-number prompt returned `sandbox://mnt/data/integers_1_to_8000.txt`; the plugin returns text only and does not resolve file cards or attachments |
| Verified unavailable in a live test | Web search | A live `m365-copilot/auto` request asking for current web news returned `live web search is currently unavailable`. The accumulator also skips `InternalSearchQuery`, `InternalSearchResult`, `SearchQuery`, `SemanticSerp`, `Suggestion`, `ConfirmationCard`, and related messages, so citations and search metadata are not exposed |
| Flags / meters only, not proof of availability | Search, image generation, memory, enterprise connectors | `optionsSets` contains search flags (`enable_search_result_progress_messages`, `search_result_progress_messages_with_search_queries`), image-generation flags (`enterprise_flux_image`, `flux_v3_image_gen_*`), memory flags (`enable_inferred_memory_read`, `update_memory_plugin`), and enterprise connector/toolbox flags |
| Flags / meters only, not proof of availability | UsageStatus quotas | Meters include `CostQuota` (charged), `TotalTurnUsage` (not charged in the free flow), `ReasoningModelTurnUsage`, `VisionRealTime` 300, `ImageGeneration` 15, and `DeepResearch` 1; a meter is a quota clue, not proof the path is usable through this plugin |
| Not wired by this plugin | Image generation output, deep research mode, realtime vision, non-image file upload | Model `modalities.output` is text-only; no request paths exist for these features |
| Not exposed by this plugin | Memory API | Memory flags exist and probes saw hidden `MemoryUpdate` messages, but there is no dedicated memory API |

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

## Onboarding accounts

The tracked probe tools mint sign-in bundles browserlessly through the Oracle
outlook pool:

- `probe/copilot_login.py` — single-account login with the OTP read by
  `probe/sidecar_code.py`; takes a lease JSON from the Oracle outlook pool.
- `probe/batch_login.py --count N --workers 4` — leases pool mailboxes, logs
  in, broker-exchanges, and saves `records.jsonl` with login cookies.
  `--import` merges those records into magpie's `plugin-auth.json` under
  `flock`.

The probes route through a SOCKS tunnel to memoh-ws, created with
`ssh -fN -D 127.0.0.1:18081 -M -S /tmp/memoh_socks.sock user@memoh-ws`.
`M365_PROXY` defaults to `socks5h://127.0.0.1:18081`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `M365_COPILOT_CONTEXT` | `200000` | Conservative context window reported in model metadata (black-box probe processed a 1M-char prompt) |
| `M365_COPILOT_OUTPUT` | `8192` | Conservative output token limit reported in model metadata (black-box probe completed 5,000 numbered items; 5,500 refused) |

## Development

```sh
bun test
```

## License

MIT. See `LICENSE`.
