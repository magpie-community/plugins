import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { dotsSearch } from "./dots.mjs";
import { dotsNote } from "./note.mjs";
import { parseNoteArgs } from "./parse.mjs";

export async function dotsCollect({
  query = "",
  noteUrls = [],
  maxNotes = 10,
  maxComments = 0,
  timeoutMs = 50_000,
  outputPath = "",
  signal,
  options = {},
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(5_000, timeoutMs - 2_000);
  const urls = (Array.isArray(noteUrls) ? noteUrls : [])
    .map((url) => String(url ?? "").trim())
    .filter(Boolean);

  let search = null;
  let sources = [];
  if (urls.length) {
    sources = urls.map((url) => {
      try {
        const parsed = parseNoteArgs({ note_url: url });
        return { type: "note", id: parsed.noteId, title: "", url, xsec_token: parsed.xsecToken };
      } catch (error) {
        return { type: "note", id: "", title: "", url, xsec_token: "", error: String(error?.message ?? error) };
      }
    });
  } else {
    const text = String(query ?? "").trim();
    if (!text) throw new Error("query 或 note_urls 至少提供一个");
    const searchTimeoutMs = Math.min(26_000, Math.max(8_000, timeoutMs - 12_000));
    search = await dotsSearch({
      query: text,
      timeoutMs: searchTimeoutMs,
      maxSources: 30,
      maxPages: 8,
      signal,
      options,
    });
    sources = (search.full.sources ?? [])
      .filter((source) => source?.type === "note" && source.id)
      .map((source) => ({ ...source }));
  }

  const seen = new Set();
  const uniqueSources = [];
  for (const source of sources) {
    const key = source.id || source.url;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueSources.push(source);
  }

  const selected = uniqueSources.slice(0, Math.max(1, Number(maxNotes) || 10));
  const notes = [];
  const failed = [];
  let index = 0;

  for (; index < selected.length; index += 1) {
    if (signal?.aborted) break;
    const remainingMs = deadline - Date.now();
    if (remainingMs < 3_000) break;
    const source = selected[index];
    if (source.error) {
      failed.push({
        note_id: source.id ?? "",
        title: source.title ?? "",
        url: source.url ?? "",
        error: source.error,
      });
      continue;
    }
    const perNoteTimeout = Math.min(30_000, Math.max(5_000, remainingMs - 1_000));
    try {
      const note = await dotsNote({
        noteId: source.id,
        xsecToken: source.xsec_token || "",
        timeoutMs: perNoteTimeout,
        maxComments,
        signal,
        options,
      });
      notes.push(note);
    } catch (error) {
      failed.push({
        note_id: source.id ?? "",
        title: source.title ?? "",
        url: source.url ?? "",
        error: String(error?.message ?? error),
      });
    }
  }

  const remaining = selected.slice(index).map((source) => ({
    note_id: source.id ?? "",
    title: source.title ?? "",
    url: source.url ?? "",
    xsec_token: source.xsec_token ?? "",
  }));
  const result = {
    query: String(query ?? ""),
    search: search
      ? {
          conversation_url: search.full.conversation_url,
          session_id: search.full.session_id,
          finished: search.full.finished,
          answer_markdown: search.full.answer_markdown,
          sources: search.full.sources,
        }
      : null,
    notes,
    failed,
    remaining,
    complete: remaining.length === 0 && failed.length === 0,
    elapsed_ms: Date.now() - startedAt,
  };

  if (outputPath) {
    const absolute = path.resolve(String(outputPath));
    result.output_path = absolute;
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, JSON.stringify(result, null, 2), "utf8");
    return {
      output_path: absolute,
      query: result.query,
      collected: notes.length,
      failed: failed.length,
      remaining: remaining.length,
      complete: result.complete,
      elapsed_ms: result.elapsed_ms,
      note_ids: notes.map((note) => note.note_id),
      remaining_notes: remaining,
    };
  }
  return result;
}
