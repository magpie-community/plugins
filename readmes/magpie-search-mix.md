# magpie-search-mix

[中文说明](README.zh-CN.md)

A web search API for [magpie](https://github.com/yetone/magpie) that asks two or more search APIs at once and gives the agent their pages together: taken in turn from each, a page they both found kept once.

- **More accurate searches.** Two mixed are often more accurate than one alone. In [a small test](#how-many-pages), two mixed scored higher than either alone; rows involving Keenable or Tavily show no score, because their terms restrict publishing benchmark results.
- **Works without a key, and moves on when a quota runs out.** Five of the search APIs answer without a key. When one has used up its free searches, the next takes its place, and it has its place back once it works again. There is no limit to set and nothing to watch. See [When a quota runs out](#when-a-quota-runs-out).
- **Several keys take turns.** Type as many keys as you have for one API. They are used in turn, and one that is used up is passed over.
- **Nothing to write by hand.** Pick the sources, their order and their keys on a page in magpie's sidebar.

![The Search Mix page](https://raw.githubusercontent.com/mdwsk88/magpie-search-mix/main/docs/page.png)

An unofficial community plugin by mdwsk88. It is not part of magpie.

magpie v0.1.3199 and later can also mix search APIs by itself. See [magpie's own mix mode](#magpies-own-mix-mode) for how the two differ.

## What it does

When an agent searches through magpie (Claude Code's WebSearch, Codex's web_search, or magpie's web-search MCP server) and magpie-search-mix is first in magpie's Web search list:

1. It asks the first two of its sources at once.
2. A source that is out of quota, fails, finds nothing, or takes longer than 10 seconds gives its place to the next source that hasn't been asked yet.
3. It takes the pages in turn: each source's first, then each one's second, and so on. A page two sources found is kept once (by its address, tracking parts such as `utm_*`, `gclid` and `fbclid` aside), up to the number of pages the search asked for.

If every source finds nothing, it returns no pages. If every source fails, it fails. Either way magpie goes on to the next search API in its list, so keep your usual APIs below it as a fallback.

## When a quota runs out

The plugin goes by what each source answers, so there is no limit or reset time to set:

| What happens | What the plugin does |
|---|---|
| A source says its quota is used up, it is asked too often, or its key is no good | This search asks the next one at once. Later searches pass the source over and try it again after a while, then after longer, an hour at most |
| A source fails or times out twice in a row | Later searches pass it over too, ten minutes at most at a time, so they don't all wait for it |
| It answers again | It has its place back |
| A source has several keys | They take turns, and one that is used up is passed over. The next source is asked only when all of them are |

This needs a source on standby. The common mixes on the page come with free ones. When a list of your own has none, a button under it adds them.

Five search APIs answer without a key:

| Source | Without a key |
|---|---|
| Keenable | about 1000 searches an hour for each address (measured in December 2026; it says this may change). It logs and keeps the queries |
| Parallel | rate limited; how much isn't said |
| TinyFish | not said; refused after about 50 searches when measured in December 2026 |
| AnySearch | 20 a day for each address |
| You.com | 100 a day for each address, and often rate limited |

**A key with pay-as-you-go turned on isn't refused: it goes on, and is billed.** The plugin can't tell that its free part is used up. To use the free quota alone, leave pay-as-you-go off in the provider's console.

## Search APIs it can mix

Each one is asked, and its reply read, the way magpie asks the same API in its own Web search list.

| Id | Search API | Key |
|---|---|---|
| `tavily` | Tavily | needed |
| `brave` | Brave Search | needed |
| `exa` | Exa | needed |
| `firecrawl` | Firecrawl | needed |
| `you` | You.com | optional: without one, its free search |
| `deepseek` | DeepSeek search | needed |
| `volcengine` | Doubao Search (Volcengine) | needed |
| `wsa` | Yuanbao Search (Tencent Cloud) | needed |
| `qianfan` | Baidu Qianfan (Baidu Search) | needed: an API key of the Qianfan platform |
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

Once installed, magpie's sidebar has **Search Mix** under **Plugin pages** (with the navigation at the top, it is next to **Plugins**).

Start from a common mix, or pick your own with **Add a source**: two at least. Drag the handle at the left of a row to move it, or focus the handle and press the up and down arrows. The sources above **Standby** are asked in every search. Those below take the place of one that is out of quota, fails or finds nothing.

### 2. Type the keys

A source marked **Add its key** needs one. Press that, paste the key, and press **Save** at the end. A source without its key is passed by.

- Several keys for one source are split by `|`, or pasted one a line. They are used in turn, and one that is out of quota is passed over.
- A source such as Keenable or Parallel works without a key. Given one, it uses yours.
- The settings at the right of a row take an address of your own, such as a relay or gateway. A key goes with its address: at another one it has to be typed again, and the one saved isn't sent there.
- A key saved is not shown again. Type another to replace it.
- A key typed in magpie's **Web search** isn't brought over: press the copy button beside it there, and paste it here.

### 3. Turn it on

In **Settings › Models › Web search**, pick **magpie-search-mix** under **Search APIs** and press **Add**. It needs no key there. This is done once: later changes to the sources and their keys are made on the plugin's page only. A magpie before v0.1.8089 shows a key box and an address box. Leave them empty, and never mind **Add a key** under its row.

magpie puts what is added last in its list, and stops at the first search API that finds something. So when the list has others already, do one of these:

- **Ask the plugin first:** drag it to the top. The others stay below it as a fallback.
- **Ask them all together:** in **Settings › Models › Advanced**, set **Ask the search APIs** to **All at once**. That takes in what is in the list at the time: press it again after adding another.

To have only the search APIs already in the list asked together, you don't need the plugin: see [magpie's own mix mode](#magpies-own-mix-mode).

Press **Test** on the plugin's row and every source is searched once. When all answer, it shows the time they took. When one doesn't, it says which and why: `✗ Tavily: 429 (rate limited) · ✓ DeepSeek · ✓ Parallel`.

### When the list has the same search APIs

The plugin's sources and the search APIs in magpie's list are kept apart. Each has its own key, neither is given the other's, and changing or removing one leaves the other as it is. So keep each API in one place. Simplest is to have them all in the plugin, with magpie-search-mix alone in the list.

With the same one in both, say Tavily:

| How the list is asked | What happens |
|---|---|
| In order, the plugin first | The plugin's Tavily is asked. The list's is asked only when none of the plugin's sources gives a page |
| In order, the plugin last | The list's is asked. The plugin is asked only when none of the others gives a page |
| All at once | Tavily is asked twice, with each one's key, and costs two searches. A page is still kept once, so there are no more of them |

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
- Each time magpie changes `plugins.json`, it keeps the version before as `plugins.json.bak`. A key just cleared is gone from the disk once that file changes again, as it does when the plugin is removed.
- Keys written in the key field instead ([without the page](#without-the-page)) are kept by magpie, as any search API's are.

### Turning it off, and removing it

With the plugin off or removed, its row in **Web search** says it isn't available. Searches pass it by, and the other search APIs go on as before. Turned on or installed again, it is back as it was. To be rid of the row, press **Remove** there.

When the plugin is removed, magpie keeps its settings in `plugins.json`, **the sources and keys typed on the page included**, and puts them back when it is installed again, in case it was removed by mistake. To leave nothing behind:

1. Press **Clear** at the top right of the page, then **Save**.
2. Remove the plugin in **Plugins › Installed**.

If it is removed already, install it once more and do the same.

### Without the page

The sources and their keys can also be written in magpie-search-mix's key field from a terminal, joined by `+`:

```sh
magpie search add magpie-search-mix:mix 'deepseek=sk-…+parallel+tavily=tvly-…'
magpie search move magpie-search-mix:mix 1
```

In a magpie before v0.1.8089, the same text can be typed in the key box in **Web search**. One written before goes on working.

Once sources are saved on the page, they and their order are the page's. A key that isn't typed there is taken from the key field, for the same API at the same address, so whoever wrote a key field before has nothing to type again. The page can't see the key field, and says such a source has no key yet. To go back to the key field altogether, remove every source on the page and save.

The key field holds the sources in the order they are asked (unless the `order` option is `"random"`), joined by `+`. Each source is:

```text
<id>[=<key>[|<key>…]][@<base url>]
```

| Example | Meaning |
|---|---|
| `keenable` | Keenable's public endpoint, no key |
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
| `sources` | none | the sources picked on the page, such as `["deepseek", "parallel", {"api": "searxng", "url": "https://searx.example.com"}]` |
| `keys` | none | the keys typed on the page, by source: `{"deepseek": "…", "tavily@https://relay.example.com": "…"}` |
| `width` | `2` | how many sources are asked at once |
| `order` | `"listed"` | the order the sources are asked in: `"listed"`, as they are listed; `"random"`, shuffled anew for each search. `{"width": 1, "order": "random"}` asks one source at random each time, the next taking its place if it fails |
| `perSourceSeconds` | `10` | how long a source is waited for before the next one takes its place; a whole search takes 25 seconds at most |
| `logDir` | none | a folder to log each search to (`search-mix.jsonl`): each source's time, pages or error, and those it passed over. Never the query or a key |

**A search takes 25 seconds at most.** All the sources, stand-ins and further keys share that time. When it is up, no other source is asked and the pages found so far are returned; only a search with none fails. magpie waits 30 seconds for an attempt, which leaves a few to merge and return.

Each JSON reply can be up to 10 MiB. For MCP event streams the same limit applies to the bytes read through the matching event. If a successful HTTP reply exceeds the limit, the plugin tries the next source. An HTTP refusal still rests the key even if its body is too large to read.

A query longer than an API takes is cut to its limit: DeepSeek 128 characters, Doubao 100, Zhipu 70, You.com's free search and Brave 50 words and 400 characters. Baidu Qianfan reads only the first 72 characters, a Chinese one counted as two.

Diagnostics use local explanations and recognized error codes. They omit the upstream error message and raw response body.

## How many pages

magpie gives the agent a search API's pages up to the number the search asked for. Claude Code's WebSearch and Codex's web_search name no number, so magpie uses its **Results per search** setting: 6 by default, 1 to 20 (magpie v0.1.3199 and later; before that, always 6). magpie's web-search MCP server takes the number its caller names, 1 to 20. This plugin mixes within that number.

In a small personal test of 60 questions, each with a known answer and official site, 6 pages were scored on whether they held the official site and the answer (120 points in all):

| 6 pages from | Score |
|---|---|
| Keenable and Parallel, in turn | No score shown |
| DeepSeek and Parallel, in turn | 112 |
| Keenable, Parallel and Tavily, in turn | No score shown |
| Parallel alone | 111 |
| Keenable alone | No score shown |
| Tavily alone | No score shown |
| DeepSeek alone | 94 |

DeepSeek was searched in October 2026; Parallel in December, without a key.

"No score shown" only means the score is not displayed: Keenable's and Tavily's terms restrict publishing benchmark results. The sources that can be mixed and the usual combinations are unchanged.

With only 6 pages, a third source may push out good pages of the first two, which is why `width` is 2. Which two you mix matters too. With other questions the order may change, so your results will depend on yours.

## magpie's own mix mode

magpie v0.1.3199 and later can mix the search APIs set up in its own Web search list, from [yetone/magpie#2845](https://github.com/yetone/magpie/issues/2845). It is off by default. To mix every enabled search API, set **Ask the search APIs** to **All at once** in **Settings › Models › Advanced**. To mix only some of them, or to turn it off, use a terminal:

```sh
magpie search mix deepseek,tavily
magpie search mix off
```

It asks all the APIs it mixes at once and gives the agent up to twice the search's number of pages, at most 20. This plugin differs in three ways:

- It asks `width` sources at once, 2 by default; the others only stand in for one that fails. So when you mix three or more APIs, a search asks fewer of them than magpie's mode, which asks every mixed API each time.
- Its pages stay within the search's number.
- A source that is out of quota, fails, or takes over 10 seconds gives its place to the next, and later searches pass it over. magpie's mode asks no other in its place: once one has found pages, it waits 10 seconds more for the rest (since v0.1.8089; before, until every API had answered or timed out).

If your magpie has its own mix mode and you don't need these, try that first.

With **All at once** on, the plugin counts as one more API in the list, so keep each API in one place: see [When the list has the same search APIs](#when-the-list-has-the-same-search-apis).

## Costs

Each search costs one search on every source asked: two by default, more when one gives its place to the next. **Test** searches every source once. Check each API's own pricing and free allowance. To use only what is free, see [When a quota runs out](#when-a-quota-runs-out).

## Development

```sh
bun test
SEARCH_MIX_SOURCES='keenable+parallel' bun scripts/try.js "a question"
```

`scripts/try.js` runs one search with real APIs and prints what each source did and the merged pages, never a key.

To add a search API, add an entry to `src/vendors.js` (how to ask it and how to read its reply) and tests to `test/vendors.test.js`, then run `bun run page` to update the page's list. One that takes its own request goes in `src/vendors-rest.js`; one that speaks MCP goes in `src/vendors-mcp.js`, over the client in `src/mcp.js`. Their tests are `test/vendors-rest.test.js` and `test/vendors-mcp.test.js`.

## License

MIT. `test/fixtures/` holds example replies from magpie's own tests, under magpie's MIT License (see `test/fixtures/NOTICE.md`). The logos on the page are from lobe-icons and simple-icons (see `page/NOTICE.md`).
