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

const NOTE_ID = /^[0-9a-f]{24}$/i;

export function normalizeNoteId(value) {
  const id = String(value ?? "").trim();
  if (!NOTE_ID.test(id)) throw new Error("note_id 无效：必须是 24 位十六进制字符");
  return id.toLowerCase();
}

export function noteUrl(noteId, xsecToken = "") {
  const token = String(xsecToken ?? "").trim();
  const suffix = token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_search` : "";
  return `https://www.xiaohongshu.com/explore/${encodeURIComponent(String(noteId ?? "").trim())}${suffix}`;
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

export function searchPages(full, maxPages = 8) {
  const chunks = utf8Chunks(full.answer_markdown, 1400, maxPages);
  return chunks.map((text, index) => ({
    title: `点点 AI 总结（${index + 1}/${chunks.length}）：${full.query}`,
    url: chunkUrl(full.conversation_url, index),
    text,
    age: "",
  }));
}

const AI_SENDER = "diandian-agent";

export function parseConversation(detail, query) {
  const messages = detail?.data?.messages ?? [];
  const userText = (message) => (message.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 4)
    .flatMap((payload) => payload.inputs ?? [])
    .map((input) => input?.info?.text ?? "")
    .join(" ");
  const users = messages.filter((message) => message.sender_id !== AI_SENDER && userText(message));
  const user = users.find((message) => userText(message).includes(query)) ?? users[0];
  const aiMessages = messages.filter((message) => message.sender_id === AI_SENDER && (!user || message.reply_to === user.msg_id));
  const answerMessage = aiMessages.find((message) => (message.msg_info?.payloads ?? []).some((payload) => payload.content_type === 8));
  const thinkingMessage = aiMessages.find((message) => (message.msg_info?.payloads ?? []).some((payload) => payload.content_type === 9));
  const markdown = (answerMessage?.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 8)
    .flatMap((payload) => payload.elements ?? [])
    .filter((element) => element.element_type === "markdown")
    .map((element) => element.markdown?.text ?? "")
    .join("\n\n")
    .trim();
  const sources = (thinkingMessage?.msg_info?.payloads ?? [])
    .filter((payload) => payload.content_type === 9)
    .flatMap((payload) => payload.thinking?.response ?? []);
  const finished = answerMessage?.msg_info?.extra?.finish_reason === "stop";
  return { markdown, sources, finished };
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
  const rawNoteId = String(args.note_id ?? "").trim() || urlId;
  const xsecToken = String(args.xsec_token ?? "").trim() || urlToken;
  if (!rawNoteId) throw new Error("请提供 note_id 或包含有效 note_id 的 note_url");
  const noteId = normalizeNoteId(rawNoteId);
  return { noteId, xsecToken };
}

export function normalizeNote(state, requestedId, maxComments) {
  const note = state.note ?? {};
  const comments = state.comments ?? {};
  const allComments = comments.list ?? [];
  const limit = Number(maxComments) > 0 ? Number(maxComments) : allComments.length;
  const selectedComments = allComments.slice(0, limit);
  const loadedSubComments = allComments.reduce((sum, comment) => sum + (comment.subComments?.length ?? 0), 0);
  const returnedSubComments = selectedComments.reduce((sum, comment) => sum + (comment.subComments?.length ?? 0), 0);
  const declaredCount = Number(note.interactInfo?.commentCount ?? 0) || 0;
  const loadedTotal = allComments.length + loadedSubComments;
  const complete = !comments.hasMore
    && (declaredCount <= 0 || loadedTotal >= declaredCount || allComments.length >= declaredCount);
  const images = (note.imageList ?? []).map((image) => {
    const preferred = image.urlDefault || image.urlPre
      || image.infoList?.find((item) => item.imageScene === "WB_DFT")?.url
      || image.infoList?.find((item) => item.imageScene === "WB_PRV")?.url
      || "";
    return {
      url: preferred,
      width: image.width ?? null,
      height: image.height ?? null,
      live_photo: Boolean(image.livePhoto),
    };
  }).filter((image) => image.url);
  return {
    note_id: note.noteId || requestedId,
    type: note.type ?? "normal",
    title: note.title ?? "",
    content: note.desc ?? "",
    author: {
      id: note.user?.userId ?? "",
      nickname: note.user?.nickname ?? "",
      avatar: note.user?.avatar ?? "",
    },
    publish_time: isoTime(note.time),
    ip_location: note.ipLocation ?? "",
    tags: (note.tagList ?? []).map((tag) => tag.name).filter(Boolean),
    images,
    interactions: {
      liked_count: note.interactInfo?.likedCount ?? "",
      collected_count: note.interactInfo?.collectedCount ?? "",
      comment_count: note.interactInfo?.commentCount ?? "",
      share_count: note.interactInfo?.shareCount ?? "",
    },
    xsec_token: note.xsecToken || "",
    comments: {
      complete: complete && selectedComments.length === allComments.length,
      declared_count: declaredCount,
      loaded_top_level: allComments.length,
      loaded_sub_comments: loadedSubComments,
      loaded_total: loadedTotal,
      returned_top_level: selectedComments.length,
      returned_sub_comments: returnedSubComments,
      has_more: !complete || selectedComments.length < allComments.length,
      cursor: comments.cursor ?? "",
      items: selectedComments.map(normalizeComment),
    },
  };
}

function normalizeComment(comment) {
  return {
    id: comment.id ?? "",
    author: {
      id: comment.userInfo?.userId ?? "",
      nickname: comment.userInfo?.nickname ?? "",
      avatar: comment.userInfo?.image ?? "",
    },
    content: comment.content ?? "",
    create_time: isoTime(comment.createTime),
    ip_location: comment.ipLocation ?? "",
    like_count: comment.likeCount ?? "",
    is_author: Boolean(comment.showTags?.includes("is_author")),
    is_top: Boolean(comment.showTags?.includes("user_top")),
    sub_comment_count: Number(comment.subCommentCount ?? comment.subComments?.length ?? 0) || 0,
    sub_comment_has_more: Boolean(comment.subCommentHasMore),
    pictures: (comment.pictures ?? []).map((picture) => picture?.urlDefault || picture?.urlPre || picture?.url).filter(Boolean),
    sub_comments: (comment.subComments ?? []).map(normalizeComment),
  };
}

function isoTime(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  return new Date(number).toISOString();
}
