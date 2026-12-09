import { configInt } from "./src/core.mjs";
import { dotsCollect } from "./src/collect.mjs";
import { dotsSearch } from "./src/dots.mjs";
import { dotsNote } from "./src/note.mjs";
import { parseNoteArgs } from "./src/parse.mjs";

const ERROR = "[magpie-dots-search]";

export const DotsSearch = async (_input, options = {}) => {
  const timeoutMs = configInt(options, "timeoutMs", "DOTS_TIMEOUT_MS", 50_000, 5_000, 120_000);
  const searchTimeoutMs = Math.min(
    timeoutMs,
    configInt(options, "searchTimeoutMs", "DOTS_SEARCH_TIMEOUT_MS", 26_000, 5_000, 29_000),
  );
  const maxSources = configInt(options, "maxSources", "DOTS_MAX_SOURCES", 15, 1, 30);

  const search = {};
  search.dots = {
    name: "点点（小红书）",
    keysURL: "https://www.xiaohongshu.com/ai_chat_tab",
    keyOptional: true,
    async execute({ query, count }, ctx) {
      try {
        const maxPages = Math.min(8, Math.max(1, Number(count) || 8));
        const { pages } = await dotsSearch({
          query,
          timeoutMs: searchTimeoutMs,
          maxSources,
          maxPages,
          signal: ctx?.abort,
          options,
        });
        return pages;
      } catch (error) {
        console.warn(`${ERROR} dots search failed: ${error?.message ?? error}`);
        return [];
      }
    },
  };

  const tool = {};
  tool.xhs_dots_search = {
    description: "用小红书内置的点点 AI 搜索，并返回回答、引用笔记和网页来源；来源里有 note_id 和 xsec_token，可继续用 xhs_dots_note 读取正文、图片和评论。",
    args: {
      type: "object",
      properties: {
        query: { type: "string", description: "要问点点的问题或搜索词" },
        timeout_ms: { type: "integer", minimum: 5000, maximum: 120000, description: "最长等待毫秒数" },
        max_sources: { type: "integer", minimum: 1, maximum: 30, description: "最多返回的引用数量" },
      },
      required: ["query"],
    },
    async execute(args, ctx) {
      const result = await dotsSearch({
        query: args.query,
        timeoutMs: Math.min(52_000, Math.max(5_000, Number(args.timeout_ms) || timeoutMs)),
        maxSources: Math.min(30, Math.max(1, Number(args.max_sources) || maxSources)),
        signal: ctx?.abort,
        options,
      });
      return result.full;
    },
  };

  tool.xhs_dots_note = {
    description: "读取一条小红书笔记的正文、全部图片和评论，默认抓全并自动展开子回复。优先传入点点来源返回的 note_id 与 xsec_token，也可以传完整笔记链接。",
    args: {
      type: "object",
      properties: {
        note_id: { type: "string", description: "小红书笔记 ID" },
        xsec_token: { type: "string", description: "点点来源返回的 xsec_token" },
        note_url: { type: "string", description: "完整笔记链接，会从中解析 note_id 和 xsec_token" },
        timeout_ms: { type: "integer", minimum: 5000, maximum: 120000, description: "最长等待毫秒数" },
        max_comments: { type: "integer", minimum: 0, maximum: 10000, description: "最多返回的评论数量；0 表示全部" },
      },
    },
    async execute(args, ctx) {
      const parsed = parseNoteArgs(args);
      const requestedComments = Math.trunc(Number(args.max_comments ?? 0)) || 0;
      return dotsNote({
        noteId: parsed.noteId,
        xsecToken: parsed.xsecToken,
        timeoutMs: Math.min(52_000, Math.max(5_000, Number(args.timeout_ms) || 52_000)),
        maxComments: Math.max(0, Math.min(10_000, requestedComments)),
        signal: ctx?.abort,
        options,
      });
    },
  };

  tool.xhs_dots_collect = {
    description: "批量采集：先用点点搜索，再把结果中的笔记逐篇抓全（正文、全部图片、全部评论）。返回已采集、失败和剩余笔记；可把 remaining 里的链接传给 note_urls 继续。",
    args: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索词；与 note_urls 至少提供一个" },
        note_urls: {
          type: "array",
          items: { type: "string" },
          description: "直接指定要采集的笔记链接；提供后不再搜索",
        },
        max_notes: { type: "integer", minimum: 1, maximum: 30, description: "本次最多采集多少篇笔记" },
        max_comments: { type: "integer", minimum: 0, maximum: 10000, description: "每篇最多评论；0 表示全部" },
        timeout_ms: { type: "integer", minimum: 5000, maximum: 120000, description: "本次总时间预算" },
        output_path: { type: "string", description: "可选：把完整结果写入 JSON 文件，返回摘要和路径" },
      },
    },
    async execute(args, ctx) {
      return dotsCollect({
        query: args.query,
        noteUrls: args.note_urls,
        maxNotes: Math.min(30, Math.max(1, Number(args.max_notes) || 10)),
        maxComments: Math.max(0, Math.min(10_000, Math.trunc(Number(args.max_comments ?? 0)) || 0)),
        timeoutMs: Math.min(52_000, Math.max(5_000, Number(args.timeout_ms) || 50_000)),
        outputPath: args.output_path,
        signal: ctx?.abort,
        options,
      });
    },
  };

  return { search, tool };
};
