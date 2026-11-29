# magpie-hunyuan-translate

Use Tencent Hunyuan online translation (the backend of the "腾讯Hy翻译" browser extension, translate.hunyuan.tencent.com) as a [magpie](https://usemagpie.ai) provider `hunyuan-translate` — a **free anonymous API**.

> 中文文档：[README.zh-CN.md](README.zh-CN.md)

- **No credentials needed**: sign in with any non-empty key (e.g. `hy`); the plugin auto-registers an anonymous identity (deviceId reused across restarts, token auto-renewed on expiry)
- **Free**: no quota concept on the upstream; rate-limited responses (429) are forwarded for magpie failover
- **Three models, model id is the switch**:
  - `hunyuan-translation-pro-chat` — MT engine (`scene:"web_auto"` JSON): fast, stable
  - `hunyuan-translation-llm` — LLM engine (`scene:"web_selection"` SSE, the extension's selection mode): better quality on long/complex sentences
  - `hunyuan-chat` — general chat (`/api/v1/plugin/chat` AG-UI SSE): a real free chat model (knowledge Q&A, writing, code); multi-turn context preserved via history
- Translation models have no reasoning / tool calls; the chat lane has no upstream function-calling slot — all marked accordingly

## Install

```bash
# not published yet; install from a local directory for now
magpie plugin add <path-to-this-directory>
```

Sign in from magpie Settings → Plugins → Hunyuan Translate with any non-empty key.

## Target languages

The target language is parsed from the **last user message** (the rest becomes the source text):

- `Translate to {{to}}:` (Immersive Translate style)
- `翻译成 {{to}}：` / `翻译为 {{to}}:` / `翻译到 {{to}}：`
- Bare language codes: `ja`, `fr-FR` (region suffix trimmed)
- **[magpie-translate](https://github.com/aqiu817/magpie-translate) page format**: `system` prompt language declaration ("…into Simplified Chinese (简体中文)…") + `<translate_input>`-wrapped payload. Text inside `<translate_input>` is never parsed as a prompt (the page's anti-injection design is preserved — instruction-like text in the payload cannot hijack the target language). The image lane (multimodal request) is rejected with a clear 400: the upstream API is text-only.

Falls back to a heuristic when undetectable: text containing CJK characters (Chinese/Japanese/Korean) is translated to English, everything else to Chinese (`zh`) — a blind `zh` fallback would hit `target == detected` and make the upstream echo the source text back. Common language names in several languages are mapped via `LANG_MAP` in `lib/openai.mjs`.

**Supported target codes** (verified 2026-11): `zh en ja ko fr de es ru pt it ar th vi`

**Limitation: no working code for Traditional Chinese** — upstream accepts `zh-TW`/`yue` but only echoes the source text, and `zh-Hant`/`zh-HK` return 400. The plugin maps Traditional Chinese to `zh`.

## Upstream protocol (reverse-engineered from the CRX v0.2.0, verified 2026-11)

```
1. Anonymous sign-in (handled automatically, cached and reused)
   POST https://translate.hunyuan.tencent.com/api/login/anon
   X-Source: pc_plugin
   {"deviceId": "<uuid>"}
   → {"userId": "a_xxx", "token": "...", "maxAge": 0, "isAnon": true}

2a. Translate — MT engine (full-page JSON mode)
   POST https://translate.hunyuan.tencent.com/api/v1/translate
   X-Source: pc_plugin   X-ID: <userId>   X-Token: <token>
   {
     "source_text": "...",
     "source_language": "auto",
     "target_language": "zh",          // short code; zh-CN fails with code 12000
     "scene": "web_auto",
     "stream": false,
     "content_type": "text",           // together with the above, disables <xN> placeholders
     "html_only": ""
   }
   → {"id","translated_text","detected_language":{"code","label","prob"},"is_sensitive"}

2b. Translate — LLM engine (selection SSE mode; minimal body works, verified 2026-11-28)
   POST https://translate.hunyuan.tencent.com/api/v1/translate
   Accept: text/event-stream
   {"source_text": "...", "source_language": "auto", "target_language": "zh", "scene": "web_selection"}
   → SSE: first chunk {"id","choices":[],"detected_language":{...}},
     then standard chat.completion.chunk (delta.content tokens, empty reasoning_content),
     then "data: [DONE]"

3. General chat (verified 2026-11-28: works without images, multi-turn via history)
   POST https://translate.hunyuan.tencent.com/api/v1/plugin/chat
   Accept: text/event-stream
   {"userPrompt": "...", "defaultTargetLanguage": "zh", "pages": [], "images": [],
    "history": [{"type": "chat", "userPrompt": "...", "answer": "..."}]}
   → AG-UI SSE events: RUN_STARTED / TEXT_MESSAGE_START / TEXT_MESSAGE_CONTENT{delta} /
     TEXT_MESSAGE_END / RUN_FINISHED (errors: RUN_ERROR{code})
```

The upstream occasionally emits `<xN></xN>` placeholder tags even for plain-text input (model instability). When the input contains no `<x`, the plugin strips all placeholders **including tag contents** — the model hallucinating placeholders wraps untranslated source text in them.

## How it works

Same integration pattern as [magpie-unisound](https://github.com/aqiu817/magpie-unisound): the magpie gateway forwards everything through `@ai-sdk/openai-compatible`, and the auth loader returns a custom `fetch` that intercepts `chat/completions`:

```
messages ─parse─▶ (source, target) ─Hunyuan protocol─▶ translation ─wrap─▶ chat.completion / SSE chunk
```

- All upstream calls go through `globalThis.fetch` (avoids loader recursion, a pitfall verified with magpie-unisound)
- Anonymous credentials persist as `hunyuan-translate-auth.json` in the magpie config directory; deleting it triggers a fresh anonymous sign-up on next start
- Upstream 401/403 are absorbed (one re-login retry) and **never forwarded** — the login key is a placeholder, and a forwarded 401 would make magpie mark the account as expired
- Upstream 429 is forwarded as-is (magpie failover); other errors are wrapped as 502
- `usage` shows the anonymous identity status; no quota windows (free endpoint)

## Known limitations

- **Upstream model identity is not exposed on the chat lane**: the AG-UI event stream carries only threadId/runId/messageId/delta (no model field), the request schema has no model selector (server-side hardcoded routing), and `/api/v1/config` carries no model metadata. The model self-identifies only as "Tencent Hunyuan" (self-reported 2024-07 training cutoff, unreliable). `hunyuan-chat` is a plugin-side label; the only server-revealed model name in the whole product is `hunyuan-translation-pro-chat` (echoed by the translation SSE chunks).
- This is an internal Tencent endpoint that may change or tighten (auth, rate limits) at any time. For personal research use only — please respect Tencent's terms of service and avoid high-frequency abuse.
- Concurrency capped at 4 (conservative; upstream rate-limit parameters are unpublished)
- Model `limit` (context 32768 / output 8192) is a conservative assumption

## Development

```bash
npm test        # 26 unit tests (upstream fully mocked, node --test)
npm run smoke   # live smoke: anonymous sign-in + 3 short translations (free endpoint)
```

## License

MIT
