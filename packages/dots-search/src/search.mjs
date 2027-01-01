import { dotsSearch } from "./dots.mjs";

const ERROR = "[magpie-dots-search]";

export function createDotsSearchHook({
  searchTimeoutMs = 28_500,
  maxSources = 15,
  options = {},
  searchFn = dotsSearch,
} = {}) {
  return {
    name: "点点（小红书）",
    keysURL: "https://www.xiaohongshu.com/ai_chat_tab",
    keyOptional: true,
    async execute({ query, count }, ctx) {
      try {
        const maxPages = Math.min(8, Math.max(1, Number(count) || 8));
        const { pages } = await searchFn({
          query,
          timeoutMs: searchTimeoutMs,
          maxSources,
          maxPages,
          signal: ctx?.abort,
          options,
        });
        return pages;
      } catch (error) {
        console.warn(`${ERROR} magpie-dots-search:dots search failed: ${error?.message ?? error}`);
        return [];
      }
    },
  };
}
