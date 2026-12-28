# @magpie-community/tools-searchapi

[SearchApi](https://www.searchapi.io)'s Google web search for every agent magpie connects, and as a web search API in Settings > Models > Web search.

- `web_search`: `GET https://www.searchapi.io/api/v1/search?engine=google&q=…`. `count` is sent as `num` (1 to 10) and `page` as `page` (from 1). Returns Google's organic results in rank order, each with `position`, `title`, `link`, `snippet` and `date` when Google shows one. Some links are `google.com/goto?url=…` redirects, as Google gives them; they are passed on unchanged.

```sh
magpie plugin add @magpie-community/tools-searchapi
```

Set `SEARCHAPI_API_KEY` for the tool (a key from your [SearchApi](https://www.searchapi.io) account). The web search entry uses only the key magpie keeps for it, asks for the `count` magpie passes (up to 10), and trims the results to it.

The key goes in the `Authorization: Bearer` header. A refused key is HTTP 401 with `{"error": "Invalid API key."}`; the package raises `error` with the status, so the key rests in magpie's key rotation. A query Google has no page for is HTTP 200 with `error: "Google didn't return any results."` and no `organic_results`, which the package gives as an empty list. Any other `error` is raised without a status, so magpie asks the next search API.

API reference: [Google Search API](https://www.searchapi.io/docs/google). SearchApi also serves Bing, YouTube, Amazon, Google News, Scholar, Maps and 100+ other engines; this package asks Google's web results only.

Test: `bun test packages/searchapi`. The tests use mocked replies and never call the API.
