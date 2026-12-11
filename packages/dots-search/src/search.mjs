import { dotsSearch } from "./dots.mjs";
import { imaSearch } from "./ima.mjs";

const ERROR = "[magpie-dots-search]";

export function createDotsSearchHook({
  searchTimeoutMs = 28_500,
  maxSources = 15,
  imaKnowledgeBaseId = "",
  imaTimeoutMs = 10_000,
  imaMaxResults = 8,
  options = {},
  searchFn = dotsSearch,
  imaSearchFn = imaSearch,
} = {}) {
  const hooks = {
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
  if (imaKnowledgeBaseId) {
    hooks.ima = {
      name: "IMA 知识库",
      keysURL: "https://ima.qq.com/agent-interface",
      keyOptional: true,
      async execute({ query }, ctx) {
        try {
          return await imaSearchFn({
            query,
            knowledgeBaseId: imaKnowledgeBaseId,
            timeoutMs: imaTimeoutMs,
            maxResults: imaMaxResults,
            options,
            signal: ctx?.abort,
          });
        } catch (error) {
          console.warn(`${ERROR} ima search failed: ${error?.message ?? error}`);
          return [];
        }
      },
    };
  }
  return hooks;
}
