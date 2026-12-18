# Audio, Motion Video & GIF Recipes (`TASTE-MEDIA.md`)

> Customize your preferred BGM genres, voiceover tone, and 16:9 / 9:16 MP4 & animated GIF export specs. Gemini Desktop reads this automatically when `profile="media"` is used.

## 1. Background Music (`music_gen:generate_music` · Lyria 3.5)
- Expand `music_gen:generate_music` via `retriever:expand_tools` when needed.
- **Voiceover / Tech Tutorial BGM**: `warm analog lo-fi beat with subtle electric piano, clean acoustic pluck, 92 BPM, instrumental, spacious midrange for narration` (`is_instrumental=true`).
- **Short Intro Sting (3–8s)**: `punchy indie guitar riff with crisp snare hit, bright studio mix, instrumental`.
- Trim with `ffmpeg`, apply `0.5s` fade-in/out, and save as `.mp3` or `.wav`.

## 2. Voiceover (`text_to_speech:generate_speech`)
- Expand `text_to_speech:generate_speech` via `retriever:expand_tools` when needed.
- Great for prototype narration, bilingual tracks, or dual-host podcast drafts (24kHz WAV / MP3).

## 3. 16:9 / 9:16 Motion MP4 & Animated GIF Generation
- **Honest Desktop Boundary**: As of the current official Google Gemini Desktop App release, Task Mode does **not** expose a native Veo diffusion video tool. If the user strictly requires photorealistic Veo generative video, state that clearly (`状态: partial`) and offer the deterministic 2D motion MP4 / GIF pipeline below.
- **16:9 / 9:16 Audio MP4 Pipeline**: Combine `image_gen:generate_image` consistent storyboard frames + `music_gen:generate_music` BGM (and optional TTS) + `ffmpeg`/Python Ken Burns pan/zoom, crisp typography overlays, and crossfades to export 1080p 30fps H.264 MP4 (`1920x1080` for 16:9 or `1080x1920` for 9:16).
- **High-Quality Animated GIF Pipeline**: Generate storyboard frames or render a short 3–6s loop, then encode with two-pass `ffmpeg` palette optimization (`palettegen=stats_mode=diff` + `paletteuse=dither=bayer:bayer_scale=5`, 12–15 fps, width 640–720px, target ≤ 8 MB for social sharing). Report exact dimensions, duration, fps, and file size in `result.md`.
