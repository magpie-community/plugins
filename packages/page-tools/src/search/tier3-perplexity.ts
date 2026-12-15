import { endpoint } from "../config.ts";

export interface PerplexityResultItem {
  title: string;
  url: string;
  snippet?: string;
  date?: string;
  last_updated?: string;
}

export interface PerplexitySearchResult {
  backend: "perplexity";
  results: PerplexityResultItem[];
  elapsedMs: number;
}

export interface PerplexitySearchInput {
  query?: string;
  queries?: string[];
  maxResults?: number;
  domainFilter?: string[];
  languageFilter?: string[];
  country?: string;
  contextSize?: "low" | "medium" | "high";
  maxTokens?: number;
  maxTokensPerPage?: number;
}

// Validates and builds the POST /search payload. Strictly targets /search.
export function buildPerplexityPayload(input: PerplexitySearchInput): Record<string, unknown> {
  let query: string | string[];
  if (Array.isArray(input.queries) && input.queries.length > 0) {
    if (input.queries.length > 5) {
      throw new Error("queries supports at most 5 entries");
    }
    const cleaned = input.queries.map((q) => String(q || "").trim()).filter(Boolean);
    if (cleaned.length === 0) throw new Error("queries must contain non-empty strings");
    query = cleaned;
  } else if (typeof input.query === "string" && input.query.trim()) {
    query = input.query.trim();
  } else {
    throw new Error("query or queries is required");
  }

  const payload: Record<string, unknown> = { query };

  if (input.maxResults !== undefined) {
    const n = Math.floor(Number(input.maxResults));
    if (!Number.isFinite(n) || n < 1 || n > 20) {
      throw new Error("max_results must be between 1 and 20");
    }
    payload.max_results = n;
  }

  if (Array.isArray(input.domainFilter) && input.domainFilter.length > 0) {
    const entries = input.domainFilter.map((d) => String(d).trim()).filter(Boolean);
    const hasAllow = entries.some((d) => !d.startsWith("-"));
    const hasBlock = entries.some((d) => d.startsWith("-"));
    if (hasAllow && hasBlock) {
      throw new Error("search_domain_filter cannot mix allowlist and blocklist (-) entries");
    }
    if (entries.length > 20) {
      throw new Error("search_domain_filter supports at most 20 entries");
    }
    if (entries.length) payload.search_domain_filter = entries;
  }

  if (Array.isArray(input.languageFilter) && input.languageFilter.length > 0) {
    if (input.languageFilter.length > 10) {
      throw new Error("search_language_filter supports at most 10 entries");
    }
    payload.search_language_filter = input.languageFilter.map((l) => String(l).trim()).filter(Boolean);
  }

  if (typeof input.country === "string" && input.country.trim()) {
    payload.country = input.country.trim().toUpperCase();
  }

  const hasTokenBudget = input.maxTokens !== undefined || input.maxTokensPerPage !== undefined;
  if (hasTokenBudget && input.contextSize !== undefined) {
    throw new Error("max_tokens / max_tokens_per_page are mutually exclusive with search_context_size");
  }
  if (input.contextSize !== undefined) {
    if (!["low", "medium", "high"].includes(input.contextSize)) {
      throw new Error("search_context_size must be low, medium, or high");
    }
    payload.search_context_size = input.contextSize;
  }
  if (input.maxTokens !== undefined) {
    const n = Math.floor(Number(input.maxTokens));
    if (!Number.isFinite(n) || n < 1) throw new Error("max_tokens must be a positive integer");
    payload.max_tokens = n;
  }
  if (input.maxTokensPerPage !== undefined) {
    const n = Math.floor(Number(input.maxTokensPerPage));
    if (!Number.isFinite(n) || n < 1) throw new Error("max_tokens_per_page must be a positive integer");
    payload.max_tokens_per_page = n;
  }

  return payload;
}

export function formatPerplexityResults(items: PerplexityResultItem[]): string {
  if (items.length === 0) return "No results.";
  return items
    .map((r, i) => {
      const date = r.date || r.last_updated;
      const lines = [`${i + 1}. ${r.title || r.url}`, `   ${r.url}`];
      if (date) lines.push(`   Date: ${date}`);
      if (r.snippet) lines.push(`   ${r.snippet}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

export function parsePerplexityResponse(body: any): PerplexityResultItem[] {
  const raw = Array.isArray(body?.results) ? body.results : [];
  return raw.map((r: any) => ({
    title: typeof r?.title === "string" ? r.title : "",
    url: typeof r?.url === "string" ? r.url : "",
    ...(typeof r?.snippet === "string" ? { snippet: r.snippet } : {}),
    ...(typeof r?.date === "string" ? { date: r.date } : {}),
    ...(typeof r?.last_updated === "string" ? { last_updated: r.last_updated } : {}),
  })).filter((r: PerplexityResultItem) => r.url);
}

export async function searchPerplexity(
  input: PerplexitySearchInput,
  opts: { apiKey: string; baseUrl: string; timeoutMs: number },
): Promise<PerplexitySearchResult> {
  const started = Date.now();
  const payload = buildPerplexityPayload(input);
  const res = await fetch(endpoint(opts.baseUrl, "/search"), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Perplexity HTTP ${res.status}: ${text}`);
  }
  const body = await res.json();
  return {
    backend: "perplexity",
    results: parsePerplexityResponse(body),
    elapsedMs: Date.now() - started,
  };
}
