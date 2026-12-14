# ElevenLabs for OpenCode and magpie

ElevenLabs text-to-speech with your own API key, served where magpie serves
every vendor's speech: OpenAI's `POST /v1/audio/speech`. Any client that calls
that route can use it. magpie's own read-aloud joins it once
[yetone/magpie#8663](https://github.com/yetone/magpie/issues/8663) lands:
until then, magpie finds a TTS model by its id (`tts-…`, `-tts`), and
ElevenLabs' ids have neither.

The provider id is `elevenlabs`. Every model it lists is audio alone
(`capabilities.output.audio`, no text), so it stays out of chat lists and is
served on the speech route. magpie's provider editor's Text to speech row and
a gateway key's model picker list it once yetone/magpie#8663 lands, which
reads a plugin's audio-only models as speech.

## Install and sign in

```sh
magpie plugin add @magpie-community/opencode-elevenlabs-auth
magpie plugin login elevenlabs
```

Paste a key from [elevenlabs.io → Settings → API keys](https://elevenlabs.io/app/settings/api-keys).
The key is kept by magpie's plugin host where every sign-in is kept
(`plugin-auth.json`), sent only to `api.elevenlabs.io` as `xi-api-key`.

A key with restricted permissions works as long as it has **Text to
Speech**. Without **Models** (`models_read`) the account's list can't be read,
so the models below stand in and the editor says why; without **Voices**
(`voices_read`), pass a voice id. Neither signs the key out: only a key
ElevenLabs calls invalid does.

OpenCode 1.x takes the package from `opencode.json`'s `plugin` list; OpenCode
2.x loads its `exports["."]`.

## Models

The account's `GET /v1/models` list decides: every model whose
`can_do_text_to_speech` is true, with the character limit the vendor gives
it. Before the first list — and when it can't be read — these stand in:

| Model | Characters a request |
| --- | --- |
| `eleven_v3` | 5,000 |
| `eleven_multilingual_v2` (the vendor's default) | 10,000 |
| `eleven_flash_v2_5` | 40,000 |
| `eleven_flash_v2` | 30,000 |

## Call it

```sh
curl http://127.0.0.1:3425/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"model":"elevenlabs/eleven_multilingual_v2","input":"Hello from the magpie.","voice":"<voice id>","response_format":"mp3"}'
```

`model` is `elevenlabs/<model id>`. A bare model id needs yetone/magpie#8663,
like the editor rows.

**Voice.** `voice` takes an ElevenLabs voice id — the 20-character id at
elevenlabs.io → Voices — and it is used as it is. A name that matches one of
the account's voices picks that one. OpenAI's voice names (`alloy`, `nova`,
`shimmer`, …) have no ElevenLabs equivalent, so they, and an empty `voice`,
take the account's first voice. Pass an id to choose another.

**Formats.** `response_format` maps to ElevenLabs' `output_format`: `mp3` →
`mp3_44100_128`, `opus` → `opus_48000_64`, `wav` → `wav_24000`, `pcm` →
`pcm_24000`. WAV and PCM are 24 kHz, which every plan can make; 44.1 kHz
needs Pro. `aac` and `flac` are refused: ElevenLabs doesn't make them.

**Speed.** `speed` goes to ElevenLabs' `voice_settings.speed`, kept within
the API's 0.7–1.2 (ElevenLabs' help center). Eleven v3 and v4 take no speed,
so it is left out for them.

**Not carried.** `instructions` is OpenAI's field and is ignored. A
`stream_format` of `sse` is refused: ElevenLabs streams audio, not OpenAI's
events; the audio itself streams as it comes.

## Cost

ElevenLabs bills by character against the plan's credits. magpie records
each call in the usage ledger with the model and status, and reports no token
count: the vendor's answer is audio.

## Not affiliated

ElevenLabs is a trademark of ElevenLabs, Inc. This package is an independent
integration maintained by the magpie community.
