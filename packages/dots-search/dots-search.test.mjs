import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DotsSearch } from "./index.mjs";
import { createDotsSearchHook } from "./src/search.mjs";
import { withBrowser } from "./src/browser.mjs";
import { dotsCollect, resolveOutputTarget } from "./src/collect.mjs";
import { dotsSearch } from "./src/dots.mjs";
import { dotsNote } from "./src/note.mjs";
import { imaSearch } from "./src/ima.mjs";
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

function valuesForKey(value, key) {
  const out = [];
  if (Array.isArray(value)) {
    for (const item of value) out.push(...valuesForKey(item, key));
  } else if (value && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      if (name === key && typeof item === "string") out.push(item);
      out.push(...valuesForKey(item, key));
    }
  }
  return out;
}

test("exposes the Dots search source and three tools", async () => {
  const hooks = await DotsSearch({}, {});
  expect(Object.keys(hooks.search)).toEqual(["dots"]);
  expect(hooks.search.dots.name).toBe("点点（小红书）");
  expect(Object.keys(hooks.tool)).toEqual(["xhs_dots_search", "xhs_dots_note", "xhs_dots_collect"]);
  expect(hooks.tool.xhs_dots_note.args.properties.note_id.pattern).toBe("^[0-9a-fA-F]{24}$");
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

test("rejects note ids that are not 24 hex characters", () => {
  for (const noteId of [
    "abc123",
    "../../user/profile",
    "6b0a8a030000000024031a4",
    "6b0a8a030000000024031a4z",
  ]) {
    expect(() => parseNoteArgs({ note_id: noteId })).toThrow(/24 位十六进制/);
  }
  expect(() => parseNoteArgs({ note_url: "https://www.xiaohongshu.com/explore/not-a-note" }))
    .toThrow(/请提供|24 位十六进制/);
});

test("normalizes a valid uppercase note id", () => {
  expect(parseNoteArgs({ note_id: "6B0A8A030000000024031A43" }).noteId).toBe("6b0a8a030000000024031a43");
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
  expect(noteUrl("../escape")).toBe("https://www.xiaohongshu.com/explore/..%2Fescape");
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

test("search source uses a 28.5 second default budget", async () => {
  let receivedTimeout = 0;
  const hook = createDotsSearchHook({
    searchFn: async ({ timeoutMs }) => {
      receivedTimeout = timeoutMs;
      return { pages: [] };
    },
  });
  await hook.execute({ query: "示例", count: 1 }, {});
  expect(receivedTimeout).toBe(28_500);
});

test("IMA search source is added when a knowledge base id is configured", async () => {
  const hooks = await DotsSearch({}, { imaKnowledgeBaseId: "kb-fixture" });
  expect(Object.keys(hooks.search)).toEqual(["dots", "ima"]);
  expect(hooks.search.ima.name).toBe("IMA 知识库");
  expect(hooks.search.ima.keyOptional).toBe(true);
});

test("IMA search source is omitted without a knowledge base id", async () => {
  const hooks = await DotsSearch({}, {});
  expect(Object.keys(hooks.search)).toEqual(["dots"]);
});

test("IMA search source resolves knowledge entries to original URLs", async () => {
  const pages = await imaSearch({
    query: "行测",
    knowledgeBaseId: "kb-fixture",
    timeoutMs: 10_000,
    maxResults: 8,
    options: { imaClientId: "test-client", imaApiKey: "test-key" },
    requestFn: async (apiPath, body) => {
      if (apiPath === "search_knowledge") {
        return { info_list: [{ media_id: "media-1", title: "国考行测备考", highlight_content: "" }] };
      }
      if (apiPath === "get_media_info" && body.media_id === "media-1") {
        return { url_info: { url: "https://mp.weixin.qq.com/s/test-article" } };
      }
      throw new Error(`unexpected API call: ${apiPath}`);
    },
  });
  expect(pages).toEqual([{
    title: "国考行测备考",
    url: "https://mp.weixin.qq.com/s/test-article",
    text: "来自 IMA 个人知识库",
  }]);
});

test("IMA search failures return no pages", async () => {
  const hook = createDotsSearchHook({
    imaKnowledgeBaseId: "kb-fixture",
    imaSearchFn: async () => {
      throw new Error("fixture failure");
    },
  });
  const pages = await hook.ima.execute({ query: "行测" }, {});
  expect(pages).toEqual([]);
});

test("withBrowser skips launching when the request is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let message = "";
  try {
    await withBrowser({ chromePath: "Z:\\missing\\chrome.exe" }, async () => {}, controller.signal);
  } catch (error) {
    message = error.message;
  }
  expect(message).toContain("已取消");
});

test("xhs_dots_search.execute reaches dotsSearch and honors abort", async () => {
  const hooks = await DotsSearch({}, { chromePath: "Z:\\missing\\chrome.exe" });
  const controller = new AbortController();
  controller.abort();
  let message = "";
  try {
    await hooks.tool.xhs_dots_search.execute({ query: "示例" }, { abort: controller.signal });
  } catch (error) {
    message = error.message;
  }
  expect(message).toContain("已取消");
  expect(message).not.toContain("未找到 Chrome");
});

test("dotsSearch and dotsNote skip Chrome launch when already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const messages = [];
  for (const call of [
    () => dotsSearch({ query: "示例", signal: controller.signal, options: { chromePath: "Z:\\missing\\chrome.exe" } }),
    () => dotsNote({ noteId: "6b0a8a030000000024031a43", signal: controller.signal, options: { chromePath: "Z:\\missing\\chrome.exe" } }),
  ]) {
    try {
      await call();
    } catch (error) {
      messages.push(error.message);
    }
  }
  expect(messages.length).toBe(2);
  expect(messages.every((message) => message.includes("已取消") && !message.includes("未找到 Chrome"))).toBe(true);
});

test("dotsNote rejects an invalid note id before launching Chrome", async () => {
  let message = "";
  try {
    await dotsNote({
      noteId: "../../user/profile",
      options: { chromePath: "Z:\\missing\\chrome.exe" },
    });
  } catch (error) {
    message = error.message;
  }
  expect(message).toContain("24 位十六进制");
  expect(message).not.toContain("未找到 Chrome");
});

test("dotsCollect keeps output inside the data directory and rejects directory links", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "dots-output-"));
  try {
    const profile = path.join(tmp, "profile");
    const dataRoot = path.join(tmp, "output");
    mkdirSync(dataRoot, { recursive: true });

    const absoluteOutside = path.join(tmp, "outside-absolute", "evil.json");
    const absoluteResult = await dotsCollect({
      noteUrls: ["not a note url"],
      timeoutMs: 5_000,
      outputPath: absoluteOutside,
      options: { profileDir: profile },
    });
    expect(absoluteResult.output_path.startsWith(dataRoot + path.sep)).toBe(true);
    expect(existsSync(absoluteOutside)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const dotdotOutside = path.join(dataRoot, "..", "escape.json");
    const dotdotResult = await dotsCollect({
      noteUrls: ["not a note url"],
      timeoutMs: 5_000,
      outputPath: dotdotOutside,
      options: { profileDir: profile },
    });
    expect(dotdotResult.output_path.startsWith(dataRoot + path.sep)).toBe(true);
    expect(existsSync(dotdotOutside)).toBe(false);

    const outsideDir = path.join(tmp, "outside");
    mkdirSync(outsideDir, { recursive: true });
    const link = path.join(dataRoot, "link");
    symlinkSync(outsideDir, link, process.platform === "win32" ? "junction" : "dir");
    let message = "";
    try {
      await dotsCollect({
        noteUrls: ["not a note url"],
        timeoutMs: 5_000,
        outputPath: path.join(link, "new.json"),
        options: { profileDir: profile },
      });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("数据目录");
    expect(existsSync(path.join(outsideDir, "new.json"))).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("dotsCollect refuses to overwrite an existing output file", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "dots-overwrite-"));
  try {
    const profile = path.join(tmp, "profile");
    const dataRoot = path.join(tmp, "output");
    mkdirSync(dataRoot, { recursive: true });
    const target = path.join(dataRoot, "existing.json");
    writeFileSync(target, "keep", "utf8");

    let message = "";
    try {
      await dotsCollect({
        noteUrls: ["not a note url"],
        timeoutMs: 5_000,
        outputPath: target,
        options: { profileDir: profile },
      });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("不覆盖");
    expect(readFileSync(target, "utf8")).toBe("keep");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")("dotsCollect refuses a dangling output symlink inside the data directory", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "dots-dangling-"));
  try {
    const profile = path.join(tmp, "profile");
    const dataRoot = path.join(tmp, "output");
    mkdirSync(dataRoot, { recursive: true });
    const outside = path.join(tmp, "outside.json");
    const link = path.join(dataRoot, "dangling.json");
    symlinkSync(outside, link, "file");

    let message = "";
    try {
      await dotsCollect({
        noteUrls: ["not a note url"],
        timeoutMs: 5_000,
        outputPath: link,
        options: { profileDir: profile },
      });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("不覆盖");
    expect(existsSync(outside)).toBe(false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("fixtures use placeholders for tokens and identifiers", () => {
  for (const name of ["conversation-detail.json", "conversation-detail-unfinished.json"]) {
    const data = fixture(name);
    expect(valuesForKey(data, "xsec_token_user")).toEqual(["fixture-xsec-token-user"]);
    expect(valuesForKey(data, "xsec_token_note")).toEqual(["fixture-xsec-token-note"]);
    expect(valuesForKey(data, "file_id")).toEqual(["fixture-file-id"]);
    expect(valuesForKey(data, "fileid")).toEqual(["fixture-file-id"]);
    expect(valuesForKey(data, "client_session_id")).toEqual(Array(3).fill("fixture-client-session-id"));
    expect(valuesForKey(data, "request_id")).toEqual(Array(2).fill("fixture-request-id"));
    expect(valuesForKey(data, "xray_trace_id")).toEqual(Array(2).fill("fixture-xray-trace-id"));
    expect(valuesForKey(data, "component_id")).toEqual(["fixture-component-id"]);
  }

  const state = fixture("note-state.json");
  expect(state.note.tagList.every((tag) => String(tag.id).startsWith("fixture-"))).toBe(true);
  expect(state.note.imageList.every((image) => String(image.fileId).startsWith("fixture-"))).toBe(true);
});
