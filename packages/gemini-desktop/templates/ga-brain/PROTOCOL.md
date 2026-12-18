# Antigravity ↔ GA Drop-Box Protocol (`PROTOCOL.md`)

> Put this folder as `.ga-brain/` in your top-level mounted workspace. When an agent calls `gemini_desktop_dispatch` / `gemini_desktop_dispatch_async(..., profile="image|media|ui|research|audit|code")`, `magpie-gemini-desktop` automatically points Gemini Desktop App to the matching taste files here — **zero repeated prompt tokens on your primary coding agent**.

## 1. Save Artifacts Directly to Disk
- Write finished images (`.png`/`.svg`), audio (`.mp3`/`.wav`), video (`.mp4`), long reports (`research.md`), or drafts (`draft.md`) directly to the requested local path (or `<dir>/ga-out/<YYYYMMDD-HHMM>/` if omitted).
- **Never paste long articles, raw logs, or base64 blobs into `result.md`.**

## 2. Compact Receipt Format (`result.md` ≤ 12 lines)
```markdown
状态: ok | partial | blocked
产物:
- <file-path> (<type / dimensions / duration / size>) — <1-line summary>
结论: <1-3 concise takeaway lines>
待接手: <next step for Antigravity, or "none">
DONE
```
