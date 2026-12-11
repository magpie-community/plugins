# @magpie-community/tools-dots-search

Xiaohongshu's built-in “点点” (Dots) AI and your IMA knowledge base as web search sources in Magpie, plus tools for every agent to read a note's full text, images and all comments.

```sh
magpie plugin add @magpie-community/tools-dots-search
```

## Account risk

- This plugin drives a signed-in Xiaohongshu web session with browser automation. Xiaohongshu may rate-limit, restrict features or ban accounts it detects as automated. Use a secondary account, not your main one.
- With the Dots web search source enabled, **every** Magpie web search sends a query to Xiaohongshu through this account and leaves a new Dots conversation (`ai_chat_tab?searchKeyWord=…`). Xiaohongshu can see those records; decide whether the frequency and volume are acceptable for you.

## What it adds

- **Web search source `dots`**: every Magpie web search also asks Dots and returns its answer with the notes and web pages it cites. A failed or timed-out Dots call returns nothing, so the other search sources still answer.
- **Web search source `ima`**: search an IMA knowledge base with the official IMA OpenAPI and return matching entries with their original article links. The source is available after you set `imaKnowledgeBaseId`; IMA credentials are read from `IMA_CLIENT_ID` / `IMA_API_KEY` or `~/.config/ima/`.
- **`xhs_dots_search`**: ask Dots a question and get the full answer, conversation link and cited notes or web pages.
- **`xhs_dots_note`**: read one note's text, images, author, publish time and comments. `note_id` is the 24-character hexadecimal id; a full note link works too. `max_comments: 0` (the default) loads every comment and expands sub-replies.
- **`xhs_dots_collect`**: search, then collect several notes in one call; `remaining` lets the next call continue.

Magpie serves these tools on its own tools MCP server, `/mcp/magpie/tools`, named `<plugin>_<tool>`. The package contains the plugin and tool definitions; **there is no separate MCP server to download or start**.

## Sign in once

Dots uses the Xiaohongshu web session in a dedicated Chrome profile, not an official API. The default profile is:

- Windows: `C:\Users\<you>\.config\magpie\plugin-data\magpie-dots-search\profile`
- macOS/Linux: `~/.config/magpie/plugin-data/magpie-dots-search/profile`

On first use, open Chrome with that profile, sign in to Xiaohongshu (QR code or the normal web login), then close the window:

```powershell
# Windows PowerShell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="$HOME\.config\magpie\plugin-data\magpie-dots-search\profile" "https://www.xiaohongshu.com"
```

```sh
# macOS
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --user-data-dir="$HOME/.config/magpie/plugin-data/magpie-dots-search/profile" "https://www.xiaohongshu.com"

# Linux
google-chrome --user-data-dir="$HOME/.config/magpie/plugin-data/magpie-dots-search/profile" "https://www.xiaohongshu.com"
```

The profile is never part of the package and is never uploaded. If the session expires or Xiaohongshu asks for verification, sign in again the same way.

## Options

- `timeoutMs`: how long `xhs_dots_search` waits, default `50000`.
- `searchTimeoutMs`: how long the `web_search` search source waits, default `28500` (Magpie's search source limit is 30 seconds).
- `maxSources`: maximum cited sources, default `15`.
- `imaKnowledgeBaseId`: enable the IMA search source and set the knowledge base id to search. Leave it empty to omit the source.
- `imaTimeoutMs`: IMA request timeout, default `10000`.
- `imaMaxResults`: maximum IMA results, default `8`.
- `profileDir`: override the Chrome profile path. A leading `~` is expanded.
- `chromePath`: override Chrome. Otherwise Magpie looks in the usual Windows, macOS and Linux locations and honors `CHROME_PATH`.
- `headless`: run Chrome headless, default `true`.

## Notes and limits

- Dots is an interactive web product. Results depend on the signed-in account, region and what Xiaohongshu currently returns; it may change or stop working without notice.
- Comments are loaded from the web page. Deleted comments, comments visible only in the app, or a verification challenge cannot be guaranteed.
- Images are returned as URLs and sizes. Text inside images is read by the model's own vision when needed; this package performs **no local OCR**.
- Unofficial. Use it within Xiaohongshu's terms and your local rules.

## Test

```sh
bun test packages/dots-search
```

The tests check the hooks and parsing only; they do not launch Chrome or call Xiaohongshu.
