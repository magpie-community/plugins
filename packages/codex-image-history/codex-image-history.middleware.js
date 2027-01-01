export function onRequest(body, ctx) {
  try {
    return transform(body, ctx);
  } catch {
    return;
  }
}

function transform(body, ctx) {
  const options = ctx.options || {};
  const mode = options.mode || "observe";
  if (options.enabled === false || (mode !== "observe" && mode !== "enforce")) return;
  if (ctx.protocol !== "responses" || ctx.agent !== "codex" || !body || !Array.isArray(body.input)) return;
  if (isCompaction(body)) return;
  const metadata = body.client_metadata || {};
  const session = metadata.thread_id || metadata.session_id || body.prompt_cache_key || "";
  if (Array.isArray(options.sessions) && options.sessions.length && options.sessions.indexOf(session) < 0) return;
  let turnMetadata = metadata["x-codex-turn-metadata"] || {};
  if (typeof turnMetadata === "string") {
    try { turnMetadata = JSON.parse(turnMetadata); } catch { turnMetadata = {}; }
  }
  if (!turnMetadata || typeof turnMetadata !== "object") turnMetadata = {};
  const turnId = metadata.turn_id || turnMetadata.turn_id;
  if (typeof turnId !== "string" || !turnId) return;
  const rootTurnId = metadata.root_turn_id || turnMetadata.root_turn_id;
  const started = uuidTime(turnId) || Number(turnMetadata.turn_started_at_unix_ms) || 0;
  let latestUser = -1;
  for (let index = 0; index < body.input.length; index++) {
    if (body.input[index] && body.input[index].role === "user") latestUser = index;
  }
  const stats = { mode, removed: 0, kept: 0, unknown: 0, savedBytes: 0 };
  const input = body.input.map((item, index) => {
    if (!item || typeof item !== "object") return item;
    const ownership = item.internal_chat_message_metadata_passthrough || {};
    const owner = ownership.turn_id;
    let historical = false;
    let known = false;
    if (index === latestUser || owner === turnId || (rootTurnId && owner === rootTurnId)) {
      known = true;
    } else if (typeof owner === "string" && owner) {
      historical = true;
      known = true;
    } else if (options.legacyTimestamps === true && started && latestUser >= 0 && index < latestUser) {
      const created = Number(ownership.create_time) * 1000 || uuidTime(item.id);
      if (created && created < started - 5000) {
        historical = true;
        known = true;
      }
    }
    let updated = item;
    for (const field of ["content", "output"]) {
      if (!Array.isArray(item[field])) continue;
      let changed = false;
      const parts = item[field].map(part => {
        if (!part || part.type !== "input_image") return part;
        if (!historical) {
          stats.kept++;
          if (!known) stats.unknown++;
          return part;
        }
        changed = true;
        stats.removed++;
        if (typeof part.image_url === "string") stats.savedBytes += part.image_url.length;
        return { type: "input_text", text: historicalNotice(item) };
      });
      if (changed) {
        updated = { ...updated, [field]: parts };
        if (field === "content" && Array.isArray(ownership.content_item_kinds)) {
          updated.internal_chat_message_metadata_passthrough = {
            ...ownership,
            content_item_kinds: ownership.content_item_kinds.map((kind, partIndex) =>
              item.content[partIndex] && item.content[partIndex].type === "input_image" ? "user.text" : kind)
          };
        }
      }
    }
    return updated;
  });
  if (stats.removed && options.log === true && typeof console !== "undefined" && typeof console.log === "function") {
    try { console.log("codex-image-history " + JSON.stringify(stats)); } catch {}
  }
  if (mode === "enforce" && stats.removed) return { ...body, input };
}

function uuidTime(value) {
  if (typeof value !== "string") return 0;
  const match = /(?:^|_)([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(value);
  return match ? parseInt(match[1] + match[2], 16) : 0;
}

function isCompaction(body) {
  if (Array.isArray(body.context_management) && body.context_management.some(item => item && item.type === "compaction")) return true;
  if (body.input.some(item => item && item.type === "compaction_trigger")) return true;
  for (let index = body.input.length - 1; index >= 0; index--) {
    const item = body.input[index];
    if (!item || item.role !== "user") continue;
    if (typeof item.content === "string") return item.content.trim().startsWith("You are performing a CONTEXT CHECKPOINT COMPACTION.");
    if (!Array.isArray(item.content)) return false;
    return item.content.some(part => part && typeof part.text === "string" &&
      part.text.trim().startsWith("You are performing a CONTEXT CHECKPOINT COMPACTION."));
  }
  return false;
}

// imagePaths are the image files a text names: from a / or a drive (C:\) to
// the first image ending. A / path takes the folders of its first word whole,
// so a dotted folder doesn't end it. It is read by hand because a pattern with
// a repeated folder in it takes twice as long with each folder more.
const IMAGE_ENDING = /\.(?:png|jpe?g|webp|gif|bmp|tiff?)(?=$|[\s<>"`；。，)\]])/gi;
function imagePaths(text) {
  const found = [];
  for (const line of text.split(/[\n<>"`]/)) {
    const endings = [...line.matchAll(IMAGE_ENDING)];
    const start = /\/|[A-Za-z]:[\\/]/g;
    let next = 0;
    for (let m; next < endings.length && (m = start.exec(line)); ) {
      let from = m.index + m[0].length;
      const last = endings[endings.length - 1].index;
      if (m[0] === "/" && last >= from) {
        const blank = line.slice(m.index).search(/\s/);
        const word = blank < 0 ? line.length : m.index + blank;
        from = line.lastIndexOf("/", Math.min(word - 1, last)) + 1;
      }
      while (next < endings.length && endings[next].index < from) next++;
      if (next === endings.length) break;
      const end = endings[next].index + endings[next][0].length;
      found.push(line.slice(m.index, end));
      start.lastIndex = end;
    }
  }
  return found;
}

function historicalNotice(item) {
  const paths = [];
  for (const field of ["content", "output"]) {
    if (!Array.isArray(item[field])) continue;
    for (const part of item[field]) {
      if (!part || typeof part.text !== "string") continue;
      for (const path of imagePaths(part.text)) if (paths.indexOf(path) < 0 && path.indexOf("://") < 0) paths.push(path);
    }
  }
  if (paths.length) return "[Historical image omitted. To inspect visual details, read the original file: " + paths.join("; ") + "]";
  return "[Historical image omitted. Use the recorded text analysis; reload the original chat attachment when visual details are needed.]";
}
