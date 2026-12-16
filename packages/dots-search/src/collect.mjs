import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { profileDir } from "./browser.mjs";
import { dotsSearch } from "./dots.mjs";
import { dotsNote } from "./note.mjs";
import { parseNoteArgs } from "./parse.mjs";

async function assertMissing(target) {
  try {
    await stat(target);
    throw new Error(`目标文件已存在，不覆盖：${target}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function isInsideRoot(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function assertSafeParent(dataRoot, absolute) {
  const rootReal = await realpath(dataRoot);
  const parentReal = await realpath(path.dirname(absolute));
  if (!isInsideRoot(rootReal, parentReal)) {
    throw new Error(`目标目录不在插件数据目录内，拒绝写入：${absolute}`);
  }
}

async function writeResultFile(dataRoot, absolute, result) {
  await mkdir(path.dirname(absolute), { recursive: true });
  await assertSafeParent(dataRoot, absolute);
  try {
    await writeFile(absolute, JSON.stringify(result, null, 2), { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error(`目标文件已存在，不覆盖：${absolute}`);
    throw error;
  }
}

export async function resolveOutputTarget(outputPath, query, dataRoot) {
  const requested = path.resolve(String(outputPath));
  if (requested === dataRoot || requested.startsWith(dataRoot + path.sep)) {
    await assertMissing(requested);
    return requested;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeBase = String(query ?? "").trim().replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40) || "dots-collect";
  const absolute = path.join(dataRoot, `${stamp}_${safeBase}.json`);
  await assertMissing(absolute);
  return absolute;
}

export async function dotsCollect({
  query = "",
  noteUrls = [],
  maxNotes = 10,
  maxComments = 0,
  timeoutMs = 50_000,
  outputPath = "",
  signal,
  options = {},
  searchFn = dotsSearch,
  noteFn = dotsNote,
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
    search = await searchFn({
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
      const note = await noteFn({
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

  const remaining = uniqueSources.slice(index).map((source) => ({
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
    const dataRoot = path.resolve(path.dirname(profileDir(options)), "output");
    const absolute = await resolveOutputTarget(outputPath, query, dataRoot);
    result.output_path = absolute;
    await writeResultFile(dataRoot, absolute, result);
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
