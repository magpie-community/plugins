# magpie-breeze-blue

## 1. What it is

`magpie-breeze-blue` is a [Breeze Blue](https://breezeblue.ai/) TTS provider plugin for Magpie. It turns Magpie gateway's OpenAI-compatible `POST /v1/audio/speech` requests into Breeze's [`/v1/text-to-speech/{voice_id}`](https://docs.breezeblue.ai/api-reference/text-to-speech/convert-text-to-speech) requests, and shows the Breeze balance on Magpie's provider card and usage through `auth.usage`.

- provider id: `breeze`
- display name: `BreezeBlue`
- models: listed from Breeze's `/v1/models` (currently `breeze-tts-2` and `breeze-tts-2-multilingual`), each with `text` input and `audio` output; falls back to the `breeze-tts-2` declaration when there is no API key or the vendor list cannot be read (request failure, non-2xx, unparsable or empty payload)
- UI copy: `en` / `zh` / `zh-TW` / `ja` / `de`, falling back to English
- network targets: `https://api.breeze.blue` and `https://breezeblue.ai` (sign-in and daily check-in)
- icon: `magpie.icon` points to BreezeBlue's official `https://breezeblue.ai/favicon.png`; it is not bundled here. The icon belongs to BreezeBlue; remove the field or use your own icon if the vendor objects.
- README languages: `README.md` (English), `README.zh-CN.md`, `README.zh-TW.md`, `README.ja.md`, `README.de.md`

## 2. Installation

Run this in the project folder:

```bash
magpie plugin add ./            # local folder
# or after publishing: magpie plugin add magpie-breeze-blue
magpie plugin login breeze
```

Pick **Breeze API key** to use speech only, and enter your [Breeze API key](https://docs.breezeblue.ai/authentication) (`brz_…`). To claim the daily credits too, pick **Breeze account (model + daily check-in)** and enter the account email, its password, and the API key. The password is used once to open a Breeze web session and is not stored; Magpie keeps the API key, the email and that session cookie, and nothing is written into this project. See 4.3 for the account risk disclaimer.

## 3. Using `/v1/audio/speech`

Magpie's gateway listens on `http://127.0.0.1:3425` by default. `breeze/breeze-tts-2` is declared audio-only, so it does not appear in `/v1/models` or Magpie's chat model picker; `/v1/audio/speech` still resolves it by `provider/model`. The body is OpenAI TTS-compatible:

```json
{
  "model": "breeze/breeze-tts-2",
  "input": "Good night.",
  "voice": "voc_...",
  "response_format": "mp3",
  "instructions": "Say it softly.",
  "speed": 1.05
}
```

`voice` must be a real [Breeze voice id](https://docs.breezeblue.ai/api-reference/voices/list-voices) (`voc_…`) in your account; this project hardcodes no user's voice.

The matching `curl`:

```bash
curl http://127.0.0.1:3425/v1/audio/speech \
  -H 'content-type: application/json' \
  -d '{"model":"breeze/breeze-tts-2","input":"Good night.","voice":"voc_...","response_format":"mp3","instructions":"Say it softly.","speed":1.05}' \
  --output out.mp3
```

### 3.1 Parameters

| Field | Required | Default | Notes |
| --- | --- | --- | --- |
| `model` | yes | — | Model id, e.g. `breeze/breeze-tts-2-multilingual`; a `provider/` prefix is ignored and the remaining id is sent as Breeze's `model_id` |
| `input` | yes | — | Text to read; a blank string returns 400 |
| `voice` | yes | — | Breeze voice id, e.g. `voc_...`; URL-path encoded |
| `response_format` | no | `mp3` | See 3.2 for the mapping; unknown values use `mp3` |
| `speed` | no | `1` | Clamped to 0.5–2; not sent when 1 |
| `instructions` | no | not sent | Tone or emotion instructions |
| `language_code` | no | `zh` | Breeze extension, two-letter ISO 639-1 code |
| `model_id` | no | from `model` | Breeze extension; overrides `model` |
| `guidance_scale` | no | `1` | Breeze extension, clamped to 1–10; not sent when 1 |
| `use_speaker_boost` | no | `false` | Breeze extension; sent only when `true` |

`voice_settings` appears in the Breeze request body only when `speed`, `guidance_scale`, or `use_speaker_boost` has a non-default value.

### 3.2 Format mapping

| `response_format` | Breeze `output_format` |
| --- | --- |
| `mp3` | `mp3` |
| `wav` | `wav_24000` |
| `opus` | `opus` |
| `aac` | `aac_24000_128` |
| `flac` | `flac_24000` |
| `pcm` | `pcm_24000` |
| other values | `mp3` |

On success the plugin returns Breeze's audio bytes and `content-type` unchanged; it defaults to `audio/mpeg` when Breeze gives none.

### 3.3 Errors

When Breeze returns `{code, detail, error}`, the plugin keeps the HTTP status and converts the body to OpenAI's shape:

```json
{
  "error": {
    "message": "voice not found",
    "type": "invalid_request_error",
    "param": null,
    "code": "invalid_voice"
  }
}
```

Local validation failures return 400; paths other than `/v1/audio/speech` return 404; methods other than POST return 405. No error ever puts the API key into a message or log.

## 4. Balance

`auth.usage` requests Breeze [`GET /v1/balance`](https://docs.breezeblue.ai/api-reference/account/get-account-balance) and returns a Magpie wallet window:

```js
{
  plan: 'BreezeBlue',
  windows: [{ name: 'Balance', balance: 1635.6, unit: 'Credits' }]
}
```

When `settlement_pending` is `true`, the window carries `aside: true` so routing does not treat it as an allowance that runs out immediately. A failed read returns `windows: []` and an `error` string; nothing is thrown to Magpie.

The balance appears only on Magpie's provider card and usage. With the account sign-in, Magpie can also claim the standard daily reward automatically (see 4.2).

### 4.1 UI languages

- `Balance` and `Credits` are Magpie's English canonical names, translated by Magpie into the current UI language.
- `auth.methods[].labels` provides sign-in copy for `zh`, `zh-TW`, `ja`, and `de`; other languages fall back to the English `label`.
- `magpie.summary` provides the plugin summary for `en`, `zh`, `ja`, and `de`; Magpie's Discover card selects by two-letter language code, so `zh-TW` falls back to `zh`.

### 4.2 Daily check-in

Magpie's own `auth.checkin` hook (OpenCode ignores it) claims the **standard** daily reward with `POST https://breezeblue.ai/api/credits/daily-claim`, using the web session saved at sign-in.

- Turn the check-in switch on in Magpie's Settings; it is off by default, and Magpie asks once per Beijing day while it runs and shows the outcome on the account's card.
- The email and password are used only by the sign-in to obtain the session cookie. The password is never stored, logged, or returned; the email and cookie are kept in Magpie's `plugin-auth.json` (mode 600) beside the API key.
- Only the standard tier is claimed. If Breeze asks for a captcha, the plugin reports `captcha` and never tries to solve it.
- After the claim, each check-in also calls `GET /api/me`, which slides the session cookie to a new 30-day expiry. As long as Magpie runs a check-in within 30 days, the cookie stays alive; if check-in stays off or Magpie does not run for 30 days, sign in again with the same method.
- Accounts created with the API-key-only method still serve speech but are `ineligible` for check-in until they sign in with the account method.

### 4.3 Disclaimer

The daily check-in is not part of Breeze's public developer API. It signs in to `breezeblue.ai` with the account password, keeps the website session cookie, and calls the site's own `/api/credits/daily-claim` and `/api/me` endpoints. These website endpoints are undocumented and may change, rate-limit, or stop working at any time; automating the daily claim may also conflict with BreezeBlue's terms or account rules.

Use the account sign-in and check-in at your own risk. This project is unofficial and not affiliated with BreezeBlue; the authors are not responsible for account restrictions, lost credits, or other consequences. The plugin only claims the standard tier and never solves a captcha. If you do not accept this, use the API-key-only sign-in and claim credits manually in the Breeze web app.

## 5. Network and security

- The plugin talks only to these hosts:
  - `https://api.breeze.blue`: `/v1/text-to-speech/{voice_id}`, `/v1/models`, and `/v1/balance`;
  - `https://breezeblue.ai`: `/api/auth/email/continue` (sign-in), `/api/credits/daily-claim` (check-in), and `/api/me` (session renewal).
- The custom `fetch` handles only `/v1/audio/speech`; every other path returns a JSON error and is never forwarded to Breeze.
- Requests to `api.breeze.blue` carry only Breeze's `xi-api-key`; headers such as Magpie's `authorization` are not forwarded.
- The API key never appears in logs, error messages, or response bodies.
- The account password is sent only to `breezeblue.ai` during sign-in and is never stored. The session cookie is kept in `plugin-auth.json` (mode 600) and sent only to `breezeblue.ai`.
- The package has no npm runtime dependencies.

## 6. Compatibility

Developed and verified against Magpie `0.1.4280` and its plugin interfaces (`config` / `auth.loader` / `auth.usage` / `provider.models`); older versions are unverified. The optional daily check-in needs a Magpie version with `auth.checkin`; a host without it ignores the hook and the rest works as before.

The test runner requires Node.js 18 or newer; the plugin itself runs in Magpie's plugin host.

## 7. Development and tests

```bash
node --test
```

The tests use `node:test` and inject `fetchImpl` to cover request mapping, error pass-through, and balance parsing without touching the real Breeze network.

## 8. License

MIT, see `LICENSE`.
