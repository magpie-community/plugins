export function compactSources(items, limit = 15) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object") continue;
    const type = item.type === "note" ? "note" : item.type === "web" ? "web" : "other";
    const id = String(item.entity_id ?? "").trim();
    const key = `${type}:${id}`;
    if (!id || seen.has(key)) continue;
    seen.add(key);
    const source = { type, id, title: String(item.title ?? "").trim() || "未命名来源" };
    if (item.time) source.time = String(item.time);
    if (type === "note") {
      source.image_url = String(item.image_url ?? "");
      source.xsec_token = String(item.xsec_token ?? "");
      source.url = noteUrl(id, source.xsec_token);
    } else if (type === "web") {
      source.url = String(item.link ?? "");
    }
    out.push(source);
    if (out.length >= limit) break;
  }
  return out;
}

export function noteUrl(noteId, xsecToken = "") {
  const token = String(xsecToken ?? "").trim();
  const suffix = token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : "";
  return `https://www.xiaohongshu.com/explore/${noteId}${suffix}`;
}

export function extractJsonAt(text, start) {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return { value: JSON.parse(text.slice(start, index + 1)), end: index + 1 };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function cleanAnswer(markdown, sources) {
  const output = [];
  let cursor = 0;
  const marker = "::dqa:quote:";
  while (true) {
    const start = markdown.indexOf(marker, cursor);
    if (start < 0) {
      output.push(markdown.slice(cursor));
      break;
    }
    output.push(markdown.slice(cursor, start));
    const parsed = extractJsonAt(markdown, start + marker.length);
    if (!parsed) {
      cursor = start + marker.length;
      continue;
    }
    output.push(` ${citationFor(parsed.value, sources)}`);
    cursor = parsed.end;
  }
  return output.join("").replace(/\n{3,}/g, "\n\n").trim();
}

function citationFor(marker, sources) {
  const params = marker?.params ?? {};
  const rawIds = String(params.entity_id ?? marker.entity_id ?? "");
  const ids = rawIds.split(",").map((id) => id.trim()).filter(Boolean);
  if (ids.length) {
    const references = [];
    for (const id of ids) {
      const index = sources.findIndex((source) => source.id === id);
      if (index >= 0) references.push(`[${index + 1}]`);
    }
    if (references.length) return [...new Set(references)].join("");
  }
  const titles = (Array.isArray(marker.items) ? marker.items : [])
    .map((item) => item?.title)
    .filter(Boolean);
  return titles.length ? `来源：${titles.join("、")}` : "";
}

export function appendSources(markdown, sources) {
  if (!sources.length) return markdown;
  const lines = sources.map((source, index) => {
    const time = source.time ? `（${source.time.slice(0, 10)}）` : "";
    return `${index + 1}. [${source.title}](${source.url || source.image_url || ""})${time}`;
  });
  return `${markdown}\n\n### 引用来源\n${lines.join("\n")}`;
}

export function chunkUrl(conversationUrl, index) {
  if (index <= 0) return conversationUrl;
  const parsed = new URL(conversationUrl);
  parsed.searchParams.set("dots_part", String(index + 1));
  return parsed.toString();
}

function maxEndWithinBytes(text, start, limit) {
  let lo = start + 1;
  let hi = Math.min(text.length, start + limit);
  let best = start;
  while (lo <= hi) {
    let mid = (lo + hi) >> 1;
    if (mid > start && mid < text.length) {
      const code = text.charCodeAt(mid - 1);
      if (code >= 0xd800 && code <= 0xdbff) mid -= 1;
    }
    if (mid <= start) {
      lo = mid + 2;
      continue;
    }
    if (Buffer.byteLength(text.slice(start, mid), "utf8") <= limit) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best === start && start < text.length) {
    const code = text.charCodeAt(start);
    return code >= 0xd800 && code <= 0xdbff ? Math.min(text.length, start + 2) : start + 1;
  }
  return best;
}

export function utf8Chunks(text, limit = 1400, maxChunks = 8) {
  const normalized = String(text ?? "").trim();
  if (!normalized) return [];
  const chunks = [];
  let cursor = 0;
  while (cursor < normalized.length && chunks.length < maxChunks) {
    while (cursor < normalized.length && /\s/.test(normalized[cursor])) cursor += 1;
    if (cursor >= normalized.length) break;
    const maxEnd = maxEndWithinBytes(normalized, cursor, limit);
    let end = maxEnd;
    if (end < normalized.length) {
      const minBreak = cursor + Math.max(40, Math.floor((maxEnd - cursor) * 0.55));
      const searchFrom = Math.max(cursor, maxEnd - 1);
      const breakPoints = [
        normalized.lastIndexOf("\n", searchFrom),
        normalized.lastIndexOf("。", searchFrom),
        normalized.lastIndexOf("；", searchFrom),
        normalized.lastIndexOf("，", searchFrom),
        normalized.lastIndexOf(" ", searchFrom),
      ].filter((index) => index >= minBreak);
      if (breakPoints.length) end = Math.max(...breakPoints) + 1;
    }
    const candidate = normalized.slice(cursor, end).trim();
    if (candidate) chunks.push(candidate);
    cursor = end;
  }
  if (cursor < normalized.length && chunks.length) {
    const suffix = "\n\n（内容过长已截断；可用 xhs_dots_search 工具获取完整回答。）";
    const last = chunks[chunks.length - 1];
    const suffixBytes = Buffer.byteLength(suffix, "utf8");
    const maxBodyBytes = Math.max(200, limit - suffixBytes);
    const trimmedEnd = Buffer.byteLength(last, "utf8") <= maxBodyBytes ? last.length : maxEndWithinBytes(last, 0, maxBodyBytes);
    chunks[chunks.length - 1] = `${last.slice(0, trimmedEnd).trim()}${suffix}`;
  }
  return chunks;
}

export function normalizeDotsQuery(query) {
  const raw = String(query ?? "").trim();
  if (!raw) return "";
  const stripped = raw
    .replace(/(?:^|\s)site:(?:www\.)?(?:xiaohongshu\.com|xhslink\.com)(?:\/\S*)?(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped || raw;
}

export function parseNoteArgs(args = {}) {
  const url = String(args.note_url ?? "").trim();
  let urlId = "";
  let urlToken = "";
  if (url) {
    const idMatch = url.match(/(?:explore|discovery\/item)\/([0-9a-f]{24})/i);
    if (idMatch) urlId = idMatch[1];
    try {
      const parsed = new URL(url);
      urlToken = parsed.searchParams.get("xsec_token") ?? "";
    } catch {
      const tokenMatch = url.match(/[?&]xsec_token=([^&#]+)/i);
      if (tokenMatch) urlToken = decodeURIComponent(tokenMatch[1]);
    }
  }
  const noteId = String(args.note_id ?? "").trim() || urlId;
  const xsecToken = String(args.xsec_token ?? "").trim() || urlToken;
  if (!noteId) throw new Error("请提供 note_id 或 note_url");
  return { noteId, xsecToken };
}
