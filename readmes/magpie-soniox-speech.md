# magpie-soniox-speech

English | [简体中文](README.zh-CN.md)

A **Magpie** provider plugin that serves **Soniox** as speech models —
speech-to-text and text-to-speech — plus agent tools, a usage card and live
model discovery.

Soniox has no OpenAI-shaped audio API: its speech-to-text is an async JSON
flow on `api.soniox.com` (upload a file, create a transcription, poll, read
the transcript) and its text-to-speech is its own JSON call on
`tts-rt.soniox.com`. This plugin translates between the two shapes inside
the loader's `fetch`, so any agent that asks for `/v1/audio/speech`,
`/v1/audio/transcriptions` or `/v1/audio/translations` gets Soniox's answer.

## Install

```bash
magpie plugin add ./magpie-soniox-speech   # a folder is loaded where it is
magpie plugin login soniox                 # asks for the Soniox API key
```

Or add the folder from the app's Plugins page and sign in from the
provider's row ("Get a key ↗" goes to console.soniox.com). The key is a
Soniox API key from console.soniox.com → API Keys.

## Models

Stable rows (always present):

| Magpie model id     | Kind          | Soniox side                                  |
| ------------------- | ------------- | -------------------------------------------- |
| `soniox-tts`        | speech (TTS)  | `POST tts-rt.soniox.com/tts`                 |
| `soniox-transcribe` | transcription | async REST flow on `api.soniox.com`          |

`soniox-tts` points at the configured `ttsModel` (default `tts-rt-v2`) and
`soniox-transcribe` at `sttModel` (default `stt-async-v6`). When Magpie asks
for the account's models (sign-in, reload, option change), the plugin reads
`GET /v1/tts-models` and `GET /v1/models` and adds a row for every other
current model Soniox reports. Aliases and real-time STT models are left out
(this plugin's transcription flow is the async REST one), and so are
deprecated older generations: Soniox keeps e.g. `stt-async-v5` in its model
list, unaliased, next to `stt-async-v6` until it is retired (Feb 1, 2027),
so only the newest `-vN` of each model family gets a row.

| Magpie model id                | Kind          | Soniox id          |
| ------------------------------ | ------------- | ------------------ |
| `soniox-<tts id>`              | speech (TTS)  | a TTS model other than `ttsModel` (e.g. `tts-rt-v3` → `soniox-tts-rt-v3`) |
| `soniox-transcribe-<tail>`     | transcription | an async STT model other than `sttModel` (e.g. `stt-async-v7` → `soniox-transcribe-v7`) |

Rows carry a short tag (`200 voices`, `63 languages`). The list is cached
per key for `catalogTtlMs` (default 5 minutes). A refused key marks the
sign-in expired; other failures keep the previous list. A request's `model`
may also be a Soniox id directly (`tts-rt-v2`, `stt-async-v6`, or an older
one such as `stt-async-v5` if a request names it); OpenAI's names (`tts-1`,
`gpt-4o-mini-tts`, `whisper-1`, `gpt-4o-transcribe`) and unknown names fall
back to the configured model.

## Text to speech (`/v1/audio/speech`)

- `input` up to 5000 characters (Soniox's limit; one request makes at most
  2 minutes of audio). Longer text is refused with a 400 that says so.
- `voice`: a Soniox voice id (e.g. `Maya`, `Daniel`) passes through, with
  its letter case matched against the model's voice list when the catalog
  is known; OpenAI voice names (`alloy`, `nova`, …) or no voice use
  `defaultVoice`.
- `language`: ISO code; `defaultLanguage` when absent.
- `response_format`: `mp3` (default), `wav`, `pcm` (`pcm_s16le`), `opus`,
  `aac`, `flac`, and Soniox's own names (`pcm_f32le`, `pcm_mulaw`,
  `pcm_alaw`). A `sample_rate` or `bitrate` set in options is moved to the
  nearest value the format takes (e.g. mp3 16–48 kHz, 32–320 kbps;
  wav/flac/pcm no bitrate; mulaw/alaw 8 kHz only). With neither set, each
  format's own default is sent (opus 64 kbps, mp3 and aac 128 kbps).
- `speed`: clamped to the model's `speed_min`/`speed_max` (0.7–1.3). A
  model that doesn't adjust its speed (`supports_speed_adjustment: false`)
  is asked for none: the request is refused with a 400 that says so.
- `stream_format: "sse"` is refused (Soniox returns the audio in one
  piece); omit it or use `"audio"`.

## Speech to text (`/v1/audio/transcriptions`, `/v1/audio/translations`)

The multipart form is translated to Soniox's top-level create fields:

| Form field                          | Soniox field                                    |
| ----------------------------------- | ----------------------------------------------- |
| `file`                              | uploaded to `POST /v1/files` → `file_id`        |
| `model`                             | `model` (resolved as above)                     |
| `language`, `languages[]`, `language_hints[]` | `language_hints` (up to 100)          |
| `prompt`                            | `context`                                       |
| —                                   | `enable_speaker_diarization` (switch)           |
| —                                   | `enable_language_identification` (switch, on by default) |
| `/v1/audio/translations` + `target_language` (default `en`) | `translation: {type: "one_way", target_language}` |

The plugin polls `GET /v1/transcriptions/{id}` (transient 5xx/429/network
errors are retried) until the job ends, reads the transcript, and then
deletes the transcription and the uploaded file (unless `keep_files` is
on — kept items count against the project's limits: 10 GB / 1000 files /
2000 transcriptions, auto-deleted after 30 days). A job that ends as
`error` or `failed` answers with the closest HTTP status for its
`error_type` and its `error_message`. A job that never finishes times out
at `pollTimeoutMs` with a 504.

`response_format`:

- `json` → `{"text"}`
- `text` → plain text
- `srt`, `vtt` → cues built from Soniox tokens: a new cue on a speaker
  change, a pause over 1 s, a cue of 84+ characters or 7 s. With diarization
  on, lines are prefixed `Speaker <id>: `.
- `verbose_json` → `{task, language, duration, text, segments?, words?}`.
  `timestamp_granularities[]` (`word`, `segment`) picks which of
  `segments`/`words` are present (both when absent). `segments` are cues;
  `words` are word-level timings grouped from sub-word tokens, with
  `speaker` when diarization gave one. `task` is `translate` on the
  translation route, and `text` is the translated text (built from tokens
  with `translation_status: "translation"`), while `language` is the
  detected source language. `language` is the detected language from
  tokens, else the first hint.

## Errors and sign-in

Soniox refusals become OpenAI-shaped `{"error": {message, type, code}}`
bodies. A 401 (bad or expired key) carries `x-magpie-sign-in: expired` so
Magpie asks you to sign in again; 402 quota refusals
(`organization_balance_exhausted`, `…monthly_budget_exhausted`), 403
permission refusals and 429 limits keep the sign-in (`kept`). Messages
append what to do: add credits, check key permissions, split the text into
shorter parts, retry shortly. `Retry-After` is passed through, and
`error.code` is Soniox's `error_type`. Network failures are 502, timeouts
504. Chat routes are refused: this provider serves no chat models.

## Switches and options

Switches declared in `auth.options` appear in Magpie's provider editor
(and `magpie plugin options`) and are read live on every request. The
plugin's own options below can set the same things (camelCase or the
switch's key); either one being on turns the feature on.

| Switch key                | Default | Effect |
| ------------------------- | ------- | ------ |
| `diarization`             | off     | `enable_speaker_diarization`: `Speaker <id>` labels in srt/vtt/verbose_json and the transcribe tool |
| `language_identification` | on      | `enable_language_identification`: tokens carry their language; verbose_json reports it |
| `keep_files`              | off     | leave the uploaded file and transcription on Soniox instead of deleting them |
| `reduce_silence`          | off     | TTS `reduce_silence: true`; refused for models without `supports_silence_reduction` |

Other options live in `plugins.json` (or the plugin's options object):

```json
{
  "sttModel": "stt-async-v6", "ttsModel": "tts-rt-v2",
  "defaultVoice": "Maya", "defaultLanguage": "zh",
  "sampleRate": 24000, "bitrate": 128000,
  "languageHintsStrict": false,
  "diarization": false, "languageIdentification": true,
  "keepFiles": false, "reduceSilence": false,
  "pollIntervalMs": 2000, "pollTimeoutMs": 600000,
  "requestTimeoutMs": 30000, "uploadTimeoutMs": 120000, "ttsTimeoutMs": 180000,
  "catalogTtlMs": 300000, "usageTimeoutMs": 15000,
  "outputDir": "soniox-output"
}
```

## Usage card (Magpie)

`auth.usage` reads `GET /v1/usage/summary` for the current UTC month
(project-scoped, every project key may read it) and shows the spend and
request count in a display-only "This month" window (Soniox is pay as you
go; there is no allowance to weigh accounts by). When the key may also read
`GET /v1/organization/balance`, the prepaid balance is shown; an exhausted
balance adds a note. With card actions available, a "Billing & credits"
button opens console.soniox.com's billing page. A refused key marks the
sign-in expired; a 403/500 reading usage is shown on the card without
marking anything.

## Agent tools (Magpie)

Three tools are registered for every agent (also served by Magpie's plugin
tools MCP server):

- **`transcribe`** — `file` (a local audio/video file inside the home
  folder — aac, aiff, amr, asf, flac, mp3, ogg, wav, webm, m4a, mp4, at
  most 1 GB; relative paths resolve from the home folder; an http(s) URL
  in `file` is treated as a URL) or `url` (public audio URL), `model`,
  `language`, `languages[]`, `translate_to`, `diarize`, `context`,
  `response_format` (`text` default, `json`, `srt`, `vtt`,
  `verbose_json`), `account`. Returns the transcript.
- **`speak`** — `text` (≤5000 chars), `voice`, `language`, `format`
  (`mp3` default, `wav`, `opus`, `aac`, `flac`, `pcm`), `speed` (0.7–1.3),
  `model`, `output_dir` (relative to the home folder, must stay inside
  it), `account`. Saves the audio file (default `soniox-output/` in the
  home folder) and returns its path; audio up to 2 MB is also returned
  inline as an MCP audio part.
- **`voices`** — `model`, `search`, `limit` (default 40, max 300),
  `account`. Lists the model's shared voices and the project's cloned
  voices (paged through both lists), with gender, accent, age, use cases,
  styles and description.

Local paths given to the tools must stay inside the home folder: an
absolute path elsewhere, a `..` escape, a UNC/device name, or a symlink
pointing out is refused before any request. The `outputDir` option in
`plugins.json` is your own setting and resolves as given.

The tools read the key from `SONIOX_API_KEY`, else the signed-in magpie
account from `plugin-auth.json` (`account` picks a named account such as
`soniox#ab12cd`). Calls are reported to Magpie's usage ledger (`tts` /
`stt`).

## Development

```bash
node --test        # 54 tests, mock fetches only — no network, no real key
```

MIT
