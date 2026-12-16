import type { ArgumentsSchema, Schema } from "./tools.ts";
import { APIError } from "./request.ts";
import {
  VERTICAL_CHOICES,
  VERTICAL_MAX_PAGE,
  VERTICAL_PARAMS,
  describePlatformEndpoints,
  describeVerticalCredits,
  describeVerticalEndpoints,
  findVerticalEndpoint,
  platformsWithEndpoint,
  verticalEndpoints,
  verticalPlatformLabels,
  verticalPlatforms,
  type VerticalCategory,
} from "./verticals.ts";

// The tools Search1API's MCP server has that the first plugin release did
// not: maps, query_dataset, social, ecommerce and deepcrawl, plus crawl's
// highlights and summary. Arguments follow this plugin's camelCase; bodies
// and query strings match Search1API's API and its MCP server.

/** Sends one API call: a POST /name with a body, or a GET of path. */
export type Send = (
  name: string,
  payload: Record<string, unknown> | undefined,
  signal: AbortSignal,
  path?: string,
) => Promise<unknown>;

export const crawlProperties: Record<string, Schema> = {
  url: { type: "string", format: "uri" },
  highlights: {
    type: "string", minLength: 1, maxLength: 1000,
    description: "What you need from the page, as a question or phrase. Returns only the passages that answer it instead of the whole page.",
  },
  summary: {
    type: "boolean",
    description: "Return a short summary of the page (an overview sentence and up to 6 key points) instead of the whole page.",
  },
  summaryPrompt: {
    type: "string", maxLength: 4000,
    description: "What the summary should focus on and how it should read (length, format, language). Implies summary.",
  },
  includeContent: {
    type: "boolean",
    description: "With highlights or summary, also return the whole page. Defaults to false.",
  },
};

export const CRAWL_DESCRIPTION =
  "Read a public web page and return its title, URL and main content as text. " +
  "When you only need part of a long page (a price, a date, one section of the docs), pass highlights with what you are looking for: " +
  "you get only the passages that answer it, copied verbatim in page order. " +
  "When only the gist is needed, pass summary (optionally summaryPrompt to steer it) to get a short summary instead of the page. " +
  "Costs 1 credit, plus 2 when highlights are returned and 2 when a summary is returned.";

export function crawlBody(args: Record<string, unknown>) {
  // highlights cost 2 credits, so a blank query is refused before any request
  if (typeof args.highlights === "string" && !args.highlights.trim())
    throw new Error("highlights must not be blank.");
  const body: Record<string, unknown> = { url: args.url };
  const include = args.includeContent === true;
  if (args.highlights !== undefined)
    body.highlights = include ? { query: args.highlights, include_content: true } : { query: args.highlights };
  const prompt = typeof args.summaryPrompt === "string" ? args.summaryPrompt.trim() : "";
  if (args.summary === true || prompt)
    body.summary = { ...(prompt && { prompt }), ...(include && { include_content: true }) };
  return body;
}

export const mapsProperties: Record<string, Schema> = {
  query: {
    type: "string", minLength: 1, maxLength: 1000,
    description: "What to look for on the map, such as \"coffee shops\" or \"dentists in Austin\"; a place name in the query sets the area when no location is given.",
  },
  country: { type: "string", minLength: 2, maxLength: 2, description: "Two-letter country code for local results. Defaults to us." },
  language: { type: "string", maxLength: 20, description: "Result language, such as en, de or zh-CN. Defaults to en." },
  latitude: { type: "number", minimum: -90, maximum: 90, description: "Search around this point instead of letting the query decide the area; goes with longitude. Required for page 2 and later." },
  longitude: { type: "number", minimum: -180, maximum: 180, description: "Goes with latitude." },
  zoom: { type: "number", minimum: 3, maximum: 30, description: "Map zoom around latitude/longitude; higher is a smaller area. Defaults to 14." },
  page: { type: "integer", minimum: 1, maximum: 6, description: "Google Maps page; each page is a separate 3-credit call and pages after the first need latitude and longitude." },
  maxResults: { type: "integer", minimum: 1, maximum: 20, description: "How many places the answer needs from the page; fewer places do not lower the price." },
};

export const MAPS_DESCRIPTION =
  "Find local businesses and places on Google Maps when the user asks where something is, wants nearby options, or needs a list of businesses with contact details. " +
  "Returns one page of up to 20 places, each with its name and Google Maps link plus address, phone, website, category, rating, review count, coordinates and opening hours when available. " +
  "Costs 3 credits per page, however many places it holds; use search for webpages and crawl to read a business website.";

export function mapsBody(args: Record<string, unknown>) {
  const located = args.latitude !== undefined || args.longitude !== undefined;
  if (located && (args.latitude === undefined || args.longitude === undefined))
    throw new Error("latitude and longitude go together.");
  if (args.zoom !== undefined && !located) throw new Error("zoom needs latitude and longitude.");
  if (typeof args.page === "number" && args.page > 1 && !located)
    throw new Error("page 2 and later need latitude and longitude.");
  if (typeof args.country === "string" && !/^[a-zA-Z]{2}$/.test(args.country))
    throw new Error("country must be a two-letter code.");
  return {
    query: args.query,
    ...(args.country === undefined ? {} : { country: args.country }),
    ...(args.language === undefined ? {} : { language: args.language }),
    ...(located ? {
      location: {
        latitude: args.latitude,
        longitude: args.longitude,
        ...(args.zoom === undefined ? {} : { zoom: args.zoom }),
      },
    } : {}),
    ...(args.page === undefined ? {} : { page: args.page }),
    ...(args.maxResults === undefined ? {} : { max_results: args.maxResults }),
  };
}

export const datasetProperties: Record<string, Schema> = {
  dataset: { type: "string", enum: ["gta6"], description: "Dataset to query: gta6 for GTA 6 gameplay." },
  query: {
    type: "string", minLength: 1, maxLength: 500,
    description: "The question in natural language, with any platform or version in the question itself; non-English questions are translated before matching.",
  },
  maxResults: { type: "integer", minimum: 1, maximum: 10, description: "Maximum facts to return. Defaults to 5." },
};

export const DATASET_DESCRIPTION =
  "Answer a question from a curated dataset of facts that Search1API has collected from many sources and cross-checked, instead of searching the open web. " +
  "Use it when the question falls in a listed dataset: gta6 covers GTA 6 (Grand Theft Auto VI) gameplay, such as missions, vehicles, weapons, money, collectibles, properties, controls, settings and performance, and bugs and fixes. " +
  "Each result is one short fact with its relevance, a confidence score, how many independent sources state it, whether sources disagree, and source links to cite. " +
  "When found is false the dataset has no answer: say so or use search, and do not present the closest facts as the answer. Costs 1 credit only when found is true.";

export function datasetBody(args: Record<string, unknown>) {
  return {
    dataset: args.dataset,
    query: args.query,
    ...(args.maxResults === undefined ? {} : { max_results: args.maxResults }),
  };
}

const LEGEND = "Endpoints by platform, written as endpoint (required param, any one of those joined by \"or\"; optional params)";
const text = (description: string): Schema => ({ type: "string", maxLength: 2048, description });

function verticalSchema(category: VerticalCategory): ArgumentsSchema {
  const shared = {
    platform: { type: "string", enum: verticalPlatforms(category), description: category === "social" ? "Platform to read from." : "Site to read from." },
    endpoint: { type: "string", enum: verticalEndpoints(category), description: "What to fetch; a platform has only the endpoints the tool description lists for it." },
  } satisfies Record<string, Schema>;
  const properties: Record<string, Schema> = category === "social" ? {
    ...shared,
    handle: text("Account handle or username, with or without a leading @; the page username for facebook. On tiktok video it is the author's username and only goes with id."),
    url: text("Public URL of the profile, page, post, video, channel, subreddit or thread on that platform; full URLs, not short links."),
    id: text("The platform's id of the object: an X post id, an Instagram post shortcode, a numeric Facebook page id, a TikTok video id, or a YouTube video id or channel id (UC...)."),
    query: text("Keywords, for a search endpoint."),
    cursor: text("pagination.next_cursor of the previous page, with the other arguments unchanged, to get the next page. On youtube video/comments, a comment's replies_cursor lists its replies."),
    sort: text("Result order, on endpoints that list sort. x search: latest (default) or top. reddit search: relevance (default), hot, top, new or comments. reddit subreddit: hot (default), new, top or rising. reddit post/comments: best (default), top, new, controversial, old or qa."),
    time: { type: "string", enum: [...VERTICAL_CHOICES.time], description: "Time window. youtube search: day, week, month or year. reddit search and subreddit: any value, applied to sort top." },
    language: text("Language code of the transcript to return, such as en (the default) or pt-BR, for youtube video/transcript."),
    name: text("Subreddit name, with or without the r/ prefix, for reddit subreddit."),
    country: text("Two-letter ISO country code such as us, jp or gb, for x trends; worldwide when neither country nor woeid is given."),
    woeid: { type: "integer", minimum: 1, description: "Yahoo WOEID of a country or city (2459115 is New York), for x trends; takes precedence over country." },
  } : {
    ...shared,
    url: text("Public URL of the product page on that site; of one of its search result pages, for a search endpoint that lists url; or of an Amazon ranking page, for bestsellers. Full URLs, not short links."),
    id: text("The site's product id: an Amazon ASIN, a Walmart or eBay item number, or an Etsy listing id."),
    query: text("Keywords to search for, or the text to complete for search/suggestions."),
    country: text("Two-letter country code; us when omitted, unless a url names the site. amazon marketplace: us, gb, ca, de, fr, it, es, nl, be, se, pl, tr, jp, in, au, mx, br, ae, sa or eg. ebay site: us, uk, de, fr, it, es, au, ca, ie, at, ch, nl, be, pl, hk, sg, my or ph. google_shopping: the shopper's country."),
    language: text("Language code of the results, such as en or de, for google_shopping search."),
    page: { type: "integer", minimum: 1, maximum: VERTICAL_MAX_PAGE, description: "Results page to fetch, starting at 1 (the default); each page is a separate call." },
    sort: text("Result order. amazon search: relevance (default), price_asc, price_desc, rating, newest or best_sellers. walmart product/reviews: relevance (default) or newest."),
    category: text("Category to rank, for amazon bestsellers: a department id such as electronics, a category node id, or department/node such as electronics/172541."),
    type: { type: "string", enum: [...VERTICAL_CHOICES.type], description: "Ranking to list, for amazon bestsellers; bestsellers when omitted." },
  };
  return { type: "object", properties, required: ["platform", "endpoint"], additionalProperties: false };
}

export const socialArgs = verticalSchema("social");
export const ecommerceArgs = verticalSchema("ecommerce");

export const SOCIAL_DESCRIPTION =
  `Get structured data from social media platforms: ${verticalPlatformLabels("social")}. ` +
  "Use when the user wants a specific profile, post, thread, video, transcript or comment list, or a search inside one platform, as JSON fields (text, authors, counts, timestamps, media) instead of page text. " +
  `Pick a platform and one of its endpoints, and pass the param that endpoint needs. ${LEGEND}. ${describeVerticalEndpoints("social")} ` +
  "A list endpoint returns one page; when pagination.has_more is true, pass pagination.next_cursor back as cursor for the next. " +
  `${describeVerticalCredits("social")} Use search for results across the web and crawl to read any other page.`;

export const ECOMMERCE_DESCRIPTION =
  `Get structured product data from e-commerce sites: ${verticalPlatformLabels("ecommerce")}. ` +
  "Use when the user wants product search results, a product's details (title, brand, price, rating, images, availability, seller, variants), seller offers, reviews or bestsellers from one of these sites, as JSON fields instead of page text. " +
  `Pick a platform and one of its endpoints, and pass the param that endpoint needs. ${LEGEND}. ${describeVerticalEndpoints("ecommerce")} ` +
  "A list returns one page; when pagination.has_more is true, pagination.next_cursor is the number to pass as page for the next. " +
  `${describeVerticalCredits("ecommerce")} Use search for results across the web and crawl to read any other page.`;

/**
 * GET /{category}/{platform}/{endpoint} with the params as the query string.
 * A pair the catalog does not have, or a call without the param the endpoint
 * needs, is refused here without a request, so it is never charged.
 */
export async function vertical(category: VerticalCategory, args: Record<string, unknown>, send: Send, signal: AbortSignal) {
  const platform = String(args.platform);
  const endpoint = String(args.endpoint);
  const spec = findVerticalEndpoint(category, platform, endpoint);
  if (!spec) {
    const elsewhere = platformsWithEndpoint(category, endpoint);
    throw new Error(
      `${platform} has no "${endpoint}" endpoint. Endpoints for ${platform}, with the params each takes: ${describePlatformEndpoints(category, platform)}.` +
        (elsewhere.length ? ` "${endpoint}" exists for: ${elsewhere.join(", ")}.` : "") +
        " No request was made and nothing was charged.",
    );
  }
  const query = new URLSearchParams();
  for (const name of VERTICAL_PARAMS[category]) {
    const value = args[name];
    if (value === undefined || String(value).trim() === "") continue;
    query.set(name, String(value).trim());
  }
  const needs: readonly string[] = spec.needs;
  if (needs.length && !needs.some((name) => query.has(name)))
    throw new Error(`${platform} ${endpoint} needs ${needs.join(" or ")}. No request was made and nothing was charged.`);
  const search = query.toString();
  return send(category, undefined, signal, `${category}/${platform}/${endpoint}${search ? `?${search}` : ""}`);
}

const pathRules = (description: string): Schema => ({
  type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 200 }, description,
});

export const deepcrawlProperties: Record<string, Schema> = {
  url: { type: "string", format: "uri", description: "Site or section to crawl, such as https://example.com/docs/; required unless taskId is given." },
  maxPages: { type: "integer", minimum: 1, maximum: 50, description: "Most pages to read, taken in discovery order after the path rules; the price is the same for any number. Defaults to 10." },
  includePaths: pathRules("Only read URLs whose path matches one of these rules. A rule without * is a path prefix on segment boundaries (\"/docs\" matches /docs/api but not /docsearch); a rule with * must match the whole path, and * also matches / (\"/blog/*\")."),
  excludePaths: pathRules("Skip URLs whose path matches one of these rules, with the same syntax as includePaths; exclusion wins over inclusion."),
  type: { type: "string", enum: ["sitemap", "all"], description: "Where URLs come from: sitemap uses the site's sitemap, or the links on the start page when it has none; all uses every link discovered from the start URL, which can include other sites. Defaults to sitemap." },
  taskId: { type: "string", minLength: 1, maxLength: 200, description: "taskId from an earlier deepcrawl result that was still running; collects that crawl for free instead of starting a new one, and the other arguments are ignored." },
};

export const DEEPCRAWL_DESCRIPTION =
  "Read many pages of one website in a single task, such as a documentation section, when the user needs content from across a site rather than one page. " +
  "Finds the site's URLs through its sitemap, keeps those whose path matches the path rules, and returns up to maxPages pages with title, URL and Markdown text, plus page counts and the URLs that failed. " +
  "Costs 20 credits per started task, however many pages it reads. Waits up to about 35 seconds; if the crawl is still running, the result holds a taskId, and calling deepcrawl again with that taskId collects the pages at no cost. " +
  "Use crawl for a single page and sitemap for a list of URLs without their content.";

/** Mutable so tests can shorten it; magpie gives a tool call 55 seconds, and the deadline counts the starting POST too. */
export const DEEPCRAWL_POLLING = { intervalMs: 2_000, timeoutMs: 35_000 };
export const DEEPCRAWL_TEXT_LIMITS = { perPage: 8_000, total: 80_000 };
const RUNNING = new Set(["queued", "waiting", "processing", "running", "unknown"]);

type Status = {
  taskId?: string; status?: string; message?: string; error?: string | null;
  stats?: unknown; failed?: unknown; resultUrl?: string | null;
  pages?: Array<{ url?: unknown; title?: unknown; content?: unknown }>;
};

function cut(value: string, limit: number) {
  let out = value.slice(0, Math.max(0, limit));
  const last = out.charCodeAt(out.length - 1);
  if (out.length < value.length && last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

function completed(taskId: string, status: Status) {
  let remaining = DEEPCRAWL_TEXT_LIMITS.total;
  let truncated = false;
  const pages = (Array.isArray(status.pages) ? status.pages : []).map((page) => {
    const content = typeof page.content === "string" ? page.content : "";
    const textOut = cut(content, Math.min(DEEPCRAWL_TEXT_LIMITS.perPage, remaining));
    remaining -= textOut.length;
    const shortened = textOut.length < content.length;
    truncated ||= shortened;
    return {
      url: page.url,
      title: typeof page.title === "string" && page.title ? page.title : page.url,
      text: textOut,
      ...(shortened ? { truncated: true, contentLength: content.length } : {}),
    };
  });
  const resultUrl = status.resultUrl || undefined;
  return {
    taskId,
    status: "completed",
    ...(status.message ? { message: status.message } : {}),
    pages,
    ...(status.stats ? { stats: status.stats } : {}),
    failed: Array.isArray(status.failed) ? status.failed : [],
    ...(resultUrl ? { resultUrl } : {}),
    truncated,
    ...(truncated ? { note: `Page text was shortened (at most ${DEEPCRAWL_TEXT_LIMITS.perPage} characters per page and ${DEEPCRAWL_TEXT_LIMITS.total} in total).${resultUrl ? " resultUrl holds every page in full;" : ""} read a single page in full with crawl.` } : {}),
  };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });

/**
 * Starts a crawl (POST /deepcrawl) or resumes one by taskId, then polls
 * GET /deepcrawl/status/{taskId} until it finishes or the wait runs out.
 * Status answers 404 for an unknown task and 500 for a failed one; their
 * bodies are not read, like every other error body.
 */
export async function deepcrawl(args: Record<string, unknown>, send: Send, signal: AbortSignal) {
  // Measured from the start of the call: the POST that starts a crawl can
  // itself take up to 30s, and the taskId of a started (paid) crawl has to
  // reach the model before magpie's 55s limit cuts the call off.
  const deadline = Date.now() + DEEPCRAWL_POLLING.timeoutMs;
  const resuming = typeof args.taskId === "string";
  let taskId: string;
  if (resuming) {
    taskId = (args.taskId as string).trim();
    if (!taskId) throw new Error("taskId must not be blank.");
  } else {
    if (typeof args.url !== "string") throw new Error("url is required unless taskId is given.");
    const started = await send("deepcrawl", {
      url: args.url,
      ...(args.type === undefined ? {} : { type: args.type }),
      max_pages: args.maxPages ?? 10,
      ...(args.includePaths === undefined ? {} : { include_paths: args.includePaths }),
      ...(args.excludePaths === undefined ? {} : { exclude_paths: args.excludePaths }),
      format: "json",
    }, signal) as { taskId?: unknown };
    if (typeof started?.taskId !== "string" || !started.taskId)
      throw new Error("Search1API deepcrawl did not return a task id.");
    taskId = started.taskId;
  }
  let wait = !resuming;
  while (true) {
    if (wait) {
      if (Date.now() + DEEPCRAWL_POLLING.intervalMs > deadline) break;
      await sleep(DEEPCRAWL_POLLING.intervalMs, signal);
    }
    wait = true;
    let status: Status;
    try {
      status = await send("deepcrawl/status", undefined, signal, `deepcrawl/status/${encodeURIComponent(taskId)}`) as Status;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof APIError && error.status === 404) {
        if (!resuming) continue; // a task just started may not be visible yet
        throw new Error(`Deepcrawl task ${taskId} was not found; it may have expired. Start a new crawl with url.`);
      }
      if (error instanceof APIError && error.status === 500)
        throw new Error(`Deepcrawl task ${taskId} failed.`);
      if (error instanceof APIError && error.status !== 429 && error.status < 500) throw error;
      continue;
    }
    const state = status?.status ?? "processing";
    if (state === "completed") return completed(taskId, status);
    if (state === "failed")
      throw new Error(`Deepcrawl task ${taskId} failed: ${status.error || status.message || "no reason given"}`);
    if (!RUNNING.has(state)) continue;
  }
  return {
    taskId,
    status: "running",
    pages: [],
    note: `The crawl is still running. Call deepcrawl again with {"taskId": "${taskId}"} in a few seconds to collect the pages; checking costs no credits and does not start a new crawl.`,
  };
}
