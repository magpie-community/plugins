import { expect, test } from "bun:test";
import { DotsSearch } from "./index.mjs";
import { compactSources, normalizeDotsQuery, noteUrl, parseNoteArgs } from "./src/parse.mjs";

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
