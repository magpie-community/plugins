# magpie-search-mix

[中文说明](README.zh-CN.md)

A web search API for [magpie](https://github.com/yetone/magpie) that asks two or more search APIs at once and gives the agent their pages together: taken in turn from each, a page they both found kept once.

Pick the sources, their order and their keys on a page in magpie's sidebar. There is nothing to write by hand.

![The Search Mix page](https://raw.githubusercontent.com/mdwsk88/magpie-search-mix/main/docs/page.png)

Two mixed are often more accurate than one alone: DeepSeek, for example, may do better on Chinese pages, and Tavily or You.com on the rest. In [a small test](#how-many-pages), DeepSeek and You.com in turn scored higher than either alone.

An unofficial community plugin by mdwsk88. It is not part of magpie.

magpie v0.1.3199 and later can also mix search APIs by itself. See [magpie's own mix mode](#magpies-own-mix-mode) for how the two differ.

## What it does

When an agent searches through magpie (Claude Code's WebSearch, Codex's web_search, or magpie's web-search MCP server) and magpie-search-mix is first in magpie's Web search list:

1. It asks the first two of its sources at once.
2. A source that fails, finds nothing, takes longer than 10 seconds, or has every key resting after a refusal gives its place to the next source that hasn't been asked yet.
3. It takes the pages in turn: each source's first, then each one's second, and so on. A page two sources found is kept once (by its address, tracking parts such as `utm_*`, `gclid` and `fbclid` aside), up to the number of pages the search asked for.

If every source finds nothing, it returns no pages. If every source fails, it fails. Either way magpie goes on to the next search API in its list, so keep your usual APIs below it as a fallback.

## Search APIs it can mix

Each one is asked, and its reply read, the way magpie asks the same API in its own Web search list.

| Id | Search API | Key |
|---|---|---|
| `tavily` | Tavily | needed |
| `brave` | Brave Search | needed |
| `exa` | Exa | needed |
| `firecrawl` | Firecrawl | needed |
| `you` | You.com | optional: without one, its free search (100 a day for each address) |
| `deepseek` | DeepSeek search | needed |
| `volcengine` | Doubao Search (Volcengine) | needed |
| `wsa` | Yuanbao Search (Tencent Cloud) | needed |
| `searxng` | SearXNG | optional; needs its address |
| `anysearch` | AnySearch | optional: without one, its public search |
| `bocha` | Bocha | needed |
| `jina` | Jina | needed |
| `kagi` | Kagi | needed |
| `keenable` | Keenable | optional: without one, its public endpoint |
| `linkup` | Linkup | needed |
| `metaso` | Metaso | needed |
| `moonshot` | Moonshot | needed |
| `moonshot-cn` | Moonshot CN | needed |
| `ollama` | Ollama | needed |
| `parallel` | Parallel | optional: without one, its keyless MCP search; with one, its REST search |
| `perplexity` | Perplexity | needed |
| `querit` | Querit | needed |
| `serpapi` | SerpApi | needed |
| `serper` | Serper | needed |
| `stepfun` | StepFun | needed |
| `tinyfish` | TinyFish | optional: without one, its keyless MCP search; with one, its REST search |
| `zai` | Z.ai | needed |
| `zai-coding` | Z.ai Coding Plan | needed: a Coding Plan key, asked over MCP |
| `zhipu` | Zhipu | needed |
| `zhipu-coding` | Zhipu Coding Plan | needed: a Coding Plan key, asked over MCP |
| `search1api` | Search1API | needed: a static key from s1.dev, not magpie's own login |

## Install

```sh
magpie plugin add github:mdwsk88/magpie-search-mix
```

## Set it up

### 1. Pick the sources

Once installed, magpie's sidebar has **Search Mix** under **Plugins** (with the navigation at the top, it is next to **Plugins**).

Start from a common mix, or pick your own with **Add a source**: two at least. Drag the handle at the left of a row to move it, or focus the handle and press the up and down arrows. The sources above **Standby** are asked in every search. Those below take the place of one that fails or finds nothing.

### 2. Type the keys

A source marked **Add its key** needs one. Press that, paste the key, and press **Save** at the end. A source without its key is passed by.

- Several keys for one source are split by `|`. They are used in turn, and one that is refused rests.
- A source such as You.com or Parallel works without a key. Given one, it uses yours.
- The settings at the right of a row take an address of your own, such as a relay or gateway. A key goes with its address: at another one it has to be typed again, and the one saved isn't sent there.
- A key saved is not shown again. Type another to replace it.

### 3. Turn it on

In **Settings › Models › Web search**, pick **magpie-search-mix** under **Search APIs**, leave its key and address empty, and press **Add**. This is done once: later changes to the sources and their keys are made on the plugin's page only. magpie shows a key box for every search API. The plugin doesn't need it, nor **Add a key** under its row.

magpie puts what is added last in its list, and stops at the first search API that finds something. So when the list has others already, do one of these:

- **Ask the plugin first:** drag it to the top. The others stay below it as a fallback.
- **Ask them all together:** in **Settings › Models › Advanced**, set **Ask the search APIs** to **All at once**. A source that is in magpie's list already shouldn't be picked in the plugin too, or it is asked twice.

To have only the search APIs already in the list asked together, you don't need the plugin: see [magpie's own mix mode](#magpies-own-mix-mode).

Press **Test** on the plugin's row and every source is searched once. When all answer, it shows the time they took. When one doesn't, it says which and why: `✗ You.com: 429 (rate limited) · ✓ DeepSeek · ✓ Tavily`.

### Added, but not used?

**Test** checks the sources, not whether searches use them. If they don't:

- Only an app connected to magpie searches through it. Claude signed in with its own subscription, for one, uses its own search.
- With a provider that can search, magpie asks that one first. In **Web search**, set **Search first with** to **Search APIs**.
- Models that search by themselves, such as Claude and GPT, use their own search. To have them use the plugin, set **Models that search by themselves** to **magpie's**.

### Where the keys go

The plugin sends each key only to its own API, or to the address you set for that source, and reads no file of magpie's.

- Keys typed on the page are kept in the plugin's options, in magpie's `plugins.json`. Like magpie's own `providers.json`, it is a plain-text file that only your system account can read.
- magpie's editor of a plugin's options and `magpie plugin options magpie-search-mix` show these keys as they are. Mind that before you share a screen or a log. magpie leaves them out of a backup without keys.
- The page has no network, and doesn't show a key once it is saved.
- Keys written in the key field instead ([without the page](#without-the-page)) are kept by magpie, as any search API's are.

### Without the page

The sources and their keys can also be written in magpie-search-mix's key field in **Web search**, joined by `+`:

```text
deepseek=sk-…+you+tavily=tvly-…
```

From a terminal:

```sh
magpie search add magpie-search-mix:mix 'deepseek=sk-…+you+tavily=tvly-…'
magpie search move magpie-search-mix:mix 1
```

Once sources are saved on the page, they and their order are the page's. A key that isn't typed there is taken from the key field, for the same API at the same address, so whoever wrote a key field before has nothing to type again. The page can't see the key field, and says such a source has no key yet. To go back to the key field altogether, remove every source on the page and save.

The key field holds the sources in the order they are asked (unless the `order` option is `"random"`), joined by `+`. Each source is:

```text
<id>[=<key>[|<key>…]][@<base url>]
```

| Example | Meaning |
|---|---|
| `you` | You.com's free search |
| `anysearch` | AnySearch's public search, no key |
| `parallel` | Parallel's keyless MCP search |
| `tavily=tvly-a\|tvly-b` | Tavily with two keys, taking turns; a refused one rests |
| `searxng@https://searx.example.com` | your SearXNG |
| `tavily=tvly-a@https://relay.example.com/tavily` | Tavily at an address of your own, as magpie's `url=` |
| `search1api=s1-…` | Search1API with its static key |

Use `+` between sources, not spaces, commas or semicolons: magpie splits a key field at those into several keys and hands a search API one of them per search. If the plugin is handed a single source, it says so in magpie's request log rather than search with it.

An error about the key field names the source by its position and says what is wrong, never what was typed there, so a misplaced key stays out of the logs. A leading, trailing or doubled `+` is an error too.

## Options

All but `logDir` are set on the page. A terminal can set them too, but it **replaces every option, the keys typed on the page included**, so it suits a plugin set up without the page:

```sh
magpie plugin options magpie-search-mix '{"width": 3, "order": "random"}'
```

| Option | Default | Meaning |
|---|---|---|
| `sources` | none | the sources picked on the page, such as `["deepseek", "you", {"api": "searxng", "url": "https://searx.example.com"}]` |
| `keys` | none | the keys typed on the page, by source: `{"deepseek": "…", "tavily@https://relay.example.com": "…"}` |
| `width` | `2` | how many sources are asked at once |
| `order` | `"listed"` | the order the sources are asked in: `"listed"`, as they are listed; `"random"`, shuffled anew for each search. `{"width": 1, "order": "random"}` asks one source at random each time, the next taking its place if it fails |
| `perSourceSeconds` | `10` | how long a source is waited for before the next one takes its place; a whole search takes 25 seconds at most |
| `logDir` | none | a folder to log each search to (`search-mix.jsonl`): each source's time, pages or error. Never the query or a key |

**A search takes 25 seconds at most.** All the sources, stand-ins and further keys share that time. When it is up, no other source is asked and the pages found so far are returned; only a search with none fails. magpie waits 30 seconds for an attempt, which leaves a few to merge and return. A timeout alone doesn't rest a key.

Each JSON reply can be up to 10 MiB. For MCP event streams the same limit applies to the bytes read through the matching event. If a successful HTTP reply exceeds the limit, the plugin tries the next source. An HTTP refusal still rests the key even if its body is too large to read.

A query longer than an API takes is cut to its limit: DeepSeek 128 characters, Doubao 100, Zhipu 70, You.com's free search and Brave 50 words and 400 characters.

Diagnostics use local explanations and recognized error codes. They omit the upstream error message and raw response body.

## How many pages

magpie gives the agent a search API's pages up to the number the search asked for. Claude Code's WebSearch and Codex's web_search name no number, so magpie uses its **Results per search** setting: 6 by default, 1 to 20 (magpie v0.1.3199 and later; before that, always 6). magpie's web-search MCP server takes the number its caller names, 1 to 20. This plugin mixes within that number.

In a small personal test of 60 questions, each with a known answer and official site, 6 pages were scored on whether they held the official site and the answer (120 points in all):

| 6 pages from | Score |
|---|---|
| DeepSeek and You.com, in turn | 111 |
| You.com alone | 108 |
| DeepSeek, You.com and Tavily, in turn | 108 |
| Tavily alone | 101 |
| DeepSeek alone | 94 |

With only 6 pages, a third source mostly pushes out good pages of the first two, which is why `width` is 2. Which API was best alone changed with the questions: Tavily on an earlier set of 20, You.com on these 60. Which two you mix matters too: Tavily and DeepSeek in turn scored 106 here. Your results will depend on your questions.

## magpie's own mix mode

magpie v0.1.3199 and later can mix the search APIs set up in its own Web search list, from [yetone/magpie#2845](https://github.com/yetone/magpie/issues/2845). It is off by default. To mix every enabled search API, set **Ask the search APIs** to **All at once** in **Settings › Models › Advanced**. To mix only some of them, or to turn it off, use a terminal:

```sh
magpie search mix deepseek,you,tavily
magpie search mix off
```

It asks all the APIs it mixes at once and gives the agent up to twice the search's number of pages, at most 20. This plugin differs in three ways:

- It asks `width` sources at once, 2 by default; the others only stand in for one that fails. So when you mix three or more APIs, a search asks fewer of them than magpie's mode, which asks every mixed API each time.
- Its pages stay within the search's number.
- A source that takes over 10 seconds gives its place to the next. magpie's mode waits until every API it asked has answered or timed out.

If your magpie has its own mix mode and you don't need these, try that first.

With **All at once** on, the plugin counts as one more API in the list. An API that is in the list and also one of the plugin's sources is then asked twice, so keep each in one place.

## Costs

Each search costs one search on every source asked: two by default, more when one gives its place to the next. **Test** searches every source once. Check each API's own pricing and free allowance.

## Development

```sh
bun test
SEARCH_MIX_SOURCES='you+tavily=tvly-…' bun scripts/try.js "a question"
```

`scripts/try.js` runs one search with real APIs and prints what each source did and the merged pages, never a key.

To add a search API, add an entry to `src/vendors.js` (how to ask it and how to read its reply) and tests to `test/vendors.test.js`, then run `bun run page` to update the page's list. One that takes its own request goes in `src/vendors-rest.js`; one that speaks MCP goes in `src/vendors-mcp.js`, over the client in `src/mcp.js`. Their tests are `test/vendors-rest.test.js` and `test/vendors-mcp.test.js`.

## License

MIT. `test/fixtures/` holds example replies from magpie's own tests, under magpie's MIT License (see `test/fixtures/NOTICE.md`). The logos on the page are from lobe-icons and simple-icons (see `page/NOTICE.md`).
