// SearchApi's Google web search, as a tool for every agent and as a web search
// API in magpie's Settings. The tool reads SEARCHAPI_API_KEY; the search entry
// uses the key magpie keeps for it.
import { search } from "./searchapi.mjs"

const envKey = () => {
  const k = (process.env.SEARCHAPI_API_KEY || "").trim()
  if (!k) throw new Error("SearchApi needs an API key: set SEARCHAPI_API_KEY")
  return k
}

// Links are passed on as Google gave them, google.com/goto redirects included.
const results = (data) =>
  (data.organic_results || [])
    .filter((o) => o && o.link)
    .map((o) => ({ position: o.position, title: o.title || o.link, link: o.link, snippet: o.snippet ?? null, date: o.date ?? null }))

// num asks Google for at most this many results; trimming here keeps count
// reliable even when a page comes back longer.
const upTo = (list, count) => {
  const n = Math.trunc(Number(count))
  return n >= 1 ? list.slice(0, n) : list
}

export const SearchApiTools = async () => ({
  tool: {
    web_search: {
      description:
        "Searches Google with SearchApi and returns the organic results in rank order, each with its title, link and snippet.",
      args: {
        type: "object",
        properties: {
          query: { type: "string", description: "what to search for, as you would type it into Google" },
          count: { type: "number", description: "how many results to return, 1 to 10 (10 when left out)" },
          page: { type: "number", description: "which page of results, from 1 (1 when left out)" },
        },
        required: ["query"],
      },
      async execute(args, ctx) {
        if (typeof args.query !== "string" || !args.query.trim()) throw new Error("query is a string")
        const d = await search({ query: args.query, count: args.count, page: args.page, key: envKey(), signal: ctx?.abort })
        return { results: upTo(results(d), args.count) }
      },
    },
  },
  search: {
    searchapi: {
      name: "SearchApi",
      keysURL: "https://www.searchapi.io/users/sign_up",
      async execute({ query, count, key }, ctx) {
        const found = results(await search({ query, count, key, signal: ctx?.abort }))
        return upTo(found, count).map((r) => ({ title: r.title, url: r.link, text: r.snippet ?? undefined, age: r.date ?? undefined }))
      },
    },
  },
})
