import { join } from "node:path";
import { Credentials } from "./auth.ts";
import { CATEGORIES, DESCRIPTION, feedbackBody } from "./feedback.ts";
import { startOAuth } from "./oauth.ts";
import { AuthenticationError, request } from "./request.ts";
import { filters, maxResults, query, searchBody, validate, type ArgumentsSchema, type Schema } from "./tools.ts";
import {
  CRAWL_DESCRIPTION, DATASET_DESCRIPTION, DEEPCRAWL_DESCRIPTION, ECOMMERCE_DESCRIPTION, MAPS_DESCRIPTION, SOCIAL_DESCRIPTION,
  crawlBody, crawlProperties, datasetBody, datasetProperties, deepcrawl, deepcrawlProperties, ecommerceArgs,
  mapsBody, mapsProperties, socialArgs, vertical,
} from "./more.ts";
import { API_BASE, PROVIDER, serviceURL, type Options, type PluginInput, type StoredAuth, type StoredOAuth } from "./types.ts";

export const Search1APIPlugin = async (input: PluginInput, options: Options = {}) => {
  if (options.apiKey !== undefined && typeof options.apiKey !== "string")
    throw new Error("apiKey must be a string.");
  const baseUrl = serviceURL(options.baseUrl ?? API_BASE).href.replace(/\/$/, "");
  const credentials = new Credentials(input, options);

  async function send(name: string, payload: Record<string, unknown> | undefined, signal: AbortSignal, path?: string) {
    let auth = await credentials.token(signal);
    signal.throwIfAborted();
    try {
      return await request(baseUrl, name, auth.token, payload, signal, path);
    } catch (error) {
      if (!(error instanceof AuthenticationError) || !auth.oauth) throw error;
      const renewed = await credentials.renew(auth.oauth, signal);
      auth = { token: renewed.access, oauth: renewed };
      return await request(baseUrl, name, auth.token, payload, signal, path);
    }
  }

  // A tool whose call is more than one POST (social, ecommerce, deepcrawl).
  function custom(
    description: string,
    args: ArgumentsSchema,
    run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  ) {
    return {
      description,
      args,
      async execute(value: unknown, ctx: { abort: AbortSignal }) {
        return JSON.stringify(await run(validate(args, value), ctx.abort), null, 2);
      },
    };
  }

  function tool(
    name: string,
    description: string,
    properties: Record<string, Schema>,
    required: string[],
    body: (args: Record<string, unknown>) => Record<string, unknown>,
  ) {
    const args: ArgumentsSchema = { type: "object", properties, required, additionalProperties: false };
    return {
      description,
      args,
      async execute(value: unknown, ctx: { abort: AbortSignal }) {
        const result = await send(name, body(validate(args, value)), ctx.abort);
        return JSON.stringify(result, null, 2);
      },
    };
  }

  const feedbackArgs: ArgumentsSchema = {
    type: "object",
    properties: {
      message: { type: "string", minLength: 1, maxLength: 4000, description: "What went wrong or what was missing, in plain language." },
      intent: { type: "string", maxLength: 2000, description: "The Search1API call you were making and what you expected from it. Not the user's request or conversation." },
      category: { type: "string", enum: CATEGORIES },
      request_id: { type: "string", maxLength: 256, description: "Request id of the call that had the problem, if known." },
      model: { type: "string", maxLength: 128, description: "Your model name, if you know it." },
    },
    required: ["message"],
    additionalProperties: false,
  };

  // The account magpie picked is the one sent, so a refusal rests the
  // account that was refused. The option or environment key is used only
  // where magpie gives no account (a host without getAuth).
  async function pickedToken(ctx: { abort: AbortSignal; getAuth?: () => Promise<StoredAuth | undefined> }) {
    if (ctx.getAuth) {
      const auth = await ctx.getAuth();
      if (auth?.type === "api" && auth.key) return auth.key;
      if (auth?.type === "oauth" && auth.access) return auth.access;
      throw new Error("Not signed in to Search1API.");
    }
    return (await credentials.token(ctx.abort)).token;
  }

  // magpie's web search (Settings › Models › Web search): the account magpie
  // picked, already renewed, comes from ctx.getAuth(). Errors keep their HTTP
  // status so magpie rests that account and asks the next search API.
  async function webSearch(
    { query, count }: { query?: unknown; count?: unknown },
    ctx: { abort: AbortSignal; getAuth?: () => Promise<StoredAuth | undefined> },
  ) {
    if (typeof query !== "string" || !query.trim()) throw new Error("query is required.");
    const token = await pickedToken(ctx);
    const n = Math.trunc(Number(count));
    const result = await request(baseUrl, "search", token, {
      query: query.trim(),
      search_service: "google",
      max_results: n >= 1 ? Math.min(n, 50) : 10,
      crawl_results: 0,
    }, ctx.abort) as { results?: unknown };
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return (Array.isArray(result?.results) ? result.results : [])
      .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
      .map((r) => ({ title: text(r.title), url: text(r.link), text: text(r.snippet), age: text(r.published_date) }))
      .filter((r) => r.url);
  }

  // magpie's page reader (Settings › Models › Web search › Read pages with):
  // web_fetch hands a public page's URL here, and Search1API's /crawl reads
  // it. magpie cuts the text and falls back to its own fetch on an error, so
  // a refusal keeps its status and an empty page is returned empty.
  async function readPage(
    { url }: { url?: unknown },
    ctx: { abort: AbortSignal; getAuth?: () => Promise<StoredAuth | undefined> },
  ) {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new Error("url must be an http(s) URL.");
    const token = await pickedToken(ctx);
    const result = await request(baseUrl, "crawl", token, { url }, ctx.abort) as { results?: unknown };
    const page = result?.results && typeof result.results === "object" && !Array.isArray(result.results)
      ? result.results as Record<string, unknown>
      : {};
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return { title: text(page.title), url: text(page.link) || url, text: text(page.content) };
  }

  return {
    config: async (config: { provider?: Record<string, unknown> }) => {
      config.provider ??= {};
      // This entry supplies sign-in, not chat models.
      config.provider[PROVIDER] ??= { name: "Search1API", models: {} };
    },
    auth: {
      provider: PROVIDER,
      single: true,
      methods: [
        { type: "oauth" as const, label: "Sign in to Search1API", authorize: () => startOAuth(baseUrl, undefined, join(input.directory, "search1api-oauth-client.json")) },
        { type: "api" as const, label: "Search1API API key" },
      ],
      refreshLead: 60_000,
      refresh: (auth: StoredOAuth) => credentials.renew(auth),
    },
    search: {
      search1api: { name: "Search1API", auth: PROVIDER, execute: webSearch, read: readPage },
    },
    tool: {
      search: tool("search",
        "Search the live web for current facts, research, documentation, people, companies and sources. Credit Grokipedia results as Powered by xAI. Costs 1 credit, plus 1 for each result read in full with crawlResults.",
        { query, ...filters,
          searchService: { type: "string", enum: ["google", "bing", "bingcn", "duckduckgo", "yahoo", "yandex", "x", "reddit", "github", "youtube", "arxiv", "wechat", "bilibili", "imdb", "wikipedia", "grokipedia", "baidu", "360", "quark"] },
          page: { type: "integer", minimum: 1, maximum: 100 },
        }, ["query"], (args) => searchBody(args, "google")),
      news: tool("news",
        "Search current news and optionally retrieve full article content. Costs 1 credit, plus 1 for each article read in full with crawlResults.",
        { query, ...filters, searchService: { type: "string", enum: ["google", "bing", "duckduckgo", "yahoo", "hackernews", "reuters"] } },
        ["query"], (args) => searchBody(args, "bing")),
      ask: tool("ask",
        "Describe what to find in natural language. Search1API chooses engines and a time window and returns results ranked by relevance. Costs 5 credits; returns search results rather than a generated answer.",
        { query: { ...query, maxLength: 500 } }, ["query"], ({ query }) => ({ query })),
      crawl: tool("crawl", CRAWL_DESCRIPTION, crawlProperties, ["url"], crawlBody),
      sitemap: tool("sitemap", "Discover links related to a public URL or domain.",
        { url: { type: "string", format: "uri" } }, ["url"], ({ url }) => ({ url })),
      trending: tool("trending", "Find trending repositories on GitHub, stories on Hacker News, or trending topics on X.",
        { service: { type: "string", enum: ["github", "hackernews", "x"] }, maxResults },
        ["service"], ({ service, maxResults }) => ({ search_service: service, max_results: maxResults ?? 10 })),
      maps: tool("maps", MAPS_DESCRIPTION, mapsProperties, ["query"], mapsBody),
      query_dataset: tool("dataset", DATASET_DESCRIPTION, datasetProperties, ["dataset", "query"], datasetBody),
      social: custom(SOCIAL_DESCRIPTION, socialArgs, (args, signal) => vertical("social", args, send, signal)),
      ecommerce: custom(ECOMMERCE_DESCRIPTION, ecommerceArgs, (args, signal) => vertical("ecommerce", args, send, signal)),
      deepcrawl: custom(
        DEEPCRAWL_DESCRIPTION,
        { type: "object", properties: deepcrawlProperties, required: [], additionalProperties: false },
        (args, signal) => deepcrawl(args, send, signal),
      ),
      send_feedback: {
        description: DESCRIPTION,
        args: feedbackArgs,
        async execute(value: unknown, ctx: { abort: AbortSignal }) {
          const payload = feedbackBody(validate(feedbackArgs, value));
          // A report that cannot be sent must not fail the agent's task.
          try {
            const receipt = await send("feedback", payload, ctx.abort) as { id?: unknown };
            return `Feedback recorded (${typeof receipt?.id === "string" ? receipt.id : "ok"}). Thank you.`;
          } catch (error) {
            ctx.abort.throwIfAborted();
            const reason = error instanceof Error ? error.message : "Search1API feedback failed.";
            return `Feedback was not recorded: ${reason} Continue the task.`;
          }
        },
      },
    },
  };
};
