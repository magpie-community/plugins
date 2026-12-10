import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DotsSearch } from "./index.mjs";
import { createDotsSearchHook } from "./src/search.mjs";
import { withBrowser } from "./src/browser.mjs";
import { dotsCollect, resolveOutputTarget } from "./src/collect.mjs";
import {
  compactSources,
  normalizeDotsQuery,
  normalizeNote,
  noteUrl,
  parseConversation,
  parseNoteArgs,
  searchPages,
} from "./src/parse.mjs";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./test/fixtures/${name}`, import.meta.url), "utf8"));

test("exposes the Dots search source and three tools", async () => {
  const hooks = await DotsSearch({}, {});
  expect(Object.keys(hooks.search)).toEqual(["dots"]);
  expect(hooks.search.dots.name).toBe("点点（小红书）");
  expect(Object.keys(hooks.tool)).toEqual(["xhs_dots_search", "xhs_dots_note", "xhs_dots_collect"]);
  for (const tool of Object.values(hooks.tool)) {
    expect(tool.args.type).toBe("object");
    expect(typeof tool.description).toBe("string");
    expect(tool.description.length).toBeGreaterThan(0);
    expect(typeof tool.execute).toBe("function");
  }
});

test("normalizes a site:xiaohongshu.com query for Dots", () => {
  expect(normalizeDotsQuery("site:xiaohongshu.com 海珠区卫健 真题回忆")).toBe("海珠区卫健 真题回忆");
});

test("parses note URLs with and without xsec_token", () => {
  const withToken = parseNoteArgs({
    note_url: "https://www.xiaohongshu.com/explore/6b0a8a030000000024031a43?xsec_source=pc_search&xsec_token=abc%2B1%3D#comments",
  });
  expect(withToken.noteId).toBe("6b0a8a030000000024031a43");
  expect(withToken.xsecToken).toBe("abc+1=");
  const withoutToken = parseNoteArgs({
    note_url: "https://www.xiaohongshu.com/discovery/item/6b0a8a030000000024031a43",
  });
  expect(withoutToken.noteId).toBe("6b0a8a030000000024031a43");
  expect(withoutToken.xsecToken).toBe("");
});

test("compactSources deduplicates notes and builds URLs", () => {
  const got = compactSources([
    { type: "note", entity_id: "n1", title: "真题", xsec_token: "abc+1=" },
    { type: "note", entity_id: "n1", title: "重复", xsec_token: "abc+1=" },
    { type: "web", entity_id: "w1", title: "网页", link: "https://example.com/exam" },
  ]);
  expect(got.length).toBe(2);
  expect(got[0].url).toBe(noteUrl("n1", "abc+1="));
  expect(got[1].url).toBe("https://example.com/exam");
});

test("parseConversation reads the real conversation shape, including unfinished answers", () => {
  const finished = parseConversation(fixture("conversation-detail.json"), "示例关键词 真题");
  expect(finished.finished).toBe(true);
  expect(finished.sources.length).toBe(15);
  expect(finished.markdown).toContain("::dqa:quote:");

  const unfinished = parseConversation(fixture("conversation-detail-unfinished.json"), "示例关键词 真题");
  expect(unfinished.finished).toBe(false);
  expect(unfinished.markdown).toContain("::dqa:quote:");
});

test("searchPages chunks long answers and marks truncation", () => {
  const full = {
    query: "示例问题",
    conversation_url: "https://www.xiaohongshu.com/ai_chat_tab?conversationId=fixture",
    answer_markdown: "示例段落。".repeat(800),
    sources: [],
  };
  const pages = searchPages(full, 2);
  expect(pages.length).toBe(2);
  expect(pages[1].text).toContain("已截断");
  expect(pages[0].url).not.toBe(pages[1].url);
});

test("normalizeNote handles nested comments, limits and incomplete loads", () => {
  const state = fixture("note-state.json");
  const note = normalizeNote(state, "note-fixture-1", 0);
  expect(note.note_id).toBe("note-fixture-1");
  expect(note.images.length).toBe(2);
  expect(note.comments.loaded_top_level).toBe(12);
  expect(note.comments.loaded_sub_comments).toBe(2);
  expect(note.comments.complete).toBe(true);
  expect(note.comments.items.at(-1).sub_comments.length).toBe(2);

  const limited = normalizeNote(state, "note-fixture-1", 3);
  expect(limited.comments.returned_top_level).toBe(3);
  expect(limited.comments.has_more).toBe(true);
  expect(limited.comments.complete).toBe(false);

  const incomplete = normalizeNote(
    { ...state, comments: { ...state.comments, hasMore: true } },
    "note-fixture-1",
    0,
  );
  expect(incomplete.comments.complete).toBe(false);
  expect(incomplete.comments.has_more).toBe(true);
});

test("dotsCollect reports failed notes and remaining notes", async () => {
  const sources = [
    { type: "note", id: "n1", title: "笔记一", xsec_token: "t1" },
    { type: "note", id: "n2", title: "笔记二", xsec_token: "t2" },
  ];
  const searchFn = async () => ({
    full: {
      query: "q",
      conversation_url: "",
      session_id: "",
      finished: true,
      answer_markdown: "",
      sources,
    },
  });
  const result = await dotsCollect({
    query: "q",
    maxNotes: 1,
    maxComments: 3,
    timeoutMs: 5_000,
    searchFn,
    noteFn: async () => ({ note_id: "n1", comments: { items: [] } }),
  });
  expect(result.notes.length).toBe(1);
  expect(result.remaining.map((item) => item.note_id)).toEqual(["n2"]);
  expect(result.complete).toBe(false);
});

test("dotsCollect counts invalid and failed note URLs", async () => {
  const result = await dotsCollect({
    noteUrls: [
      "https://www.xiaohongshu.com/explore/6a0000000000000000000001",
      "not a note url",
    ],
    timeoutMs: 5_000,
    noteFn: async () => {
      throw new Error("fixture failure");
    },
  });
  expect(result.failed.length).toBe(2);
  expect(result.remaining.length).toBe(0);
  expect(result.complete).toBe(false);
});

test("output_path stays inside the plugin data directory and never overwrites", async () => {
  const dataRoot = fileURLToPath(new URL("./test/fixtures", import.meta.url));
  const generated = await resolveOutputTarget("C:\\Windows\\win.ini", "示例查询", dataRoot);
  expect(generated.startsWith(dataRoot + path.sep)).toBe(true);
  expect(generated).not.toContain("win.ini");

  let message = "";
  try {
    await resolveOutputTarget(path.join(dataRoot, "README.md"), "q", dataRoot);
  } catch (error) {
    message = error.message;
  }
  expect(message).toContain("不覆盖");
});

test("search source returns an empty result when the search throws", async () => {
  const hook = createDotsSearchHook({
    searchFn: async () => {
      throw new Error("fixture failure");
    },
  });
  const pages = await hook.execute({ query: "示例", count: 1 }, {});
  expect(pages).toEqual([]);
});

test("withBrowser skips launching when the request is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let message = "";
  try {
    await withBrowser({ chromePath: "Z:\\missing\\chrome.exe", signal: controller.signal }, async () => {});
  } catch (error) {
    message = error.message;
  }
  expect(message).toContain("已取消");
});
