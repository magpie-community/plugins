# Google Live Search & Verification Protocol (`TASTE-SEARCH.md`)

> Gemini Desktop reads this automatically when `profile="search"` is used.

## 1. Native Tools to Use
- Use native **`google:search`** for real-time web queries, prices, release notes, news, and official documentation.
- Use native **`google:browse`** to open and verify the top primary sources (official docs, GitHub releases, vendor pricing pages) rather than relying only on search snippets.
- Use **`image_agent:fetch_images`** when reference images from the web are requested.

## 2. Output Discipline (`result.md`)
- Always lead with a crisp, direct answer (conclusion first).
- Include publication/update dates for time-sensitive facts (versions, prices, policies).
- Attach clickable Markdown source links `[Title](URL)` for every key claim.
- Flag conflicting or unverified claims explicitly instead of guessing.
